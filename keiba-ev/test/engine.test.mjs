import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  STERN4, TYPES, blendJoint, evaluate, fitDiscount, frameOf, growthRate, jointFromStages,
  marketWin, shiftToTotal, stageStrengths, summarize,
} from '../public/lib/engine.js';
import { makeMarket, payout, videoField } from './market.mjs';

const near = (got, want, tol, label = '') =>
  assert.ok(Math.abs(got - want) <= tol, `${label} 期待 ${want} / 実際 ${got}`);
const total = (xs) => xs.reduce((a, b) => a + b, 0);
const field = videoField();
const horsesFrom = (cols) => cols.win
  ? cols.win.map((w, i) => ({ num: i + 1, win: w, top2: cols.top2?.[i] ?? null, top3: cols.top3?.[i] ?? null }))
  : cols.top3.map((t, i) => ({ num: i + 1, win: null, top2: null, top3: t }));

test('補正なし(1.0/1.0)なら Harville 式そのもの', () => {
  const p = [0.4, 0.3, 0.2, 0.1];
  const joint = jointFromStages(stageStrengths({ win: p }, { lambda: 1, tau: 1 }));
  near(joint[(0 * 4 + 1) * 4 + 2], 0.4 * (0.3 / 0.6) * (0.2 / 0.3), 1e-12);
  near(joint[(3 * 4 + 2) * 4 + 0], 0.1 * (0.2 / 0.9) * (0.4 / 0.7), 1e-12);
});

test('全券種で、的中率の合計が当たりの本数と一致する', () => {
  const { odds } = makeMarket(field);
  const result = evaluate(horsesFrom({ win: field }), odds);
  const want = { win: 1, place: 3, bracket: 1, quinella: 1, wide: 3, exacta: 1, trio: 1, trifecta: 1 };
  for (const [type, hits] of Object.entries(want)) {
    near(total(result.bets.filter((b) => b.type === type).map((b) => b.prob)), hits, 1e-9, type);
  }
  assert.deepEqual(result.counts, {
    win: 17, place: 17, bracket: 36, quinella: 136, wide: 136, exacta: 272, trio: 680, trifecta: 4080,
  });
  assert.equal(result.total, 5374);
});

test('予想の勝率・連対率・複勝率を、着順モデルがそのまま再現する', () => {
  // 勝率の順と複勝率の順が食い違う(脚質の偏った馬がいる)予想
  const win = [0.3, 0.22, 0.15, 0.1, 0.08, 0.06, 0.05, 0.04];
  const top2 = shiftToTotal([0.45, 0.5, 0.3, 0.2, 0.15, 0.2, 0.12, 0.08], 2);
  const top3 = shiftToTotal([0.52, 0.68, 0.45, 0.35, 0.25, 0.4, 0.2, 0.15], 3);
  const s = summarize(jointFromStages(stageStrengths({ win, top2, top3 })), 8);
  win.forEach((x, i) => near(s.first[i], x, 1e-7, `勝率${i}`));
  top2.forEach((x, i) => near(s.top2[i], x, 1e-6, `連対率${i}`));
  top3.forEach((x, i) => near(s.top3[i], x, 1e-6, `複勝率${i}`));
});

test('勝率と複勝率だけ、複勝率だけの予想でも計算できる', () => {
  const base = summarize(jointFromStages(stageStrengths({ win: field })), 17);
  const a = summarize(jointFromStages(stageStrengths({ win: field, top3: base.top3 })), 17);
  base.top3.forEach((x, i) => near(a.top3[i], x, 1e-6));
  base.top2.forEach((x, i) => near(a.top2[i], x, 1e-4));
  const b = summarize(jointFromStages(stageStrengths({ top3: base.top3 })), 17);
  base.first.forEach((x, i) => near(b.first[i], x, 1e-5, `勝率の逆算 ${i + 1}番`));
  const c = summarize(jointFromStages(stageStrengths({ top2: base.top2 })), 17);
  base.first.forEach((x, i) => near(c.first[i], x, 1e-5, `連対率からの逆算 ${i + 1}番`));
});

test('合計が 300% からずれた複勝率は、1頭も 100% を超えずに直す', () => {
  const fixed = shiftToTotal([0.95, 0.9, 0.8, 0.6, 0.5, 0.3, 0.2, 0.1], 3);
  near(total(fixed), 3, 1e-9);
  assert.ok(fixed.every((x) => x > 0 && x < 1));
});

test('数字が逆転した予想は、止まらずに注意を返す', () => {
  const { notes } = stageStrengths({ win: [0.5, 0.2, 0.2, 0.1], top3: [0.3, 0.95, 0.95, 0.8] });
  assert.match(notes.join(), /逆転/);
});

test('3連単オッズから市場の補正係数を復元する', () => {
  const { odds } = makeMarket(field, { lambda: 0.8, tau: 0.7 });
  const got = fitDiscount(odds.trifecta, field.map((_, i) => i + 1));
  near(got.lambda, 0.8, 0.01);
  near(got.tau, 0.7, 0.01);
  assert.equal(fitDiscount({}, [1, 2, 3, 4, 5, 6]), null, '3連単が無いときは推定しない');
});

test('市場と同じ予想なら、期待値は払戻率になる(抜け道のように見える馬券を作らない)', () => {
  const { odds, pool } = makeMarket(field, { round: false });
  const result = evaluate(horsesFrom({ win: field }), odds);
  const paid = { place: 0, wide: 0 };
  for (const b of result.bets) {
    if (b.type === 'place') paid.place += pool.place[b.nums[0] - 1] * b.ev;
    else if (b.type === 'wide') paid.wide += pool.wide(b.nums[0] - 1, b.nums[1] - 1) * b.ev;
    else near(b.ev, TYPES[b.type].rate, 0.005, `${b.type} ${b.key}`);
  }
  // 複勝・ワイドの払戻は一緒に来た馬で変わるので、1点ごとではなく投票割合で平均して比べる
  near(paid.place, TYPES.place.rate, 0.01, '複勝の平均');
  near(paid.wide, TYPES.wide.rate, 0.01, 'ワイドの平均');
});

test('複勝・ワイドの平均倍率が、全着順の総当たりと一致する', () => {
  // 市場の見立てと違う予想を使い、払戻計算式で 1 着順ずつ精算した値と比べる
  const { odds, pool } = makeMarket(field, { round: false });
  const mine = field.map((x, i) => x * (i % 3 === 0 ? 1.6 : 0.8));
  const n = field.length;
  const result = evaluate(horsesFrom({ win: mine }), odds, { discount: { lambda: 0.8, tau: 0.7 } });
  const joint = jointFromStages(stageStrengths({ win: mine }, { lambda: 0.8, tau: 0.7 }));
  const place = new Array(n).fill(0);
  const wide = new Map();
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) for (let k = 0; k < n; k++) {
    const p = joint[(i * n + j) * n + k];
    if (!p) continue;
    const w = [i, j, k].map((x) => pool.place[x]);
    [i, j, k].forEach((x, at) => { place[x] += p * payout(0.8, w[at], total(w) - w[at], 3); });
    const pairs = [[i, j], [i, k], [j, k]].map(([x, y]) => (x < y ? [x, y] : [y, x]));
    const v = pairs.map(([x, y]) => pool.wide(x, y));
    pairs.forEach(([x, y], at) => {
      const key = `${x + 1}-${y + 1}`;
      wide.set(key, (wide.get(key) ?? 0) + p * payout(0.775, v[at], total(v) - v[at], 3));
    });
  }
  for (const b of result.bets) {
    if (b.type === 'place') near(b.ev / place[b.nums[0] - 1], 1, 0.03, `複勝 ${b.key}`);
    if (b.type === 'wide') near(b.ev / wide.get(b.key), 1, 0.03, `ワイド ${b.key}`);
  }
});

test('複勝・ワイドの倍率は、表示の下限〜上限に収まる', () => {
  const { odds } = makeMarket(field);
  const horses = horsesFrom({ win: field });
  for (const b of evaluate(horses, odds).bets) {
    if (TYPES[b.type].range) assert.ok(b.odds >= b.low && b.odds <= b.high, `${b.type} ${b.key}`);
  }
  for (const b of evaluate(horses, odds, { rangeOdds: 'low' }).bets) {
    if (TYPES[b.type].range) assert.equal(b.odds, b.low);
  }
});

test('取消馬を含む組み合わせは数えず、残りで確率を配分し直す', () => {
  const { odds } = makeMarket(field);
  const horses = horsesFrom({ win: field }).map((h) => ({ ...h, scratched: h.num === 4 }));
  const result = evaluate(horses, odds);
  assert.ok(result.bets.every((b) => b.type === 'bracket' || !b.nums.includes(4)));
  near(total(result.bets.filter((b) => b.type === 'win').map((b) => b.prob)), 1, 1e-9);
  assert.equal(result.counts.trifecta, 16 * 15 * 14);
});

test('7頭以下の複勝は 2着まで', () => {
  const win = [0.4, 0.2, 0.15, 0.1, 0.08, 0.07];
  const { odds } = makeMarket(win);
  const result = evaluate(horsesFrom({ win }), odds);
  assert.equal(result.placeCount, 2);
  near(total(result.bets.filter((b) => b.type === 'place').map((b) => b.prob)), 2, 1e-9);
});

test('市場を混ぜる割合 0 は予想そのまま、1 は市場そのまま', () => {
  const { odds } = makeMarket(field, { round: false });
  const mine = [...field].reverse();
  const at = (marketWeight) => evaluate(horsesFrom({ win: mine }), odds, { marketWeight }).horses.map((h) => h.win);
  at(0).forEach((x, i) => near(x, mine[i], 1e-9));
  at(1).forEach((x, i) => near(x, field[i], 1e-6));
  assert.equal(blendJoint(mine, null, 0.5), mine);
});

test('枠番は JRA の割り当てどおり(17頭は動画の枠連表と一致)', () => {
  assert.deepEqual([1, 2, 3, 14, 15, 16, 17].map((x) => frameOf(x, 17)), [1, 1, 2, 7, 8, 8, 8]);
  assert.deepEqual([1, 6, 7, 8, 9, 10].map((x) => frameOf(x, 10)), [1, 6, 7, 7, 8, 8]);
  assert.deepEqual([12, 13, 15, 16, 18].map((x) => frameOf(x, 18)), [6, 7, 7, 8, 8]);
  assert.equal(frameOf(8, 8), 8);
});

test('市場の勝率と資金効率', () => {
  const m = marketWin({ 1: 2, 2: 4, 3: 4 }, [1, 2, 3]);
  assert.deepEqual(m, [0.5, 0.25, 0.25]);
  assert.equal(growthRate(0.1, 9), 0, '期待値 1 未満は 0');
  assert.ok(growthRate(0.3, 4) > growthRate(0.0003, 4000), '期待値が同じなら当たりやすい方が上');
});

test('既定の補正は Stern モデル(形状 4)の近似値', () => {
  assert.deepEqual(STERN4, { lambda: 0.88, tau: 0.82 });
});
