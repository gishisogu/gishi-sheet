// JRA 公式サイトのオッズ画面を読む。通信はせず、HTML の文字列を受け取って表にする。
//
// 画面の URL は cname という署名付きトークンで決まる。署名の計算式とページ構造は
// keibascraper (Apache-2.0, https://pypi.org/project/keibascraper/) を参考にした。

import { closest, parseHtml, select, selectAll, textOf } from './html.js';

export const TRACKS = ['札幌', '函館', '福島', '新潟', '東京', '中山', '中京', '京都', '阪神', '小倉'];

// 画面番号 → 券種。単勝と複勝は同じ画面。
export const SCREENS = {
  1: { types: ['win', 'place'], css: 'tanpuku' },
  3: { types: ['bracket'], css: 'waku' },
  4: { types: ['quinella'], css: 'umaren' },
  5: { types: ['wide'], css: 'wide' },
  6: { types: ['exacta'], css: 'umatan' },
  7: { types: ['trio'], css: 'fuku3' },
  8: { types: ['trifecta'], css: 'tan3' },
};
const SORTED = new Set(['bracket', 'quinella', 'wide', 'trio']);

export const MEETINGS_TOKEN = signToken('pw01dli00');

/** トークンの末尾の署名(JRA のリンクに付いている 2 桁の 16 進数)を計算する。 */
export function signToken(body) {
  const s = `${body}/`;
  let total = 0;
  for (let i = 0; i < s.length; i++) total += (i ^ (i >> 4)) * s.charCodeAt(i);
  const code = (((33 * total - 112) % 256) + 256) % 256;
  return s + code.toString(16).toUpperCase().padStart(2, '0');
}

/** 中継してよいトークンか(開催一覧・レース一覧・出馬表・オッズだけ)。 */
export function isAllowedToken(screen, token) {
  const shape = screen === 'O' ? /^pw15[1345678]ou10\d{20}Z(?:99)?\/[0-9A-F]{2}$/
    : screen === 'D' ? /^pw01(?:dli00|drl\d{2}\d{18}|dde\d{2}\d{20})\/[0-9A-F]{2}$/
      : null;
  return Boolean(shape?.test(token)) && signToken(token.slice(0, -3)) === token;
}

const pad = (n, w = 2) => String(n).padStart(w, '0');

/** レースの識別: { date:'20261226', track:6, meeting:5, day:7, number:11 } */
export const raceId = (r) => `${r.date}${pad(r.track)}${pad(r.meeting)}${pad(r.day)}${pad(r.number)}`;
export function parseRaceId(id) {
  const m = /^(\d{8})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(id ?? '');
  if (!m) return null;
  const race = { date: m[1], track: +m[2], meeting: +m[3], day: +m[4], number: +m[5] };
  return race.track >= 1 && race.track <= 10 && race.number >= 1 && race.number <= 12 ? race : null;
}
/** netkeiba などで使われる 12 桁(年+場+回+日+R)。日付が入っていないので開催一覧と突き合わせる。 */
export function parseShortId(id) {
  const m = /^(20\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(id ?? '');
  if (!m) return null;
  const race = { year: m[1], track: +m[2], meeting: +m[3], day: +m[4], number: +m[5] };
  return race.track >= 1 && race.track <= 10 && race.number >= 1 && race.number <= 12 ? race : null;
}
export const raceLabel = (r) => `${TRACKS[r.track - 1]}${r.number}R`;

const raceKey = (r) => `${pad(r.track)}${r.date.slice(0, 4)}${pad(r.meeting)}${pad(r.day)}${pad(r.number)}${r.date}`;
export const oddsToken = (race, screen) => signToken(`pw15${screen}ou10${raceKey(race)}Z${String(screen) === '7' ? '99' : ''}`);
export const cardToken = (race) => signToken(`pw01dde10${raceKey(race)}`);

function openPage(html) {
  const doc = parseHtml(html);
  const title = textOf(select(doc, 'title'));
  if (!title) throw new Error('JRA のページを読めませんでした(タイトルがありません)');
  if (title.includes('エラー')) throw new Error(`JRA がエラー画面を返しました(${title})`);
  return doc;
}

/** 開催選択の画面から、オッズを見られる開催の一覧を取り出す。 */
export function parseMeetings(html) {
  openPage(html);
  const found = new Map();
  for (const m of html.matchAll(/pw01drl\d{2}(\d{2})(\d{4})(\d{2})(\d{2})(\d{8})\/[0-9A-F]{2}/g)) {
    const meeting = { date: m[5], track: +m[1], meeting: +m[3], day: +m[4], token: m[0] };
    if (m[2] === m[5].slice(0, 4) && meeting.track >= 1 && meeting.track <= 10) found.set(m[0], meeting);
  }
  return [...found.values()].sort((a, b) => a.date.localeCompare(b.date) || a.track - b.track);
}

const clock = (s) => {
  const m = /(\d{1,2})時(\d{1,2})分/.exec(s);
  return m ? `${pad(m[1])}:${pad(m[2])}` : null;
};

function readHeader(doc, race) {
  const box = select(doc, '.race_header');
  if (!box) throw new Error('JRA のページにレース情報がありません');
  const when = textOf(select(box, '.date')).replace(/\s+|（[^）]*）|\([^)]*\)/g, '');
  const m = /(\d{4})年(\d{1,2})月(\d{1,2})日(\d+)回(\D+?)(\d+)日/.exec(when);
  const number = parseInt(select(box, '.race_number img')?.attrs.alt ?? textOf(select(box, '.race_number')), 10);
  const same = m && `${m[1]}${pad(m[2])}${pad(m[3])}` === race.date && +m[4] === race.meeting
    && m[5] === TRACKS[race.track - 1] && +m[6] === race.day && number === race.number;
  if (!same) throw new Error(`別のレースのページが返ってきました(${when} ${number}R)`);
  return {
    name: textOf(select(box, '.race_name')) || null,
    grade: select(box, '.grade_icon img')?.attrs.alt ?? null,
    start: clock(textOf(select(box, '.date_line .time'))),
    course: textOf(select(box, '.course')).replace(/^コース：\s*/, '') || null,
  };
}

function readTime(doc) {
  const label = textOf(select(doc, '.refresh_line .time'));
  return {
    label,
    clock: clock(label),
    final: /最終|確定/.test(label) && !label.includes('前日'),
    previousDay: label.includes('前日'),
  };
}

function readNumber(value, range) {
  const s = value.replace(/[,\s]/g, '');
  if (range) {
    const m = /^(\d+(?:\.\d+)?)[-〜～−–](\d+(?:\.\d+)?)$/.exec(s);
    return m && +m[1] <= +m[2] ? [+m[1], +m[2]] : null;
  }
  return /^\d+(?:\.\d+)?$/.test(s) ? +s : null;
}

const NOT_ON_SALE = /発売前|まだ発売していません|発売しておりません|発売はありません|発売対象外/;

/**
 * オッズ 1 画面を読む。
 * 戻り値: { onSale, race, time, horses?, odds: { win: {...}, place: {...} } }
 */
export function parseOddsPage(html, screen, race) {
  const { types, css } = SCREENS[screen];
  const doc = openPage(html);
  const page = { onSale: true, race: readHeader(doc, race), time: readTime(doc), odds: {}, unread: 0 };
  const list = select(doc, '#odds_list');
  const tables = list ? selectAll(list, 'table') : [];
  const mine = tables.filter((t) => (t.attrs.class ?? '').split(/\s+/).includes(css));
  if (!mine.length) {
    // 発売の無い券種(8頭以下の枠連など)を頼むと、単勝・複勝の画面が返ってくる
    const redirected = tables.some((t) => (t.attrs.class ?? '').includes('tanpuku'));
    if (redirected || NOT_ON_SALE.test(textOf(list ?? doc))) return { ...page, onSale: false };
    throw new Error('オッズの表が見つかりません(JRA のページ構造が変わった可能性があります)');
  }
  if (String(screen) === '1') return readWinPlace(mine[0], page);

  const [type] = types;
  const range = type === 'wide';
  const out = {};
  for (const table of mine) {
    const prefix = readPrefix(table, type);
    for (const tr of selectAll(table, 'tbody tr')) {
      const value = textOf(select(tr, 'td'));
      const last = parseInt(textOf(select(tr, 'th')), 10);
      if (!value || !last) continue; // あり得ない組み合わせは空欄
      const nums = [...prefix, last];
      if (SORTED.has(type)) nums.sort((a, b) => a - b);
      const odds = readNumber(value, range);
      if (odds) out[nums.join('-')] = odds;
      else page.unread++;
    }
  }
  page.odds[type] = out;
  return page;
}

function readPrefix(table, type) {
  if (type === 'trifecta') {
    return selectAll(closest(table, 'li') ?? table, '.p_line .num').slice(0, 2).map((n) => parseInt(textOf(n), 10));
  }
  const caption = select(table, 'caption');
  if (type === 'bracket') {
    const alt = select(table, 'caption img')?.attrs.alt ?? textOf(caption);
    return [parseInt(alt.replace(/\D+/g, ''), 10)];
  }
  return textOf(caption).match(/\d+/g).map(Number);
}

function readWinPlace(table, page) {
  const win = {};
  const place = {};
  const horses = [];
  let frame = null;
  for (const tr of selectAll(table, 'tbody tr')) {
    const num = parseInt(textOf(select(tr, 'td.num')), 10);
    if (!num) continue;
    const alt = select(tr, 'td.waku img')?.attrs.alt;
    if (alt) frame = parseInt(alt.replace(/\D+/g, ''), 10);
    const cell = textOf(select(tr, '.odds_tan'));
    const o = readNumber(cell, false);
    const p = readNumber(textOf(select(tr, '.odds_fuku')), true);
    if (o) win[num] = o;
    if (p) place[num] = p;
    horses.push({
      num,
      frame,
      name: textOf(select(tr, 'td.horse a') ?? select(tr, 'td.horse')) || null,
      scratched: /取消|除外/.test(cell) || /取消|除外/.test(textOf(select(tr, '.odds_fuku'))),
    });
  }
  if (!horses.length) throw new Error('単勝・複勝の表に馬番がありません');
  page.horses = horses;
  page.odds.win = win;
  page.odds.place = place;
  if (!Object.keys(win).length) page.onSale = false;
  return page;
}

/**
 * 7 画面をまとめて読み、1 つのオッズ表にする。
 * getPage(screen, token) は HTML 文字列を返す非同期関数。
 * 一部の画面だけ失敗したときは、読めた券種と失敗の理由の両方を返す。
 */
export async function loadOdds(getPage, race, screens = Object.keys(SCREENS)) {
  const results = await Promise.allSettled(screens.map(async (screen) => (
    parseOddsPage(await getPage('O', oddsToken(race, screen)), screen, race))));
  const snapshot = { race, info: null, horses: [], odds: {}, times: {}, offSale: [], failed: {}, unread: 0 };
  results.forEach((r, i) => {
    const { types } = SCREENS[screens[i]];
    if (r.status === 'rejected') {
      for (const t of types) snapshot.failed[t] = r.reason?.message ?? String(r.reason);
      return;
    }
    const page = r.value;
    snapshot.info ??= page.race;
    if (page.horses) snapshot.horses = page.horses;
    snapshot.unread += page.unread;
    for (const t of types) {
      if (page.onSale) {
        snapshot.odds[t] = page.odds[t];
        snapshot.times[t] = page.time;
      } else snapshot.offSale.push(t);
    }
  });
  if (results.every((r) => r.status === 'rejected')) throw results[0].reason;
  return snapshot;
}
