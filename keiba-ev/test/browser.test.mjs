// 実際のブラウザで、パソコン側プログラムと予想サイトの代役を相手に通しで確かめる。
// Playwright が入っていない環境では飛ばす(アプリ自体は何も入れずに動く)。
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, before, beforeEach, test } from 'node:test';
import { TYPES, evaluate } from '../public/lib/engine.js';
import { VERSION as FORM, buildForm, readResults } from '../public/lib/form.js';
import { parseDay, parseOdds } from '../public/lib/jv.js';
import { liveModel } from '../public/lib/live.js';
import { planRace } from '../public/lib/plan.js';
import { VERSION, weeksOf } from '../public/lib/past.js';
import { parseRaceId, raceId } from '../public/lib/race.js';
import { SITE, blogPage, topPage } from './blog.mjs';
import { dayRecords, oddsRecords, payoutRecord, settledRecords, trendRecords } from './jvdata.mjs';
import { makeMarket, videoField } from './market.mjs';
import { NOT_YET, problem, startMockPc } from './mock-pc.mjs';
import { weekResults } from './year.mjs';

let engine; // BROWSER=webkit で、iPhone の Safari と同じ種類のブラウザになる
try {
  engine = createRequire(import.meta.url)('playwright')[process.env.BROWSER ?? 'chromium'];
} catch { /* 下で skip する */ }
const options = { skip: engine ? false : 'Playwright がありません', timeout: 40_000 };

const TODAY = '20261226';
const NOW = Date.UTC(2026, 11, 26, 6, 0); // 日本時間 12/26 15:00
const STARTS = { 9: '14:20', 10: '14:55', 11: '15:30', 12: '16:10' };
const TOMORROW = '20261227';
const race = (track, number, date = TODAY) => ({ date, track, number });
const ID = raceId(race(6, 11)); // 主に見るレース: 中山11R(15:45 発走)
const clockOf = ({ track, number }) => (track === 6 && number === 11 ? '15:45' : STARTS[number]);

// レースごとに違う馬・違うオッズにして、取り違えたら必ず食い違うようにする
const field = videoField();
const mix = (values, by) => {
  const x = values.map((p, i) => p * (1 + by(i)));
  const total = x.reduce((a, b) => a + b, 0);
  return x.map((p) => p / total);
};
const LETTERS = 'アイウエオカキクケコサシスセソタチ';
const nameOf = ({ track, number }, i) => `${LETTERS[i]}${LETTERS[number]}${track === 6 ? 'ナカヤマ' : 'ハンシン'}`;
const own = ({ track, number }) => mix(field, (i) => 0.3 * Math.sin(i * number + track));
const GENEROUS = ['1-2', '2-6', '6-7']; // 中山11R だけ、この枠連がほかの券種と比べてずっと高く付いている。設定の高いレースになる
const marketOf = (r, shift = 0) => {
  const market = makeMarket(mix(own(r), (i) => shift * Math.sin(i * 1.7 + 1)));
  if (raceId(r) === ID && !site.plain) for (const key of GENEROUS) market.odds.bracket[key] = Math.round(market.odds.bracket[key] * 22) / 10;
  if (raceId(r) === ID) for (const [num, times] of Object.entries(site.star)) market.odds.place[num] = market.odds.place[num].map((x) => Math.round(x * times * 10) / 10);
  return market;
};
const predicted = (r) => {
  const win = mix(own(r), (i) => 0.4 * Math.sin(i * 2.3 + r.number));
  const top3 = makeMarket(win).prob.top3;
  return win.map((p, i) => ({ num: i + 1, name: nameOf(r, i), win: +p.toFixed(6), top3: +top3[i].toFixed(6) }));
};
const inputs = (r, shift = 0) => [
  predicted(r).map(({ num, win, top3 }) => ({ num, frame: null, win, top2: null, top3 })), parseOdds(oddsRecords(r, marketOf(r, shift).odds), r).odds,
];
const expected = (r, shift) => evaluate(...inputs(r, shift)).bets.filter((b) => b.ev >= 1);
/** 設定判別と買い目。 */
const planned = (r, shift, payout = 3000, kept = null) => {
  const snapshot = parseOdds(oddsRecords(r, marketOf(r, shift).odds), r);
  return planRace(snapshot.horses, snapshot.odds, { payout, kept });
};
const rateText = (rate) => `${Math.floor(rate * 100 + 1e-9)}%`;
const points = (bets) => bets.length.toLocaleString('ja-JP');

const posts = [[9, '阪神', '202609050712'], [6, '中山', '202606050712']].map(([track, name, id]) => ({
  track, name, url: `${SITE}${id}-2/`, title: `【2026 AI予想】12月26日 ${name} 全レース 競馬予想`,
}));
const pages = new Map([[SITE, topPage(posts)], ...posts.map(({ track, name, url }) => [url, blogPage({
  day: '12月26日', track: name, races: Object.keys(STARTS).map((n) => ({ number: +n, horses: predicted(race(track, +n)) })),
})])]);

const site = {
  status: {},
  day: (date) => {
    if (site.fail) return site.fail;
    if (site.full) return [TODAY, TOMORROW].includes(date) ? fullDay(date, site.full) : NOT_YET;
    if (date !== TODAY) return NOT_YET;
    const results = Object.entries(site.results).map(([id, paid]) => payoutRecord(parseRaceId(id), paid));
    return Buffer.concat([...results, ...[6, 9].flatMap((track) => Object.keys(STARTS).map((n) => {
      const r = race(track, +n);
      return dayRecords(r, { name: `テスト${n}Ｒ`, start: clockOf(r).replace(':', ''), track: raceId(r) === site.jump ? 54 : 17, names: LETTERS.split('').map((_, i) => nameOf(r, i)), scratched: raceId(r) === ID ? site.scratched : [] });
    }))]);
  },
  odds: (id) => {
    if (site.fail) return site.fail;
    if (site.broken?.includes(id)) return problem(502, '-411', 'JRA-VAN のサーバーが混み合っています。');
    if (site.closed?.includes(id)) return NOT_YET;
    const mine = id === ID;
    return oddsRecords(parseRaceId(id), marketOf(parseRaceId(id), mine ? site.shift : 0).odds, { time: `1226${site.time}`, ...(mine && { kind: site.kind, scratched: site.scratched, only: site.only }) });
  },
  page: async (url) => (await site.hold, site.down) ?? pages.get(url) ?? problem(502, 'http', 'ページを読めません(HTTP 404)。'),
  past: (from) => (site.year ? weekResults(WEEKS.find((x) => x.from === from).first) : PAST[from] ? settledRecords(PAST[from], { names: LETTERS.split(''), odds: market.odds, paid: { win: { 2: 3.2 }, place: { 2: 1.9 }, exacta: { '2-4': 12 } } }) : NOT_YET),
  trend: (id) => trendRecords(parseRaceId(id), [['1539', market.odds], ['1541', { ...market.odds, place: { ...market.odds.place, 2: market.odds.place[2].map((x) => x * 1.4) } }]]),
};
/** 3 場 12 レースの、本物と同じ大きさの開催日。 */
const minutesOf = (track, number) => 10 * 60 + (number - 1) * 32 + (track - 6) * 5;
const startAt = ({ track, number }) => [minutesOf(track, number) / 60 | 0, minutesOf(track, number) % 60].map((x) => String(x).padStart(2, '0')).join(':');
const fullDay = (date, tracks) => Buffer.concat(tracks.flatMap((track) => Array.from({ length: 12 }, (_, i) => {
  const r = race(track, i + 1, date);
  return dayRecords(r, { name: r.number > 8 ? `テスト${r.number}Ｒ` : '', start: startAt(r).replace(':', ''), names: LETTERS.split('').map((_, n) => nameOf(r, n)) });
})));
/** 過去のデータとして届くレース。10 月の 2 週と、買い方を決めたあとの 1 週。 */
const PAST = Object.fromEntries([['20261005', '20261004'], ['20260928', '20260927'], ['20261221', '20261220']].map(([from, date]) => [from, { ...race(6, 11), date }]));
const market = makeMarket(field);
const WEEKS = weeksOf(TODAY);

let browser;
let pc;
let page;
let errors;
let waiting; // 返事を待っている通信
const text = (selector) => page.locator(selector).first().innerText();
const until = (selector, pattern) => page.waitForFunction(([s, p]) => new RegExp(p).test(document.querySelector(s)?.textContent ?? ''), [selector, pattern]);
const show = (view) => page.click(`#tabs [data-view=${view}]`);
const asked = (id = ID) => site.requests.filter((x) => x.includes(`/api/odds?race=${id}`)).length;
/** 時計を進める。通信の返事は実時間で届くので、そのつど待つ。 */
async function pass(seconds) {
  for (let i = 0; i < seconds; i++) {
    await page.clock.runFor(1000);
    for (let n = 0; waiting.size && n < 500; n++) await new Promise((resolve) => { setTimeout(resolve, 3); });
  }
}
const PC = { width: 1280, height: 640 };
async function open({ viewport = { width: 390, height: 700 }, at = NOW } = {}) {
  await page?.context().close(); // 前のテストの画面が裏で動き続けないように
  errors = [];
  const context = await browser.newContext({ viewport, locale: 'ja-JP', timezoneId: 'America/New_York' }); // 端末の時差に影響されないこと
  page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror', (e) => errors.push(String(e)));
  const mine = new Set();
  waiting = mine;
  page.on('request', (r) => mine.add(r));
  for (const end of ['requestfinished', 'requestfailed']) page.on(end, (r) => mine.delete(r));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of (404|502)/.test(m.text())) errors.push(m.text()); });
  await page.clock.install({ time: at });
  await page.goto(pc.url);
}
/** 上のレース名を押し、出てきた表からレースを選ぶ。 */
async function choose(id) {
  await page.click('#choose');
  await page.click(`#picker [data-race="${id}"]`);
}
/** 開いて、中山11R を選ぶところまで。 */
async function openRace() {
  await open();
  await until('#race', '\\d+R');
  await choose(ID);
  await until('#race', '中山11R');
  await until('#next', '次の更新|自動更新は終了'); // 選んだ直後の取り直しが終わるまで
}

before(async () => {
  if (!engine) return;
  [browser, pc] = await Promise.all([engine.launch(), startMockPc(site)]);
});
beforeEach(() => {
  Object.assign(site.status, { version: '3', local: true, lan: ['http://192.168.1.23:8787'], away: [] });
  Object.assign(site, { shift: 0, time: '1459', kind: '1', scratched: [], only: null, fail: null, closed: null, broken: null, down: null, study: null, form: null, year: false, allow: null, results: {}, plain: false, jump: null, star: {}, full: null, hold: null, requests: [] });
  errors = [];
});
after(async () => {
  await browser?.close();
  pc?.close();
});

test('開くだけで、きょうの全予想を読み、次のレースの買い目を全点から出す', options, async () => {
  await open();
  await until('#bets .summary', '条件に合うのは');
  assert.equal(await text('#race'), '阪神11R', '15:00 に開いたら、次に発走する 15:30 のレース');
  assert.match(await text('#start'), /^15:30発走 あと(30|29)分$/);
  assert.match(await text('#odds-time'), /オッズ\s*14:59\s*時点/);
  const want = expected(race(9, 11));
  assert.equal(await text('#bets .summary'), `全5,374点を計算し、条件に合うのは ${points(want)}点`);
  await page.selectOption('.filters select >> nth=2', 'ev');
  const best = want.sort((a, b) => b.ev - a.ev)[0];
  const row = page.locator('.bet').first();
  assert.equal(await row.locator('button').getAttribute('data-bet'), `${raceId(race(9, 11))}:${best.type}:${best.key}`);
  assert.equal(await row.locator('.ev').innerText(), `${Math.floor(best.ev * 100 + 1e-9).toLocaleString('ja-JP')}%`);
  await row.click();
  assert.match(await text('.detail'), /見送りの目安/);
  assert.equal(await page.locator('.new').count(), 0);
  assert.match(await text('.plan h2'), /^設定1\s*推定回収率 7[5-9]%\s*見送り$/, '枠連がほかの券種と釣り合っているレースは、控除率どおりの設定1');
  assert.match(await text('.plan p'), /^買うのは設定6だけです。下は記録用の買い目で、買いません。$/);
  await page.click('#bets .chips >> text="3連単"');
  assert.equal(await page.locator('.bet').count(), Math.min(100, want.filter((b) => b.type === 'trifecta').length));
  const reads = site.requests.filter((x) => x.includes('/api/page')).length;
  await page.reload();
  await until('#bets .summary', '全5,374点');
  assert.equal(site.requests.filter((x) => x.includes('/api/page')).length, reads, '予想は覚えているので読み直さない');
  assert.deepEqual(errors, []);
});

test('ほかのレースも裏で調べ、全レースの買い目を 1 つの一覧で見せる', options, async () => {
  await open();
  await until('#bets .summary', '条件に合うのは');
  await pass(10);
  const left = [race(9, 11), race(6, 11), race(6, 12), race(9, 12)];
  const wants = left.map((r) => expected(r));
  const total = points(wants.flat());
  const grades = left.map((r) => planned(r).grade);
  assert.ok(grades[1] === 6 && grades.every((g, i) => i === 1 || g === 1), String(grades));
  assert.deepEqual(await page.locator('[aria-label=見る範囲] button').allInnerTexts(), ['阪神11R', '全レース設定6']);
  await page.click('#choose');
  assert.deepEqual(await page.locator('#picker .cell').evaluateAll((cells) => cells.map((x) => x.getAttribute('aria-label'))), [
    '中山9R(14:20発走) テスト9Ｒ 発走済み', '阪神9R(14:20発走) テスト9Ｒ 発走済み', '中山10R(14:55発走) テスト10Ｒ 発走済み', '阪神10R(14:55発走) テスト10Ｒ 発走済み',
    '中山11R(15:45発走) テスト11Ｒ 設定6', '阪神11R(15:30発走) テスト11Ｒ 次に発走', '中山12R(16:10発走) テスト12Ｒ', '阪神12R(16:10発走) テスト12Ｒ',
  ]);
  await page.click('text=閉じる');
  await page.click('text=全レース');
  assert.equal(await text('#bets .summary'), `これから発走する4レースの全21,496点を計算し、条件に合うのは ${total}点(オッズは 14:59 時点)`);
  await page.selectOption('.filters select >> nth=2', 'ev');
  const best = left.flatMap((r, i) => wants[i].map((b) => [r, b])).sort((a, b) => b[1].ev - a[1].ev)[0];
  const row = page.locator('.bet').first();
  assert.equal(await row.locator('button').getAttribute('data-bet'), `${raceId(best[0])}:${best[1].type}:${best[1].key}`);
  await row.click();
  await page.click('.detail button');
  await until('#race', `${best[0].track === 6 ? '中山' : '阪神'}${best[0].number}R`);
  assert.match(await text('#bets .summary'), /^全5,374点/);
  assert.ok(site.requests.every((x) => !x.includes(raceId(race(6, 9)))), '発走済みのレースは調べない');
  assert.deepEqual(errors, []);
});

test('設定判別: 全レースを推定回収率の順に並べ、発走 6 分前に買い目を決め、払戻が出たら成績に付ける', options, async () => {
  const r = race(6, 11);
  const minute = 60_000;
  const wanted = (p) => p.picks.map((b) => [b.key, `${b.stake.toLocaleString('ja-JP')}円`]);
  const shown = () => page.locator('.picks li').evaluateAll((rows) => rows.map((row) => [
    [...row.querySelectorAll('.combo .n')].map((n) => n.textContent).join('-'), row.querySelector('.stake').textContent]));
  const best = planned(r);
  assert.ok(best.grade === 6 && best.picks.length >= 2);
  await open({ at: NOW + 37 * minute });
  await until('.plan h2', `設定${best.grade}`);
  assert.equal(await text('#race'), '中山11R');
  assert.equal((await text('.plan h2')).replace(/\s+/g, ' '), `設定${best.grade} 推定回収率 ${rateText(best.rate)} 仮`);
  assert.match(await text('.plan p'), /^買い目は15:39に決まります。それまではオッズが動くので仮のものです。$/);
  assert.deepEqual(await shown(), wanted(best));
  assert.match(await page.locator('.picks li').first().innerText(), new RegExp(`${best.picks[0].odds.toFixed(1)}倍\\(妥当な値は${best.picks[0].fair.toFixed(1)}倍\\)`));
  await page.selectOption('.plan select', '10000');
  assert.deepEqual(await shown(), wanted(planned(r, 0, 10000)), '払戻の目安を変えると、金額も変わる');

  await pass(80); // 15:38:20 ごろまで
  site.shift = 0.3; // 決まる前に動いたオッズで決める
  await pass(75);
  await until('.plan h2', '買い目確定');
  const fixed = planned(r, 0.3, 10000);
  assert.deepEqual(await shown(), wanted(fixed));
  assert.match(await text('.plan p'), fixed.grade === 6 ? /^買うなら、いまから15:43までです/ : /^買うのは設定6だけです/);
  site.shift = 0; // 決まったあとの動きでは、組も金額も変えない
  await pass(40);
  assert.deepEqual(new Set((await shown()).map(String)), new Set(wanted(fixed).map(String)));
  const now = planned(r, 0, 10000, fixed.picks);
  assert.match(await text('.plan h2'), new RegExp(`^設定${now.grade}\\s*推定回収率 ${rateText(now.rate)}`), '見積もりは、いまのオッズで直す');
  await page.click('text=全レース');
  const order = [r, race(9, 12), race(6, 12)].map((x) => [x, x === r ? now : planned(x)]).sort((a, b) => b[1].rate - a[1].rate);
  assert.deepEqual((await page.locator('.rank').allInnerTexts()).map((t) => t.split(/\s+/).slice(0, 2).join(' ')), order.map(([x, p]) => `設定${p.grade} ${x.track === 6 ? '中山' : '阪神'}${x.number}R${clockOf(x)}`));

  const [won] = fixed.picks;
  site.kind = '4'; // 確定オッズ
  site.results = { [ID]: { bracket: { [won.key]: 12.3 } } };
  await page.clock.fastForward(12 * minute);
  await pass(65);
  await show('record');
  const back = `${(won.stake * 12.3).toLocaleString('ja-JP')}円`;
  await until('#record', `中山11R設定${fixed.grade}${fixed.total.toLocaleString('ja-JP')}円${back}`);
  await page.click('#record summary');
  assert.match(await text('.grades .record tbody tr:last-child'), new RegExp(`^全部\\s+1\\s+100.0%\\s+${rateText((won.stake * 12.3) / fixed.total)}`));
  await page.reload();
  await show('record');
  await until('#record', back);
  await choose(ID);
  await show('bets');
  await until('.plan', `的中しました\\(枠連 ${won.key}\\)。${back}戻りました`);
  assert.equal(await page.locator('.picks li.won').count(), 1);
  assert.deepEqual(new Set((await shown()).map(String)), new Set(wanted(fixed).map(String)), '読み直しても、決めた買い目のまま');
  assert.deepEqual(errors, []);
});

test('直前モデル: 複勝の付きすぎた馬に★を付け、発走 3 分前に決め、払戻で増えた資金から次の金額を出す', options, async () => {
  const r = race(6, 11);
  const minute = 60_000;
  const [a, b, , d] = own(r).map((p, i) => [p, i + 1]).sort((x, y) => y[0] - x[0]).map(([, num]) => num);
  site.star = { [b]: 1.6 };
  const modelNow = () => liveModel(...inputs(r, site.shift));
  const model = modelNow();
  assert.deepEqual(model.rows.filter((x) => x.star).map((x) => x.num), [b], '複勝が高く付いている 2 番人気だけ');
  const rest = model.rows.filter((x) => x.num !== b).map((x) => x.num); // 勝ちそうな順
  const partners = rest.slice(0, 3);
  const shown = () => page.locator('.live .picks li').evaluateAll((rows) => rows.map((row) => [row.querySelector('.type').textContent, [...row.querySelectorAll('.what .n')].map((n) => +n.textContent), row.querySelector('.stake').textContent]));
  const ev = (m) => rateText(m.rows.find((x) => x.num === b).ev);
  const record = () => page.evaluate((id) => JSON.parse(localStorage['keiba-ev-live'] ?? '{}')[id], ID);

  await open({ at: NOW + 20 * minute }); // 15:20。阪神11R(15:30 発走)を見ている
  await until('[aria-label=見る範囲]', '★1');
  assert.equal(await text('#race'), '阪神11R');
  assert.match(await text('.live h2'), /^見送り\s*直前モデル$/);
  await page.click('text=全レース');
  const star = page.locator('.live .rank', { hasText: '★' });
  assert.equal((await star.innerText()).replace(/\s+/g, ' '), `★ 中山11R15:45 複勝 ${b}番 ${ev(model)} 仮`);
  await star.click();
  await until('#race', '中山11R');
  assert.match((await text('.live h2')).replace(/\s+/g, ' '), /^★ 買い 直前モデル 仮$/);
  assert.deepEqual(await shown(), [['複勝', [b], '2,000円'], ['馬単', [b, ...partners], '各100円']]);
  assert.match(await text('.live .picks li'), new RegExp(`期待値 ${ev(model)}`));
  assert.match(await text('.live .field .star'), new RegExp(`^\\S*\\s*${b}\\s`));
  assert.equal(await page.locator('.live .field .star').count(), 1);
  await page.fill('.live .money input', '300,000'); // 資金を書くと、金額が変わる
  await page.keyboard.press('Tab');
  assert.deepEqual((await shown()).map((x) => x[2]), ['6,000円', '各500円']);
  await page.selectOption('.live .money select', 'careful');
  assert.deepEqual(await shown(), [['複勝', [b], '3,000円']], '控えめなら馬単は買わない');
  await page.selectOption('.live .money select', 'triple');
  assert.deepEqual((await shown())[2], ['3連単', [b, ...partners, ...rest.slice(0, 6)], '各100円']);
  assert.match(await text('.live .picks li:nth-child(3)'), /1着\s+\d+\s+2着(\s+\d+){3}\s+3着(\s+\d+){6}\s[^]*15点\(計1,500円\)/);
  assert.match(await text('.live .money p'), /3連単に0\.5%\(1,500円まで\)/);
  await page.selectOption('.live .money select', 'normal');

  await choose(raceId(race(9, 11)));
  await page.clock.fastForward(16 * minute); // 15:36
  await pass(30);
  await until('#alerts .good', '★ 中山11R\\(15:45発走\\)に買い目があります');
  assert.equal(await page.title(), `★中山11R 複勝${b}`);
  await page.click('#alerts >> text=買い目を見る');
  await until('.live .phase', '投票の用意');
  assert.match(await text('.live p'), /15:42に決まったら/);
  assert.equal(await record(), undefined, 'まだ決めない');
  await page.clock.fastForward(5 * minute); // 15:41 すぎ
  site.star = { [b]: 1.5 };
  await pass(75);
  await until('.live .phase', '買い目確定');
  assert.match(await text('.live p'), /15:43までに買ってください/);
  const kept = await record();
  assert.deepEqual(kept.slips.map((x) => [x.type, x.num, x.others, x.stake]), [['place', b, undefined, 6000], ['exacta', b, partners, 500]]);
  const trial = kept.rival.filter((x) => x.type === 'trifecta');
  assert.deepEqual(trial.map((x) => [x.num, x.others, x.thirds.length, x.stake]), [[b, partners, 6, 100]], '3連単は、買わなくても試しに記録する');
  assert.equal(kept.slips[0].ev, +modelNow().rows.find((x) => x.num === b).ev.toFixed(4), '決まる直前のオッズで決める');
  site.star = {}; // 決まったあとに付きすぎが消えても、買い目は変えず、見積もりだけを直す
  await pass(25);
  assert.deepEqual((await shown()).map((x) => x[2]), ['6,000円', '各500円']);
  await until('.live .picks', `期待値 ${ev(modelNow())}`);
  assert.match(await text('.live p'), /期待値が100%を切りました。まだ買っていなければ見送って/);
  await page.selectOption('.live .money select', 'careful'); // 決まったあとで賭け方を変えても、馬は変えずに金額だけを直す
  assert.deepEqual(await shown(), [['複勝', [b], '3,000円']]);
  await page.selectOption('.live .money select', 'triple');
  assert.deepEqual((await record()).slips.map((x) => [x.type, x.num, x.stake]), [['place', b, 6000], ['exacta', b, 500], ['trifecta', b, 100]]);
  await page.selectOption('.live .money select', 'normal');
  assert.deepEqual((await shown()).map((x) => [x[1][0], x[2]]), [[b, '6,000円'], [b, '各500円']]);

  site.kind = '4';
  site.results = { [ID]: { place: { [a]: 1.4, [b]: 2.1, [d]: 2.2 }, exacta: { [`${b}-${partners[0]}`]: 14.2 }, trifecta: { [`${b}-${partners[0]}-${partners[2]}`]: 70.5 }, bracket: { '1-1': 9 } } };
  await page.clock.fastForward(12 * minute);
  await pass(65);
  await show('record');
  const back = 6000 * 2.1 + 500 * 14.2;
  await until('.stars', `中山11R複勝${b}7,500円${back.toLocaleString('ja-JP')}円`);
  assert.match(await text('.stars .record tbody tr:nth-child(3)'), new RegExp(`^★の合計\\s+2\\s+100.0%\\s+${rateText(back / 7500)}\\s+\\+${(back - 7500).toLocaleString('ja-JP')}円$`));
  assert.match(await text('.stars .record tbody tr:nth-child(4)'), /^3連単の試し\s+1\s+100\.0%\s+470%\s+\+5,550円$/, '買っていないので、合計と資金には入れない');
  assert.match(await text('.stars .record tbody tr:nth-child(5)'), /^開発者風の単勝\s/);
  assert.match(await text('.stars'), /開発者の直前予想を再現した勝率×単勝オッズが1\.10以上の馬を、100円ずつ買ったことにした参考です\(過去1年の成績を読み終えてからのレースだけ\)。式は公開された画像からの推定で、公表されたものではありません/);
  assert.match(await text('.stars'), new RegExp(`いまの資金は${(300_000 + back - 7500).toLocaleString('ja-JP')}円です`));
  await until('.stars', `決めたとき平均${rateText(kept.slips[0].ev)}、締め切り後の最終オッズでは平均${ev(modelNow())}`);
  await page.reload();
  await until('#race', '\\d+R');
  await choose(ID);
  await until('.live', `7,500円賭けて、${back.toLocaleString('ja-JP')}円戻りました`);
  assert.equal(await page.locator('.live .picks li.won').count(), 2);
  assert.equal(await page.inputValue('.live .money input'), (300_000 + back - 7500).toLocaleString('ja-JP'), '増えた資金から次の金額を出す');
  assert.match(await text('.live .money p'), new RegExp(`2%\\(${(Math.floor((300_000 + back - 7500) * 0.02 / 100) * 100).toLocaleString('ja-JP')}円\\)`));
  assert.deepEqual(errors, []);
});

test('決めたあとで除外の馬が出たら、間に合ううちは買い目を決め直す。障害レースは対象外', options, async () => {
  const r = race(6, 11);
  Object.assign(site, { plain: true, jump: raceId(race(9, 12)) });
  const record = () => page.evaluate((id) => JSON.parse(localStorage['keiba-ev-records'] ?? '{}')[id], ID);
  await open({ at: NOW + 40 * 60_000 }); // 15:40
  await until('.plan h2', '設定1');
  assert.equal((await record()).out, 0);
  const favorite = own(r).indexOf(Math.max(...own(r))) + 1;
  site.scratched = [favorite];
  await pass(45);
  await until('.plan', `${favorite}番が取消・除外になり、\\d枠に票が残っています`);
  const after = parseOdds(oddsRecords(r, marketOf(r).odds, { scratched: site.scratched }), r);
  const want = planRace(after.horses, after.odds, { payout: 3000 });
  assert.equal(want.grade, 6, '人気馬の枠に残った票のぶん、ほかの枠連の割がよくなる');
  await until('.plan h2', '設定6');
  const kept = await record();
  assert.deepEqual([kept.out, kept.grade, kept.picks.map((x) => x.key)], [1, 6, want.picks.map((x) => x.key)]);
  await page.click('text=全レース');
  assert.match(await text('.plan'), /対象外\(枠連の発売が無い・障害\): 阪神12R$/);
  await choose(raceId(race(9, 12)));
  assert.match(await text('.plan'), /障害レースは、過去の成績が悪かったので判別の対象外/);
  assert.deepEqual(errors, []);
});

test('パソコンでは、ほかの画面を見ている間も全レースの買い目を記録する。iPhone では休む', options, async () => {
  const hide = () => page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); });
  const kept = () => page.evaluate(() => Object.keys(JSON.parse(localStorage['keiba-ev-records'] ?? '{}')).sort());
  await open({ at: NOW + 55 * 60_000 }); // 15:55
  await until('#bets .summary', '条件に合うのは');
  await hide();
  for (let i = 0; i < 14; i++) { // 裏に回ったタブの時計は、1 分に 1 回しか進まない
    await page.clock.fastForward(60_000);
    await pass(1);
  }
  assert.deepEqual(await kept(), [raceId(race(6, 12)), raceId(race(9, 12))]);
  site.status = { ...site.status, local: false };
  await open({ at: NOW + 55 * 60_000 });
  await until('#bets .summary', '条件に合うのは');
  await hide();
  const before = site.requests.length;
  await pass(120);
  assert.ok(site.requests.length - before <= 1);
  site.status = { ...site.status, local: true };
  assert.deepEqual(errors, []);
});

test('裏で調べているレースの更新が失敗し続けたら、古いオッズの買い目は一覧から外す', options, async () => {
  const all = () => page.locator('[aria-label=見る範囲] button').nth(1).innerText();
  await open();
  await until('#bets .summary', '条件に合うのは');
  await pass(10);
  await page.click('text=全レース');
  assert.match(await text('#bets .summary'), /これから発走する4レース/);
  assert.equal(await all(), '全レース設定6');
  site.broken = [ID];
  await pass(300);
  assert.match(await text('#bets .summary'), /これから発走する4レース/, '少しの間は、時刻を添えて残す');
  await pass(350);
  assert.match(await text('#bets .summary'), /これから発走する3レース/);
  assert.equal(await all(), '全レース');
  site.broken = null;
  await pass(90);
  assert.match(await text('#bets .summary'), /これから発走する4レース/);
  assert.deepEqual(errors, []);
});

test('予想サイトを読めないときは、理由を出す', options, async () => {
  site.down = problem(502, 'http', '予想サイトを読めません(HTTP 503)。');
  await open();
  await until('#bets .empty', '阪神11Rの予想がまだありません予想サイトを読めません\\(HTTP 503\\)。予想を読み込むと');
  await until('.plan h2', '設定1'); // 設定判別は、予想が無くてもオッズだけでできる
  site.down = null;
  await page.click('#bets .empty button');
  await page.click('text=新着を調べ直す');
  await until('#prediction', '新着の予想を8レース分、読み直しました');
  await until('#odds-time', '時点');
  assert.equal(await text('#race'), '阪神11R');
  assert.deepEqual(errors, []);
});

test('オッズが動くと自動で計算し直し、上がり下がりと新しい買い目を示す', options, async () => {
  await openRace();
  await until('#bets .summary', '条件に合うのは');
  Object.assign(site, { shift: 0.08, time: '1500' });
  const before = asked();
  await pass(25);
  assert.equal(asked(), before, '30 秒たつまでは取りに行かない');
  await pass(6);
  await until('#odds-time', '15:00');
  const ids = (bets) => new Set(bets.map((b) => `${b.type}:${b.key}`));
  const [old, now] = [ids(expected(race(6, 11))), ids(expected(race(6, 11), 0.08))];
  assert.equal(await text('#bets .summary b'), `${points([...now])}点`);
  while (await page.locator('#bets .more').isVisible()) await page.click('#bets .more');
  assert.equal(await page.locator('.new').count(), [...now].filter((id) => !old.has(id)).length);
  assert.match(await page.locator('#strip').innerText(), /[▲▼]/);
  assert.deepEqual(errors, []);
});

test('更新に失敗したら、古い数字であることを時刻付きで示し、直れば元に戻る', options, async () => {
  await openRace();
  await until('#bets .summary', '全5,374点');
  Object.assign(site, { time: '1500', only: ['O1', 'O2', 'O3', 'O4', 'O5'] });
  await pass(31);
  await until('#alerts', '3連単は更新できず、14:59 時点の数字のまま');
  assert.match(await text('#odds-time'), /15:00/, 'ほかの券種は新しくなる');
  Object.assign(site, { time: '1501', only: null, fail: problem(502, '-411', 'JRA-VAN のサーバーが混み合っています。') });
  await pass(31);
  await until('#alerts', 'オッズを更新できていません。いま出ているのは 15:00 時点の数字です。JRA-VAN のサーバーが混み合っています');
  assert.equal(await page.locator('#lamp').getAttribute('data-state'), 'error');
  assert.match(await text('#bets .summary'), /全5,374点/, '直前の数字は残す');
  site.fail = null;
  await pass(21);
  await until('#odds-time', '15:01');
  assert.equal(await page.locator('#alerts').innerText(), '');
  assert.deepEqual(errors, []);
});

test('パソコン側が新しい版に入れ替わったら、開いたままの画面も読み直す', options, async () => {
  await openRace();
  await show('settings');
  await until('#settings', '版3。');
  await page.evaluate(() => { window.old = true; });
  await pass(61);
  assert.equal(await page.evaluate(() => window.old), true, '版が同じなら読み直さない');
  site.status.version = '4';
  await page.focus('#settings select');
  await pass(61);
  assert.equal(await page.evaluate(() => window.old), true, '操作している間は待つ');
  await page.evaluate(() => document.activeElement.blur());
  await pass(61);
  await until('#race', '中山11R');
  await until('#settings', '版4。');
  assert.equal(await page.evaluate(() => window.old), undefined);
  assert.deepEqual(errors, []);
});

test('利用キーが無いときは、理由と、設定を開くボタンを出す', options, async () => {
  site.fail = problem(502, '-303', '利用キーが設定されていません。', true);
  await open();
  await until('#alerts', '利用キーが設定されていません');
  await page.click('#alerts >> text=JV-Link の設定を開く');
  await until('#alerts button', '設定画面を開きました');
  assert.ok(site.requests.includes('POST /api/setup?'));
  site.fail = null;
  await pass(21);
  await until('#bets .summary', '全5,374点');
  assert.equal(await page.locator('#alerts').innerText(), '');
  assert.deepEqual(errors, []);
});

test('最終オッズになったら自動更新を止め、次のレースへ進める。取消馬がいれば知らせる', options, async () => {
  await openRace();
  await until('#bets .summary', '全5,374点');
  Object.assign(site, { kind: '4', time: '1546', scratched: [4] });
  await page.clock.fastForward(47 * 60_000); // 画面を消していて、15:47 に戻ってきた
  await pass(5);
  assert.match(await text('#odds-time'), /最終オッズ/);
  assert.equal(await text('#next'), '自動更新は終了');
  assert.match(await text('#start'), /発走済み/);
  assert.match(await page.locator('#strip li').nth(3).innerText(), /取消/);
  assert.match(await page.locator('#alerts').innerText(), /取消・除外: 4番/);
  const before = asked();
  await pass(120);
  assert.equal(asked(), before);
  await page.click('#alerts >> text=次の中山12R(16:10発走)を見る');
  await until('#bets .summary', '全5,374点');
  assert.equal(await text('#race'), '中山12R');
  assert.deepEqual(errors, []);
});

test('発売前のレースと、予想の無いレース', options, async () => {
  site.closed = [raceId(race(6, 12))];
  await open();
  await until('#bets .summary', '全5,374点');
  await choose(site.closed[0]);
  await until('#odds-time', '発売前');
  assert.match(await text('#bets .empty'), /まだオッズが出ていません/);
  await show('prediction');
  await page.click('text=この予想を消す');
  site.closed = null;
  await show('bets');
  await pass(31);
  await until('#odds-time', '時点');
  assert.match(await text('#bets .empty'), /中山12Rの予想がまだありません/);
  assert.deepEqual(errors, []);
});

test('別のレースの予想を貼り付けても、馬名が違えば計算しない', options, async () => {
  await openRace();
  await show('prediction');
  await page.fill('textarea', predicted(race(9, 9)).map((x) => `${x.num}\t${x.name}\t${(x.win * 100).toFixed(1)}%`).join('\n'));
  await page.click('text="読み取る"');
  await until('#alerts', '別のレースの予想と判断し、計算を止めました');
  await show('bets');
  assert.match(await text('#bets .empty'), /予想とレースが合っていません/);
  assert.equal(await page.locator('.bet').count(), 0);
  assert.deepEqual(errors, []);
});

test('表の貼り付けと、数字の手直しで計算できる。直した予想は自動で上書きしない', options, async () => {
  await openRace();
  await show('prediction');
  await page.click('text=この予想を消す');
  assert.equal(await page.locator('.input-table input').count(), 17 * 3, '予想が無くても手で入れられる');
  const rows = predicted(race(6, 11));
  await page.evaluate((html) => {
    const data = new DataTransfer();
    data.setData('text/html', html);
    data.setData('text/plain', 'くずれた文字');
    document.querySelector('textarea').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, `<table><tr><th>馬番</th><th>馬名</th><th>勝馬率</th><th>三着内率</th></tr>${rows.map((x) => `<tr><td>${x.num}</td><td>${x.name}</td><td>${x.win}</td><td>${x.top3}</td></tr>`).join('')}</table>`);
  await until('#prediction', '中山11Rの17頭分の予想\\(勝率・複勝率\\)を読み取りました');
  await show('bets');
  assert.equal(await text('#bets .summary b'), `${points(expected(race(6, 11)))}点`);
  await show('prediction');
  const box = page.locator('.input-table input').first();
  await box.fill('60');
  await page.keyboard.press('Tab');
  assert.match(await text('#alerts'), /勝率の合計が \d+% です/);
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), '1番の連対率(%)', '入力欄が作り直されない');
  await box.fill('abc');
  await page.keyboard.press('Tab');
  assert.equal(await box.getAttribute('aria-invalid'), 'true');
  await page.evaluate(() => { const s = JSON.parse(localStorage['keiba-ev']); delete s.predictions['202612260612']; localStorage['keiba-ev'] = JSON.stringify(s); });
  await page.reload();
  await until('#race', '中山11R');
  await page.waitForFunction(() => '202612260612' in JSON.parse(localStorage['keiba-ev']).predictions); // 足りないレースの予想だけ読み足す
  await show('prediction');
  assert.equal(await box.inputValue(), '60');
  assert.deepEqual(errors, []);
});

test('過去のオッズで確かめる: レース中は待ち、閉じても続きから進み、結果は iPhone にも出る', options, async () => {
  const status = '.study > [role=status]';
  const reads = () => site.requests.filter((x) => /past|trend/.test(x)).length;
  site.form = JSON.stringify({ version: FORM, week: WEEKS[0].from, horses: {}, rides: {} }); // 馬ごとの足し引きの分は、もう読んである
  await openRace();
  await show('record');
  assert.match(await text(status), /^はじめは1時間前後かかる見込みです。/);
  await page.click('text=過去のオッズを取って計算する');
  await until(status, '16:15ごろから進めます');
  await pass(20);
  assert.equal(reads(), 0, 'オッズの更新と取り合いにしない');
  await page.click('text=いますぐ進める');
  await pass(16);
  await until(status, '^すべて計算しました。$');
  assert.equal(reads(), 42 + 2);
  const table = (n) => page.locator('#record > div').last().locator('.record').nth(n).innerText();
  assert.match(await table(0), /3分前\s+4.0分前\s+2\s+100.0%\s+190%\s+±0%\s+1分前\s+4.0分前\s+2/);
  assert.match(await table(0), /5分前\s+6.0分前\s+0\s+–\s+–\s+–/);
  assert.match(await table(1), /複勝\s+2\s+100.0%\s+190%.*\s+馬単 3頭へ\s+2\s+100.0%\s+400%/);
  assert.match(await table(1), /馬単 3頭へ[^]*3連単 15点\s+2\s[^]*3連単 10点\s+2\s[^]*3連単 4点\s+2\s[^]*単勝\s+2\s/);
  assert.match(await table(2), /控えめ\s+101,800円\s+101%\s+−0%/);
  assert.match(await text('#record'), /ほかの券種で、100%を超えるものを探す\s+新しい候補は、いまのところありません。/);
  assert.match(await table(3), /単勝\s[^]*複勝\s[^]*枠連\s[^]*馬連\s[^]*ワイド\s[^]*馬単\s[^]*3連複\s/);
  const bold = (n) => page.locator('#record > div').last().locator('.record').nth(n).locator('tbody th').evaluateAll((all) => all.filter((x) => +getComputedStyle(x).fontWeight > 500).map((x) => x.textContent));
  assert.deepEqual([await bold(1), await bold(3), await bold(4)], [['複勝', '馬単 3頭へ'], [], []], '太字は、買い目に出している券種と、候補だけ');

  // 買い方を決めたあとのレースも足す。途中で閉じて、レースが終わってから開くと、続きから進む
  await page.selectOption('.study select', 'きのうまで全部');
  await until(status, 'あと10週分あります');
  const saved = { ...JSON.parse(site.study), on: true };
  assert.deepEqual([saved.version, Object.keys(saved.days)], [VERSION, ['20260927', '20261004']]);
  await page.context().close();
  page = null;
  Object.assign(site, { study: JSON.stringify(saved), requests: [] });
  await open({ at: NOW + 3 * 3600_000 });
  await show('record');
  await until(status, '^すべて計算しました。$');
  assert.equal(reads(), 10 + 1);
  assert.match(await table(1), /複勝\s+3\s/);

  site.status.local = false;
  await open();
  await show('record');
  await until(status, '^パソコンで計算した結果です。$');
  assert.match(await table(1), /複勝\s+3\s/);
  assert.equal(await page.locator('.study button:visible, .study select:visible').count(), 0, '始めるのはパソコンだけ');
  assert.deepEqual(errors, []);
});

test('馬ごとの足し引き: 過去 1 年の成績を読んで★に入れ、開発者風の単勝を、できかたと一緒に見せる。iPhone はできた表を使う', options, async () => {
  const r = race(6, 11);
  const reads = () => site.requests.filter((x) => x.includes('/api/past')).length;
  const tab = (label) => page.click(`[aria-label=馬の一覧] >> text=${label}`);
  const rows = () => page.locator('.live .field li:not(.head)').evaluateAll((all) => all.map((x) => [+x.querySelector('.n').textContent, parseFloat(x.querySelector('small').textContent), x.className === 'star']));
  const round = (p) => +(p * 100).toFixed(p < 0.01 ? 2 : 1);
  site.year = true;
  const form = { ...buildForm(WEEKS.flatMap(({ first }) => readResults(weekResults(first)))), week: WEEKS[0].from };
  const { info, horses } = parseDay(site.day(TODAY)).find((x) => raceId(x.race) === ID);
  const [told, odds] = inputs(r);
  const model = liveModel(horses.map((x, i) => ({ ...x, ...told[i] })), odds, { race: { ...r, ...info }, form });
  const rivals = model.rows.toSorted((x, y) => y.rival.win - x.rival.win);
  const [star, ...others] = rivals.filter((x) => x.rival.star).map((x) => x.num);
  assert.deepEqual([star, others, liveModel(told, odds).formed], [2, [], false]);

  await openRace(); // 15:00。まだレース中なので、読まずに待つ
  await until('.live', '過去1年の成績は、レース中はオッズの更新を優先するので、16:15ごろから読みます');
  await tab('単勝');
  assert.match(await text('.live'), /過去1年の成績がそろうと、ここに出ます。/);
  assert.equal(reads(), 0);
  await page.click('text=いますぐ読む');
  await pass(20);
  await until('.live .field', '前日');
  assert.equal(reads(), WEEKS.length);
  assert.deepEqual(JSON.parse(site.form), JSON.parse(JSON.stringify(form)));
  assert.deepEqual(await rows(), rivals.slice(0, 8).map((x) => [x.num, round(x.rival.win), x.num === star]));
  assert.match(await text('.live .field .star'), /★112%\s+26\.7%\s+前日27\.3%・オッズと混ぜて22\.1%・調整\+21% 騎手\+21 人気−10 着順\+9 時計−1$/);
  assert.doesNotMatch(await text('.live'), /読みます|読んでいます/);
  await tab('複勝');
  assert.deepEqual(await rows(), model.rows.slice(0, 8).map((x) => [x.num, round(x.place), false]));
  assert.match(await text('.live .legend'), /単勝オッズ9割・前日予想1割に、過去1年の成績からの足し引きを加えて計算しています。/);
  await page.click('text=全レース');
  await tab('単勝');
  assert.match(await text('.live h2'), /レース\s*開発者風の単勝$/);
  assert.match(await page.locator('.live .rank', { hasText: '中山11R' }).innerText(), new RegExp(`単勝 ${star}番\\s+112%`));

  await page.clock.fastForward(42 * 60_000); // 15:42。買い目が決まり、払戻が出たら、参考の成績に付く
  await pass(75);
  assert.deepEqual(await page.evaluate((id) => { const { formed, rival } = JSON.parse(localStorage['keiba-ev-live'])[id]; return [formed, rival]; }, ID), [true, [{ type: 'win', num: star, stake: 100 }]]);
  site.kind = '4';
  site.results = { [ID]: { win: { [star]: 4.2 }, place: { [star]: 1.9 }, bracket: { '1-1': 9 } } };
  await page.clock.fastForward(12 * 60_000);
  await pass(65);
  await show('record');
  await until('.stars', '開発者風の単勝1100.0%420%\\+320円');

  Object.assign(site, { requests: [], results: {}, kind: '1' });
  site.status.local = false;
  await open();
  await until('#race', '\\d+R');
  await tab('単勝');
  await until('.live .field', '前日');
  assert.equal(site.requests.filter((x) => /past|POST/.test(x)).length, 0, 'iPhone は読むだけ');
  site.form = null;
  await open();
  await until('.live', '過去1年の成績がまだありません。パソコンの画面が読み終えると、ここにも出ます。');
  assert.deepEqual(errors, []);
});

test('スマホ・小さいスマホ・パソコンの幅で横にはみ出さない', options, async () => {
  await openRace();
  await until('#bets .summary', '全5,374点');
  await pass(10);
  await page.click('text=全レース');
  for (const width of [320, 375, 430, 740, 1000, 1160, 1280, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    const [end, start] = await page.evaluate(() => [document.querySelector('#refresh').getBoundingClientRect().right, document.querySelector('#tabs').getBoundingClientRect()]);
    assert.ok(start.top > 400 || end <= start.left, `${width}px: 上の行がタブと重なる`);
    for (const view of ['bets', 'odds', 'prediction', 'record', 'settings']) {
      const tab = page.locator(`#tabs [data-view=${view}]`);
      if (!await tab.isVisible()) continue;
      await tab.click();
      const [content, screen] = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
      assert.ok(content <= screen, `${width}px の ${view}: ${content}px`);
    }
  }
  assert.deepEqual(errors, []);
});

/** その日の全レースが、スクロールせずに見えているか。 */
const allVisible = (box) => page.locator(box).evaluate((el) => el.scrollHeight <= el.clientHeight && [...el.querySelectorAll('.cell')].every((x) => {
  const { left, right, top, bottom, height } = x.getBoundingClientRect();
  return left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight && height >= 34;
}));

test('iPhone でレースを選ぶ: 1 日分が 1 画面に収まり、1 回で選べる。矢印で前後のレースへ', options, async () => {
  site.full = [6, 7, 9];
  await open({ viewport: { width: 393, height: 660 }, at: NOW - 50 * 60_000 }); // 14:10
  await until('#odds-time', '時点');
  assert.equal(await text('#race'), '中山9R', '次に発走する 14:16 のレース');
  await page.click('#choose');
  assert.equal(await page.locator('#picker .cell').count(), 36);
  assert.ok(await allVisible('#picker'));
  assert.deepEqual(await page.locator('#picker h3').allInnerTexts(), ['中山', '中京', '阪神']);
  assert.equal(await page.locator('#picker .cell[aria-pressed=true]').getAttribute('data-race'), raceId(race(6, 9)));
  assert.match(await page.locator('#picker .cell[aria-pressed=true]').innerText(), /^9R\s*14:16\s*次/);

  await until('#picker .days', 'あす');
  await page.click('#picker >> text=あす');
  assert.ok(await allVisible('#picker'));
  const reads = () => site.requests.filter((x) => x.includes('/api/page')).length;
  const before = reads();
  await page.click(`#picker [data-race="${raceId(race(9, 11, TOMORROW))}"]`);
  assert.equal(await page.locator('#picker').isVisible(), false);
  assert.equal(await text('#race'), '阪神11R');
  assert.equal(await text('#race-name'), '12/27(日) テスト11Ｒ');
  await until('#bets .empty', '阪神11Rの予想がまだありません');
  assert.equal(reads(), before + 1, 'あすの予想を探す');
  assert.equal(await text('#race'), '阪神11R', '予想が見つからなくても、選んだレースのまま');

  // 矢印は発走順。どこへ移るかが書いてある
  assert.deepEqual([await text('#earlier'), await text('#later')], ['中京11R', '中山12R']);
  await page.click('#later');
  assert.equal(await text('#race'), '中山12R');
  await page.click('#earlier');
  await page.click('#earlier');
  assert.equal(await text('#race'), '中京11R');
  await pass(2);
  assert.equal(asked(raceId(race(7, 11, TOMORROW))), 1, '続けて押している間は、最後のレースだけを取りに行く');

  // オッズの出ない画面で選んだら、買い目へ移る
  await show('record');
  await choose(raceId(race(9, 11, TOMORROW)));
  assert.equal(await page.evaluate(() => document.body.dataset.view), 'bets');
  await show('odds');
  await page.click('#later');
  assert.equal(await page.evaluate(() => document.body.dataset.view), 'odds', 'オッズを見比べている間は、そのまま');
  assert.deepEqual(errors, []);
});

test('パソコンでレースを選ぶ: 左の表にいつも出ていて、1 回押すだけ。窓を画面の半分にしても使える', options, async () => {
  site.full = [6, 7, 9];
  let release;
  site.hold = new Promise((resolve) => { release = resolve; });
  const cell = (r) => page.locator(`#rail [data-race="${raceId(r)}"]`);
  await open({ viewport: PC, at: NOW - 50 * 60_000 });
  await until('#odds-time', '時点');
  assert.equal(await text('#race'), '中山9R');
  await cell(race(7, 10)).click(); // 予想を読んでいる間に、予想の無い競馬場のレースを選ぶ
  await until('#bets .empty', '中京10Rの予想を探しています');
  release();
  await until('#bets .empty', '中京10Rの予想がまだありません');
  assert.equal(await text('#race'), '中京10R', '予想を読み終えても、選んだレースのまま');
  await pass(3);
  assert.ok(await allVisible('#rail'));
  assert.equal(await page.locator('#choose').isDisabled(), true);
  await cell(race(9, 12)).evaluate((el) => { el.mine = true; });
  await cell(race(9, 12)).click();
  assert.equal(await text('#race'), '阪神12R');
  assert.deepEqual([await cell(race(9, 12)).getAttribute('aria-pressed'), await cell(race(7, 10)).getAttribute('aria-pressed')], ['true', 'false']);
  await until('#bets .summary', '全5,374点');
  await pass(40);
  assert.equal(await cell(race(9, 12)).evaluate((el) => el.mine), true, 'オッズが届いても、ボタンは作り直さない');
  await page.click('#rail >> text=あす');
  await cell(race(7, 1, TOMORROW)).click();
  assert.equal(await text('#race-name'), '12/27(日) 2歳未勝利');
  for (const viewport of [{ width: 752, height: 700 }, { width: 952, height: 900 }, { width: 1536, height: 730 }]) {
    await page.setViewportSize(viewport);
    assert.ok(await allVisible('#rail'), JSON.stringify(viewport));
  }
  await page.setViewportSize({ width: 700, height: 700 });
  assert.equal(await page.locator('#rail').isVisible(), false);
  await choose(raceId(race(6, 1, TOMORROW)));
  assert.equal(await text('#race'), '中山1R');
  assert.deepEqual(errors, []);
});

test('きょうのレースが終わっていれば、あすのレースから始める', options, async () => {
  site.full = [6, 9];
  await open({ at: NOW + 8.5 * 3600_000 }); // 23:30
  await until('#race', '\\d+R');
  assert.deepEqual([await text('#race'), await text('#race-name')], ['中山1R', '12/27(日) 2歳未勝利']);
  await page.click('#choose');
  assert.equal(await page.locator('#picker .days [aria-pressed=true]').innerText(), 'あす12/27(日)');
  await page.click('#picker >> text=きょう');
  assert.match(await page.locator(`#picker [data-race="${raceId(race(9, 12))}"]`).getAttribute('aria-label'), /発走済み$/);
  await page.click(`#picker [data-race="${raceId(race(9, 12))}"]`);
  await until('#alerts', '阪神12Rは発走しました');
  await page.click('#alerts >> text=次の12/27(日) 中山1R(10:00発走)を見る');
  assert.equal(await text('#race'), '中山1R');
  assert.deepEqual(errors, []);
});

test('あすのレースを見ている間も、きょうの買い目を記録する。日付が変わったら、その日の予想を 1 度だけ探す', options, async () => {
  site.full = [6, 7, 9];
  const kept = () => page.evaluate(() => Object.keys(JSON.parse(localStorage['keiba-ev-records'] ?? '{}')).sort());
  const reads = () => site.requests.filter((x) => x.includes('/api/page')).length;
  await open({ at: NOW + 50 * 60_000 }); // 15:50。きょうの残りは 15:52・15:57・16:07 の 3 レース
  await until('#bets .summary', '条件に合うのは');
  await pass(3);
  await page.click('#choose');
  await page.click('#picker >> text=あす');
  await page.click(`#picker [data-race="${raceId(race(6, 1, TOMORROW))}"]`);
  await pass(12 * 60);
  assert.deepEqual(await kept(), [race(6, 12), race(7, 12), race(9, 12)].map(raceId));
  assert.equal(await text('#race'), '中山1R');
  const before = reads();
  const overnight = async () => { // 0 時を過ぎてから 40 分ほど
    await page.clock.fastForward(8.2 * 3600_000);
    for (let i = 0; i < 3; i++) {
      await pass(5);
      await page.clock.fastForward(16 * 60_000);
    }
    return reads();
  };
  assert.equal(await overnight(), before, '前の日のうちに探してあれば、また探しには行かない');

  await open({ at: NOW + 50 * 60_000 }); // きょうのレースを開いたまま、日付が変わる
  await until('#bets .summary', '条件に合うのは');
  await pass(3);
  const first = reads();
  assert.equal(await overnight(), first + 1);
  assert.deepEqual(errors, []);
});

test('押している間にオッズが届いても、押したことになる', options, async () => {
  await open();
  await until('#bets .summary', '条件に合うのは');
  await pass(10);
  await page.click('text=全レース');
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route('**/api/odds*', async (route) => { await held; await route.continue(); });
  const arrived = page.waitForResponse((r) => r.url().includes('/api/odds'));
  await page.click('#refresh');
  const target = page.locator('.plan .rank', { hasText: '中山11R' });
  await target.scrollIntoViewIfNeeded();
  const { x, y, width, height } = await target.boundingBox();
  await page.mouse.move(x + width / 2, y + height / 2);
  await target.evaluate((el) => { el.mine = true; });
  await page.mouse.down();
  release();
  await (await arrived).finished();
  await page.waitForTimeout(100);
  assert.equal(await target.evaluate((el) => el.mine), true, '離すまで、ボタンは作り直さない');
  await page.mouse.up();
  await until('#race', '中山11R');
  assert.deepEqual(errors, []);
});

test('外でも見る: パソコンにも iPhone にも、いま要る案内だけを出す', options, async () => {
  const help = '#settings .setting';
  const AWAY = 'http://100.101.102.103:8787';
  const here = pc.url.replace(/\/$/, '');
  const look = async (status) => {
    Object.assign(site.status, status);
    await open();
    await show('settings');
    await until(help, '見る');
    return text(help);
  };
  assert.match(await look({ away: [] }), /^iPhone でも見る\s+http:\/\/192\.168\.1\.23:8787[\s\S]*外でも見るには、Tailscale/);
  assert.match(await look({ away: [AWAY] }), /^iPhone でも見る\s+http:\/\/100\.101\.102\.103:8787[\s\S]*http:\/\/192\.168\.1\.23:8787/);
  site.allow = problem(409, 'declined', '何も変えていません。');
  await page.click('text=Windows の許可を付ける');
  await until(`${help} [role=status]`, '^何も変えていません。$');
  site.allow = null;
  await page.click('text=Windows の許可を付ける');
  await until(`${help} [role=status]`, '^許可しました。');

  // iPhone: 家の Wi-Fi のアドレスで開いているときは、外でも使えるほうへ案内する
  assert.match(await look({ local: false, lan: [here], away: [] }), /^外でも見る\s+いまのアドレスは、パソコンと同じ Wi-Fi のときだけ開けます。外でも見るには、Tailscale/);
  await look({ away: [AWAY] });
  assert.equal(await page.locator(`${help} a`).getAttribute('href'), AWAY);
  assert.match(await look({ lan: [], away: [here] }), /^外でも見る\s+いまのアドレスは、iPhone の Tailscale がオンなら、家でも外でも開けます。/);
  assert.equal(await page.locator('text=Windows の許可を付ける').count(), 0, '許可を付けるのはパソコンだけ');
  assert.deepEqual(errors, []);

  // つながらなくなったときに見るところも、開き方で違う
  for (const [status, where] of [
    [{ local: true }, 'つながりません。パソコンで黒いウィンドウが開いたままか'], [{ local: false }, 'つながりません。iPhone の Tailscale がオンか、パソコンで'],
    [{ lan: [here] }, 'つながりません。いまのアドレスは、パソコンと同じ Wi-Fi のときだけ使えます。外では「そのほか」'],
  ]) {
    Object.assign(site.status, status);
    await openRace();
    await page.route('**/api/odds*', (route) => route.abort());
    await pass(31);
    await until('#alerts', where);
  }
});
