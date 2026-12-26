import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TYPES, evaluate, frameOf } from '../public/lib/engine.js';
import { DECIDE, LAST, RULES, needOf, phaseOf, planRace, stakeFor } from '../public/lib/plan.js';
import { makeMarket, videoField } from './market.mjs';

const normal = (xs) => { const t = xs.reduce((a, b) => a + b, 0); return xs.map((x) => x / t); };
const market = videoField();
const { odds } = makeMarket(market);
/** 市場より高く買っている馬を { 馬番: 倍率 } で渡す。 */
const horses = (boost = {}, base = market) => normal(base.map((p, i) => p * (boost[i + 1] ?? 1)))
  .map((win, i) => ({ num: i + 1, frame: frameOf(i + 1, base.length), win, top2: null, top3: null }));
const discount = { lambda: 0.8, tau: 0.7 };
const plan = (list, options = {}, prices = odds) => planRace(list, prices, { discount, payout: 3000, ...options });
const id = (b) => `${b.type}:${b.key}`;
const liked = horses({ 11: 4, 14: 3 }); // 市場では 4〜5 番手より下の 2 頭を、予想が高く買っている

test('予想がオッズと同じ見立てなら、買うものは無い', () => {
  const p = plan(horses());
  assert.deepEqual([p.picks, p.total, p.close], [[], 0, false]);
  assert.ok(p.near.ev < needOf(p.near.type).enter, 'いちばん近い馬券と、足りない期待値を教える');
});

test('予想がオッズより高く買っている馬を絡めて、条件を満たす馬券だけを買う', () => {
  const p = plan(liked);
  assert.ok(p.picks.length >= 3);
  assert.ok(p.picks.every((b) => b.nums.includes(11) || b.nums.includes(14) || b.type === 'bracket'));
  for (const b of p.picks) {
    assert.ok(RULES.types.includes(b.type), '馬単と3連単は買わない');
    assert.ok(b.prob >= RULES.minProb, `${id(b)} 当たりにくすぎる`);
    assert.ok(b.prob * b.odds >= needOf(b.type).enter - 1e-9, `${id(b)} 期待値が足りない`);
    assert.ok(b.limit < b.odds, '見送りの線は、いまのオッズより下にある');
    if (TYPES[b.type].range) assert.equal(b.odds, odds[b.type][b.key][0], '複勝・ワイドは下限のオッズで見る');
  }
  assert.equal(p.total, p.picks.reduce((n, b) => n + b.stake, 0));
  assert.ok(p.total <= 3000 * RULES.raceShare);
});

test('的中率は、予想とオッズの中間に置く', () => {
  const win = plan(liked).picks.find((b) => id(b) === 'win:11') ?? evaluate(liked, odds, { discount, marketWeight: RULES.marketWeight, types: ['win'] }).bets.find((b) => b.key === '11');
  assert.ok(win.prob < liked[10].win && win.prob > market[10], '予想より低く、市場より高い');
  assert.ok(Math.abs(win.prob / Math.sqrt(liked[10].win * market[10]) - 1) < 0.15);
});

test('どれが当たっても同じくらい戻るように、金額を 100 円単位で決める', () => {
  assert.deepEqual([[3000, 7.5], [3000, 13], [3000, 29], [3000, 80], [10000, 12.4]].map(([payout, price]) => stakeFor(payout, price)), [400, 200, 100, 100, 800]);
  const p = plan(liked, { payout: 50000 });
  for (const b of p.picks) assert.ok(Math.abs(b.stake * b.odds - 50000) <= 50 * b.odds + 1e-6, `${id(b)} ${b.stake}円 × ${b.odds}`);
});

test('1 位でも勝率 15% 以下のレースは見送る', () => {
  const even = new Array(16).fill(1 / 16);
  const p = plan(horses({ 5: 3 }, even), {}, makeMarket(even).odds);
  assert.ok(p.top < 0.15);
  assert.deepEqual([p.close, p.picks.length, p.near], [true, 0, null]);
});

test('単勝オッズから見て付きすぎている組み合わせは、期待値が高く見えても買わない', () => {
  const strange = { ...odds, quinella: { ...odds.quinella, '1-4': odds.quinella['1-4'] * 3 } };
  const raw = evaluate(horses(), strange, { discount, marketWeight: RULES.marketWeight }).bets.find((b) => id(b) === 'quinella:1-4');
  assert.ok(raw.ev > 2);
  assert.deepEqual(plan(horses(), {}, strange).picks, []);
});

test('出した買い目は、少し下がっても見送りの線を割るまで金額ごと残す', () => {
  const first = plan(liked);
  const [pick] = first.picks.filter((b) => b.type === 'quinella');
  const at = (price) => ({ ...odds, quinella: { ...odds.quinella, [pick.key]: price } });
  const lower = Math.ceil(((needOf('quinella').enter + needOf('quinella').stay) / 2 / pick.prob) * 10) / 10; // 買い始める線と見送りの線の間
  assert.ok(!plan(liked, {}, at(lower)).picks.some((b) => id(b) === id(pick)), '新しくは買わない');
  const held = plan(liked, { kept: first.picks }, at(lower)).picks.find((b) => id(b) === id(pick));
  assert.equal(held.stake, pick.stake);
  assert.ok(!plan(liked, { kept: first.picks }, at(pick.limit - 0.2)).picks.some((b) => id(b) === id(pick)), '線を割ったら外す');
});

test('単勝オッズが無いうちは決めない。取り消した馬は使わない', () => {
  assert.equal(plan(liked, {}, { ...odds, win: {} }), null);
  const out = liked.map((x) => (x.num === 11 ? { ...x, scratched: true } : x));
  assert.ok(plan(out).picks.every((b) => b.type === 'bracket' || !b.nums.includes(11)));
});

test('買う時期は、発走 6 分前から 2 分前', () => {
  const start = Date.UTC(2026, 11, 26, 6, 45);
  assert.deepEqual([DECIDE + 1000, DECIDE, LAST, LAST - 1000, 0].map((left) => phaseOf(start, start - left)), ['before', 'now', 'now', 'last', 'over']);
  assert.equal(phaseOf(null), 'before', '発走時刻が分からないうちは仮のまま');
});
