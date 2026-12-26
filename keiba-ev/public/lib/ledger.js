// 成績の記録。発走前に決めた買い目を残しておき、払戻が出たら答え合わせをする。

import { GRADES } from './plan.js';

const KEEP = 3000; // 残しておくレース数。1 日 36 レースなら 80 日分ほど

/** 決めた買い目を、記録の 1 件にする。out は、決めたときに取消・除外だった頭数。 */
export const entryOf = ({ grade, rate, hit, picks, total, payout }, at, out = 0) => ({
  at, out, grade, rate: +rate.toFixed(4), hit: +hit.toFixed(4), total, payout,
  picks: picks.map(({ key, stake, odds, fair, prob }) => ({ key, stake, odds, fair: +fair.toFixed(2), prob: +prob.toFixed(4) })), result: null,
});

/** 記録から、画面に出す買い目に戻す。 */
export const planOf = ({ grade, rate, hit, picks, total, payout }) => ({
  grade, rate, hit, total, payout, picks: picks.map((x) => ({ ...x, type: 'bracket', nums: x.key.split('-').map(Number) })),
});

/** 答え合わせ。back は戻った額、refund は返還された額(どちらも円)、key は当たった組。 */
export function judge({ picks }, { paid, flat, refund }) {
  const out = { back: 0, refund: 0, key: null };
  for (const { key, stake } of picks) {
    const [a, b] = key.split('-').map(Number);
    if (paid.bracket[key]) {
      out.back += Math.round(stake * paid.bracket[key]);
      out.key = key;
    } else if (refund.frames.includes(a) || refund.frames.includes(b) || (a === b && refund.pairs.includes(a))) out.refund += stake;
    else if (flat.bracket) out.back += Math.round(stake * flat.bracket); // 不成立は全額、特払は 100 円につき 70 円か 80 円が全員に戻る
  }
  return out;
}

/** 結果の出たレースの合計。返還された分は、賭けなかったものとして数える。 */
export function summarize(entries) {
  const done = entries.filter((x) => x.result && x.total > x.result.refund);
  const staked = done.reduce((n, x) => n + x.total - x.result.refund, 0);
  const back = done.reduce((n, x) => n + x.result.back, 0);
  const hits = done.filter((x) => x.result.key).length;
  return { races: done.length, hits, staked, back, hitRate: done.length ? hits / done.length : 0, rate: staked ? back / staked : 0 };
}

/** 設定ごとの合計(6 から 1 の順)。 */
export const byGrade = (entries) => GRADES.map(([grade]) => ({ grade, ...summarize(entries.filter((x) => x.grade === grade)) }));

/** 運だけで回収率がどれくらい動くか。3 回に 1 回当たって 3 倍戻る買い方なら、1 レースのばらつきは約 1.4 倍で、その 2 倍を幅とする。 */
export const swing = (races) => 2.8 / Math.sqrt(races);

/** 新しいものから KEEP 件だけ残す。 */
export const trim = (records) => Object.fromEntries(Object.entries(records).sort(([a], [b]) => b.localeCompare(a)).slice(0, KEEP));
