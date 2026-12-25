// 予想を読み取る。HTML の表、貼り付けたテキスト(表のコピー・CSV・画像から認識した文字)に対応。
//
// 使う数字は 勝率・連対率・複勝率 の 3 つ。見出しが無いときは、合計がおよそ
// 100% / 200% / 300% になることを利用してどの列かを判定する。

import { parseHtml, select, selectAll, tableGrid, textOf } from './html.js';
import { TRACKS, parseShortId } from './jra.js';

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
  ['win', /勝率|単勝(率|確率|予測)|[1一]着(率|確率|予測)?$|勝つ確率|勝利確率|win/i],
];
const TRACK_RE = new RegExp(`(${TRACKS.join('|')})\\s*(\\d{1,2})\\s*(?:R|レース)`);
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

function readTable(grid) {
  // 見出しの行: 馬番か馬名と、確率の列がそろっている最初の行
  for (let r = 0; r < Math.min(grid.length, 6); r++) {
    const kinds = grid[r].map(classify);
    if (!Object.keys(FIELDS).some((f) => kinds.includes(f))) continue;
    if (!kinds.includes('num') && !kinds.includes('name')) continue;
    const at = (kind) => kinds.indexOf(kind);
    const rows = grid.slice(r + 1).map((row) => ({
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
      if (probs) columns[field] = { heading: clean(grid[r][at(field)]), probs };
    }
    if (Object.keys(columns).length) return { rows, columns };
  }
  return null;
}

/** 貼り付けた文字列。改行・タブ・空白のどれで区切られていても、馬番+馬名を目印に 1 頭ずつ切り出す。 */
function readText(text) {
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
    cells: tokens.slice(s.from, starts[x + 1]?.before ?? tokens.length).map(numberIn).filter(Boolean),
  }));
  // % の付いた数字があればそれだけを確率とみなす(オッズや斤量を拾わないため)
  const percentOnly = rows.filter((r) => r.cells.some((c) => c.percent)).length >= rows.length / 2;
  const cells = rows.map((r) => (percentOnly ? r.cells.filter((c) => c.percent) : r.cells));
  const width = Math.min(...cells.map((c) => c.length));
  const heading = clean(tokens.slice(0, starts[0].before).join(' '));
  const named = [...heading.matchAll(/複勝圏?内?率?|連対率?|[123]着(?:以)?内率?|(?:AI|推定|予測|単勝)*勝率/gi)]
    .map((m) => ({ field: classify(m[0]), heading: m[0] })).filter((x) => FIELDS[x.field]);
  const columns = {};
  for (let c = 0; c < width; c++) {
    const column = cells.map((r) => r[c]);
    let field = named.length === width ? named[c].field : null;
    if (!field) {
      const sum = column.reduce((a, x) => a + x.value, 0) / (column.some((x) => x.percent) || column.some((x) => x.value > 1) ? 100 : 1);
      field = Object.keys(FIELDS).find((f) => Math.abs(sum / FIELDS[f].total - 1) < 0.2) ?? null;
    }
    if (!field || columns[field]) continue;
    const probs = toProbabilities(column, FIELDS[field].total);
    if (probs) columns[field] = { heading: named.length === width ? named[c].heading : `${c + 1}列目(合計から判定)`, probs };
  }
  return Object.keys(columns).length ? { rows, columns } : null;
}

/** ページの文章や URL から、どのレースの予想かを読む。 */
export function readRace(text, url = '') {
  const t = text.normalize('NFKC');
  const place = TRACK_RE.exec(t);
  const date = /(20\d{2})[年/.-]\s*(\d{1,2})[月/.-]\s*(\d{1,2})/.exec(t);
  const id = /(?:^|\D)(20\d{10})(?:\D|$)/.exec(url)?.[1];
  return {
    shortId: parseShortId(id) ? id : null,
    track: place ? TRACKS.indexOf(place[1]) + 1 : null,
    number: place ? +place[2] : null,
    date: date ? `${date[1]}${date[2].padStart(2, '0')}${date[3].padStart(2, '0')}` : null,
  };
}

/**
 * 予想を読む。input は HTML かテキスト。
 * 戻り値: { title, race, horses: [{ num, name, mark, win, top2, top3 }], columns, warnings }
 */
export function readPrediction(input, { url = '' } = {}) {
  const isHtml = /<(?:table|html|body|div|p|td)\b/i.test(input);
  let title = null;
  let plain = input;
  const found = [];
  if (isHtml) {
    const doc = parseHtml(input);
    title = textOf(select(doc, 'h1')) || textOf(select(doc, 'title')) || null;
    for (const table of selectAll(doc, 'table')) {
      const result = readTable(tableGrid(table));
      if (result) found.push(result);
    }
    const body = select(doc, 'article') ?? select(doc, 'main') ?? select(doc, 'body') ?? doc;
    plain = textOf(body);
  } else {
    const lines = input.split(/\r?\n/).filter((l) => l.trim());
    const separator = lines.some((l) => l.includes('\t')) ? '\t' : lines.some((l) => l.includes(',')) ? ',' : null;
    const result = separator && readTable(lines.map((l) => l.split(separator)));
    if (result) found.push(result);
  }
  if (!found.length) {
    const result = readText(plain);
    if (result) found.push(result);
  }

  // 勝率の表と複勝率の表が分かれているページもあるので、馬番で合わせる
  const horses = new Map();
  const columns = {};
  for (const { rows, columns: cols } of found) {
    for (const [field, col] of Object.entries(cols)) {
      if (columns[field]) continue;
      columns[field] = col.heading;
      rows.forEach((r, i) => {
        const h = horses.get(r.num) ?? { num: r.num, name: null, mark: null, win: null, top2: null, top3: null };
        h.name ??= r.name;
        h.mark ??= r.mark;
        h[field] = col.probs[i];
        horses.set(r.num, h);
      });
    }
  }
  const list = [...horses.values()].sort((a, b) => a.num - b.num);
  return {
    title,
    race: readRace(`${title ?? ''} ${plain.slice(0, 4000)}`, url),
    horses: list,
    columns,
    warnings: check(list, columns),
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
