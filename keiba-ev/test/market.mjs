// テスト用の仮想市場。投票の割合を決めて、JRA の払戻計算式どおりのオッズを作る。
// (ここで作るオッズは検証のためのもので、アプリ本体からは使わない)
import { TYPES, frameOf, jointFromStages, stageStrengths, summarize } from '../public/lib/engine.js';

const floor1 = (x) => Math.max(1, Math.min(999999.9, Math.floor(x * 10 + 1e-9) / 10));

/** 当たり票の割合 own、他の当たり票の合計 others から倍率を出す(複勝・ワイドは winners=3)。 */
export const payout = (rate, own, others, winners) => (rate * (own + (1 - own - others) / winners)) / own;

export function makeMarket(win, { lambda = 0.8, tau = 0.7, round = true } = {}) {
  const n = win.length;
  const numbers = win.map((_, i) => i + 1);
  const fix = round ? floor1 : (x) => x;
  const joint = jointFromStages(stageStrengths({ win }, { lambda, tau }));
  const prob = summarize(joint, n);
  const pool = {
    place: prob.top3.map((x) => x / 3),
    wide: (i, j) => prob.both[i * n + j] / 3,
  };
  const odds = { win: {}, place: {}, bracket: {}, quinella: {}, wide: {}, exacta: {}, trio: {}, trifecta: {} };
  const bracket = new Map();
  for (let i = 0; i < n; i++) {
    const a = numbers[i];
    odds.win[a] = fix(TYPES.win.rate / prob.first[i]);
    const others = pool.place.filter((_, j) => j !== i).sort((x, y) => x - y);
    odds.place[a] = [
      fix(payout(0.8, pool.place[i], others.at(-1) + others.at(-2), 3)),
      fix(payout(0.8, pool.place[i], others[0] + others[1], 3)),
    ];
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const b = numbers[j];
      odds.exacta[`${a}-${b}`] = fix(TYPES.exacta.rate / prob.exacta[i * n + j]);
      if (i < j) {
        const pair = prob.exacta[i * n + j] + prob.exacta[j * n + i];
        odds.quinella[`${a}-${b}`] = fix(TYPES.quinella.rate / pair);
        const frames = `${frameOf(a, n)}-${frameOf(b, n)}`;
        bracket.set(frames, (bracket.get(frames) ?? 0) + pair);
        const seen = [];
        for (let k = 0; k < n; k++) if (k !== i && k !== j) seen.push(pool.wide(i, k) + pool.wide(j, k));
        odds.wide[`${a}-${b}`] = [
          fix(payout(0.775, pool.wide(i, j), Math.max(...seen), 3)),
          fix(payout(0.775, pool.wide(i, j), Math.min(...seen), 3)),
        ];
      }
      for (let k = 0; k < n; k++) {
        if (k === i || k === j) continue;
        const c = numbers[k];
        odds.trifecta[`${a}-${b}-${c}`] = fix(TYPES.trifecta.rate / joint[(i * n + j) * n + k]);
        if (i < j && j < k) odds.trio[`${a}-${b}-${c}`] = fix(TYPES.trio.rate / prob.trio(i, j, k));
      }
    }
  }
  if (n > 8) for (const [key, p] of bracket) odds.bracket[key] = fix(TYPES.bracket.rate / p);
  return { odds, prob, pool, joint };
}

// 画面録画に写っていた単勝オッズ(中山11R、オッズ時刻 03:18:40)。16・17番は画面外だったので仮置き。
export const VIDEO_WIN = [7.7, 3.0, 15.8, 2.9, 203.9, 41.0, 161.5, 214.8, 157.1, 37.4, 14.5, 52.4, 37.9, 25.2, 6.0, 300, 500];
export const videoField = () => {
  const inv = VIDEO_WIN.map((o) => 1 / o);
  const total = inv.reduce((a, b) => a + b, 0);
  return inv.map((x) => x / total);
};
