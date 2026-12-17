import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join, posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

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
 * @param {'updated'|'no-entries'|'missing'} [options.changelog]
 * @param {string[]} [options.ignored]
 *
 * @return {string}
 */
export function getPullRequestBody({ upstream, from, to, conflicts, changelog = 'updated', ignored = [] }) {
  const lines = [
    `Squashes upstream changes [\`${ from.tag }...${ to.tag }\`](https://github.com/${ upstream }/compare/${ from.tag }...${ to.tag }) into a single commit.`,
    '',
    `Upstream release: https://github.com/${ upstream }/releases/tag/${ to.tag }`
  ];

  if (changelog === 'updated') {
    lines.push('', 'The upstream changelog entries are added to the `Unreleased` section of `CHANGELOG.md`; the package version is kept.');
  } else if (changelog === 'no-entries') {
    lines.push('', '__Changelog:__ no upstream changelog entries found; add them to the `Unreleased` section of `CHANGELOG.md`.');
  }

  if (ignored.length) {
    lines.push(
      '',
      '__Ignored:__ upstream changes to these files are not applied:',
      '',
      ...ignored.map(file => `* \`${ file }\``)
    );
  }

  if (conflicts.length) {
    lines.push(
      '',
      '__Conflicts:__ the following files contain conflict markers. Resolve them before merging:',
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

/**
 * Find a closed sync pull request for the given branch that still has its
 * branch. Deleting the branch of a closed sync pull request allows to propose
 * the release again.
 *
 * @param {Object} rest octokit REST client
 * @param { { owner: string, repo: string, branch: string } } options
 *
 * @return {Promise<Object|null>} pull request
 */
export async function findDeclinedProposal(rest, { owner, repo, branch }) {
  const { data: pulls } = await rest.pulls.list({
    owner,
    repo,
    state: 'closed',
    head: `${ owner }:${ branch }`,
    per_page: 1
  });

  if (!pulls.length) {
    return null;
  }

  try {
    await rest.repos.getBranch({ owner, repo, branch });
  } catch (error) {
    if (error.status === 404) {
      return null;
    }

    throw error;
  }

  return pulls[0];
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

export const CHANGELOG_PATH = 'CHANGELOG.md';

export const PACKAGE_PATHS = [ 'package.json', 'package-lock.json' ];

/**
 * @param {string} path
 * @param {string[]} patterns glob patterns
 *
 * @return {boolean}
 */
export function isIgnored(path, patterns) {
  return patterns.some(pattern => posix.matchesGlob(path, pattern));
}

const PACKAGE_VERSION_PATHS = [
  [ 'version' ],
  [ 'packages', '', 'version' ]
];

/**
 * Set the package version fields (`version` and, in a lockfile,
 * `packages[""].version`) of a `package.json` or `package-lock.json`,
 * keeping the file otherwise as is.
 *
 * Setting the fork version on all sides of the merge ensures that neither
 * the upstream release bump nor the fork version cause changes or conflicts.
 *
 * @param {string} content
 * @param {string} version
 *
 * @return {string|null} content, null if it is not valid JSON
 */
export function setPackageVersion(content, version) {
  let expected;

  try {
    expected = JSON.parse(content);
  } catch {
    return null;
  }

  for (const path of PACKAGE_VERSION_PATHS) {
    const range = findJSONValue(content, path);

    if (!range) {
      continue;
    }

    content = content.slice(0, range[0]) + JSON.stringify(version) + content.slice(range[1]);

    const parent = path.slice(0, -1).reduce((object, key) => object[key], expected);

    parent[path[path.length - 1]] = version;
  }

  return isDeepStrictEqual(JSON.parse(content), expected) ? content : null;
}

/**
 * Locate the value at the given path in a valid JSON document.
 *
 * @param {string} content
 * @param {string[]} path
 *
 * @return {[ number, number ] | null} start and end offset of the value
 */
function findJSONValue(content, path) {
  let index = 0;

  const skipWhitespace = () => {
    while (/\s/.test(content[index])) {
      index++;
    }
  };

  const skipString = () => {
    for (index++; content[index] !== '"'; index++) {
      if (content[index] === '\\') {
        index++;
      }
    }

    index++;
  };

  const matches = (current) => current.length === path.length && current.every((key, i) => key === path[i]);

  const visit = (current) => {
    skipWhitespace();

    const start = index;
    const char = content[index];

    if (char === '{' || char === '[') {
      const isObject = char === '{';

      let found = null;
      let position = 0;

      index++;
      skipWhitespace();

      if (content[index] === (isObject ? '}' : ']')) {
        index++;

        return null;
      }

      for (;;) {
        let key = position++;

        if (isObject) {
          skipWhitespace();

          const keyStart = index;

          skipString();

          key = JSON.parse(content.slice(keyStart, index));

          skipWhitespace();

          index++; // colon
        }

        const result = visit([ ...current, key ]);

        found = found || result;

        skipWhitespace();

        if (content[index++] !== ',') {
          return found;
        }
      }
    }

    if (char === '"') {
      skipString();
    } else {
      while (index < content.length && !/[\s,\]}]/.test(content[index])) {
        index++;
      }
    }

    return matches(current) ? [ start, index ] : null;
  };

  return visit([]);
}

/**
 * @param {string[]} lines
 *
 * @return {boolean[]} whether each line is part of a fenced code block
 */
function getFencedLines(lines) {
  let fence = null;

  return lines.map(line => {
    const marker = /^\s*(```|~~~)/.exec(line)?.[1];

    if (fence) {
      if (marker === fence) {
        fence = null;
      }

      return true;
    }

    if (marker) {
      fence = marker;

      return true;
    }

    return false;
  });
}

/**
 * @param {string[]} lines
 * @param {RegExp} pattern
 *
 * @return {number[]} indexes of lines outside of fenced code blocks matching the pattern
 */
function findHeadings(lines, pattern) {
  const fenced = getFencedLines(lines);

  return lines.flatMap((line, index) => !fenced[index] && pattern.test(line) ? [ index ] : []);
}

const CHANGELOG_VERSION_HEADING = /^##\s+\[?v?(\d+\.\d+\.\d+[^\s\]]*)\]?/;

/**
 * Collect the changelog entries of all releases after `from`, up to and
 * including `to`, latest first. Prereleases in that range are included.
 *
 * @param {string} changelog
 * @param { { from: string, to: string } } versions
 *
 * @return {string} entries, empty if none were found
 */
export function getChangelogEntries(changelog, { from, to }) {
  const lines = changelog.replace(/\r\n/g, '\n').split('\n');

  const headings = findHeadings(lines, /^##\s/);

  const sections = headings.flatMap((heading, index) => {
    const version = semver.valid(CHANGELOG_VERSION_HEADING.exec(lines[heading])?.[1]);

    // prereleases count, too: their changes are part of the stable release
    if (!version || !semver.gt(version, from) || !semver.lte(version, to)) {
      return [];
    }

    return [ lines.slice(heading + 1, headings[index + 1] ?? lines.length).join('\n') ];
  });

  return mergeEntries(sections);
}

/**
 * Merge changelog blocks: entries first and sub-sections (e.g.
 * `### Breaking Changes`) last, so that the headings of one block do not
 * apply to the entries of another.
 *
 * @param {string[]} blocks
 *
 * @return {string}
 */
function mergeEntries(blocks) {
  const parts = blocks.map(block => {
    const lines = block.split('\n');

    const [ subsection = lines.length ] = findHeadings(lines, /^#{3,}\s/);

    return [
      lines.slice(0, subsection).join('\n').trim(),
      lines.slice(subsection).join('\n').trim()
    ];
  });

  const seen = new Set();

  // drop repeated entries, e.g. of a prerelease and its release
  const entries = parts.map(([ entry ]) => entry.split('\n').filter(line => {
    if (!/^[*-]\s/.test(line)) {
      return true;
    }

    if (seen.has(line)) {
      return false;
    }

    seen.add(line);

    return true;
  }).join('\n').trim()).filter(Boolean);

  const subsections = parts.map(([ , subsection ]) => subsection).filter(Boolean);

  const isList = block => block.split('\n').every(line => /^(\s*[*-]\s|\s+\S)/.test(line));

  return [
    entries.join(entries.every(isList) ? '\n' : '\n\n'),
    ...subsections
  ].filter(Boolean).join('\n\n');
}

const TRACKING_LINE = /^_Tracking upstream `[^`]+`\._$/;

/**
 * Add upstream entries to the `Unreleased` section of the fork changelog,
 * headed by a `_Tracking upstream \`name@version\`._` line, above existing
 * entries. A tracking line of a previous, not yet released sync is replaced;
 * a changelog already tracking the release is kept as is.
 *
 * @param {string} changelog
 * @param { { name: string, version: string, entries: string } } options
 *
 * @return {string}
 */
export function addChangelogEntries(changelog, { name, version, entries }) {
  const lines = changelog.replace(/\r\n/g, '\n').split('\n');

  const tracking = `_Tracking upstream \`${ name }@${ version }\`._`;

  let headings = findHeadings(lines, /^##\s/);

  let start = headings.find(index => /^##\s+\[?unreleased\]?([\s(]|$)/i.test(lines[index]));

  if (start === undefined) {
    start = headings[0] ?? lines.length;

    lines.splice(start, 0, '## Unreleased', '');

    headings = findHeadings(lines, /^##\s/);
  }

  const end = headings.find(index => index > start) ?? lines.length;

  const body = lines.slice(start + 1, end);

  // already tracking this release, e.g. synced before under another title
  if (body.includes(tracking)) {
    return changelog;
  }

  const noteIndex = body.findIndex(line => line.trim());

  const note = noteIndex !== -1 && /^_+(\*\*)?note/i.test(body[noteIndex]) ? body[noteIndex] : null;

  const existing = body
    .filter((line, index) => !(note && index === noteIndex) && !TRACKING_LINE.test(line))
    .join('\n');

  const merged = mergeEntries([ entries, existing ]);

  const section = [
    ...(note ? [ '', note ] : []),
    '',
    tracking,
    ...(merged ? [ '', ...merged.split('\n') ] : []),
    ''
  ];

  lines.splice(start + 1, end - start - 1, ...section);

  return lines.join('\n');

}

/**
 * Create a git runner for a working directory.
 *
 * @param {string} cwd
 * @param {Object} [env]
 *
 * @return {(args: string[], options?: { allowedStatus?: number[], env?: Object, input?: string, trim?: boolean }) => { status: number, stdout: string }}
 */
export function createGit(cwd, env = {}) {
  return (args, { allowedStatus = [ 0 ], env: callEnv = {}, input, trim = true } = {}) => {
    const format = (stdout) => {
      stdout = String(stdout || '');

      return trim ? stdout.trim() : stdout;
    };

    try {
      const stdout = execFileSync('git', args, {
        cwd,
        env: { ...process.env, ...env, ...callEnv },
        encoding: 'utf8',
        input,
        stdio: [ input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe' ],
        maxBuffer: 64 * 1024 * 1024
      });

      return { status: 0, stdout: format(stdout) };
    } catch (error) {
      if (typeof error.status === 'number' && allowedStatus.includes(error.status)) {
        return { status: error.status, stdout: format(error.stdout) };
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
 * Read an entry of a commit or tree.
 *
 * @param {Function} git
 * @param {string} ref
 * @param {string} path
 *
 * @return { { mode: string, type: string, oid: string } | null }
 */
function readEntry(git, ref, path) {
  const entry = git([ 'ls-tree', ref, '--', path ]).stdout;

  if (!entry) {
    return null;
  }

  const [ mode, type, oid ] = entry.split('\t')[0].split(' ');

  return { mode, type, oid };
}

/**
 * Read a file of a commit or tree.
 *
 * @param {Function} git
 * @param {string} ref
 * @param {string} path
 *
 * @return { { mode: string, content: string } | null }
 */
function readFile(git, ref, path) {
  const entry = readEntry(git, ref, path);

  if (entry?.type !== 'blob') {
    return null;
  }

  return { mode: entry.mode, content: git([ 'cat-file', 'blob', entry.oid ], { trim: false }).stdout };
}

/**
 * Write a tree with some files replaced or removed.
 *
 * @param {Function} git
 * @param {string} ref commit or tree to start from
 * @param { Record<string, { mode: string, content?: string, oid?: string } | null> } files
 *
 * @return {string} tree
 */
function writeTree(git, ref, files) {
  const index = join(git([ 'rev-parse', '--absolute-git-dir' ]).stdout, `sync-fork-index-${ process.pid }`);

  const env = { GIT_INDEX_FILE: index };

  try {
    git([ 'read-tree', ref ], { env });

    for (const [ path, file ] of Object.entries(files)) {
      if (!file) {
        git([ 'update-index', '--force-remove', '--', path ], { env });

        continue;
      }

      const oid = file.oid || git([ 'hash-object', '-w', '--stdin' ], { input: file.content }).stdout;

      git([ 'update-index', '--add', '--cacheinfo', `${ file.mode },${ oid },${ path }` ], { env });
    }

    return git([ 'write-tree' ], { env }).stdout;
  } finally {
    rmSync(index, { force: true });
  }
}

/**
 * Prepare both upstream sides of a sync: the fork keeps its own changelog and
 * version, so upstream changes to these are removed before merging.
 *
 * Upstream changes to ignored files are removed, too.
 *
 * @param {Function} git
 * @param {string} from upstream commit of the last synced release
 * @param {string} to upstream commit of the release to sync
 * @param { { forkVersion?: string, ignore: string[] } } options
 *
 * @return { { base: string, upstream: string, ignored: string[] } } commits to merge, ignored files
 */
function prepareUpstream(git, from, to, { forkVersion, ignore }) {
  const baseFiles = {};

  const upstreamFiles = {
    [ CHANGELOG_PATH ]: readFile(git, from, CHANGELOG_PATH)
  };

  for (const path of forkVersion ? PACKAGE_PATHS : []) {
    for (const [ ref, files ] of [ [ from, baseFiles ], [ to, upstreamFiles ] ]) {
      const file = readFile(git, ref, path);

      const content = file && setPackageVersion(file.content, forkVersion);

      if (content !== null && content !== file?.content) {
        files[path] = { ...file, content };
      }
    }
  }

  const ignored = ignore.length
    ? git([ 'diff', '--name-only', '-z', '--no-renames', from, to ], { trim: false }).stdout.split('\0').filter(path => path && path !== CHANGELOG_PATH && isIgnored(path, ignore))
    : [];

  // keep the original entry, so that binary files stay intact
  for (const path of ignored) {
    upstreamFiles[path] = baseFiles[path] || readEntry(git, from, path);
  }

  const commit = (ref, files) => git([ 'commit-tree', writeTree(git, ref, files), '-m', 'sync-fork' ]).stdout;

  return {
    base: commit(from, baseFiles),
    upstream: commit(to, upstreamFiles),
    ignored
  };
}

/**
 * @param {Function} git
 * @param {string} ref
 *
 * @return {string|undefined}
 */
function readPackageVersion(git, ref) {
  try {
    return JSON.parse(readFile(git, ref, 'package.json')?.content).version;
  } catch {
    return undefined;
  }
}

/**
 * Apply the upstream changes between two releases onto the fork branch as a
 * single commit. The fork keeps its changelog, adding the upstream entries, and
 * its own package version. Conflicting files are committed with conflict
 * markers.
 *
 * @param {Function} git
 * @param {Object} options
 * @param {string} options.branch
 * @param {string} options.name upstream name, used in the changelog
 * @param { { tag: string, version: string } } options.from last synced release
 * @param { { tag: string, version: string } } options.to release to sync
 * @param {string} options.message
 * @param {string[]} [options.ignore] glob patterns of files to keep as they are in the fork
 *
 * @return { { commit: string | null, conflicts: string[], changelog: 'updated' | 'no-entries' | 'missing', ignored: string[] } }
 *   `commit` is null if nothing changed and nothing conflicts
 */
export function squashUpstream(git, { branch, name, from, to, message, ignore = [] }) {
  const head = `refs/remotes/origin/${ branch }`;

  const fromCommit = `refs/upstream-tags/${ from.tag }^{commit}`;
  const toCommit = `refs/upstream-tags/${ to.tag }^{commit}`;

  const { base, upstream, ignored } = prepareUpstream(git, fromCommit, toCommit, {
    forkVersion: readPackageVersion(git, head),
    ignore
  });

  const { stdout } = git([
    'merge-tree',
    '--write-tree',
    '--name-only',
    '--no-messages',
    `--merge-base=${ base }`,
    head,
    upstream
  ], { allowedStatus: [ 1 ] });

  let { tree, conflicts } = parseMergeTree(stdout);

  const upstreamChangelog = readFile(git, toCommit, CHANGELOG_PATH);

  const entries = getChangelogEntries(upstreamChangelog?.content || '', {
    from: from.version,
    to: to.version
  });

  const forkChangelog = readFile(git, tree, CHANGELOG_PATH) || (upstreamChangelog && {
    mode: upstreamChangelog.mode,
    content: '# Changelog\n'
  });

  let changelog = 'missing';

  if (forkChangelog) {
    changelog = entries ? 'updated' : 'no-entries';

    tree = writeTree(git, tree, {
      [ CHANGELOG_PATH ]: {
        ...forkChangelog,
        content: addChangelogEntries(forkChangelog.content, { name, version: to.version, entries })
      }
    });
  }

  if (!conflicts.length && tree === git([ 'rev-parse', `${ head }^{tree}` ]).stdout) {
    return { commit: null, conflicts, changelog, ignored };
  }

  const body = [ `Tracking upstream ${ name }@${ to.version }.`, entries ].filter(Boolean).join('\n\n');

  const commit = git([ 'commit-tree', tree, '-p', head, '-F', '-' ], { input: `${ message }\n\n${ body }\n` }).stdout;

  return { commit, conflicts, changelog, ignored };
}
