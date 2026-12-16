import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as core from '@actions/core';
import * as github from '@actions/github';

import semver from 'semver';

import {
  BRANCH_PREFIX,
  createGit,
  fetchRepositories,
  fillPullRequestTemplate,
  findPullRequestTemplate,
  findReleases,
  getPullRequestBody,
  getSyncBranch,
  getSyncTitle,
  squashUpstream
} from './util.js';


async function run() {
  const token = core.getInput('token', { required: true });
  const dryRun = core.getBooleanInput('dry-run');

  core.setSecret(token);
  core.setOutput('created', 'false');

  const { owner, repo } = github.context.repo;

  const repository = `${ owner }/${ repo }`;

  const octokit = github.getOctokit(token);

  const rest = octokit.rest;

  const { data: fork } = await rest.repos.get({ owner, repo });

  const upstream = core.getInput('upstream') || fork.parent?.full_name;

  if (!upstream) {
    throw new Error(`${ repository } is not a fork, configure <upstream> explicitly`);
  }

  const branch = fork.default_branch;

  const skip = (reason) => core.info(`Nothing to do: ${ reason }`);

  const openPulls = await octokit.paginate(rest.pulls.list, { owner, repo, state: 'open', per_page: 100 });

  const openSync = openPulls.find(pull => pull.head.ref.startsWith(BRANCH_PREFIX) && pull.head.repo?.full_name === repository);

  if (openSync) {
    core.setOutput('pull-request-url', openSync.html_url);
    core.setOutput('pull-request-number', openSync.number);

    return skip(`sync pull request ${ openSync.html_url } is still open`);
  }

  const name = core.getInput('git-user-name');
  const email = core.getInput('git-user-email');

  const dir = mkdtempSync(join(tmpdir(), 'sync-fork-'));

  try {
    const git = createGit(dir, {
      GIT_AUTHOR_NAME: name,
      GIT_AUTHOR_EMAIL: email,
      GIT_COMMITTER_NAME: name,
      GIT_COMMITTER_EMAIL: email
    });

    fetchRepositories(git, {
      forkUrl: `https://x-access-token:${ token }@github.com/${ repository }.git`,
      upstreamUrl: `https://github.com/${ upstream }.git`,
      branch
    });

    const { last, latest } = findReleases(git, { branch });

    if (!latest) {
      return skip(`${ upstream } has no releases`);
    }

    if (!last) {
      throw new Error(`cannot determine the last ${ upstream } release synced into ${ repository }#${ branch }`);
    }

    core.info(`Last synced: ${ upstream }@${ last.version }, latest: ${ upstream }@${ latest.version }`);

    if (!semver.gt(latest.version, last.version)) {
      return skip(`${ repository }#${ branch } is up to date with ${ upstream }@${ latest.version }`);
    }

    core.setOutput('version', latest.version);

    const syncBranch = getSyncBranch(latest.tag);

    const { data: previousPulls } = await rest.pulls.list({
      owner,
      repo,
      state: 'all',
      head: `${ owner }:${ syncBranch }`,
      per_page: 1
    });

    if (previousPulls.length) {
      return skip(`${ upstream }@${ latest.version } was already proposed in ${ previousPulls[0].html_url }`);
    }

    const title = getSyncTitle(upstream.split('/')[1], latest.version);

    const { commit, conflicts } = squashUpstream(git, {
      branch,
      from: last.tag,
      to: latest.tag,
      message: title
    });

    if (!commit) {
      return skip(`${ repository }#${ branch } already contains the changes of ${ upstream }@${ latest.version }`);
    }

    core.setOutput('conflicts', JSON.stringify(conflicts));

    if (conflicts.length) {
      core.warning(`Conflicts in ${ conflicts.join(', ') }`);
    }

    const body = fillPullRequestTemplate(
      await findPullRequestTemplate(rest, { owner, repo }),
      getPullRequestBody({ upstream, from: last, to: latest, conflicts })
    );

    if (dryRun) {
      core.info(git([ 'show', '--stat', '--format=%s', commit ]).stdout);
      core.info(`Pull request body:\n${ body }`);

      return skip('dry run');
    }

    git([ 'push', '--quiet', '--force', 'origin', `${ commit }:refs/heads/${ syncBranch }` ]);

    const { data: pullRequest } = await rest.pulls.create({
      owner,
      repo,
      head: syncBranch,
      base: branch,
      title,
      body,
      draft: conflicts.length > 0
    });

    core.setOutput('created', 'true');
    core.setOutput('pull-request-url', pullRequest.html_url);
    core.setOutput('pull-request-number', pullRequest.number);

    core.info(`Created pull request ${ pullRequest.html_url }`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

run().catch((error) => {
  core.setFailed(error);
});
