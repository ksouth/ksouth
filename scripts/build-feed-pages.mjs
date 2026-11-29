import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const SOURCE_DIR = path.join(ROOT, 'feed');
const OUTPUT_DIR = path.join(ROOT, 'docs', 'repos', 'feed');
const TEMPLATE_PATH = path.join(ROOT, 'scripts', 'feed.template.html');
const TIME_ZONE = 'Australia/Melbourne';
const MAX_ROWS = 1700;
const MAX_BYTES = 650_000;

function esc(value) {
  return String(value ?? '').replace(/[&<>\"]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[character]);
}

function melbourneDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const get = (type) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function addDays(date, amount) {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + amount);
  return value.toISOString().slice(0, 10);
}

function weekStart(date) {
  const weekday = new Date(`${date}T00:00:00.000Z`).getUTCDay();
  return addDays(date, -((weekday + 2) % 7));
}

function readRecords() {
  const records = [];
  const keys = new Set();
  const files = fs.readdirSync(SOURCE_DIR).filter((name) => /^\d{4}-\d{2}\.jsonl$/.test(name)).sort();
  for (const filename of files) {
    const month = filename.slice(0, 7);
    const content = fs.readFileSync(path.join(SOURCE_DIR, filename), 'utf8');
    for (const line of content.split('\n')) {
      if (!line) continue;
      const record = JSON.parse(line);
      if (!record.key || !/^\d{4}-\d{2}-\d{2}$/.test(record.logged_date) || record.logged_date.slice(0, 7) !== month) {
        throw new Error(`Invalid retained feed record in ${path.join(SOURCE_DIR, filename)}.`);
      }
      if (keys.has(record.key)) throw new Error(`Duplicate retained feed key: ${record.key}`);
      keys.add(record.key);
      records.push(record);
    }
  }
  return records.sort((a, b) => b.logged_date.localeCompare(a.logged_date) || a.actor.localeCompare(b.actor) || a.repo.localeCompare(b.repo));
}

function starsOf(item) {
  return Number(item.parent && item.parent_stars !== null && item.parent_stars !== undefined ? item.parent_stars : item.stars) || 0;
}

function formatStars(value) {
  const stars = Number(value) || 0;
  if (stars < 1000) return String(stars);
  const [unit, suffix] = stars >= 1_000_000_000 ? [1_000_000_000, 'b'] : stars >= 1_000_000 ? [1_000_000, 'm'] : [1000, 'k'];
  const digits = stars >= unit * 100 ? 0 : 1;
  return `${(stars / unit).toFixed(digits).replace(/\.0$/, '')}${suffix}`;
}

function sortHeading(key, label) {
  return `<th scope="col" aria-sort="none"><button type="button" class="sort-button" data-sort="${key}">${label}<span class="sort-arrow" aria-hidden="true"></span></button></th>`;
}

function renderRow(item, descriptionLimit) {
  const repoName = item.stream === 'repos' ? item.name : item.nameWithOwner;
  const description = String(item.description || '').replace(/\s+/g, ' ').trim();
  const renderedDescription = descriptionLimit && description.length > descriptionLimit
    ? `${description.slice(0, descriptionLimit - 1)}…`
    : description || '—';
  const parent = item.parent ? `forked from ${item.parent}` : '—';
  const type = item.stream === 'repos' ? item.type : 'star';
  const stars = starsOf(item);
  const created = item.created_at || '';
  const typeAttribute = item.stream === 'repos' ? ` data-type="${esc(type)}"` : '';
  const cells = [
    `<td>${esc(item.actor)}</td>`,
    `<td><div class="repo"><a href="${esc(item.url)}" target="_blank" rel="noopener">${esc(repoName)}</a></div></td>`,
    `<td>${esc(renderedDescription)}</td>`,
    `<td>${esc(parent)}</td>`,
    `<td data-sort-value="${stars}">${formatStars(stars)} ★</td>`,
    `<td>${esc(item.language || '—')}</td>`,
    `<td>${esc(created || '—')}</td>`,
  ];
  return `<tr data-stream="${item.stream}"${typeAttribute}>${cells.join('')}</tr>`;
}

function renderDays(records, descriptionLimit) {
  if (!records.length) return '';
  const days = new Map();
  for (const record of records) {
    if (!days.has(record.logged_date)) days.set(record.logged_date, []);
    days.get(record.logged_date).push(record);
  }
  return [...days.entries()].sort(([left], [right]) => right.localeCompare(left)).map(([date, items]) => {
    items.sort((a, b) => a.actor.localeCompare(b.actor) || a.repo.localeCompare(b.repo));
    const people = new Set(items.map((item) => item.actor)).size;
    const label = items.length === 1 ? 'update' : 'updates';
    const peopleLabel = people === 1 ? 'person' : 'people';
    const rows = items.map((item) => renderRow(item, descriptionLimit)).join('');
    return `<section class="day" data-date="${date}"><div class="day-head"><h2>${date}</h2><span class="day-count">${items.length} ${label} from ${people} ${peopleLabel}</span></div><div class="table-wrap"><table class="day-table"><colgroup><col class="owner-column"><col class="repo-column"><col class="description-column"><col class="forked-column"><col class="stars-column"><col class="language-column"><col class="created-column"></colgroup><thead><tr>${[
      sortHeading('owner', 'OWNER'), sortHeading('repo', 'REPO'), sortHeading('description', 'DESCRIPTION'), sortHeading('forked', 'FORKED FROM'),
      sortHeading('stars', 'STARS'), sortHeading('language', 'LANGUAGE'), sortHeading('created', 'CREATED'),
    ].join('')}</tr></thead><tbody>${rows}</tbody></table></div></section>`;
  }).join('');
}

function buildHtml({ title, range, nav, records }) {
  const template = fs.readFileSync(TEMPLATE_PATH, 'utf8');
  const repoCount = records.filter((record) => record.stream === 'repos').length;
  const starCount = records.length - repoCount;
  let lastBytes = 0;
  for (const descriptionLimit of [0, 180, 120, 80, 40, 20]) {
    const html = template
      .replaceAll('__PAGE_TITLE__', esc(title))
      .replaceAll('__PAGE_RANGE__', esc(range))
      .replaceAll('__PAGE_NAV__', nav)
      .replaceAll('__COUNT_ALL__', String(records.length))
      .replaceAll('__COUNT_REPOS__', String(repoCount))
      .replaceAll('__COUNT_STARS__', String(starCount))
      .replaceAll('__ARCHIVE_LINK__', '')
      .replaceAll('__DAY_SECTIONS__', renderDays(records, descriptionLimit));
    const rows = records.length;
    const bytes = Buffer.byteLength(html);
    if (rows <= MAX_ROWS && bytes <= MAX_BYTES) return { html, rows, bytes, descriptionLimit };
    lastBytes = bytes;
  }
  throw new Error(`Feed page exceeds the ${MAX_ROWS}-row or ${MAX_BYTES}-byte limit: ${records.length} rows, ${lastBytes} bytes.`);
}

function writePage(filename, options) {
  const { html, rows, bytes, descriptionLimit } = buildHtml(options);
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  fs.writeFileSync(filename, html);
  console.log(`Wrote ${path.relative(ROOT, filename)}: ${rows} rows, ${bytes} bytes${descriptionLimit ? ` (descriptions capped at ${descriptionLimit} characters)` : ''}.`);
}

function isTracked(filename) {
  try {
    execFileSync('git', ['ls-files', '--error-unmatch', path.relative(ROOT, filename)], { cwd: ROOT, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const records = readRecords();
const today = melbourneDate();
const rollingStart = addDays(today, -6);
const rollingRecords = records.filter((record) => record.logged_date >= rollingStart && record.logged_date <= today);
const rollingTitle = 'Things people I follow make and star – by @ksouth';
writePage(path.join(OUTPUT_DIR, 'index.html'), {
  title: rollingTitle,
  range: `Last seven days: ${rollingStart} to ${today}`,
  nav: '',
  records: rollingRecords,
});

if (records.length) {
  const firstWeek = weekStart(records.reduce((first, record) => record.logged_date < first ? record.logged_date : first, records[0].logged_date));
  const currentWeek = weekStart(today);
  for (let start = firstWeek; start < currentWeek; start = addDays(start, 7)) {
    const end = addDays(start, 6);
    const filename = path.join(OUTPUT_DIR, start, 'index.html');
    if (fs.existsSync(filename) && isTracked(filename)) {
      const existingBytes = fs.statSync(filename).size;
      console.log(`Preserved completed week ${start} to ${end}: ${existingBytes} bytes.`);
      continue;
    }
    const weekRecords = records.filter((record) => record.logged_date >= start && record.logged_date <= end);
    const links = [`<a href="../index.html">Current rolling view</a>`];
    if (start > firstWeek) links.push(`<a href="../${addDays(start, -7)}/">Previous week</a>`);
    writePage(filename, {
      title: `Things people I follow make and star – ${start} to ${end}`,
      range: `Friday to Thursday: ${start} to ${end}`,
      nav: `<p class="meta">${links.join(' · ')}</p>`,
      records: weekRecords,
    });
  }
}
