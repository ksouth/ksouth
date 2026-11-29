import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const FEED_DIR = path.join(ROOT, 'feed');
const HISTORY_FILES = [
  ['repos', path.join(ROOT, 'docs', 'data', 'history.json')],
  ['stars', path.join(ROOT, 'docs', 'data', 'star-history.json')],
];

function readHistory(stream, filename) {
  const history = JSON.parse(fs.readFileSync(filename, 'utf8'));
  if (!Array.isArray(history) || history.some((day) => !/^\d{4}-\d{2}-\d{2}$/.test(day.date) || !Array.isArray(day.items))) {
    throw new Error(`${path.relative(ROOT, filename)} is not valid daily feed history.`);
  }
  return history.flatMap((day) => day.items.map((item) => {
    const repo = stream === 'repos' ? `${item.owner}/${item.name}` : item.nameWithOwner;
    const actor = stream === 'repos' ? item.owner : item.starred_by;
    if (!repo || !actor) throw new Error(`An item in ${path.relative(ROOT, filename)} is missing its repository or actor.`);
    const key = `${repo.toLowerCase()}|${day.date}|${stream}|${actor.toLowerCase()}`;
    return { ...item, key, logged_date: day.date, stream, repo, actor };
  }));
}

function readExistingKeys() {
  const keys = new Set();
  if (!fs.existsSync(FEED_DIR)) return keys;
  for (const filename of fs.readdirSync(FEED_DIR).filter((name) => /^\d{4}-\d{2}\.jsonl$/.test(name))) {
    const content = fs.readFileSync(path.join(FEED_DIR, filename), 'utf8');
    for (const line of content.split('\n')) {
      if (!line) continue;
      const record = JSON.parse(line);
      if (typeof record.key !== 'string' || !record.key) throw new Error(`${path.join('feed', filename)} contains a record without a key.`);
      keys.add(record.key);
    }
  }
  return keys;
}

const existing = readExistingKeys();
const candidates = HISTORY_FILES.flatMap(([stream, filename]) => readHistory(stream, filename));
const unseen = new Map();
for (const item of candidates) {
  if (!existing.has(item.key)) unseen.set(item.key, item);
}

const monthly = new Map();
for (const item of [...unseen.values()].sort((a, b) => a.logged_date.localeCompare(b.logged_date) || a.key.localeCompare(b.key))) {
  const month = item.logged_date.slice(0, 7);
  if (!monthly.has(month)) monthly.set(month, []);
  monthly.get(month).push(item);
}

for (const [month, items] of monthly) {
  fs.mkdirSync(FEED_DIR, { recursive: true });
  const filename = path.join(FEED_DIR, `${month}.jsonl`);
  fs.appendFileSync(filename, `${items.map((item) => JSON.stringify(item)).join('\n')}\n`);
  const bytes = fs.statSync(filename).size;
  console.log(`Appended ${items.length} items to ${path.relative(ROOT, filename)} (${bytes} bytes total).`);
}

console.log(`Retained ${unseen.size} new items from ${candidates.length} current history items; existing keys were left untouched.`);
