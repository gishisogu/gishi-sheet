// 小さな HTML パーサー。オッズ画面と予想の表を読むのに必要な分だけ。
// ブラウザでもサーバーでも同じコードで動かすため、DOMParser は使わない。

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const RAW = new Set(['script', 'style', 'title', 'textarea']);
const BLOCK = new Set(['address', 'article', 'aside', 'blockquote', 'div', 'dl', 'fieldset', 'figure', 'footer', 'form',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'ul']);

// 終了タグが省略される要素: 開くときに閉じる相手と、それ以上さかのぼらない境界
const CELL = ['td', 'th'];
const ROW = ['tr', ...CELL, 'caption', 'colgroup'];
const SECTION = ['thead', 'tbody', 'tfoot', ...ROW];
const AUTO_CLOSE = {
  li: [['li'], ['ul', 'ol', 'menu']],
  dt: [['dt', 'dd'], ['dl']],
  dd: [['dt', 'dd'], ['dl']],
  td: [CELL, ['tr', 'table']],
  th: [CELL, ['tr', 'table']],
  tr: [ROW, ['thead', 'tbody', 'tfoot', 'table']],
  thead: [SECTION, ['table']],
  tbody: [SECTION, ['table']],
  tfoot: [SECTION, ['table']],
  option: [['option'], ['select', 'datalist']],
};
const SCOPE = new Set(['table', 'td', 'th', 'caption']);

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ',
  hellip: '…', mdash: '—', ndash: '–', minus: '−', times: '×', middot: '·', bull: '•', rarr: '→', larr: '←',
  copy: '©', reg: '®', trade: '™', yen: '¥', laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
};

export function decodeEntities(s) {
  if (!s.includes('&')) return s;
  return s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z][a-z0-9]*));?/gi, (all, hex, dec, name) => {
    if (name) return NAMED[name] ?? NAMED[name.toLowerCase()] ?? all;
    const code = parseInt(hex ?? dec, hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

function parseAttrs(src) {
  const attrs = {};
  const re = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (let m; (m = re.exec(src));) {
    const name = m[1].toLowerCase();
    if (!(name in attrs)) attrs[name] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

/** 文字コードを調べて文字列にする。通信の見出し → ページ内の指定 → fallback の順に見る。 */
export function decodeHtml(bytes, charset, fallback = 'utf-8') {
  const head = new TextDecoder('windows-1252').decode(bytes.slice(0, 2048));
  for (const label of [charset, /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1], fallback]) {
    try {
      if (label) return new TextDecoder(label).decode(bytes);
    } catch { /* 知らない文字コード名は飛ばす */ }
  }
  return new TextDecoder().decode(bytes);
}

/** HTML を { tag, attrs, children, parent } の木にする。文字列の子はテキスト。 */
export function parseHtml(html) {
  const root = { tag: '#root', attrs: {}, children: [], parent: null };
  let cur = root;
  const addText = (s) => { if (s) cur.children.push(decodeEntities(s)); };
  const closeUpTo = (targets, stops) => {
    let found = null;
    for (let node = cur; node !== root && !stops.includes(node.tag); node = node.parent) {
      if (targets.includes(node.tag)) found = node;
    }
    if (found) cur = found.parent;
  };
  const tagRe = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?\]\]>|<[!?][^>]*>|<(\/?)([a-zA-Z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^"'>])*)>/g;
  let pos = 0;
  for (let m; (m = tagRe.exec(html));) {
    addText(html.slice(pos, m.index));
    pos = tagRe.lastIndex;
    if (!m[2]) continue;
    const tag = m[2].toLowerCase();
    if (m[1]) {
      // 閉じタグ: 表のセルの外側までは閉じない
      const inline = !SCOPE.has(tag) && !SECTION.includes(tag);
      for (let node = cur; node !== root; node = node.parent) {
        if (node.tag === tag) { cur = node.parent; break; }
        if (inline && SCOPE.has(node.tag)) break;
        if (tag !== 'table' && node.tag === 'table') break;
      }
      continue;
    }
    if (AUTO_CLOSE[tag]) closeUpTo(...AUTO_CLOSE[tag]);
    if (BLOCK.has(tag)) closeUpTo(['p'], ['div', 'td', 'th', 'li', 'table', 'section', 'article', 'blockquote', 'button']);
    const node = { tag, attrs: parseAttrs(m[3]), children: [], parent: cur };
    cur.children.push(node);
    if (VOID.has(tag)) continue;
    if (RAW.has(tag)) {
      const end = new RegExp(`</${tag}[^>]*>`, 'gi');
      end.lastIndex = pos;
      const close = end.exec(html);
      const body = html.slice(pos, close ? close.index : html.length);
      node.children.push(tag === 'script' || tag === 'style' ? body : decodeEntities(body));
      pos = close ? end.lastIndex : html.length;
      tagRe.lastIndex = pos;
      continue;
    }
    cur = node;
  }
  addText(html.slice(pos));
  return root;
}

/** 要素の中のテキスト。空白は 1 つにまとめる。script と style は含めない。 */
export function textOf(node) {
  if (!node) return '';
  const parts = [];
  const walk = (x) => {
    if (typeof x === 'string') parts.push(x);
    else if (x.tag === 'br') parts.push(' ');
    else if (x.tag !== 'script' && x.tag !== 'style') x.children.forEach(walk);
  };
  walk(node);
  return parts.join('').replace(/[\s ]+/g, ' ').trim();
}

const classList = (node) => (node.attrs.class ?? '').split(/\s+/);

function matcher(simple) {
  const m = /^([a-z][a-z0-9]*)?((?:[.#][\w-]+|\[[\w-]+\])*)$/i.exec(simple);
  if (!m) throw new Error(`未対応のセレクター: ${simple}`);
  const tag = m[1]?.toLowerCase();
  const rest = m[2].match(/[.#][\w-]+|\[[\w-]+\]/g) ?? [];
  return (node) => (!tag || node.tag === tag) && rest.every((r) => (
    r[0] === '.' ? classList(node).includes(r.slice(1))
      : r[0] === '#' ? node.attrs.id === r.slice(1)
        : r.slice(1, -1) in node.attrs));
}

/** 'div.x td.y' のような、タグ・クラス・ID・属性名と子孫だけのセレクター。 */
export function selectAll(root, selector) {
  const steps = selector.trim().split(/\s+/).map(matcher);
  const out = [];
  const walk = (node, step) => {
    for (const child of node.children) {
      if (typeof child === 'string') continue;
      const hit = steps[step](child);
      if (hit && step === steps.length - 1) out.push(child);
      walk(child, hit && step < steps.length - 1 ? step + 1 : step);
    }
  };
  walk(root, 0);
  return out;
}
export const select = (root, selector) => selectAll(root, selector)[0] ?? null;

export function closest(node, tag) {
  for (let x = node?.parent; x; x = x.parent) if (x.tag === tag) return x;
  return null;
}

/** 表を 2 次元の文字列にする。rowspan / colspan は同じ値で埋める。 */
export function tableGrid(table) {
  const grid = [];
  const own = (node) => closest(node, 'table') === table;
  selectAll(table, 'tr').filter(own).forEach((tr, r) => {
    grid[r] ??= [];
    let c = 0;
    for (const cell of tr.children) {
      if (cell.tag !== 'td' && cell.tag !== 'th') continue;
      while (grid[r][c] !== undefined) c++;
      const value = textOf(cell);
      const rows = Math.min(Number(cell.attrs.rowspan) || 1, 40);
      const cols = Math.min(Number(cell.attrs.colspan) || 1, 40);
      for (let y = 0; y < rows; y++) {
        grid[r + y] ??= [];
        for (let x = 0; x < cols; x++) grid[r + y][c + x] = value;
      }
      c += cols;
    }
  });
  return grid.map((row) => Array.from(row ?? [], (v) => v ?? ''));
}
