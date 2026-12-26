// 作戦: 期待値の計算から、実際に買う馬券と金額を決める。
//
// 開発者が公開している競馬 AI の買い方を、この画面で使える形にまとめたもの(出典は README)。
//   ゆま  … 勝率の高さではなく、勝率とオッズの釣り合いで選ぶ。1 位の勝率が 15% 以下のレースは見送る。
//   松風  … ワイドと複勝を中心に、どれが当たっても同じくらい戻る金額で買う。
//   Mamba … 締切までの値下がり(約 8%)に負けない期待値のものだけを買う。複勝・ワイドは下限のオッズで見る。
// 的中率は、予想とオッズの見立ての中間とみなす。予想だけを信じると、予想が間違っている馬券ほど期待値が高く見えるため。

import { TYPES, evaluate, growthRate } from './engine.js';

export const RULES = {
  types: ['win', 'place', 'bracket', 'quinella', 'wide', 'trio'],
  marketWeight: 0.5,
  minTop: 0.15, // 1 位の勝率がこれ以下なら見送る
  minProb: 0.04, // 25 回に 1 回より当たりにくい馬券は買わない
  raceShare: 0.5, // 1 レースに使うのは払戻の目標の半分まで。1 点当たれば、使った額の 2 倍前後が戻る
};
// 期待値がいくつ以上なら買い、いくつを割ったら見送るか。複勝・ワイドは下限のオッズで見る分、余裕が最初から入っている。
const NEED = { fixed: { enter: 1.1, stay: 1 }, range: { enter: 1, stay: 0.95 } };
export const needOf = (type) => (TYPES[type].range ? NEED.range : NEED.fixed);

const MINUTE = 60_000;
export const HOLD = 10 * MINUTE; // 発走まで 10 分を切ったら、出した買い目をなるべく変えない
export const DECIDE = 6 * MINUTE; // 買い始める時刻。ゆまは発走の約 6 分前、松風は 2 分前に買い目を出していた
export const LAST = 2 * MINUTE;

/** 買う時期。before: まだ仮 / now: 買いどき / last: 締切まぎわ / over: 発走済み */
export function phaseOf(start, now = Date.now()) {
  const left = start ? start - now : Infinity;
  return left <= 0 ? 'over' : left < LAST ? 'last' : left <= DECIDE ? 'now' : 'before';
}

/** 当たったときに payout 円くらい戻る金額(100 円単位)。 */
export const stakeFor = (payout, odds) => Math.max(100, Math.round(payout / odds / 100) * 100);

const idOf = (bet) => `${bet.type}:${bet.key}`;

/**
 * 1 レース分の買い目を決める。
 *   horses, odds  evaluate と同じもの
 *   discount      2着・3着の補正
 *   payout        1 点が当たったときの払戻の目標(円)
 *   kept          もう出してある買い目。見送りの線を割るまでは、金額もそのまま残す
 * 戻り値の near は、買い目が無いときに条件へいちばん近い馬券。単勝オッズが無いときは決められないので null を返す。
 */
export function planRace(horses, odds, { discount, payout, kept = [] }) {
  const options = { discount, types: RULES.types, rangeOdds: 'low' };
  const own = evaluate(horses, odds, { ...options, marketWeight: RULES.marketWeight });
  if (own.horses.every((x) => x.market == null)) return null;
  const market = evaluate(horses, odds, { ...options, marketWeight: 1 }); // 単勝オッズから見た的中率。並びは own と同じ
  const top = Math.max(...own.horses.map((x) => x.win));
  const plan = { picks: [], total: 0, payout, top, close: top <= RULES.minTop, near: null };
  if (plan.close) return plan;

  const held = new Map(kept.map((bet) => [idOf(bet), bet]));
  const found = own.bets.map((bet, i) => {
    // 単勝オッズから見て付きすぎている組み合わせは、うまい話ではなく見落としのことが多い。低いほうのオッズで判断する。
    const fair = bet.type === 'win' ? Infinity : TYPES[bet.type].rate / market.bets[i].prob;
    const judged = Math.min(bet.odds, fair);
    const { enter, stay } = needOf(bet.type);
    const old = held.get(idOf(bet));
    return { bet, old, stay, growth: growthRate(bet.prob, judged), reach: (bet.prob * judged) / (old ? stay : enter) };
  }).filter(({ bet, old }) => old || bet.prob >= RULES.minProb);

  const ready = found.filter((x) => x.reach >= 1).sort((a, b) => Boolean(b.old) - Boolean(a.old) || b.growth - a.growth);
  for (const { bet, old, stay } of ready) {
    const stake = old?.stake ?? stakeFor(payout, bet.odds);
    if (plan.total + stake > payout * RULES.raceShare) continue;
    plan.total += stake;
    const { type, key, nums, prob, odds: price, low, high, ev } = bet;
    plan.picks.push({ type, key, nums, prob, odds: price, low, high, ev, stake, limit: Math.ceil((stay / prob) * 10 - 1e-9) / 10 });
  }
  if (!plan.picks.length && found.length) {
    const { bet, reach } = found.reduce((a, b) => (b.reach > a.reach ? b : a));
    plan.near = { type: bet.type, key: bet.key, ev: reach * needOf(bet.type).enter };
  }
  return plan;
}
