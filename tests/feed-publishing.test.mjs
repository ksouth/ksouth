import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-feed-test-'));
  for (const dir of ['scripts', 'feed', 'docs/repos/feed', 'docs/repos/lists', 'docs/data', 'state']) fs.mkdirSync(path.join(root, dir), { recursive: true });
  for (const name of ['build-feed-pages.mjs', 'feed.template.html', 'feed-archive.template.html', 'publish-dashboard.sh', 'retain-feed.mjs']) {
    fs.copyFileSync(new URL(`../scripts/${name}`, import.meta.url), path.join(root, 'scripts', name));
  }
  const put = (name, data) => fs.writeFileSync(path.join(root, name), data);
  put('clock.mjs', 'const RealDate = Date; globalThis.Date = class extends RealDate { constructor(...args) { super(...(args.length ? args : ["2026-12-11T03:00:00Z"])); } };');
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'test@example.invalid');
  const run = (program, args) => spawnSync(program, args, { cwd: root, encoding: 'utf8' });
  const build = () => run(process.execPath, ['--import', './clock.mjs', 'scripts/build-feed-pages.mjs']);
  const get = (name) => fs.readFileSync(path.join(root, name), 'utf8');
  return { root, put, git, run, build, get };
}

function record(i, day, long = false) {
  const name = `item-${i}`;
  const owner = long ? 'owner-' + 'a'.repeat(32) : 'owner';
  return { key: name, logged_date: day, stream: 'repos', actor: owner, repo: `${owner}/${name}`, name, url: `https://github.com/${owner}/${name}`, type: 'source', description: long ? '&<>🌊 '.repeat(100) : 'A $& example' };
}
const jsonl = (rows) => rows.map((row) => JSON.stringify(row)).join('\n') + '\n';

function checkPages(f, directory, expected, { split }) {
  const first = f.get(`${directory}/index.html`);
  const n = Number(first.match(/data-feed-pages="(\d+)"/)?.[1] || 1);
  assert.equal(n > 1, split);
  const ids = [];
  for (let i = 1; i <= n; i++) {
    const html = f.get(`${directory}/${i === 1 ? 'index' : `page-${i}`}.html`);
    const rows = [...html.matchAll(/class="repo" href="https:\/\/github\.com\/[^/]+\/(item-\d+)"/g)];
    assert.ok(rows.length <= 1700);
    assert.ok(Buffer.byteLength(html) <= 650_000);
    assert.equal(html.includes('__DAY_SECTIONS__'), false);
    assert.equal(html.includes('__PAGINATION__'), false);
    if (i < n) assert.match(html, new RegExp(`href="page-${i + 1}\\.html" rel="next"`));
    if (i > 1) assert.match(html, new RegExp(`href="${i === 2 ? 'index' : `page-${i - 1}`}\\.html" rel="prev"`));
    ids.push(...rows.map((row) => row[1]));
  }
  assert.equal(ids.length, new Set(ids).size);
  assert.deepEqual(ids.toSorted(), expected.map((x) => x.key).toSorted());
  return n;
}

test('big rolling and weekly pages keep every row; frozen weeks stay frozen', () => {
  const f = fixture();
  const week = Array.from({ length: 1994 }, (_, i) => record(i, '2026-12-10'));
  const today = [record(1994, '2026-12-11')];
  f.put('feed/2026-12.jsonl', jsonl([...week, ...today]));
  let result = f.build();
  assert.equal(result.status, 0, result.stderr);
  const rolling = 'docs/repos/feed';
  const archived = `${rolling}/2026-12-04`;
  checkPages(f, rolling, [...week, ...today], { split: true });
  checkPages(f, archived, week, { split: true });
  assert.match(f.get(`${rolling}/index.html`), /A \$&amp; example/);
  const frozen = f.get(`${archived}/feed.jsonl`);
  f.git('add', '.');
  f.git('commit', '-qm', 'Save generated snapshot');
  // Change live retained records for a completed date: it cannot change the frozen archive.
  const late = record(1995, '2026-12-10');
  f.put('feed/2026-12.jsonl', jsonl([late, ...today]));
  result = f.build();
  assert.equal(result.status, 0, result.stderr);
  checkPages(f, rolling, [late, ...today], { split: false });
  checkPages(f, archived, week, { split: true });
  assert.equal(f.get(`${archived}/feed.jsonl`), frozen);
  assert.equal(f.git('diff', 'HEAD', '--', archived), '');
  assert.match(f.get(`${rolling}/data/2026-12.jsonl`), /"count":1994/);
  assert.equal(f.get(`${rolling}/index.html`).includes('rel="next"'), false);
});

test('byte pressure alone paginates even below the row limit', () => {
  const f = fixture();
  const rows = Array.from({ length: 1680 }, (_, i) => record(i, '2026-12-11', true));
  f.put('feed/2026-12.jsonl', jsonl(rows));
  const result = f.build();
  assert.equal(result.status, 0, result.stderr);
  checkPages(f, 'docs/repos/feed', rows, { split: true });
});

test('saved collection survives a rendering failure on a local remote', () => {
  const f = fixture();
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-feed-remote-'));
  f.git('init', '--bare', '-q', '-b', 'main', remote);
  f.git('remote', 'add', 'origin', remote);
  f.put('docs/repos/index.html', 'previous dashboard');
  f.put('docs/repos/lists/index.html', 'previous lists');
  f.put('docs/repos/feed/index.html', 'last good feed');
  f.put('docs/data/history.json', '[]');
  f.put('docs/data/star-history.json', '[]');
  f.put('state/repos.json', '{}');
  f.put('feed/2026-12.jsonl', '');
  f.git('add', '.');
  f.git('commit', '-qm', 'Previous live output');
  f.git('push', '-qu', 'origin', 'main');
  const peer = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-feed-peer-'));
  f.git('clone', '-q', remote, peer);
  fs.writeFileSync(path.join(peer, 'unrelated.txt'), 'parallel update');
  f.git('-C', peer, 'add', 'unrelated.txt');
  f.git('-C', peer, '-c', 'user.name=Peer', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Parallel update');
  f.git('-C', peer, 'push', '-q');
  f.put('docs/data/history.json', JSON.stringify([{ date: '2026-12-11', items: [{ owner: 'owner', name: 'item-0', url: 'https://github.com/owner/item-0', type: 'source' }] }]));
  const retain = f.run(process.execPath, ['scripts/retain-feed.mjs']);
  assert.equal(retain.status, 0, retain.stderr);
  const collect = f.run('bash', ['scripts/publish-dashboard.sh', 'collect']);
  assert.equal(collect.status, 0, collect.stderr);
  // Reproduce a late render failure, after a new rolling page has been written locally.
  fs.renameSync(path.join(f.root, 'scripts/feed-archive.template.html'), path.join(f.root, 'scripts/feed-archive.fixture-off'));
  const build = f.build();
  assert.notEqual(build.status, 0);
  assert.match(build.stderr, /feed-archive\.template\.html/);
  assert.match(f.get('docs/repos/feed/index.html'), /item-0/);
  assert.match(f.git('--git-dir', remote, 'show', 'main:feed/2026-12.jsonl'), /item-0/);
  assert.equal(f.git('--git-dir', remote, 'show', 'main:unrelated.txt'), 'parallel update');
  assert.equal(f.git('--git-dir', remote, 'show', 'main:docs/repos/feed/index.html'), 'last good feed');
  // Retry from preserved data and publish the feed in its own commit.
  fs.copyFileSync(new URL('../scripts/feed-archive.template.html', import.meta.url), path.join(f.root, 'scripts/feed-archive.template.html'));
  assert.equal(f.build().status, 0);
  const render = f.run('bash', ['scripts/publish-dashboard.sh', 'render']);
  assert.equal(render.status, 0, render.stderr);
  assert.match(f.git('--git-dir', remote, 'show', 'main:docs/repos/feed/index.html'), /item-0/);
  const stages = f.git('--git-dir', remote, 'log', '-2', '--format=%s');
  assert.equal(stages, 'chore: refresh rendered feed pages\nchore: save public dashboard collection');
});
