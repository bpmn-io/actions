import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect } from 'chai';

import {
  createGit,
  fetchRepositories,
  fillPullRequestTemplate,
  findLastSynced,
  findPullRequestTemplate,
  findReleases,
  getPullRequestBody,
  getSyncBranch,
  getSyncTitle,
  parseMergeTree,
  parseSyncedVersion,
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

    let root, upstreamDir, forkDir, workDir;

    function commit(dir, files, message) {
      const git = createGit(dir, ENV);

      for (const [ file, content ] of Object.entries(files)) {
        writeFileSync(join(dir, file), content);
      }

      git([ 'add', '.' ]);
      git([ 'commit', '--quiet', '-m', message ]);
    }

    function setup({ squashed }) {
      const upstream = createGit(upstreamDir, ENV);

      upstream([ 'init', '--quiet', '--initial-branch=main' ]);
      commit(upstreamDir, { 'index.js': 'a\n', 'package.json': '1.0.0\n' }, 'initial');
      upstream([ 'tag', 'v1.0.0' ]);

      createGit(root, ENV)([ 'clone', '--quiet', upstreamDir, forkDir ]);
      commit(forkDir, { 'package.json': 'fork 1.0.0\n', 'FORK.md': 'fork\n' }, 'chore: adjust to fork');

      commit(upstreamDir, { 'index.js': 'a\nb\n', 'package.json': '1.1.0\n' }, 'feat: b');
      upstream([ 'tag', 'v1.1.0' ]);

      if (squashed) {
        commit(forkDir, { 'index.js': 'a\nb\n' }, 'sync: update to upstream upstream@1.1.0');
      } else {
        createGit(forkDir, ENV)([ 'pull', '--quiet', '--no-rebase', '--no-edit', 'origin', 'v1.1.0' ], { allowedStatus: [ 1 ] });
        commit(forkDir, { 'package.json': 'fork 1.1.0\n' }, 'chore: synchronize with upstream v1.1.0');
      }

      commit(upstreamDir, { 'index.js': 'a\nb\nc\n', 'package.json': '1.2.0\n', 'NEW.md': 'new\n' }, 'feat: c');
      upstream([ 'tag', 'v1.2.0' ]);
      upstream([ 'tag', 'v2.0.0-alpha.0' ]);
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

        const git = createGit(workDir, ENV);

        fetchRepositories(git, { forkUrl: forkDir, upstreamUrl: upstreamDir, branch: 'main' });

        // when
        const { last, latest } = findReleases(git, { branch: 'main' });

        const { commit, conflicts } = squashUpstream(git, {
          branch: 'main',
          from: last.tag,
          to: latest.tag,
          message: 'sync: update to upstream upstream@1.2.0'
        });

        // then
        expect(last.tag).to.equal('v1.1.0');
        expect(latest.tag).to.equal('v1.2.0');

        expect(conflicts).to.eql([ 'package.json' ]);

        expect(git([ 'rev-list', '--parents', '-n', '1', commit ]).stdout.split(' ')).to.have.length(2);
        expect(git([ 'show', `${ commit }:index.js` ]).stdout).to.equal('a\nb\nc');
        expect(git([ 'show', `${ commit }:NEW.md` ]).stdout).to.equal('new');
        expect(git([ 'show', `${ commit }:FORK.md` ]).stdout).to.equal('fork');
        expect(git([ 'show', `${ commit }:package.json` ]).stdout).to.contain('<<<<<<<');
      });

    }


    it('should sync conflicts that leave the tree unchanged', function() {

      // given
      setup({ squashed: true });

      commit(forkDir, { 'NEW.md': 'fork\n', 'index.js': 'a\nb\nc\n', 'package.json': '1.3.0\n' }, 'chore: fork changes');

      createGit(upstreamDir, ENV)([ 'rm', '--quiet', 'NEW.md' ]);
      createGit(upstreamDir, ENV)([ 'commit', '--quiet', '-m', 'chore: remove NEW.md' ]);
      createGit(upstreamDir, ENV)([ 'tag', 'v1.3.0' ]);

      const git = createGit(workDir, ENV);

      fetchRepositories(git, { forkUrl: forkDir, upstreamUrl: upstreamDir, branch: 'main' });

      // when
      const { commit: syncCommit, conflicts } = squashUpstream(git, {
        branch: 'main',
        from: 'v1.2.0',
        to: 'v1.3.0',
        message: 'sync: update to upstream upstream@1.3.0'
      });

      // then
      expect(conflicts).to.eql([ 'NEW.md' ]);
      expect(syncCommit).to.exist;
    });


    it('should detect nothing to sync', function() {

      // given
      setup({ squashed: true });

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
