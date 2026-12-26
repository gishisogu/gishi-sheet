import assert from 'node:assert/strict';
import { test } from 'node:test';
import { frameOf } from '../public/lib/engine.js';
import { DECIDE, GRADES, LAST, RULES, gradeOf, phaseOf, planRace, stakeFor } from '../public/lib/plan.js';
import { makeMarket, videoField } from './market.mjs';

const field = videoField();
const { odds } = makeMarket(field);
const horses = field.map((_, i) => ({ num: i + 1, frame: frameOf(i + 1, field.length), scratched: false }));
const plan = (prices = odds, options = {}, list = horses) => planRace(list, prices, { discount: { lambda: 0.8, tau: 0.7 }, payout: 3000, ...options });
/** 枠連のうち keys だけを、妥当な値の times 倍にする。 */
const generous = (keys, times) => ({ ...odds, bracket: Object.fromEntries(Object.entries(odds.bracket).map(([k, v]) => [k, keys.includes(k) ? v * times : v])) });
const popular = Object.entries(odds.bracket).sort(([, a], [, b]) => a - b).map(([k]) => k);
const near = (a, b, within, note) => assert.ok(Math.abs(a - b) <= within, `${note ?? ''} ${a} ≠ ${b}`);

test('枠連が馬連と釣り合っていれば、推定回収率は控除率どおりで設定1', () => {
  const p = plan();
  near(p.rate, 0.775, 0.01);
  assert.equal(p.grade, 1);
  assert.ok(p.hit >= RULES.hit && p.hit <= RULES.maxHit, `的中の見込み ${p.hit}`);
  assert.equal(p.total, p.picks.reduce((n, x) => n + x.stake, 0));
  assert.ok(p.picks.every((x) => x.type === 'bracket' && x.prob >= RULES.minProb));
  near(p.picks.reduce((n, x) => n + x.odds / x.fair, 0) / p.picks.length, 1, 0.02, '妥当な値と同じ');
});

test('付きすぎている組から先に買う。ズレは全部を信じず、割り引いて見積もる', () => {
  const keys = [popular[2], popular[4], popular[6]];
  const p = plan(generous(keys, 2));
  assert.deepEqual(p.picks.slice(0, 3).map((x) => x.key).sort(), [...keys].sort());
  assert.ok(p.rate > plan().rate + 0.1);
  for (const x of p.picks.filter((b) => keys.includes(b.key))) {
    near(x.odds / x.fair, 2, 0.05);
    assert.ok(x.prob < (0.775 / x.fair) * 0.95, '馬連から見た確率より低く見る');
    assert.ok(x.prob * x.odds > 1 && x.prob * x.odds < 0.775 * 2);
  }
});

test('設定は推定回収率で決まる', () => {
  assert.deepEqual([1.3, 1, 0.9999, 0.95, 0.92, 0.89, 0.86, 0.8599, 0.5].map(gradeOf), [6, 6, 5, 5, 4, 3, 2, 1, 1]);
  const grades = [1, 1.3, 1.6, 2, 2.6].map((times) => plan(generous(popular.slice(1, 5), times)).grade);
  assert.deepEqual(grades, [...grades].sort());
  assert.equal(grades.at(-1), GRADES[0][0]);
});

test('馬連のオッズがそろうまでは、単勝オッズから妥当な値を出す', () => {
  const keys = popular.slice(2, 5);
  const full = plan(generous(keys, 1.8));
  const early = plan({ ...generous(keys, 1.8), quinella: Object.fromEntries(Object.entries(odds.quinella).slice(0, 20)) });
  assert.deepEqual(early.picks.slice(0, 3).map((x) => x.key).sort(), full.picks.slice(0, 3).map((x) => x.key).sort());
  assert.ok(early.rate < full.rate && early.rate > plan().rate + 0.05, '単勝から出した値は粗いので、ズレをより大きく割り引く');
  assert.equal(plan({ bracket: odds.bracket }), null, 'どちらも無ければ決めない');
});

test('枠連の発売が無いレースは対象外。オッズが無いうちは決めない', () => {
  assert.deepEqual([plan({ ...odds, bracket: undefined }).grade, plan({ ...odds, bracket: {} }).picks], [null, []]);
  assert.equal(plan({}), null);
});

test('どれが当たっても同じくらい戻るように、金額を 100 円単位で決める', () => {
  assert.deepEqual([[3000, 7.5], [3000, 13], [3000, 29], [3000, 80], [10000, 12.4]].map(([payout, price]) => stakeFor(payout, price)), [400, 200, 100, 100, 800]);
  const p = plan(odds, { payout: 100000 });
  for (const x of p.picks) assert.ok(Math.abs(x.stake * x.odds - 100000) <= 50 * x.odds + 1e-6);
  near((p.total * p.rate) / p.hit, 100000, 2500, '当たれば目安どおり戻る');
});

test('決めた買い目は、組も金額も変えずに、見積もりだけを直す', () => {
  const first = plan(generous(popular.slice(2, 5), 2));
  const later = plan(odds, { kept: first.picks });
  assert.deepEqual(later.picks.map((x) => [x.key, x.stake]).sort(), first.picks.map((x) => [x.key, x.stake]).sort());
  assert.ok(later.grade < first.grade, '付きすぎが消えれば、設定も下がる');
  assert.equal(plan({ ...odds, bracket: { '1-2': 5 } }, { kept: [{ key: '3-4', stake: 100 }] }), null, '決めた組のオッズが消えたら見積もれない');
});

test('取り消した馬の分は、確率に入れない', () => {
  const list = horses.map((x) => ({ ...x, scratched: x.num === 11 }));
  const left = { ...odds, quinella: Object.fromEntries(Object.entries(odds.quinella).filter(([k]) => !k.split('-').includes('11'))) };
  const f = horses[10].frame;
  const fairOf = (p, key) => p.picks.find((x) => x.key === key)?.fair;
  const key = plan(left, {}, list).picks.map((x) => x.key).find((k) => k.split('-').includes(String(f)));
  if (key) assert.ok(fairOf(plan(left, {}, list), key) > (0.775 / plan(odds, { kept: [{ key, stake: 100 }] }).picks[0].prob) * 0.9);
  assert.ok(plan(left, {}, list).hit <= RULES.maxHit);
});

test('どんなオッズでも、決まりを破る買い目は出さない', () => {
  let seed = 5;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let i = 0; i < 300; i++) {
    const n = 9 + Math.floor(rnd() * 10);
    const raw = Array.from({ length: n }, () => Math.exp(2.5 * rnd()));
    const total = raw.reduce((a, b) => a + b, 0);
    const market = makeMarket(raw.map((x) => x / total)).odds;
    const noisy = { ...market, bracket: Object.fromEntries(Object.entries(market.bracket).map(([k, v]) => [k, Math.max(1, v * Math.exp(1.2 * (rnd() - 0.5)))])) };
    const list = raw.map((_, x) => ({ num: x + 1, frame: frameOf(x + 1, n), scratched: false }));
    const p = plan(noisy, { payout: [1000, 3000, 100000][i % 3] }, list);
    assert.ok(p && p.picks.length, `${n}頭`);
    assert.ok(p.hit <= RULES.maxHit + 1e-9 && p.hit > 0 && p.rate > 0.4 && p.rate < 2, `${n}頭 ${p.hit} ${p.rate}`);
    assert.equal(new Set(p.picks.map((x) => x.key)).size, p.picks.length);
    assert.ok(p.picks.every((x) => x.stake >= 100 && x.stake % 100 === 0 && x.odds === noisy.bracket[x.key] && x.prob >= RULES.minProb));
    const ev = p.picks.map((x) => x.prob * x.odds);
    assert.ok(ev.every((x, k) => k === 0 || x <= ev[k - 1] + 1e-9), '割のよい順');
  }
});

test('買う時期は、発走 6 分前から 2 分前', () => {
  const start = Date.UTC(2026, 11, 26, 6, 45);
  assert.deepEqual([DECIDE + 1000, DECIDE, LAST, LAST - 1000, 0].map((left) => phaseOf(start, start - left)), ['before', 'now', 'now', 'last', 'over']);
  assert.equal(phaseOf(null), 'before', '発走時刻が分からないうちは仮のまま');
});
