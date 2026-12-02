import * as core from '@actions/core';
import * as github from '@actions/github';

import {
  find
} from 'min-dash';

import {
  getFirstAssignee,
  getLatestIssue,
  getWeek,
  getNextIssueTitle,
  withAssignee
} from './util.js';

import {
  getNextAssignee
} from '../shared/util.js';
import MODERATORS_PROMISE from '../shared/moderators.js';

async function run() {
  const MODERATORS = await MODERATORS_PROMISE;
  core.debug(`Available Moderators: ${JSON.stringify(MODERATORS)}`);

  const WEEKLY_TEMPLATE_PATH = core.getInput('template-path');
  core.debug(`Template Path: ${JSON.stringify(WEEKLY_TEMPLATE_PATH)}`);

  const TITLE_TEMPLATE = core.getInput('title-template');
  core.debug(`Title Template: ${JSON.stringify(TITLE_TEMPLATE)}`);

  const WEEKLY_LABEL = core.getInput('label')?.trim() || 'weekly';
  core.debug(`Issue Label: ${JSON.stringify(WEEKLY_LABEL)}`);

  const repository = github.context.payload.repository;

  const token = core.getInput('token');

  const includeCommunityWorker = core.getBooleanInput('community-worker');

  const octokit = github.getOctokit(token);
  const octokitRest = octokit.rest;
  const _getIssues = async (options) => {
    options = {
      owner: repository.owner.login,
      repo: repository.name,
      ...options
    };

    return await octokitRest.issues.listForRepo(options);
  };

  const _createIssue = async (options) => {

    options = {
      owner: repository.owner.login,
      repo: repository.name,
      ...options
    };

    return await octokitRest.issues.create(options);
  };

  const _createIssueComment = async (options) => {

    options = {
      owner: repository.owner.login,
      repo: repository.name,
      ...options
    };

    return await octokitRest.issues.createComment(options);
  };

  const _createWeeklyNote = async (previousIssueURL, assignedRoles) => {

    const response = await octokitRest.repos.getContent({
      repo: repository.name,
      owner: repository.owner.login,
      path: WEEKLY_TEMPLATE_PATH
    });

    const encoded = Buffer.from(response.data.content, 'base64');

    let weeklyNote = encoded.toString('utf-8');

    // substitute roles
    assignedRoles.forEach(({ role, login }) => {
      weeklyNote = weeklyNote.replaceAll(`{{${role}}}`, `@${login}`);
    });

    weeklyNote = weeklyNote.replaceAll('{{previousIssueURL}}', `${previousIssueURL}`);
    weeklyNote = withoutPrelude(weeklyNote);
    weeklyNote = withAssignee(weeklyNote, assignedRoles[0]);

    return weeklyNote;
  };

  // use the issue from the event; outside of issue events (i.e. `schedule`,
  // `workflow_dispatch`) fall back to the most recent weekly issue
  const eventIssue = github.context.payload.issue;
  const issue = eventIssue || await getLatestIssue(octokit, {
    owner: repository.owner.login,
    repo: repository.name,
    label: WEEKLY_LABEL
  });
  core.debug(`Issue: ${JSON.stringify(issue)}`);

  if (!issue || !hasLabel(issue, WEEKLY_LABEL)) {
    return;
  }

  // do not follow up on a weekly that is still in progress
  if (!eventIssue && issue.state !== 'closed') {
    return core.info(`Latest weekly issue ${issue.html_url} is still open, skipping`);
  }

  const currentWeek = getCurrentWeek();
  const weekInterval = parseInt(core.getInput('week-interval'), 10);

  // set title to upcoming calendar week + year
  const title = getNextIssueTitle(
    weekInterval,
    currentWeek,
    TITLE_TEMPLATE
  );

  // don't create weekly twice
  const {
    data: issues
  } = await _getIssues({ state: 'all' });

  if (alreadyCreated(title, issues)) {
    return core.setFailed(`Issue ${title} already exists`);
  }

  const roles = core.getInput('roles')
    .split(',')
    .map(r => r.trim())
    .filter(r => includeCommunityWorker || r !== 'community-worker'); // for backwards compatibility

  // parse assignee from issue body or use issue assignee as fallback
  const assignee = getFirstAssignee(issue.body) || issue.assignee;
  core.debug(`Assignee: ${JSON.stringify(assignee)}`);

  const assignedRoles = roles.map((role, index) => {
    return {
      role,
      ...getNextAssignee(MODERATORS, assignee, index + 1)
    };
  });
  core.debug(`Next Roles: ${JSON.stringify(assignedRoles)}`);

  // create weekly note body
  const body = await _createWeeklyNote(issue.url, assignedRoles);

  // create new issue
  const assignees = assignedRoles.map(({ login }) => login);

  const {
    data: createdIssue
  } = await _createIssue({
    body,
    title,
    labels: [ WEEKLY_LABEL, 'ready' ],
    assignees
  });

  const nextRoleMessage = assignedRoles.map(({ role, login }) => {
    return `@${login} as next ${role.replaceAll('-', ' ')}`;
  }).join(', ');

  // add comment to closed issue for next moderator
  await _createIssueComment({
    issue_number: issue.number,
    body: `Created [follow up weekly notes](${createdIssue.html_url}).

Assigned ${nextRoleMessage}.`
  });

  // output role assignments
  assignedRoles.forEach(({ role, login }) => {
    core.setOutput(`${role}-assignee`, login);
  });

  core.setOutput('html-url', createdIssue.html_url);
  core.setOutput('issue', createdIssue);
}

run().catch((error) => {
  core.setFailed(error);
});

// helper ////////////////

function hasLabel(issue, label) {
  const {
    labels
  } = issue;

  return !!find(labels, (l) => l.name === label);
}

function alreadyCreated(weeklyTitle, issues) {
  return !!find(issues, (i) => i.title === weeklyTitle);
}

function getCurrentWeek() {
  return getWeek(new Date());
}

/**
 * @param {string} weeklyTemplate
 */
function withoutPrelude(weeklyTemplate) {
  const withoutPreludeOpening = weeklyTemplate.replace('---', '');
  const preludeEnding = withoutPreludeOpening.indexOf('---');

  return withoutPreludeOpening.substring(preludeEnding + 3).trimStart();
}
