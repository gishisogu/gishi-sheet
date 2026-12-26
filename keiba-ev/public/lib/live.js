// 直前モデル。単勝オッズに前日予想を少し混ぜて「複勝圏に入る確率」を出し、それに比べて高く付いている複勝を買う。
//
// 過去のレースの最終オッズと払戻で確かめたこと(README の「直前モデル」):
//   ・単勝オッズは前日予想より正確だった。いちばん当てはまる混ぜ方は、オッズ 9 割・前日予想 1 割
//   ・単勝と複勝の人気が食い違うとき、正しいのは単勝のほうだった。複勝だけ高く付いている分は、そのまま得になる
//   ・その馬を 1着に固定した馬単と3連単も 100% を超えた。2着や3着に固定すると 60〜80% 台しか戻らない
//   ・単勝・ワイド・馬連・3連複は、同じ馬から買っても回収率 100% 前後にとどまった

import { hundreds, pointsOf } from './bankroll.js';
import { evaluate, marketWin } from './engine.js';

export const MODEL = {
  odds: 0.95, before: 0.1, // 直前の勝率 = 単勝オッズの確率^0.95 × 前日予想^0.1(合計を 1 にそろえる)
  alone: 1.05, // 前日予想が無いときの、オッズの指数
  discount: { lambda: 0.85, tau: 0.78 }, // 2着・3着の補正
  place: 0.96, // 複勝圏に入る確率は、計算より少し低めに出る
};
export const LINE = 1.05; // ★を付ける期待値。決めたあともオッズは動くので、100% ちょうどではなく 5% の余裕を見る
export const MAX_ODDS = 10; // 単勝がこの倍率以上の馬は、複勝の期待値が当てにならなかった
export const PARTNERS = 3; // 馬単 1着ながしの相手の数(勝率の高い順。増やすほど割が悪くなった)
/** 3連単の形。1着は★の馬、2着と3着は勝率の高い順にこの頭数。金額が足りる中で、いちばん点数の多いものを使う。 */
export const FORMS = [{ points: 15, seconds: 3, thirds: 6 }, { points: 10, seconds: 2, thirds: 6 }, { points: 4, seconds: 1, thirds: 5 }];
/** 参考にした開発者の方式。混ぜる割合は公表されていないので、公開された画像(65 頭分の勝率と、36 レース分の成績)からの推定。 */
export const RIVAL = { odds: 0.59, before: 0.42, line: 1.1 };

const MINUTE = 60_000;
export const DECIDE = 3 * MINUTE; // 買い目を決める時刻。票の半分は最後の 5 分に入るので、間に合う範囲でいちばん遅くする
export const READY = 10 * MINUTE; // 投票の用意を始める時刻
export const MARKS = ['◎', '○', '▲', '△', '☆'];

const normalize = (xs) => {
  const total = xs.reduce((a, b) => a + b, 0);
  return xs.map((x) => x / total);
};
const mix = (market, before, { odds, before: weight }) => normalize(market.map((m, i) => (m > 0 ? m ** odds * before[i] ** weight : 0)));

/**
 * 1 レース分を計算する。horses は [{ num, frame, name, scratched, win(前日予想の勝率) }]。単勝か複勝のオッズがまだ無ければ null。
 * 戻り値の rows は直前の勝率の高い順。place は複勝圏に入る確率、pay は当たったときの平均見込みの倍率、ev は複勝の期待値。
 * skip は、★を付けない理由(few: 7頭以下 / jump: 障害)。
 */
export function liveModel(horses, odds, { jump = false } = {}) {
  const live = horses.filter((x) => !x.scratched);
  const market = marketWin(odds.win, live.map((x) => x.num));
  if (market.filter((x) => x > 0).length < 5 || !Object.keys(odds.place ?? {}).length) return null;
  const told = live.filter((x) => x.win > 0).length >= live.length * 0.8;
  const before = told && live.map((x) => Math.max(x.win ?? 0, 0.0005));
  const win = told ? mix(market, before, MODEL) : normalize(market.map((m) => (m > 0 ? m ** MODEL.alone : 0)));
  const rival = told ? mix(market, before, RIVAL) : null;
  const byNum = new Map(live.map((x, i) => [x.num, win[i]]));
  const { bets, placeCount } = evaluate(horses.map((x) => ({ ...x, win: byNum.get(x.num) ?? null, top2: null, top3: null })), odds,
    { discount: MODEL.discount, types: ['place'] });
  const places = new Map(bets.map((b) => [b.nums[0], b]));
  const skip = jump ? 'jump' : placeCount < 3 ? 'few' : null;
  const rows = live.map((x, i) => {
    const bet = places.get(x.num);
    const place = bet ? Math.min(bet.prob * MODEL.place, 0.99) : 0;
    const price = odds.win[x.num] ?? null;
    const ev = bet ? place * bet.odds : 0;
    return {
      num: x.num, frame: x.frame, name: x.name ?? null, win: win[i], before: told ? x.win : null, odds: price,
      place, low: bet?.low ?? null, high: bet?.high ?? null, pay: bet?.odds ?? null, ev,
      star: !skip && price < MAX_ODDS && ev >= LINE - 1e-9,
      rival: rival && price ? { win: rival[i], ev: rival[i] * price, star: rival[i] * price >= RIVAL.line - 1e-9 } : null,
    };
  }).sort((a, b) => b.win - a.win);
  return { rows, told, skip, placeCount };
}

/** 複勝の下限がこの倍率を切ったら見送る。オッズが下がると幅ごと下がるとみて、期待値が 100% になる所を下限で表す。 */
export const floorOf = ({ low, ev }) => Math.ceil((low / ev) * 10 - 1e-9) / 10;

/** 1着を num に固定した3連単。others は相手(勝率の高い順)。 */
export const formation = (num, others, { seconds, thirds }) => ({ type: 'trifecta', num, others: others.slice(0, seconds), thirds: others.slice(0, thirds) });
/** num の相手になる馬(勝率の高い順)。 */
export const partnersOf = (rows, num) => rows.filter((x) => x.num !== num && x.odds).map((x) => x.num);

/**
 * ★の馬の買い目。複勝 1 点と、その馬を 1 着に固定した馬単ながしと3連単。
 * stakes は { place, exacta, trifecta }(円)。馬単と3連単は全体の額で、どの組も 100 円ずつに満たなければ点数を減らす。
 */
export function slipsOf({ rows }, { place, exacta, trifecta }) {
  return rows.filter((x) => x.star).flatMap((x) => {
    const { num, low, high } = x;
    const others = partnersOf(rows, num);
    const spread = (total, slips) => slips.map((slip) => ({ ...slip, stake: hundreds(total / pointsOf(slip)) })).filter((slip) => slip.stake).slice(0, 1);
    return [
      { type: 'place', num, stake: place, low, high, pay: +x.pay.toFixed(2), place: +x.place.toFixed(4), ev: +x.ev.toFixed(4) },
      ...spread(exacta, Array.from({ length: PARTNERS }, (_, i) => PARTNERS - i).map((count) => ({ type: 'exacta', num, others: others.slice(0, count) }))),
      ...spread(trifecta, FORMS.map((form) => formation(num, others, form))),
    ];
  });
}

/**
 * 過去のレースで、最終オッズでの期待値が 100% 以上だった馬を全部買ったことにした成績([名前, 点数, 的中率, 回収率, 回収率の誤差])。
 * 払戻は実際のもの。「初めてのレース」は、決まりを固めてから初めて調べた分。
 */
export const PAST = {
  races: '2024年8月から2026年10月までの平地6,732レース',
  rows: [
    ['複勝', 760, 0.58, 1.109, 0.044], ['うち初めてのレース', 364, 0.566, 1.073, 0.062],
    ['馬単 3頭へながし', 760, 0.213, 1.16, 0.102], ['うち初めてのレース', 364, 0.206, 1.08, 0.143],
    ['3連単 15点', 760, 0.18, 1.316, 0.149], ['うち初めてのレース', 364, 0.165, 1.096, 0.173],
  ],
  others: [['単勝', 760, 0.311, 1.088, 0.069], ['3連複 5頭へ', 760, 0.38, 1.018, 0.06], ['ワイド 5頭へ', 760, 0.555, 1, 0.041], ['馬連 5頭へ', 760, 0.395, 0.998, 0.053]],
};

/** 決めた買い目を、記録の 1 件にする。rival は、比べるために買ったことにするもの(1 点 100 円)。開発者の方式の単勝と、★の3連単。 */
export const liveEntry = ({ rows }, slips, at) => ({
  at, slips,
  rival: [
    ...rows.filter((x) => x.rival?.star).map((x) => ({ type: 'win', num: x.num, stake: 100 })),
    ...slips.filter((x) => x.type === 'place').map(({ num }) => ({ ...formation(num, partnersOf(rows, num), FORMS[0]), stake: 100 })),
  ],
  end: null, // 締め切り後の最終オッズで計算し直した、複勝の期待値
  result: null,
});
