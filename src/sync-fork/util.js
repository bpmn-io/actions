import { execFileSync } from 'node:child_process';

import semver from 'semver';

export const BRANCH_PREFIX = 'sync-fork/';

/**
 * Matches upstream sync commit subjects, such as
 *
 *   sync: update to upstream foo@1.2.0
 *   chore: synchronize with upstream v3.0.1
 *   chore: sync with upstream v4.0.2
 */
const SYNC_SUBJECT_PATTERN = /\bupstream\b\S*\s+(?:\S*@)?v?(\d+\.\d+\.\d+)(?![\w.+-])/i;

/**
 * @param {string} subject
 *
 * @return {string|null} the upstream version a sync commit refers to
 */
export function parseSyncedVersion(subject) {
  const match = SYNC_SUBJECT_PATTERN.exec(subject);

  return match ? match[1] : null;
}

/**
 * @param {string[]} tags
 *
 * @return { { tag: string, version: string }[] } stable release tags, latest first
 */
export function sortReleaseTags(tags) {
  return tags
    .map(tag => ({ tag, version: semver.valid(semver.clean(tag)) }))
    .filter(({ version }) => version && !semver.prerelease(version))
    .sort((a, b) => semver.rcompare(a.version, b.version));
}

/**
 * Determine the last upstream release synced into the fork: the latest
 * release that is either an ancestor of the fork (merge-based sync) or named
 * in a sync commit subject (squash-based sync).
 *
 * @param {Object} options
 * @param { { tag: string, version: string }[] } options.releases latest first
 * @param {string[]} options.subjects fork commit subjects
 * @param {(tag: string) => boolean} options.isMerged
 *
 * @return { { tag: string, version: string } | null }
 */
export function findLastSynced({ releases, subjects, isMerged }) {
  const syncedVersions = new Set(subjects.map(parseSyncedVersion).filter(Boolean));

  return releases.find(({ tag, version }) => syncedVersions.has(version) || isMerged(tag)) || null;
}

/**
 * @param {string} name upstream repository name
 * @param {string} version
 *
 * @return {string}
 */
export function getSyncTitle(name, version) {
  return `sync: update to upstream ${ name }@${ version }`;
}

/**
 * @param {string} tag
 *
 * @return {string}
 */
export function getSyncBranch(tag) {
  return `${ BRANCH_PREFIX }${ tag }`;
}

/**
 * Parse the output of `git merge-tree --write-tree --name-only`.
 *
 * @param {string} output
 *
 * @return { { tree: string, conflicts: string[] } }
 */
export function parseMergeTree(output) {
  const [ tree, ...rest ] = output.split('\n');

  const end = rest.indexOf('');

  const conflicts = (end === -1 ? rest : rest.slice(0, end)).filter(Boolean);

  return { tree, conflicts: [ ...new Set(conflicts) ] };
}

/**
 * @param {Object} options
 * @param {string} options.upstream `owner/repo`
 * @param { { tag: string, version: string } } options.from
 * @param { { tag: string, version: string } } options.to
 * @param {string[]} options.conflicts
 *
 * @return {string}
 */
export function getPullRequestBody({ upstream, from, to, conflicts }) {
  const lines = [
    `Squashes upstream changes [\`${ from.tag }...${ to.tag }\`](https://github.com/${ upstream }/compare/${ from.tag }...${ to.tag }) into a single commit.`,
    '',
    `Upstream release: https://github.com/${ upstream }/releases/tag/${ to.tag }`
  ];

  if (conflicts.length) {
    lines.push(
      '',
      '__Conflicts:__ the following files contain conflict markers. Resolve them, then mark this pull request as ready for review:',
      '',
      ...conflicts.map(file => `* \`${ file }\``)
    );
  }

  lines.push(
    '',
    'Opened by [`bpmn-io/actions/sync-fork`](https://github.com/bpmn-io/actions#sync-fork). After merging, release the fork manually.'
  );

  return lines.join('\n');
}

export const PULL_REQUEST_TEMPLATE_PATH = '.github/PULL_REQUEST_TEMPLATE.md';

/**
 * Find the pull request template of the repository or, as a fallback, of its
 * organization (`<owner>/.github`).
 *
 * @param {Object} rest octokit REST client
 * @param {Object} options
 * @param {string} options.owner
 * @param {string} options.repo
 *
 * @return {Promise<string|null>}
 */
export async function findPullRequestTemplate(rest, { owner, repo }) {
  for (const location of [ { owner, repo }, { owner, repo: '.github' } ]) {
    try {
      const { data } = await rest.repos.getContent({ ...location, path: PULL_REQUEST_TEMPLATE_PATH });

      if (!Array.isArray(data) && data.type === 'file' && data.content) {
        return Buffer.from(data.content, 'base64').toString('utf8');
      }
    } catch (error) {
      if (error.status !== 404) {
        throw error;
      }
    }
  }

  return null;
}

/**
 * Insert the description below the first heading of the pull request
 * template, keeping the template otherwise as is.
 *
 * @param {string|null} template
 * @param {string} description
 *
 * @return {string}
 */
export function fillPullRequestTemplate(template, description) {
  if (!template) {
    return description;
  }

  const lines = template.replace(/\r\n/g, '\n').split('\n');

  const heading = lines.findIndex(line => /^#{1,6}\s/.test(line));

  if (heading === -1) {
    return [ description, '', ...lines ].join('\n');
  }

  return [
    ...lines.slice(0, heading + 1),
    '',
    description,
    ...lines.slice(heading + 1)
  ].join('\n');
}

/**
 * Create a git runner for a working directory.
 *
 * @param {string} cwd
 * @param {Object} [env]
 *
 * @return {(args: string[], options?: { allowedStatus?: number[] }) => { status: number, stdout: string }}
 */
export function createGit(cwd, env = {}) {
  return (args, { allowedStatus = [ 0 ] } = {}) => {
    try {
      const stdout = execFileSync('git', args, {
        cwd,
        env: { ...process.env, ...env },
        encoding: 'utf8',
        stdio: [ 'ignore', 'pipe', 'pipe' ],
        maxBuffer: 64 * 1024 * 1024
      });

      return { status: 0, stdout: stdout.trim() };
    } catch (error) {
      if (typeof error.status === 'number' && allowedStatus.includes(error.status)) {
        return { status: error.status, stdout: String(error.stdout || '').trim() };
      }

      throw new Error(`git ${ args[0] } failed (exit ${ error.status }): ${ String(error.stderr || error.message).trim() }`);
    }
  };
}

/**
 * Fetch the fork branch and the upstream release tags into an empty
 * repository. Upstream tags are kept in a separate namespace, as fork and
 * upstream tags of the same name may point to different commits.
 *
 * @param {Function} git
 * @param {Object} options
 * @param {string} options.forkUrl
 * @param {string} options.upstreamUrl
 * @param {string} options.branch
 */
export function fetchRepositories(git, { forkUrl, upstreamUrl, branch }) {
  git([ 'init', '--quiet' ]);
  git([ 'remote', 'add', 'origin', forkUrl ]);
  git([ 'remote', 'add', 'upstream', upstreamUrl ]);
  git([ 'fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${ branch }:refs/remotes/origin/${ branch }` ]);
  git([ 'fetch', '--quiet', '--no-tags', 'upstream', '+refs/tags/*:refs/upstream-tags/*' ]);
}

/**
 * Find the last synced and the latest upstream release.
 *
 * @param {Function} git
 * @param {Object} options
 * @param {string} options.branch
 *
 * @return { { last: { tag: string, version: string } | null, latest: { tag: string, version: string } | null } }
 */
export function findReleases(git, { branch }) {
  const head = `refs/remotes/origin/${ branch }`;

  const tags = git([ 'for-each-ref', '--format=%(refname:strip=2)', 'refs/upstream-tags' ]).stdout
    .split('\n')
    .filter(Boolean);

  const releases = sortReleaseTags(tags);

  const subjects = git([ 'log', '--format=%s', head ]).stdout.split('\n');

  const isMerged = (tag) => git(
    [ 'merge-base', '--is-ancestor', `refs/upstream-tags/${ tag }`, head ],
    { allowedStatus: [ 1 ] }
  ).status === 0;

  return {
    last: findLastSynced({ releases, subjects, isMerged }),
    latest: releases[0] || null
  };
}

/**
 * Apply the upstream changes between two releases onto the fork branch as a
 * single commit. Conflicting files are committed with conflict markers.
 *
 * @param {Function} git
 * @param {Object} options
 * @param {string} options.branch
 * @param {string} options.from tag of the last synced release
 * @param {string} options.to tag of the release to sync
 * @param {string} options.message
 *
 * @return { { commit: string | null, conflicts: string[] } } `commit` is null if nothing changed and nothing conflicts
 */
export function squashUpstream(git, { branch, from, to, message }) {
  const head = `refs/remotes/origin/${ branch }`;

  const { stdout } = git([
    'merge-tree',
    '--write-tree',
    '--name-only',
    '--no-messages',
    `--merge-base=refs/upstream-tags/${ from }^{commit}`,
    head,
    `refs/upstream-tags/${ to }^{commit}`
  ], { allowedStatus: [ 1 ] });

  const { tree, conflicts } = parseMergeTree(stdout);

  if (!conflicts.length && tree === git([ 'rev-parse', `${ head }^{tree}` ]).stdout) {
    return { commit: null, conflicts };
  }

  const commit = git([ 'commit-tree', tree, '-p', head, '-m', message ]).stdout;

  return { commit, conflicts };
}
