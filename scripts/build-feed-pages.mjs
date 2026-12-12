import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const SOURCE_DIR = path.join(ROOT, 'feed');
const OUTPUT_DIR = path.join(ROOT, 'docs', 'repos', 'feed');
const TEMPLATE_PATH = path.join(ROOT, 'scripts', 'feed.template.html');
const ARCHIVE_TEMPLATE_PATH = path.join(ROOT, 'scripts', 'feed-archive.template.html');
const TIME_ZONE = 'Australia/Melbourne';
const FEED_LAYOUT_VERSION = 10;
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
  const repoName = String(item.name || item.nameWithOwner || '').split('/').pop();
  const description = String(item.description || '').replace(/\s+/g, ' ').trim();
  const renderedDescription = descriptionLimit && description.length > descriptionLimit
    ? `${description.slice(0, descriptionLimit - 1)}…`
    : description;
  const parentOwner = String(item.parent || '').split('/')[0] || String(item.parent_url || '').match(/^https?:\/\/github\.com\/([^/]+)(?:\/|$)/i)?.[1] || '';
  const type = item.stream === 'repos' ? item.type : 'star';
  const stars = starsOf(item);
  const created = item.created_at || '';
  const typeAttribute = item.stream === 'repos' ? ` data-type="${esc(type)}"` : '';
  const cells = [
    `<td><a href="https://github.com/${esc(item.actor)}">${esc(item.actor)}</a></td>`,
    `<td><a class="repo" href="${esc(item.url)}" target="_blank" rel="noopener">${esc(repoName)}</a>${renderedDescription ? `<div class="description">${esc(renderedDescription)}</div>` : ''}</td>`,
    `<td>${parentOwner ? `<a href="https://github.com/${esc(parentOwner)}" target="_blank" rel="noopener">${esc(parentOwner)}</a>` : ''}</td>`,
    `<td data-stars="${stars}">${formatStars(stars)} ★</td>`,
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
    return `<section class="day" data-date="${date}"><div class="day-head"><h2>${date}</h2><span class="day-count">${items.length} ${label} from ${people} ${peopleLabel}</span></div><div class="table-wrap"><table class="day-table"><colgroup><col class="owner-column"><col class="repo-column"><col class="forked-column"><col class="stars-column"><col class="language-column"><col class="created-column"></colgroup><thead><tr>${[
      sortHeading('owner', 'OWNER'), sortHeading('repo', 'REPO'), sortHeading('forked', 'FORKED FROM'),
      sortHeading('stars', 'STARS'), sortHeading('language', 'LANGUAGE'), sortHeading('created', 'CREATED'),
    ].join('')}</tr></thead><tbody>${rows}</tbody></table></div></section>`;
  }).join('');
}

function buildHtml({ title, range, nav, archiveLink, dashboardLink, records }, pagination = '', byteLimit = MAX_BYTES) {
  const template = fs.readFileSync(TEMPLATE_PATH, 'utf8');
  const repoCount = records.filter((record) => record.stream === 'repos').length;
  const starCount = records.length - repoCount;
  const totalStars = records.reduce((total, record) => total + starsOf(record), 0);
  for (const descriptionLimit of [0, 180, 120, 80, 40, 20]) {
    const html = template
      .replaceAll('__PAGE_TITLE__', esc(title))
      .replaceAll('__PAGE_RANGE__', esc(range))
      .replaceAll('__FEED_LAYOUT_VERSION__', String(FEED_LAYOUT_VERSION))
      .replaceAll('__PAGE_NAV__', () => nav)
      .replaceAll('__PAGINATION__', () => pagination)
      .replaceAll('__COUNT_ALL__', String(records.length))
      .replaceAll('__COUNT_REPOS__', String(repoCount))
      .replaceAll('__COUNT_STARS__', String(starCount))
      .replaceAll('__TOTAL_STARS__', totalStars.toLocaleString('en-AU'))
      .replaceAll('__ARCHIVE_LINK__', archiveLink)
      .replaceAll('__DASHBOARD_LINK__', dashboardLink)
      .replaceAll('__DAY_SECTIONS__', () => renderDays(records, descriptionLimit));
    const rows = records.length;
    const bytes = Buffer.byteLength(html);
    if (rows <= MAX_ROWS && bytes <= byteLimit) return { html, rows, bytes, descriptionLimit };
  }
  return null;
}

function pageFilename(page) {
  return page === 1 ? 'index.html' : `page-${page}.html`;
}

function pageNavigation(page, count, total) {
  const previous = page > 1 ? `<a href="${pageFilename(page - 1)}" rel="prev">Previous page</a> · ` : '';
  const next = page < count ? ` · <a href="${pageFilename(page + 1)}" rel="next">Next page</a>` : '';
  return `<nav class="meta" aria-label="Feed pages" data-feed-pages="${count}">${previous}Page ${page} of ${count} · ${total.toLocaleString('en-AU')} updates across all pages${next}<br>Search and counts apply to this page.</nav>`;
}

function splitPoint(records) {
  const middle = Math.floor(records.length / 2);
  // Prefer a day boundary near the middle; a single busy day can still span pages.
  for (let offset = 0; offset < Math.max(1, Math.floor(records.length / 4)); offset++) {
    for (const i of [middle - offset, middle + offset]) {
      if (i > 0 && i < records.length && records[i - 1].logged_date !== records[i].logged_date) return i;
    }
  }
  return middle;
}

function buildPages(options) {
  const single = options.records.length <= MAX_ROWS && buildHtml(options);
  if (single) return [single];
  const chunks = [];
  // Leave room for both copies of the pagination controls before page numbers are known.
  const budget = MAX_BYTES - 2048;
  function partition(records) {
    if (records.length <= MAX_ROWS && buildHtml({ ...options, records }, '', budget)) {
      chunks.push(records);
      return;
    }
    if (records.length <= 1) throw new Error('A single feed entry exceeds the page size limit.');
    const cut = splitPoint(records);
    partition(records.slice(0, cut));
    partition(records.slice(cut));
  }
  partition(options.records);
  return chunks.map((records, index) => {
    const pagination = pageNavigation(index + 1, chunks.length, options.records.length);
    const page = buildHtml({ ...options, records }, pagination);
    if (!page) throw new Error('Feed pagination controls exceeded the reserved space.');
    return page;
  });
}

function writePages(filename, pages) {
  const directory = path.dirname(filename);
  fs.mkdirSync(directory, { recursive: true });
  pages.forEach(({ html, rows, bytes, descriptionLimit }, index) => {
    const output = path.join(directory, pageFilename(index + 1));
    fs.writeFileSync(output, html);
    console.log(`Wrote ${path.relative(ROOT, output)}: ${rows} rows, ${bytes} bytes${descriptionLimit ? ` (descriptions capped at ${descriptionLimit} characters)` : ''}.`);
  });
  // Old rolling continuation files are intentionally left in place, but are
  // not linked if the new rolling view uses fewer pages.
}

function writePageSet(filename, options) {
  writePages(filename, buildPages(options));
}

function isTracked(filename) {
  try {
    execFileSync('git', ['ls-files', '--error-unmatch', path.relative(ROOT, filename)], { cwd: ROOT, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function weekNavigation(weeks, index) {
  const previous = index > 0
    ? `<a href="../${weeks[index - 1]}/">Previous week</a>`
    : '<span aria-disabled="true">Previous week</span>';
  const next = index + 1 < weeks.length
    ? `<a href="../${weeks[index + 1]}/">Next week</a>`
    : '<a href="../index.html">Next: current rolling view</a>';
  return `<p class="meta">${previous} · ${next}</p>`;
}

function updateWeekNavigation(filename, nav, archiveLink) {
  const original = fs.readFileSync(filename, 'utf8');
  const headingEnd = original.indexOf('</h1>') + '</h1>'.length;
  const navStart = original.indexOf('<p class="meta">', headingEnd);
  const navEnd = original.indexOf('</p>', navStart) + '</p>'.length;
  if (headingEnd < '</h1>'.length || navStart < 0 || navEnd < '</p>'.length) {
    throw new Error(`Could not locate navigation in ${path.relative(ROOT, filename)}.`);
  }
  let updated = `${original.slice(0, navStart)}${nav}${original.slice(navEnd)}`;
  updated = updated.replace('href="../index.html">Back to the public dashboard', 'href="../../index.html">Back to the public dashboard');
  const seeAlsoStart = updated.indexOf('<p class="meta">See also:');
  const seeAlsoEnd = updated.indexOf('</p>', seeAlsoStart);
  if (seeAlsoStart < 0 || seeAlsoEnd < 0) throw new Error(`Could not locate archive links in ${path.relative(ROOT, filename)}.`);
  const seeAlso = updated.slice(seeAlsoStart, seeAlsoEnd);
  if (!seeAlso.includes(archiveLink)) updated = `${updated.slice(0, seeAlsoEnd)} ${archiveLink}${updated.slice(seeAlsoEnd)}`;
  const dataRows = (html) => [...html.matchAll(/<tr data-stream="[^"]+"[^>]*>[\s\S]*?<\/tr>/g)].map((match) => match[0]).join('\n');
  if (dataRows(original) !== dataRows(updated)) throw new Error(`Navigation update changed feed rows in ${path.relative(ROOT, filename)}.`);
  if (updated !== original) {
    fs.writeFileSync(filename, updated);
    console.log(`Updated navigation only in ${path.relative(ROOT, filename)}.`);
  }
}

function readWeekData(filename) {
  return fs.readFileSync(filename, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function writeWeekData(start, records) {
  const filename = path.join(OUTPUT_DIR, start, 'feed.jsonl');
  const content = records.map((record) => JSON.stringify(record)).join('\n');
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  if (fs.existsSync(filename) && isTracked(filename)) {
    console.log(`Preserved completed week data ${start}: ${fs.statSync(filename).size} bytes.`);
    return;
  }
  fs.writeFileSync(filename, content ? `${content}\n` : '');
  console.log(`Wrote ${path.relative(ROOT, filename)}: ${records.length} records, ${Buffer.byteLength(content)} bytes.`);
}

const records = readRecords();
const today = melbourneDate();
const rollingStart = addDays(today, -6);
const rollingRecords = records.filter((record) => record.logged_date >= rollingStart && record.logged_date <= today);
const rollingTitle = 'Things people I follow make and star – by @ksouth';
writePageSet(path.join(OUTPUT_DIR, 'index.html'), {
  title: rollingTitle,
  range: `Last seven days: ${rollingStart} to ${today}`,
  nav: '',
  archiveLink: '<a href="archive/">feed archive</a>',
  dashboardLink: '../index.html',
  records: rollingRecords,
});

if (records.length) {
  const currentWeek = weekStart(today);
  const publishedWeeks = fs.readdirSync(OUTPUT_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(entry.name) && isTracked(path.join(OUTPUT_DIR, entry.name, 'index.html')))
    .map((entry) => entry.name);
  const completedWeeks = [...new Set([...publishedWeeks, ...records.map((record) => weekStart(record.logged_date))])].filter((start) => start < currentWeek).sort();
  for (const [index, start] of completedWeeks.entries()) {
    const end = addDays(start, 6);
    const filename = path.join(OUTPUT_DIR, start, 'index.html');
    const weekRecords = records.filter((record) => record.logged_date >= start && record.logged_date <= end);
    if (fs.existsSync(filename) && isTracked(filename)) {
      const existingBytes = fs.statSync(filename).size;
      console.log(`Preserved completed week ${start} to ${end}: ${existingBytes} bytes.`);
      const existing = fs.readFileSync(filename, 'utf8');
      const existingPageCount = Number(existing.match(/data-feed-pages="(\d+)"/)?.[1] || 1);
      const existingPaths = Array.from({ length: existingPageCount }, (_, i) => path.join(path.dirname(filename), pageFilename(i + 1)));
      if (!existing.includes(`name="feed-layout-version" content="${FEED_LAYOUT_VERSION}"`)) {
        const frozenDataPath = path.join(OUTPUT_DIR, start, 'feed.jsonl');
        if (!fs.existsSync(frozenDataPath)) throw new Error(`Missing frozen data for completed week ${start}.`);
        const frozenRecords = readWeekData(frozenDataPath);
        const pages = buildPages({
          title: `Things people I follow make and star – by @ksouth – ${start} to ${end}`,
          range: `Friday to Thursday: ${start} to ${end}`,
          nav: weekNavigation(completedWeeks, index),
          archiveLink: '<a href="../archive/">feed archive</a>',
          dashboardLink: '../../index.html',
          records: frozenRecords,
        });
        const existingRows = existingPaths.reduce((count, pagePath) => {
          const html = pagePath === filename ? existing : fs.readFileSync(pagePath, 'utf8');
          return count + [...html.matchAll(/<tr data-stream="/g)].length;
        }, 0);
        if (frozenRecords.length !== existingRows) throw new Error(`Frozen week ${start} has ${frozenRecords.length} data records but ${existingRows} rendered rows.`);
        writePages(filename, pages);
        console.log(`Updated table layout from ${frozenRecords.length} frozen records in ${path.relative(ROOT, filename)}.`);
      } else {
        // Navigation and layout may change; completed-week data must come from its frozen snapshot, never live retention.
        for (const pagePath of existingPaths) {
          updateWeekNavigation(pagePath, weekNavigation(completedWeeks, index), '<a href="../archive/">feed archive</a>');
        }
      }
    } else {
      if (!weekRecords.length) continue;
      writePageSet(filename, {
        title: `Things people I follow make and star – by @ksouth – ${start} to ${end}`,
        range: `Friday to Thursday: ${start} to ${end}`,
        nav: weekNavigation(completedWeeks, index),
        archiveLink: '<a href="../archive/">feed archive</a>',
        dashboardLink: '../../index.html',
        records: weekRecords,
      });
    }
    writeWeekData(start, weekRecords);
  }
}

function buildArchive(records, today) {
  const weeks = fs.readdirSync(OUTPUT_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(entry.name) && fs.existsSync(path.join(OUTPUT_DIR, entry.name, 'index.html')))
    .map((entry) => {
      const start = entry.name;
      const end = addDays(start, 6);
      const dataPath = path.join(OUTPUT_DIR, start, 'feed.jsonl');
      if (!fs.existsSync(dataPath)) throw new Error(`Missing fixed-week search data for ${start}.`);
      const count = fs.readFileSync(dataPath, 'utf8').split('\n').filter(Boolean).length;
      return { start, end, month: start.slice(0, 7), count };
    })
    .filter((week) => week.count > 0)
    .sort((left, right) => right.start.localeCompare(left.start));
  const archiveMonths = [...new Set(weeks.map((week) => week.month))];
  for (const month of archiveMonths) {
    const monthWeeks = weeks.filter((week) => week.month === month).sort((left, right) => left.start.localeCompare(right.start));
    const content = `${monthWeeks.map((week) => JSON.stringify({ start: week.start, end: week.end, count: week.count, file: `../${week.start}/feed.jsonl` })).join('\n')}\n`;
    const filename = path.join(OUTPUT_DIR, 'data', `${month}.jsonl`);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    if (fs.existsSync(filename)) {
      const existing = fs.readFileSync(filename, 'utf8');
      if (existing === content) continue;
      if (isTracked(filename)) {
        if (!existing.endsWith('\n') || !content.startsWith(existing)) {
          throw new Error(`Published archive data for ${month} is not an append-only prefix.`);
        }
        const appended = content.slice(existing.length);
        fs.appendFileSync(filename, appended);
        console.log(`Appended ${Buffer.byteLength(appended)} bytes to ${path.relative(ROOT, filename)}.`);
        continue;
      }
    }
    fs.writeFileSync(filename, content);
    console.log(`Wrote ${path.relative(ROOT, filename)}: ${monthWeeks.length} week entries, ${Buffer.byteLength(content)} bytes.`);
  }
  const currentMonth = today.slice(0, 7);
  const months = [...new Set([currentMonth, ...weeks.map((week) => week.month)])].sort((left, right) => right.localeCompare(left));
  const selectedMonth = currentMonth;
  const monthOptions = months.map((month) => {
    const date = new Date(`${month}-01T00:00:00.000Z`);
    const label = new Intl.DateTimeFormat('en-AU', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(date);
    return `<option value="${month}"${month === selectedMonth ? ' selected' : ''}>${esc(label)}</option>`;
  }).join('');
  const weekLinks = weeks.map((week) => {
    const countLabel = `${week.count} ${week.count === 1 ? 'item' : 'items'}`;
    return `<article class="week" data-month="${week.month}" data-start="${week.start}" data-end="${week.end}"><a href="../${week.start}/">${week.start} to ${week.end}</a><span class="week-count">${countLabel}</span></article>`;
  }).join('');
  const minDate = weeks.length ? weeks.reduce((first, week) => week.start < first ? week.start : first, weeks[0].start) : `${today.slice(0, 7)}-01`;
  const maxDate = weeks.length ? weeks.reduce((last, week) => week.end > last ? week.end : last, weeks[0].end) : today;
  const template = fs.readFileSync(ARCHIVE_TEMPLATE_PATH, 'utf8');
  const html = template
    .replace('__MONTH_OPTIONS__', monthOptions)
    .replace('__MIN_DATE__', minDate)
    .replace('__MAX_DATE__', maxDate)
    .replace('__WEEK_LINKS__', weekLinks || '<p class="empty">No completed weeks are available yet.</p>')
    .replace('__WEEK_DATA__', JSON.stringify(weeks).replace(/</g, '\\u003c'));
  const filename = path.join(OUTPUT_DIR, 'archive', 'index.html');
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  if (fs.existsSync(filename) && fs.readFileSync(filename, 'utf8') === html) {
    console.log(`Preserved feed archive: ${path.relative(ROOT, filename)} is unchanged.`);
    return;
  }
  fs.writeFileSync(filename, html);
  console.log(`Wrote ${path.relative(ROOT, filename)}: ${weeks.length} weeks, ${Buffer.byteLength(html)} bytes.`);
}

buildArchive(records, today);
