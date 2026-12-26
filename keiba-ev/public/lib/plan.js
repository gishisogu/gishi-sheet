// 設定判別と買い目。そのレースを「的中率 30% くらいになる買い方」で買ったら平均で何 % 戻るかを見積もり、設定 1〜6 を付ける。
//
// 買うのは枠連だけにしている。過去のレースの最終オッズと払戻で確かめると(README の「確かめたこと」)、
//   ・ほかの券種は、オッズが「付きすぎ」に見えても、回収率は控除率どおりの 75〜85% だった
//   ・枠連だけは票が少なくて値付けが甘く、付きすぎている分の半分以上が、本当の得として残っていた
// そこで、1・2着の組み合わせの確率を票の多い馬連のオッズから求め、それと比べて付きすぎている枠連を買う。

import { TYPES, evaluate } from './engine.js';

export const RULES = {
  hit: 0.3, // 当たる見込みの合計がここに届くまで、割のよい順に足す
  maxHit: 0.4, // 足すとここを超える組は飛ばす
  minProb: 0.02, // 50 回に 1 回より当たりにくい組は買わない
  // 付きすぎている分のうち、本当の得とみなす割合。過去の結果に合わせた値で、残りは妥当な値のほうの誤差とみる
  trust: { quinella: 0.75, win: 0.55 },
};
/** 設定と、推定回収率の下限。買って得になる見込みの 100% 以上を設定6 にしている(過去のレースでは、そこに入ったものの見込みの平均が 107%)。 */
export const GRADES = [[6, 1], [5, 0.95], [4, 0.92], [3, 0.89], [2, 0.86], [1, 0]];
export const BUY = 6; // 買うのはこの設定から
/** 過去のレースをこの決まりで買ったことにした成績。単勝と枠連の最終オッズ、実際の払戻で計算した([名前, レース, 的中率, 回収率, 回収率の誤差])。 */
export const PAST = {
  races: '2024年から2026年10月までの平地3,628レース',
  rows: [
    ['設定6', 37, 0.432, 1.403, 0.279], ['設定5', 135, 0.348, 1.014, 0.121], ['設定4', 309, 0.301, 0.821, 0.072], ['設定3', 722, 0.334, 0.89, 0.048],
    ['設定2', 1206, 0.35, 0.91, 0.036], ['設定1', 1219, 0.351, 0.856, 0.034], ['全部', 3628, 0.343, 0.888, 0.021],
  ],
  hot: { all: [172, 0.366, 1.093, 0.112], calm: [143, 0.343, 1.003, 0.118] }, // 設定5・6 の合計と、そのうち除外馬の出ていないレース
};
export const gradeOf = (rate) => GRADES.find(([, from]) => rate >= from - 1e-9)[0];

const MINUTE = 60_000;
export const DECIDE = 6 * MINUTE; // 買い目を決める時刻
export const LAST = 2 * MINUTE; // ネット投票は発走の 1〜2 分前に締め切られる

/** 買う時期。before: まだ仮 / now: 買いどき / last: 締切まぎわ / over: 発走済み */
export function phaseOf(start, now = Date.now()) {
  const left = start ? start - now : Infinity;
  return left <= 0 ? 'over' : left < LAST ? 'last' : left <= DECIDE ? 'now' : 'before';
}

/**
 * 発売中に取消・除外になり、同じ枠にまだ馬が残っている枠。[{ frame, nums }]
 * その枠に入っていた票は払い戻されずに残るので、ほかの枠連のオッズが高くなる。設定6 の半分はこの形だった。
 */
export function staleFrames(horses) {
  const out = new Map();
  for (const x of horses) if (x.scratched && horses.some((y) => !y.scratched && y.frame === x.frame)) out.set(x.frame, [...(out.get(x.frame) ?? []), x.num]);
  return [...out].map(([frame, nums]) => ({ frame, nums }));
}

/** 当たったときに payout 円くらい戻る金額(100 円単位)。 */
export const stakeFor = (payout, odds) => Math.max(100, Math.round(payout / odds / 100) * 100);

const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const inOrder = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);

/** 枠連の組ごとの確率と、それをどれだけ信じるか。馬連のオッズがそろっていればそれを、まだなら単勝オッズを使う。どちらも無ければ null。 */
function frameChances(horses, odds, discount) {
  const live = horses.filter((x) => !x.scratched);
  const byFrame = new Map();
  const add = (key, p) => byFrame.set(key, (byFrame.get(key) ?? 0) + p);
  let trust = RULES.trust.quinella;
  let missing = 0;
  live.forEach((x, i) => live.slice(i + 1).forEach((y) => {
    const price = odds.quinella?.[inOrder(x.num, y.num)];
    if (price > 0) add(inOrder(x.frame, y.frame), 1 / price);
    else missing++;
  }));
  if (missing > (live.length * (live.length - 1)) / 20) {
    if (!live.some((x) => odds.win?.[x.num] > 0)) return null;
    byFrame.clear();
    trust = RULES.trust.win;
    const market = horses.map((x) => ({ ...x, win: odds.win[x.num] > 0 ? 1 / odds.win[x.num] : 0, top2: null, top3: null }));
    for (const { key, prob } of evaluate(market, odds, { discount, types: ['bracket'] }).bets) add(key, prob);
  }
  const total = sum([...byFrame.values()]);
  return { trust, chances: [...byFrame].map(([key, p]) => [key, p / total]) };
}

/** 枠連を割のよい順に並べる。prob は、枠連のオッズにも一理あるとみて直した確率。fair は、控除率だけを引いた妥当なオッズ。 */
function rank({ trust, chances }, odds) {
  const { rate } = TYPES.bracket;
  const list = chances.filter(([key]) => odds.bracket[key] > 0)
    .map(([key, p]) => ({ key, odds: odds.bracket[key], fair: rate / p, weight: p * ((odds.bracket[key] * p) / rate) ** (trust - 1) }));
  const total = sum(list.map((x) => x.weight));
  return list.map(({ weight, ...x }) => ({ type: 'bracket', nums: x.key.split('-').map(Number), prob: weight / total, ...x }))
    .sort((a, b) => b.prob * b.odds - a.prob * a.odds);
}

/**
 * 1 レース分の設定と買い目を決める。
 *   horses   [{ num, frame, scratched, … }]
 *   payout   1 点が当たったときの払戻の目標(円)
 *   kept     もう決めた買い目 [{ key, stake }]。渡すと、組と金額はそのままで、いまのオッズでの見積もりだけを出す
 * 戻り値の rate は推定回収率、hit は的中率の見込み。枠連の発売が無いレースは { grade: null, picks: [] }。まだ決められなければ null。
 */
export function planRace(horses, odds, { discount, payout, kept = null }) {
  if (!Object.keys(odds.bracket ?? {}).length) return Object.keys(odds.win ?? {}).length ? { grade: null, rate: 0, hit: 0, picks: [], total: 0, payout } : null;
  const fair = frameChances(horses, odds, discount);
  if (!fair) return null;
  const ranked = rank(fair, odds);
  let picks = [];
  if (kept) {
    const stakes = new Map(kept.map((x) => [x.key, x.stake]));
    picks = ranked.filter((x) => stakes.has(x.key)).map((x) => ({ ...x, stake: stakes.get(x.key) }));
  } else {
    let hit = 0;
    for (const x of ranked) {
      if (hit >= RULES.hit) break;
      if (x.prob < RULES.minProb || hit + x.prob > RULES.maxHit) continue;
      hit += x.prob;
      picks.push({ ...x, stake: stakeFor(payout, x.odds) });
    }
  }
  if (!picks.length) return null;
  const total = sum(picks.map((x) => x.stake));
  const rate = sum(picks.map((x) => x.prob * x.odds * x.stake)) / total;
  return { grade: gradeOf(rate), rate, hit: sum(picks.map((x) => x.prob)), picks, total, payout };
}
