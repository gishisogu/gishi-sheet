// 予想を読み取る。HTML の表、貼り付けたテキスト(表のコピー・CSV・画像から認識した文字)に対応。
// 1 ページに何レース分の表があっても、見出しの「中山 11R」などを頼りに全部読む。
//
// 使う数字は 勝率・連対率・複勝率 の 3 つ。見出しが無いときは、合計がおよそ
// 100% / 200% / 300% になることを利用してどの列かを判定する。

import { parseHtml, select, selectAll, tableGrid, textOf } from './html.js';
import { TRACKS, parseShortId } from './race.js';

export const FIELDS = {
  win: { label: '勝率', total: 1 },
  top2: { label: '連対率', total: 2 },
  top3: { label: '複勝率', total: 3 },
};

// 上から順に試す。「複勝率」は「勝率」を含むので先に判定する。
const HEADINGS = [
  ['skip', /オッズ|期待値|回収|人気|倍率|順位/],
  ['num', /^(馬番|馬番号|番号|馬no\.?|no\.?|#|番)$/i],
  ['frame', /^枠番?$/],
  ['mark', /^(ai|予想|推奨)?印$/i],
  ['name', /馬名|^出走馬$|^馬$/],
  ['top3', /複勝|[3三]着(以)?内|馬券(内|圏)|トップ3|top\s*3/i],
  ['top2', /連対|連率|[2二]着(以)?内|トップ2|top\s*2/i],
  ['win', /勝馬?率|単勝(率|確率|予測)|[1一]着(率|確率|予測)?$|勝つ確率|勝利確率|win/i],
];
const TRACK_RE = new RegExp(`(${TRACKS.join('|')})\\s*(\\d{1,2})\\s*(?:R|レース)`, 'g');
const NAME_RE = /^[ァ-ヴー・]{2,}$/;
const MARK_RE = /^[◎○〇▲△☆★注消穴✓✔×-]+$/;

const clean = (s) => s.normalize('NFKC').replace(/\s+/g, ' ').trim();
const classify = (heading) => HEADINGS.find(([, re]) => re.test(clean(heading).replace(/\s/g, '')))?.[0] ?? null;

function horseNumber(cell) {
  const m = /^(\d{1,2})(?:番|\s|$|\.|:)/.exec(clean(cell));
  return m && +m[1] >= 1 && +m[1] <= 18 ? +m[1] : null;
}
function numberIn(cell) {
  const m = /-?\d+(?:\.\d+)?/.exec(clean(cell).replace(/,/g, ''));
  return m ? { value: +m[0], percent: clean(cell).includes('%') } : null;
}
const horseName = (cell) => clean(cell).match(/[ァ-ヴー・]{2,}/)?.[0] ?? null;

/** 列の数字を 0〜1 の確率にそろえる。「12.3」が 12.3% か 0.123 かは合計で決める。 */
function toProbabilities(cells, total) {
  const found = cells.map((c) => (c == null ? null : typeof c === 'string' ? numberIn(c) : c));
  const values = found.map((f) => f?.value ?? null);
  const known = values.filter((v) => v != null);
  if (known.length < 3 || known.some((v) => v < 0)) return null;
  const sum = known.reduce((a, b) => a + b, 0);
  const percent = found.some((f) => f?.percent) || Math.max(...known) > 1 || sum > total * 5;
  const scale = percent ? 100 : 1;
  if (known.some((v) => v / scale > 1)) return null;
  return values.map((v) => (v == null ? null : v / scale));
}

/** 見出しが 2 行に分かれている表(1 行目に列名、2 行目に「馬番」だけ、など)は重ねて 1 行にする。 */
function headingAt(grid, r) {
  const next = grid[r + 1] ?? [];
  const filled = next.filter((c) => clean(c));
  if (!filled.length || !filled.every(classify)) return { row: grid[r], from: r + 1 };
  return { row: grid[r].map((c, i) => c || next[i] || ''), from: r + 2 };
}

function readTable(grid) {
  // 見出しの行: 馬番か馬名と、確率の列がそろっている最初の行
  for (let r = 0; r < Math.min(grid.length, 6); r++) {
    const { row: heading, from } = headingAt(grid, r);
    const kinds = heading.map(classify);
    if (!Object.keys(FIELDS).some((f) => kinds.includes(f))) continue;
    if (!kinds.includes('num') && !kinds.includes('name')) continue;
    const at = (kind) => kinds.indexOf(kind);
    const rows = grid.slice(from).map((row) => ({
      num: horseNumber(row[at('num')] ?? '') ?? (at('num') < 0 ? horseNumber(row[at('name')] ?? '') : null),
      name: at('name') >= 0 ? horseName(row[at('name')] ?? '') : null,
      mark: at('mark') >= 0 ? clean(row[at('mark')] ?? '') || null : null,
      row,
    })).filter((x) => x.num);
    if (rows.length < 3 || new Set(rows.map((x) => x.num)).size !== rows.length) continue;
    const columns = {};
    for (const field of Object.keys(FIELDS)) {
      if (at(field) < 0) continue;
      const probs = toProbabilities(rows.map((x) => x.row[at(field)] ?? null), FIELDS[field].total);
      if (probs) columns[field] = { heading: clean(heading[at(field)]), probs };
    }
    if (Object.keys(columns).length) return { rows, columns };
  }
  return null;
}

/** 区切りの分からない文字列。馬番+馬名を目印に 1 頭ずつ切り出す。 */
function readLoose(text) {
  const tokens = clean(text).split(/[\s|,、]+/).filter(Boolean);
  const starts = [];
  for (let i = 0; i < tokens.length; i++) {
    if (!NAME_RE.test(tokens[i])) continue;
    let j = i - 1;
    while (j >= 0 && MARK_RE.test(tokens[j])) j--;
    const num = j >= 0 && /^\d{1,2}番?$/.test(tokens[j]) ? parseInt(tokens[j], 10) : 0;
    if (num >= 1 && num <= 18 && !starts.some((s) => s.num === num)) starts.push({ num, name: tokens[i], from: i + 1, before: j });
  }
  if (starts.length < 3) return null;
  const rows = starts.map((s, x) => ({
    num: s.num,
    name: s.name,
    mark: null,
    cells: tokens.slice(s.from, starts[x + 1]?.before ?? tokens.length).map((t) => (/^[-\d.%]+$/.test(t) ? numberIn(t) : null)).filter(Boolean),
  }));
  // % の付いた数字があればそれだけを確率とみなす(オッズや斤量を拾わないため)
  const percentOnly = rows.filter((r) => r.cells.some((c) => c.percent)).length >= rows.length / 2;
  const cells = rows.map((r) => (percentOnly ? r.cells.filter((c) => c.percent) : r.cells));
  const width = Math.min(...cells.map((c) => c.length));
  // 表の直前にある列名。数字の列と同じ数だけあれば、並び順で対応させる
  const named = tokens.slice(0, starts[0].before).map((t) => ({ field: classify(t), heading: t }))
    .filter((x) => x.field in FIELDS || (x.field === 'skip' && !percentOnly)).slice(-width);
  const columns = {};
  for (let c = 0; c < width; c++) {
    const column = cells.map((r) => r[c]);
    let field = named.length === width ? named[c].field : null;
    if (!field) {
      const sum = column.reduce((a, x) => a + x.value, 0) / (column.some((x) => x.percent) || column.some((x) => x.value > 1) ? 100 : 1);
      field = Object.keys(FIELDS).find((f) => Math.abs(sum / FIELDS[f].total - 1) < 0.2) ?? null;
    }
    if (!(field in FIELDS) || columns[field]) continue;
    const probs = toProbabilities(column, FIELDS[field].total);
    if (probs) columns[field] = { heading: named.length === width ? named[c].heading : `${c + 1}列目(合計から判定)`, probs };
  }
  return Object.keys(columns).length ? { rows, columns } : null;
}

/** 貼り付けた文字列(1 レース分)。タブやカンマ区切りの表としてまず読み、だめなら目印で切り出す。 */
function readText(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const separator = lines.some((l) => l.includes('\t')) ? '\t' : lines.some((l) => l.includes(',')) ? ',' : null;
  if (separator) {
    const grid = lines.map((l) => l.split(separator));
    // 表の前に文章があってもよいように、見出しの行を探してから読む
    const r = grid.findIndex((row) => row.length > 1 && row.map(classify).some((k) => k in FIELDS));
    const result = readTable(grid.slice(Math.max(r, 0)));
    if (result) return result;
  }
  return readLoose(text);
}

const shortIdIn = (url) => parseShortId(/(?:^|\D)(20\d{10})(?:\D|$)/.exec(url)?.[1]);

/** 文字列の最後に出てくる「中山 11R」。 */
function lastRace(text) {
  const m = [...text.normalize('NFKC').matchAll(TRACK_RE)].at(-1);
  return m ? { track: TRACKS.indexOf(m[1]) + 1, number: +m[2] } : null;
}

// 日付の書き方。上から順に試す。「12月26日 中山」のように競馬場と並んだものが開催日で、それ以外は投稿日のことが多い
const DATES = [
  new RegExp(String.raw`(?:(20\d{2})\s*[年/.-]\s*)?(\d{1,2})\s*[月/.-]\s*(\d{1,2})\s*日?\D{0,12}(?:${TRACKS.join('|')})`),
  /(20\d{2})\s*[年/.-]\s*(\d{1,2})\s*[月/.-]\s*(\d{1,2})/,
  /()(\d{1,2})\s*月\s*(\d{1,2})\s*日/,
];

/** 開催日。年が書かれていなければ、URL の 12 桁や題名の年で補う。 */
export function readDate(title, text = '', url = '') {
  const known = shortIdIn(url)?.year ?? /20\d{2}/.exec(title)?.[0] ?? /(20\d{2})\s*年/.exec(text)?.[1];
  for (const source of [title, text].map((s) => s.normalize('NFKC'))) {
    for (const pattern of DATES) {
      const [, year, m, d] = pattern.exec(source) ?? [];
      if ((year || known) && +m >= 1 && +m <= 12 && +d >= 1 && +d <= 31) return `${year || known}${m.padStart(2, '0')}${d.padStart(2, '0')}`;
    }
  }
  return null;
}

/** 予想サイトのトップページから、「12月26日 中山 … 予想」という題名の記事を新しい順に集める。 */
export function findPosts(html, base) {
  const posts = new Map();
  for (const a of selectAll(parseHtml(html), 'a')) {
    const title = textOf(a).replace(/\s+/g, ' ').trim();
    const track = TRACKS.findIndex((t) => title.includes(t)) + 1;
    if (!track || !title.includes('予想') || !a.attrs.href) continue;
    const url = new URL(a.attrs.href, base).href;
    const date = readDate(title, '', url);
    if (date && !posts.has(url)) posts.set(url, { url, title, date, track });
  }
  return [...posts.values()].sort((a, b) => b.date.localeCompare(a.date));
}

/** HTML を上から順にたどり、予想の表と、その直前に書かれていたレースを集める。 */
function readDocument(doc) {
  const found = [];
  const seen = { heading: null, text: null };
  const walk = (node, inHeading) => {
    for (const child of node.children) {
      if (typeof child === 'string') {
        const race = lastRace(child);
        if (race) seen[inHeading ? 'heading' : 'text'] = race;
      } else if (child.tag === 'table') {
        const result = readTable(tableGrid(child));
        if (result) found.push({ ...result, race: seen.heading ?? seen.text });
        else walk(child, false); // 段組みのための表
      } else if (/^h[1-6]$/.test(child.tag)) {
        const race = lastRace(textOf(child)); // 見出しの中で文字が分かれていることがある
        if (race) seen.heading = race;
      } else if (!['script', 'style', 'title', 'head'].includes(child.tag)) walk(child, inHeading);
    }
  };
  walk(doc, false);
  return found;
}

/** 文字列を「中山 11R」の所で区切り、レースごとに読む。 */
function readSections(text) {
  const plain = text.normalize('NFKC');
  const marks = [...plain.matchAll(TRACK_RE)].map((m) => m.index);
  const cuts = [0, ...marks, plain.length];
  return cuts.slice(0, -1).map((start, i) => {
    const section = plain.slice(start, cuts[i + 1]);
    const result = readText(section);
    return result && { ...result, race: lastRace(section) };
  }).filter(Boolean);
}

/**
 * 予想を読む。input は HTML かテキスト。
 * 戻り値: { title, races: [{ race: { date, track, number }, horses: [{ num, name, mark, win, top2, top3 }], columns, warnings }] }
 * race の各項目は、分からなければ null。
 */
export function readPrediction(input, { url = '' } = {}) {
  const isHtml = /<(?:table|html|body|div|p|td)\b/i.test(input);
  const doc = isHtml ? parseHtml(input) : null;
  const plain = isHtml ? textOf(doc) : input;
  const pageTitle = isHtml ? textOf(select(doc, 'title')) : '';
  let found = isHtml ? readDocument(doc) : [];
  if (!found.length) found = readSections(plain);

  const date = readDate(pageTitle, plain.slice(0, 6000), url);
  const inTitle = lastRace(pageTitle);
  const inUrl = shortIdIn(url);

  // 勝率の表と複勝率の表が分かれているページもあるので、同じレースの表は馬番で合わせる
  const races = new Map();
  for (const { rows, columns, race: near } of found) {
    const place = near ?? inTitle ?? { track: inUrl?.track ?? null, number: inUrl?.number ?? null };
    const key = `${place.track}-${place.number}`;
    const entry = races.get(key) ?? { race: { date, track: place.track, number: place.number }, byNumber: new Map(), columns: {} };
    races.set(key, entry);
    for (const [field, column] of Object.entries(columns)) {
      if (entry.columns[field]) continue;
      entry.columns[field] = column.heading;
      rows.forEach((r, i) => {
        const h = entry.byNumber.get(r.num) ?? { num: r.num, name: null, mark: null, win: null, top2: null, top3: null };
        h.name ??= r.name;
        h.mark ??= r.mark;
        h[field] = column.probs[i];
        entry.byNumber.set(r.num, h);
      });
    }
  }
  return {
    title: pageTitle.split(/\s[|｜–-]\s/)[0].trim() || null,
    races: [...races.values()].map(({ race, byNumber, columns }) => {
      const horses = [...byNumber.values()].sort((a, b) => a.num - b.num);
      return { race, horses, columns, warnings: check(horses, columns) };
    }),
  };
}

/** 読み取り結果のおかしな点を、人が確認できる言葉で返す。 */
export function check(horses, columns) {
  const warnings = [];
  for (const field of Object.keys(columns)) {
    const { label, total } = FIELDS[field];
    const values = horses.map((h) => h[field]);
    const missing = horses.filter((h) => h[field] == null).map((h) => h.num);
    if (missing.length) warnings.push(`${label}が読めなかった馬: ${missing.join('・')}番`);
    const sum = values.reduce((a, v) => a + (v ?? 0), 0);
    if (Math.abs(sum / total - 1) > 0.15) {
      warnings.push(`${label}の合計が ${(sum * 100).toFixed(0)}% です(本来は約 ${total * 100}%)。計算では比率を保って直します`);
    }
  }
  return warnings;
}
