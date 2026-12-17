import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect } from 'chai';

import {
  addChangelogEntries,
  createGit,
  fetchRepositories,
  fillPullRequestTemplate,
  findDeclinedProposal,
  findLastSynced,
  findPullRequestTemplate,
  findReleases,
  getChangelogEntries,
  getPullRequestBody,
  getSyncBranch,
  getSyncTitle,
  isIgnored,
  parseMergeTree,
  parseSyncedVersion,
  setPackageVersion,
  sortReleaseTags,
  squashUpstream
} from './util.js';


describe('sync-fork/util', function() {

  describe('parseSyncedVersion', function() {

    it('should parse sync subjects', function() {
      expect(parseSyncedVersion('sync: update to upstream feelin@8.4.0')).to.equal('8.4.0');
      expect(parseSyncedVersion('chore: synchronize with upstream v3.0.1')).to.equal('3.0.1');
      expect(parseSyncedVersion('chore: sync with upstream v4.0.2')).to.equal('4.0.2');
    });


    it('should ignore other subjects', function() {
      expect(parseSyncedVersion('chore: synchronize with `upstream/main`')).to.be.null;
      expect(parseSyncedVersion('chore(CHANGELOG): update to v7.2.0')).to.be.null;
      expect(parseSyncedVersion('7.2.0')).to.be.null;
      expect(parseSyncedVersion('sync: update to upstream feelin@8.6.0-beta.1')).to.be.null;
      expect(parseSyncedVersion('sync: update to upstream feelin@8.6.0+build')).to.be.null;
    });

  });


  describe('sortReleaseTags', function() {

    it('should sort by semver, skipping prereleases and other tags', function() {
      expect(sortReleaseTags([ 'v1.10.0', 'v1.2.0', 'v2.0.0-alpha.0', 'latest', 'v1.9.1' ])).to.eql([
        { tag: 'v1.10.0', version: '1.10.0' },
        { tag: 'v1.9.1', version: '1.9.1' },
        { tag: 'v1.2.0', version: '1.2.0' }
      ]);
    });

  });


  describe('findLastSynced', function() {

    const releases = sortReleaseTags([ 'v8.6.0', 'v8.5.0', 'v8.4.0', 'v8.3.0' ]);

    it('should find release named in sync commit', function() {
      expect(findLastSynced({
        releases,
        subjects: [ '7.2.0', 'sync: update to upstream feelin@8.4.0', 'sync: update to upstream feelin@8.3.0' ],
        isMerged: () => false
      })).to.eql({ tag: 'v8.4.0', version: '8.4.0' });
    });


    it('should find merged release', function() {
      expect(findLastSynced({
        releases,
        subjects: [ 'chore: whatever' ],
        isMerged: tag => tag === 'v8.3.0'
      })).to.eql({ tag: 'v8.3.0', version: '8.3.0' });
    });


    it('should return null if nothing was synced', function() {
      expect(findLastSynced({ releases, subjects: [], isMerged: () => false })).to.be.null;
    });

  });


  it('should name title and branch', function() {
    expect(getSyncTitle('feelin', '8.6.0')).to.equal('sync: update to upstream feelin@8.6.0');
    expect(getSyncBranch('v8.6.0')).to.equal('sync-fork/v8.6.0');
  });


  it('should parse merge-tree output', function() {
    expect(parseMergeTree('abc')).to.eql({ tree: 'abc', conflicts: [] });
    expect(parseMergeTree('abc\nCHANGELOG.md\npackage.json\npackage.json\n')).to.eql({
      tree: 'abc',
      conflicts: [ 'CHANGELOG.md', 'package.json' ]
    });
  });


  it('should list conflicts in pull request body', function() {
    const body = getPullRequestBody({
      upstream: 'nikku/feelin',
      from: { tag: 'v8.4.0', version: '8.4.0' },
      to: { tag: 'v8.6.0', version: '8.6.0' },
      conflicts: [ 'package.json' ]
    });

    expect(body).to.contain('https://github.com/nikku/feelin/compare/v8.4.0...v8.6.0');
    expect(body).to.contain('* `package.json`');
  });


  describe('fillPullRequestTemplate', function() {

    it('should insert description below first heading', function() {

      // given
      const template = '### Proposed Changes\n\n<!-- context -->\n\n### Checklist\n\n* [ ] done\n';

      // when
      const body = fillPullRequestTemplate(template, 'DESCRIPTION');

      // then
      expect(body).to.equal('### Proposed Changes\n\nDESCRIPTION\n\n<!-- context -->\n\n### Checklist\n\n* [ ] done\n');
    });


    it('should prepend description to template without heading', function() {

      // when
      const body = fillPullRequestTemplate('* [ ] done', 'DESCRIPTION');

      // then
      expect(body).to.equal('DESCRIPTION\n\n* [ ] done');
    });


    it('should use description without template', function() {

      // when
      const body = fillPullRequestTemplate(null, 'DESCRIPTION');

      // then
      expect(body).to.equal('DESCRIPTION');
    });

  });


  describe('findDeclinedProposal', function() {

    const PULL = { number: 14, html_url: 'https://github.com/bpmn-io/feelin/pull/14' };

    function createRest({ pulls = [], branch = false }) {
      return {
        pulls: {
          list: async () => ({ data: pulls })
        },
        repos: {
          getBranch: async () => {
            if (!branch) {
              throw Object.assign(new Error('Branch not found'), { status: 404 });
            }

            return { data: {} };
          }
        }
      };
    }

    const OPTIONS = { owner: 'bpmn-io', repo: 'feelin', branch: 'sync-fork/v8.6.0' };


    it('should find closed proposal with branch', async function() {

      // given
      const rest = createRest({ pulls: [ PULL ], branch: true });

      // when
      const declined = await findDeclinedProposal(rest, OPTIONS);

      // then
      expect(declined).to.equal(PULL);
    });


    it('should ignore closed proposal without branch', async function() {

      // given
      const rest = createRest({ pulls: [ PULL ] });

      // when
      const declined = await findDeclinedProposal(rest, OPTIONS);

      // then
      expect(declined).to.be.null;
    });


    it('should return null without proposal', async function() {

      // given
      const rest = createRest({ pulls: [], branch: true });

      // when
      const declined = await findDeclinedProposal(rest, OPTIONS);

      // then
      expect(declined).to.be.null;
    });

  });


  describe('findPullRequestTemplate', function() {

    function createRest(files) {
      return {
        repos: {
          getContent: async ({ owner, repo, path }) => {
            const content = files[`${ owner }/${ repo }/${ path }`];

            if (content === undefined) {
              throw Object.assign(new Error('Not Found'), { status: 404 });
            }

            return { data: { type: 'file', content: Buffer.from(content).toString('base64') } };
          }
        }
      };
    }


    it('should prefer repository template', async function() {

      // given
      const rest = createRest({
        'bpmn-io/feelin/.github/PULL_REQUEST_TEMPLATE.md': 'repository',
        'bpmn-io/.github/.github/PULL_REQUEST_TEMPLATE.md': 'organization'
      });

      // when
      const template = await findPullRequestTemplate(rest, { owner: 'bpmn-io', repo: 'feelin' });

      // then
      expect(template).to.equal('repository');
    });


    it('should fall back to organization template', async function() {

      // given
      const rest = createRest({
        'bpmn-io/.github/.github/PULL_REQUEST_TEMPLATE.md': 'organization'
      });

      // when
      const template = await findPullRequestTemplate(rest, { owner: 'bpmn-io', repo: 'feelin' });

      // then
      expect(template).to.equal('organization');
    });


    it('should return null without template', async function() {

      // given
      const rest = createRest({});

      // when
      const template = await findPullRequestTemplate(rest, { owner: 'bpmn-io', repo: 'feelin' });

      // then
      expect(template).to.be.null;
    });

  });


  describe('setPackageVersion', function() {

    it('should set package version', function() {

      // given
      const content = '{\n  "name": "foo",\n  "version": "1.1.0",\n  "dependencies": {\n    "bar": "^1.1.0"\n  }\n}\n';

      // when
      const result = setPackageVersion(content, '0.2.0');

      // then
      expect(result).to.equal('{\n  "name": "foo",\n  "version": "0.2.0",\n  "dependencies": {\n    "bar": "^1.1.0"\n  }\n}\n');
    });


    it('should set package lock versions', function() {

      // given
      const content = JSON.stringify({
        version: '1.1.0',
        packages: { '': { version: '1.1.0' }, 'node_modules/bar': { version: '1.1.0' } }
      }, null, 2);

      // when
      const result = setPackageVersion(content, '0.2.0');

      // then
      expect(JSON.parse(result)).to.eql({
        version: '0.2.0',
        packages: { '': { version: '0.2.0' }, 'node_modules/bar': { version: '1.1.0' } }
      });
    });


    it('should ignore nested versions', function() {

      // given
      const content = '{"config":{"version":"1"},"version":"1.1.0"}';

      // when
      const result = setPackageVersion(content, '0.2.0');

      // then
      expect(result).to.equal('{"config":{"version":"1"},"version":"0.2.0"}');
    });


    it('should keep file without version', function() {

      // given
      const content = '{ "name": "foo" }';

      // when
      const result = setPackageVersion(content, '0.2.0');

      // then
      expect(result).to.equal(content);
    });


    it('should ignore invalid JSON', function() {

      // when
      const result = setPackageVersion('{', '0.2.0');

      // then
      expect(result).to.be.null;
    });

  });


  describe('isIgnored', function() {

    it('should match glob patterns', function() {

      // when
      const ignored = [ '.github/workflows/CI.yml', 'test/spec.js', 'src/index.js' ]
        .filter(path => isIgnored(path, [ '.github/**', 'test/*.js' ]));

      // then
      expect(ignored).to.eql([ '.github/workflows/CI.yml', 'test/spec.js' ]);
    });

  });


  describe('getChangelogEntries', function() {

    const CHANGELOG = [
      '# Changelog',
      '',
      '## Unreleased',
      '',
      '___Note:__ Yet to be released changes appear here._',
      '',
      '## 8.6.0',
      '',
      '* `FEAT`: multiply durations',
      '* `FIX`: truncate durations',
      '',
      '## 8.5.0',
      '',
      '* `PERF`: do not copy lists',
      '',
      '## 8.4.0',
      '',
      '* `PERF`: coerce on read',
      ''
    ].join('\n');


    it('should collect entries of synced releases', function() {

      // when
      const entries = getChangelogEntries(CHANGELOG, { from: '8.4.0', to: '8.6.0' });

      // then
      expect(entries).to.equal([
        '* `FEAT`: multiply durations',
        '* `FIX`: truncate durations',
        '* `PERF`: do not copy lists'
      ].join('\n'));
    });


    it('should keep sub-sections last', function() {

      // given
      const changelog = '## 2.0.0\n\n* `FEAT`: b\n\n### Breaking Changes\n\n* b\n\n## 1.1.0\n\n* `FEAT`: a\n';

      // when
      const entries = getChangelogEntries(changelog, { from: '1.0.0', to: '2.0.0' });

      // then
      expect(entries).to.equal('* `FEAT`: b\n* `FEAT`: a\n\n### Breaking Changes\n\n* b');
    });


    it('should include prereleases, dropping repeated entries', function() {

      // given
      const changelog = '## 2.0.0\n\n* `FEAT`: b\n* `FEAT`: a\n\n## 2.0.0-rc.1\n\n* `FEAT`: a\n* `FIX`: c\n\n## 1.0.0\n\n* `FEAT`: x\n';

      // when
      const entries = getChangelogEntries(changelog, { from: '1.0.0', to: '2.0.0' });

      // then
      expect(entries).to.equal('* `FEAT`: b\n* `FEAT`: a\n* `FIX`: c');
    });


    it('should ignore headings in code blocks', function() {

      // given
      const changelog = '## 1.1.0\n\n* `FEAT`: a\n\n```md\n## Example\n\n### Usage\n```\n\n## 1.0.0\n\n* `FEAT`: x\n';

      // when
      const entries = getChangelogEntries(changelog, { from: '1.0.0', to: '1.1.0' });

      // then
      expect(entries).to.equal('* `FEAT`: a\n\n```md\n## Example\n\n### Usage\n```');
    });


    it('should return empty string without matching releases', function() {

      // when
      const entries = getChangelogEntries(CHANGELOG, { from: '8.6.0', to: '8.7.0' });

      // then
      expect(entries).to.equal('');
    });

  });


  describe('addChangelogEntries', function() {

    const OPTIONS = { name: 'feelin', version: '8.6.0', entries: '* `FEAT`: a\n* `FIX`: b' };


    it('should add entries below note', function() {

      // given
      const changelog = '# Changelog\n\n## Unreleased\n\n___Note:__ Yet to be released changes appear here._\n\n## 7.2.0\n\n* `FIX`: c\n';

      // when
      const result = addChangelogEntries(changelog, OPTIONS);

      // then
      expect(result).to.equal(
        '# Changelog\n\n## Unreleased\n\n___Note:__ Yet to be released changes appear here._\n\n' +
        '_Tracking upstream `feelin@8.6.0`._\n\n* `FEAT`: a\n* `FIX`: b\n\n## 7.2.0\n\n* `FIX`: c\n'
      );
    });


    it('should update tracking of unreleased sync', function() {

      // given
      const changelog = '## Unreleased\n\n_Tracking upstream `feelin@8.5.0`._\n\n* `PERF`: c\n\n## 7.2.0\n';

      // when
      const result = addChangelogEntries(changelog, OPTIONS);

      // then
      expect(result).to.equal(
        '## Unreleased\n\n_Tracking upstream `feelin@8.6.0`._\n\n* `FEAT`: a\n* `FIX`: b\n* `PERF`: c\n\n## 7.2.0\n'
      );
    });


    it('should keep sub-sections below existing entries', function() {

      // given
      const changelog = '## Unreleased\n\n_Tracking upstream `feelin@8.5.0`._\n\n* `PERF`: c\n\n## 7.2.0\n';

      // when
      const result = addChangelogEntries(changelog, { ...OPTIONS, entries: '* `FEAT`: a\n\n### Breaking Changes\n\n* a' });

      // then
      expect(result).to.equal(
        '## Unreleased\n\n_Tracking upstream `feelin@8.6.0`._\n\n* `FEAT`: a\n* `PERF`: c\n\n### Breaking Changes\n\n* a\n\n## 7.2.0\n'
      );
    });


    it('should add entries to linked unreleased section', function() {

      // given
      const changelog = '## [Unreleased](https://example.com/compare)\n\n## 7.2.0\n';

      // when
      const result = addChangelogEntries(changelog, OPTIONS);

      // then
      expect(result).to.equal(
        '## [Unreleased](https://example.com/compare)\n\n_Tracking upstream `feelin@8.6.0`._\n\n* `FEAT`: a\n* `FIX`: b\n\n## 7.2.0\n'
      );
    });


    it('should keep changelog already tracking the release', function() {

      // given
      const changelog = '## Unreleased\n\n_Tracking upstream `feelin@8.6.0`._\n\n* `FEAT`: a\n* `FIX`: b\n\n## 7.2.0\n';

      // when
      const result = addChangelogEntries(changelog, OPTIONS);

      // then
      expect(result).to.equal(changelog);
    });


    it('should not split existing entries at headings in code blocks', function() {

      // given
      const changelog = '## Unreleased\n\n* `FEAT`: c\n\n```md\n### Example\n```\n\n## 7.2.0\n';

      // when
      const result = addChangelogEntries(changelog, OPTIONS);

      // then
      expect(result).to.equal(
        '## Unreleased\n\n_Tracking upstream `feelin@8.6.0`._\n\n* `FEAT`: a\n* `FIX`: b\n\n* `FEAT`: c\n\n```md\n### Example\n```\n\n## 7.2.0\n'
      );
    });


    it('should add entries to bracketed unreleased section', function() {

      // given
      const changelog = '## [Unreleased]\n\n## 7.2.0\n';

      // when
      const result = addChangelogEntries(changelog, OPTIONS);

      // then
      expect(result).to.equal('## [Unreleased]\n\n_Tracking upstream `feelin@8.6.0`._\n\n* `FEAT`: a\n* `FIX`: b\n\n## 7.2.0\n');
    });


    it('should keep entry directly following tracking line', function() {

      // given
      const changelog = '## Unreleased\n\n_Tracking upstream `feelin@8.5.0`._\n* `PERF`: c\n\n## 7.2.0\n';

      // when
      const result = addChangelogEntries(changelog, OPTIONS);

      // then
      expect(result).to.equal(
        '## Unreleased\n\n_Tracking upstream `feelin@8.6.0`._\n\n* `FEAT`: a\n* `FIX`: b\n* `PERF`: c\n\n## 7.2.0\n'
      );
    });


    it('should keep heading directly following tracking line', function() {

      // given
      const changelog = '## Unreleased\n\n_Tracking upstream `feelin@8.5.0`._\n## 7.2.0\n';

      // when
      const result = addChangelogEntries(changelog, OPTIONS);

      // then
      expect(result).to.equal('## Unreleased\n\n_Tracking upstream `feelin@8.6.0`._\n\n* `FEAT`: a\n* `FIX`: b\n\n## 7.2.0\n');
    });


    it('should add unreleased section', function() {

      // given
      const changelog = '# Changelog\n\n## 7.2.0\n\n* `FIX`: c\n';

      // when
      const result = addChangelogEntries(changelog, OPTIONS);

      // then
      expect(result).to.equal(
        '# Changelog\n\n## Unreleased\n\n_Tracking upstream `feelin@8.6.0`._\n\n* `FEAT`: a\n* `FIX`: b\n\n## 7.2.0\n\n* `FIX`: c\n'
      );
    });


    it('should add tracking line without entries', function() {

      // given
      const changelog = '## Unreleased\n\n## 7.2.0\n';

      // when
      const result = addChangelogEntries(changelog, { ...OPTIONS, entries: '' });

      // then
      expect(result).to.equal('## Unreleased\n\n_Tracking upstream `feelin@8.6.0`._\n\n## 7.2.0\n');
    });

  });


  describe('git', function() {

    this.timeout(20000);

    const ENV = {
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1'
    };

    const NOTE = '___Note:__ Yet to be released changes appear here._';

    let root, upstreamDir, forkDir, workDir;

    function pkg(name, version, dependency) {
      return JSON.stringify({ name, version, dependencies: { dep: dependency } }, null, 2) + '\n';
    }

    function lock(name, version, dependency) {
      return JSON.stringify({
        name,
        version,
        lockfileVersion: 3,
        packages: { '': { name, version, dependencies: { dep: dependency } } }
      }, null, 2) + '\n';
    }

    function changelog(...sections) {
      return [ '# Changelog', '', '## Unreleased', '', NOTE, '', ...sections ].join('\n');
    }

    function upstreamFiles(version, dependency, sections) {
      return {
        'package.json': pkg('upstream', version, dependency),
        'package-lock.json': lock('upstream', version, dependency),
        'CHANGELOG.md': changelog(...sections)
      };
    }

    function forkFiles(version, dependency, sections) {
      return {
        'package.json': pkg('@fork/upstream', version, dependency),
        'package-lock.json': lock('@fork/upstream', version, dependency),
        'CHANGELOG.md': changelog(...sections)
      };
    }

    function commit(dir, files, message) {
      const git = createGit(dir, ENV);

      for (const [ file, content ] of Object.entries(files)) {
        writeFileSync(join(dir, file), content);
      }

      git([ 'add', '.' ]);
      git([ 'commit', '--quiet', '-m', message ]);
    }

    function setup({ squashed = true, initial = {}, changed = {} } = {}) {
      const upstream = createGit(upstreamDir, ENV);

      upstream([ 'init', '--quiet', '--initial-branch=main' ]);
      commit(upstreamDir, {
        'index.js': 'a\n',
        ...initial,
        ...upstreamFiles('1.0.0', '^1.0.0', [ '## 1.0.0', '', '* `FEAT`: a', '' ])
      }, 'initial');
      upstream([ 'tag', 'v1.0.0' ]);

      createGit(root, ENV)([ 'clone', '--quiet', upstreamDir, forkDir ]);
      commit(forkDir, {
        'FORK.md': 'fork\n',
        ...forkFiles('0.1.0', '^1.0.0', [ '## 0.1.0', '', '* `FEAT`: a', '' ])
      }, 'chore: adjust to fork');

      commit(upstreamDir, {
        'index.js': 'a\nb\n',
        ...upstreamFiles('1.1.0', '^1.0.0', [ '## 1.1.0', '', '* `FEAT`: b', '', '## 1.0.0', '', '* `FEAT`: a', '' ])
      }, 'feat: b');
      upstream([ 'tag', 'v1.1.0' ]);

      const syncedFork = forkFiles('0.2.0', '^1.0.0', [ '## 0.2.0', '', '* `FEAT`: b', '', '## 0.1.0', '', '* `FEAT`: a', '' ]);

      if (squashed) {
        commit(forkDir, { 'index.js': 'a\nb\n', ...syncedFork }, 'sync: update to upstream upstream@1.1.0');
      } else {
        createGit(forkDir, ENV)([ 'pull', '--quiet', '--no-rebase', '--no-edit', 'origin', 'v1.1.0' ], { allowedStatus: [ 1 ] });
        commit(forkDir, syncedFork, 'chore: synchronize with upstream v1.1.0');
      }

      commit(upstreamDir, {
        'index.js': 'a\nb\nc\n',
        'NEW.md': 'new\n',
        ...changed,
        ...upstreamFiles('1.2.0', '^1.1.0', [
          '## 1.2.0', '', '* `FEAT`: c', '',
          '## 1.1.1', '', '* `FIX`: b', '',
          '## 1.1.0', '', '* `FEAT`: b', '',
          '## 1.0.0', '', '* `FEAT`: a', ''
        ])
      }, 'feat: c');
      upstream([ 'tag', 'v1.2.0' ]);
      upstream([ 'tag', 'v2.0.0-alpha.0' ]);
    }

    function sync(options = {}) {
      const git = createGit(workDir, ENV);

      fetchRepositories(git, { forkUrl: forkDir, upstreamUrl: upstreamDir, branch: 'main' });

      const { last, latest } = findReleases(git, { branch: 'main' });

      const result = squashUpstream(git, {
        branch: 'main',
        name: 'upstream',
        from: last,
        to: latest,
        message: `sync: update to upstream upstream@${ latest.version }`,
        ...options
      });

      const show = (path) => git([ 'show', `${ result.commit }:${ path }` ], { trim: false }).stdout;

      return { git, last, latest, show, ...result };
    }

    beforeEach(function() {
      root = mkdtempSync(join(tmpdir(), 'sync-fork-test-'));
      upstreamDir = join(root, 'upstream');
      forkDir = join(root, 'fork');
      workDir = join(root, 'work');

      mkdirSync(upstreamDir);
      mkdirSync(workDir);
    });

    afterEach(function() {
      rmSync(root, { recursive: true, force: true });
    });


    for (const squashed of [ true, false ]) {

      it(`should squash upstream changes (${ squashed ? 'squash' : 'merge' } synced)`, function() {

        // given
        setup({ squashed });

        // when
        const { git, last, latest, commit, conflicts, show } = sync();

        // then
        expect(last.tag).to.equal('v1.1.0');
        expect(latest.tag).to.equal('v1.2.0');

        expect(conflicts).to.be.empty;

        expect(git([ 'rev-list', '--parents', '-n', '1', commit ]).stdout.split(' ')).to.have.length(2);
        expect(show('index.js')).to.equal('a\nb\nc\n');
        expect(show('NEW.md')).to.equal('new\n');
        expect(show('FORK.md')).to.equal('fork\n');
      });

    }


    it('should keep fork version, applying upstream dependency changes', function() {

      // given
      setup();

      // when
      const { show } = sync();

      // then
      expect(show('package.json')).to.equal(pkg('@fork/upstream', '0.2.0', '^1.1.0'));
      expect(show('package-lock.json')).to.equal(lock('@fork/upstream', '0.2.0', '^1.1.0'));
    });


    it('should add upstream changelog entries', function() {

      // given
      setup();

      // when
      const { show, changelog: status } = sync();

      // then
      expect(status).to.equal('updated');
      expect(show('CHANGELOG.md')).to.equal(changelog(
        '_Tracking upstream `upstream@1.2.0`._', '',
        '* `FEAT`: c',
        '* `FIX`: b', '',
        '## 0.2.0', '', '* `FEAT`: b', '',
        '## 0.1.0', '', '* `FEAT`: a', ''
      ));
    });


    it('should describe upstream changes in commit message', function() {

      // given
      setup();

      // when
      const { git, commit } = sync();

      // then
      expect(git([ 'log', '-1', '--format=%B', commit ]).stdout).to.equal(
        'sync: update to upstream upstream@1.2.0\n\nTracking upstream upstream@1.2.0.\n\n* `FEAT`: c\n* `FIX`: b'
      );
    });


    it('should sync release changing changelog and version only', function() {

      // given
      setup();

      commit(forkDir, { 'index.js': 'a\nb\nc\n', 'NEW.md': 'new\n' }, 'chore: apply upstream changes');

      commit(upstreamDir, upstreamFiles('1.2.1', '^1.1.0', [
        '## 1.2.1', '', '* `DOCS`: d', '',
        '## 1.2.0', '', '* `FEAT`: c', ''
      ]), 'chore: release v1.2.1');
      createGit(upstreamDir, ENV)([ 'tag', 'v1.2.1' ]);

      const git = createGit(workDir, ENV);

      fetchRepositories(git, { forkUrl: forkDir, upstreamUrl: upstreamDir, branch: 'main' });

      // when
      const { commit: syncCommit } = squashUpstream(git, {
        branch: 'main',
        name: 'upstream',
        from: { tag: 'v1.2.0', version: '1.2.0' },
        to: { tag: 'v1.2.1', version: '1.2.1' },
        message: 'sync: update to upstream upstream@1.2.1'
      });

      // then
      expect(git([ 'diff', '--name-only', `${ syncCommit }^`, syncCommit ]).stdout).to.equal('CHANGELOG.md');
    });


    it('should ignore upstream changes to ignored files', function() {

      // given
      setup();

      // when
      const { git, commit: syncCommit, ignored } = sync({ ignore: [ '*.md' ] });

      // then
      expect(ignored).to.eql([ 'NEW.md' ]);
      expect(git([ 'ls-tree', '--name-only', syncCommit ]).stdout.split('\n')).not.to.include('NEW.md');
    });


    it('should keep ignored binary file and non-ASCII path', function() {

      // given
      setup({
        initial: { 'image.bin': Buffer.from([ 0xff, 0xfe, 0x00, 0x80 ]), 'über.txt': 'a\n' },
        changed: { 'image.bin': Buffer.from([ 0x01 ]), 'über.txt': 'b\n' }
      });

      // when
      const { git, commit: syncCommit, ignored } = sync({ ignore: [ '*.bin', '*.txt' ] });

      // then
      expect(ignored).to.eql([ 'image.bin', 'über.txt' ]);

      for (const path of ignored) {
        expect(git([ 'rev-parse', `${ syncCommit }:${ path }` ]).stdout).to.equal(
          git([ 'rev-parse', `refs/upstream-tags/v1.0.0:${ path }` ]).stdout
        );
      }
    });


    it('should keep ignored package file', function() {

      // given
      setup();

      // when
      const { show } = sync({ ignore: [ 'package.json' ] });

      // then
      expect(show('package.json')).to.equal(pkg('@fork/upstream', '0.2.0', '^1.0.0'));
    });


    it('should create fork changelog', function() {

      // given
      setup();

      createGit(forkDir, ENV)([ 'rm', '--quiet', 'CHANGELOG.md' ]);
      createGit(forkDir, ENV)([ 'commit', '--quiet', '-m', 'chore: remove changelog' ]);

      // when
      const { show } = sync();

      // then
      expect(show('CHANGELOG.md')).to.equal(
        '# Changelog\n\n## Unreleased\n\n_Tracking upstream `upstream@1.2.0`._\n\n* `FEAT`: c\n* `FIX`: b\n'
      );
    });


    it('should not conflict on fork version in compact package', function() {

      // given
      setup();

      commit(upstreamDir, { 'package.json': '{"name":"upstream","version":"1.3.0","dependencies":{"dep":"^1.3.0"}}\n' }, 'chore: compact');
      createGit(upstreamDir, ENV)([ 'tag', 'v1.3.0' ]);
      commit(upstreamDir, { 'package.json': '{"name":"upstream","version":"1.4.0","dependencies":{"dep":"^1.4.0"}}\n' }, 'deps: update');
      createGit(upstreamDir, ENV)([ 'tag', 'v1.4.0' ]);

      commit(forkDir, { 'package.json': '{"name":"upstream","version":"0.3.0","dependencies":{"dep":"^1.3.0"}}\n' }, 'sync: update to upstream upstream@1.3.0');

      const git = createGit(workDir, ENV);

      fetchRepositories(git, { forkUrl: forkDir, upstreamUrl: upstreamDir, branch: 'main' });

      // when
      const { commit: syncCommit, conflicts } = squashUpstream(git, {
        branch: 'main',
        name: 'upstream',
        from: { tag: 'v1.3.0', version: '1.3.0' },
        to: { tag: 'v1.4.0', version: '1.4.0' },
        message: 'sync: update to upstream upstream@1.4.0'
      });

      // then
      expect(conflicts).to.be.empty;
      expect(git([ 'show', `${ syncCommit }:package.json` ]).stdout).to.equal(
        '{"name":"upstream","version":"0.3.0","dependencies":{"dep":"^1.4.0"}}'
      );
    });


    it('should sync conflicts that leave the tree unchanged', function() {

      // given
      setup();

      commit(forkDir, { 'NEW.md': 'fork\n', 'index.js': 'a\nb\nc\n' }, 'chore: fork changes');

      createGit(upstreamDir, ENV)([ 'rm', '--quiet', 'NEW.md' ]);
      createGit(upstreamDir, ENV)([ 'commit', '--quiet', '-m', 'chore: remove NEW.md' ]);
      createGit(upstreamDir, ENV)([ 'tag', 'v1.3.0' ]);

      const git = createGit(workDir, ENV);

      fetchRepositories(git, { forkUrl: forkDir, upstreamUrl: upstreamDir, branch: 'main' });

      // when
      const { commit: syncCommit, conflicts } = squashUpstream(git, {
        branch: 'main',
        name: 'upstream',
        from: { tag: 'v1.2.0', version: '1.2.0' },
        to: { tag: 'v1.3.0', version: '1.3.0' },
        message: 'sync: update to upstream upstream@1.3.0'
      });

      // then
      expect(conflicts).to.eql([ 'NEW.md' ]);
      expect(syncCommit).to.exist;
    });


    it('should detect nothing to sync', function() {

      // given
      setup();

      commit(forkDir, { 'index.js': 'a\nb\nc\n', 'NEW.md': 'new\n' }, 'sync: update to upstream upstream@1.2.0');

      const git = createGit(workDir, ENV);

      fetchRepositories(git, { forkUrl: forkDir, upstreamUrl: upstreamDir, branch: 'main' });

      // when
      const { last, latest } = findReleases(git, { branch: 'main' });

      // then
      expect(last).to.eql(latest);
    });

  });

});
