
/**
 * @typedef {Object} CalendarWeek
 * @property {number} weekNumber ISO week number 1-53
 * @property {number} year
 */

/**
 * Resources: https://weeknumber.net/how-to/javascript
 *
 * @param {Date} date
 *
 * @returns {CalendarWeek}
 */
export function getWeek(date) {

  date.setHours(0, 0, 0, 0);

  // Thursday in current week decides the year.
  date.setDate(date.getDate() + 3 - (date.getDay() + 6) % 7);

  // January 4 is always in week 1.
  const week1 = new Date(date.getFullYear(), 0, 4);

  // Adjust to Thursday in week 1 and count number of weeks from date to week1.
  const weekNumber = 1 + Math.round(((date.getTime() - week1.getTime()) / 86400000
                        - 3 + (week1.getDay() + 6) % 7) / 7);

  const year = date.getUTCFullYear();

  return {
    weekNumber,
    year
  };
}

/**
 * @param {number} weekInterval
 * @param { {
 *   weekNumber: number,
 *   year: number
 * } } currentWeek
 * @param {string} template
 *
 * @return {string}
 */
export function getNextIssueTitle(weekInterval, currentWeek, template) {

  if (!template) {
    template = 'W{{week}} - {{year}}';
  }

  console.debug('[weekly-notes] computing next issue title', {
    currentWeek,
    weekInterval,
    template
  });

  const {
    weekNumber: currentWeekNr,
    year: currentYearNr
  } = currentWeek;

  const upcomingWeekNr = (Math.min(currentWeekNr, 52) + weekInterval - 1) % 52 + 1;
  const upcomingYearNr = upcomingWeekNr < currentWeekNr ? currentYearNr + 1 : currentYearNr;

  return evaluateTemplate(template, { week: upcomingWeekNr, year: upcomingYearNr });
}

/**
 * Evaluates a template literal with the provided data.
 *
 * @param {string} template
 * @param {Object} data
 * @returns {string}
 */
function evaluateTemplate(template, data) {
  return template.replace(/\{\{(\w+)\}\}/g, (match, key) => {
    return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : match;
  });
}
export { evaluateTemplate };

/**
 * @param {string} issueContents
 * @returns {import("../shared/util").Assignee}
 */
export function getFirstAssignee(issueContents) {
  const assigneeRegex = /<!-- assignee: @(\w+) -->/g;
  const match = assigneeRegex.exec(issueContents);
  return match ? { login: match[1] } : null;
}

/**
 * @param {string} issueContents
 * @param {import("../shared/util").Assignee} assignee
 */
export function withAssignee(issueContents, assignee) {
  if (!assignee) {
    throw new Error('assignee must be provided');
  }

  const assigneeTag = `<!-- assignee: @${assignee.login} -->`;
  return `${issueContents}\n\n${assigneeTag}`;
}


/**
 * Get the most recent issue with the given label, ignoring pull requests.
 *
 * @param {Object} octokit
 * @param {Object} options
 * @param {string} options.owner
 * @param {string} options.repo
 * @param {string} options.label
 *
 * @returns {Promise<Object|undefined>}
 */
export async function getLatestIssue(octokit, { owner, repo, label }) {
  const iterator = octokit.paginate.iterator(octokit.rest.issues.listForRepo, {
    owner,
    repo,
    labels: label,
    state: 'all',
    sort: 'created',
    direction: 'desc',
    per_page: 100
  });

  // the issues endpoint returns pull requests, too
  for await (const { data } of iterator) {
    const issue = data.find(issue => !issue.pull_request);

    if (issue) {
      return issue;
    }
  }
}
