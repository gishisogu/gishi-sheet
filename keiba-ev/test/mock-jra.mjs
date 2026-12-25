// 本物の JRA の代わりにテストで使う模擬サイト。
// ページの骨組みは keibascraper のテスト用 HTML と同じクラス名・入れ子にしてある。
import { createServer } from 'node:http';
import { TRACKS, isAllowedToken, signToken } from '../public/lib/jra.js';
import { frameOf } from '../public/lib/engine.js';

const COLORS = ['白', '黒', '赤', '青', '黄', '緑', '橙', '桃'];
const pad = (n) => String(n).padStart(2, '0');
const money = (x) => x.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const range = ([a, b]) => `<span class="min">${money(a)}</span><span>-</span><span class="max">${money(b)}</span>`;

// Shift_JIS の符号化表を、復号器を逆引きして作る(本物と同じ文字コードで返すため)
const encodeTable = new Map();
{
  const dec = new TextDecoder('shift_jis');
  for (let hi = 0x81; hi <= 0xfc; hi++) {
    if (hi >= 0xa0 && hi <= 0xdf) continue;
    for (let lo = 0x40; lo <= 0xfc; lo++) {
      const ch = dec.decode(new Uint8Array([hi, lo]));
      if (ch.length === 1 && ch !== '\ufffd' && !encodeTable.has(ch)) encodeTable.set(ch, [hi, lo]);
    }
  }
}
export const toSjis = (s) => Buffer.from([...s].flatMap((ch) => (ch.charCodeAt(0) < 0x80 ? [ch.charCodeAt(0)] : encodeTable.get(ch) ?? [0x3f])));

export function header(race, { name = 'テスト記念', start = '15時45分', time = '3時18分現在オッズ', title = 'オッズ' } = {}) {
  const d = race.date;
  return `<!DOCTYPE html><html><head><title>${title}　JRA</title></head><body>
<div class="race_header"><div class="left"><div class="date_line"><div class="inner">
<div class="cell date">${+d.slice(0, 4)}年${+d.slice(4, 6)}月${+d.slice(6)}日（土曜） ${race.meeting}回${TRACKS[race.track - 1]}${race.day}日</div>
<div class="cell time">発走時刻：<strong>${start}</strong></div></div></div>
<div class="race_title"><div class="num"><div class="race_number"><img alt="${race.number}レース"></div></div>
<h2><span class="main"><span class="grade_icon lg"><img alt="GⅠ"></span><span class="race_name">${name}</span></span></h2>
<div class="type"><div class="cell course"><span class="cap">コース：</span>2,000<span class="unit">メートル</span><span class="detail">（芝・右）</span></div></div>
</div></div></div>
<div class="refresh_line"><div class="time">${time}</div></div><div id="odds_list">`;
}
const FOOTER = '</div></body></html>';

/** 画面番号ごとのオッズ画面を作る。scratched は取消馬の馬番。 */
export function oddsPage(screen, race, market, { names = [], scratched = [], ...options } = {}) {
  const { odds } = market;
  const n = Object.keys(odds.win).length;
  const nums = Array.from({ length: n }, (_, i) => i + 1);
  const gone = (...xs) => xs.some((x) => scratched.includes(x));
  const cell = (value, ...xs) => (gone(...xs) ? '取消' : Array.isArray(value) ? range(value) : money(value));
  let body = '';
  const table = (css, caption, rows) => `<table class="basic narrow-xy ${css}"><caption>${caption}</caption>
<tbody>${rows.map(([k, v]) => `<tr><th scope="row">${k}</th><td>${v}</td></tr>`).join('')}</tbody></table>`;
  if (screen === '1') {
    const rows = nums.map((i) => {
      const f = frameOf(i, n);
      const mates = nums.filter((x) => frameOf(x, n) === f);
      const waku = mates[0] === i ? `<td class="waku" rowspan="${mates.length}"><img alt="枠${f}${COLORS[f - 1]}"></td>` : '';
      return `<tr>${waku}<td class="num">${i}</td><td class="horse"><a href="#">${names[i - 1] ?? `ウマ${i}`}</a></td>
<td class="odds_tan">${cell(odds.win[i], i)}</td><td class="odds_fuku">${gone(i) ? '' : range(odds.place[i])}</td></tr>`;
    });
    body = `<table class="basic narrow-xy tanpuku"><thead><tr><th>枠</th><th>馬番</th><th>馬名</th><th>単勝</th><th>複勝</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
  } else if (screen === '3') {
    for (let a = 1; a <= 8; a++) {
      const rows = [];
      for (let b = a; b <= 8; b++) if (odds.bracket[`${a}-${b}`]) rows.push([b, money(odds.bracket[`${a}-${b}`])]);
      if (rows.length) body += `<li>${table('waku', `<img alt="枠${a}${COLORS[a - 1]}">`, rows)}</li>`;
    }
  } else if (screen === '4' || screen === '5') {
    const type = screen === '4' ? 'quinella' : 'wide';
    for (const a of nums.slice(0, -1)) {
      body += `<li>${table(screen === '4' ? 'umaren' : 'wide', a, nums.filter((b) => b > a).map((b) => [b, cell(odds[type][`${a}-${b}`], a, b)]))}</li>`;
    }
  } else if (screen === '6') {
    for (const a of nums) body += `<li>${table('umatan', a, nums.map((b) => [b, a === b ? '' : cell(odds.exacta[`${a}-${b}`], a, b)]))}</li>`;
  } else if (screen === '7') {
    for (const a of nums) for (const b of nums) {
      if (b <= a || b === n) continue;
      body += `<li>${table('fuku3', `${a}-${b}`, nums.filter((c) => c > b).map((c) => [c, cell(odds.trio[`${a}-${b}-${c}`], a, b, c)]))}</li>`;
    }
  } else {
    for (const a of nums) for (const b of nums) {
      if (a === b) continue;
      body += `<li><div class="p_line"><span class="cap">1着</span><span class="num">${a}</span></div><div class="p_line"><span class="cap">2着</span><span class="num">${b}</span></div>
${table('tan3', '3着', nums.map((c) => [c, c === a || c === b ? '' : cell(odds.trifecta[`${a}-${b}-${c}`], a, b, c)]))}</li>`;
    }
  }
  return header(race, options) + body + FOOTER;
}

export function meetingsPage(meetings) {
  return `<html><head><title>出馬表 開催選択　JRA</title></head><body><div id="contentsBody">${meetings.map((m) => {
    const token = signToken(`pw01drl00${pad(m.track)}${m.date.slice(0, 4)}${pad(m.meeting)}${pad(m.day)}${m.date}`);
    return `<a href="#" onclick="return doAction('/JRADB/accessD.html', '${token}');">${m.meeting}回${TRACKS[m.track - 1]}${m.day}日</a>`;
  }).join('')}</div></body></html>`;
}

/**
 * 模擬 JRA サーバー。state.pages(screen, race) が HTML を返す。state.fail に画面番号を入れると 503 を返す。
 */
export async function startMockJra(state) {
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const token = new URLSearchParams(body).get('cname') ?? '';
    const screen = /access([A-Z])\.html/.exec(req.url)?.[1];
    state.requests.push({ method: req.method, screen, token });
    const send = (status, html) => {
      res.writeHead(status, { 'content-type': 'text/html; charset=Shift_JIS' });
      res.end(toSjis(html));
    };
    if (req.method !== 'POST' || !isAllowedToken(screen, token)) return send(200, '<title>パラメータエラー　JRA</title>');
    if (screen === 'D') return send(200, meetingsPage(state.meetings));
    const m = /^pw15(\d)ou10(\d{2})(\d{4})(\d{2})(\d{2})(\d{2})(\d{8})Z/.exec(token);
    if (state.fail?.has(m[1])) return send(503, '<title>混雑</title>');
    return send(200, state.pages(m[1], { date: m[7], track: +m[2], meeting: +m[4], day: +m[5], number: +m[6] }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}
