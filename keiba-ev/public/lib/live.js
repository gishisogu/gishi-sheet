// 直前モデル。単勝オッズに前日予想を少し混ぜ、過去の成績から馬ごとに足し引きして「複勝圏に入る確率」を出す。
// それに比べて高く付いている複勝を買う。
//
// 過去のレースの最終オッズと払戻で確かめたこと(README の「直前モデル」):
//   ・単勝オッズは前日予想より正確だった。いちばん当てはまる混ぜ方は、オッズ 9 割・前日予想 1 割
//   ・単勝と複勝の人気が食い違うとき、正しいのは単勝のほうだった。複勝だけ高く付いている分は、そのまま得になる
//   ・その馬を 1着に固定した馬単と3連単も 100% を超えた。2着や3着に固定すると 60〜80% 台しか戻らない
//   ・単勝・ワイド・馬連・3連複は、同じ馬から買っても回収率 100% 前後にとどまった
//   ・馬ごとの足し引き(form.js)を入れると、回収率はそのままで、★が 1.6 倍ほどに増えた

import { hundreds, pointsOf } from './bankroll.js';
import { evaluate, marketWin } from './engine.js';
import { nudgesOf } from './form.js';

export const MODEL = {
  odds: 0.95, before: 0.1, // 直前の勝率 = 単勝オッズの確率^0.95 × 前日予想^0.1(合計を 1 にそろえる)
  alone: 1.05, // 前日予想が無いときの、オッズの指数
  discount: { lambda: 0.85, tau: 0.78 }, // 2着・3着の補正
  place: 0.96, // 複勝圏に入る確率は、計算より少し低めに出る
  nudge: 0.5, // 馬ごとの足し引きは単勝(1着)で学ばせたもの。3着以内には、半分だけ入れるといちばん当てはまった
};
export const LINE = 1.05; // ★を付ける期待値。決めたあともオッズは動くので、100% ちょうどではなく 5% の余裕を見る
export const MAX_ODDS = 10; // 単勝がこの倍率以上の馬は、複勝の期待値が当てにならなかった
export const PARTNERS = 3; // 馬単 1着ながしの相手の数(勝率の高い順。増やすほど割が悪くなった)
/** 3連単の形。1着は★の馬、2着と3着は勝率の高い順にこの頭数。金額が足りる中で、いちばん点数の多いものを使う。 */
export const FORMS = [{ points: 15, seconds: 3, thirds: 6 }, { points: 10, seconds: 2, thirds: 6 }, { points: 4, seconds: 1, thirds: 5 }];
/**
 * 参考にした開発者の「直前予想」の再現。作り方は公表されていないので、公開された画像(65 頭分の勝率と、36 レース分の成績)からの推定。
 * オッズ 6 割・前日予想 4 割で混ぜ、その対数 x に bend[0]·x + bend[1]·x²(本命と大穴を下げ、中くらいの人気を上げる)と、
 * 過去の成績からの足し引き × form、騎手の騎乗数の対数 × rides を足す。勝率 × 単勝オッズが line 以上の馬に★を付ける。
 * past は、その単勝を過去のレースで全部買ったことにした成績。
 */
export const RIVAL = { odds: 0.6, bend: [-0.297, -0.051], form: 0.605, rides: 0.088, line: 1.1, past: { races: 5672, count: 9746, rate: 0.897, error: 0.084 } };

const MINUTE = 60_000;
export const DECIDE = 3 * MINUTE; // 買い目を決める時刻。票の半分は最後の 5 分に入るので、間に合う範囲でいちばん遅くする
export const READY = 10 * MINUTE; // 投票の用意を始める時刻
export const MARKS = ['◎', '○', '▲', '△', '☆'];

const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const normalize = (xs) => {
  const total = sum(xs);
  return xs.map((x) => x / total);
};
const times = (xs, logs) => normalize(xs.map((x, i) => x * Math.exp(logs[i])));

/** 開発者の「直前予想」の再現。mixed は混ぜただけの勝率、win は上げ下げしたあとの勝率、parts は上げ下げの内訳(対数。足すと win ÷ mixed になる)。 */
function rivalOf(market, before, nudges) {
  const told = normalize(before);
  const mixed = normalize(market.map((m, i) => (m > 0 ? RIVAL.odds * m + (1 - RIVAL.odds) * told[i] : 0)));
  const parts = nudges.map(({ parts: { crowd, ...form }, rides }) => ({
    ...Object.fromEntries(Object.entries(form).map(([key, value]) => [key, RIVAL.form * value])), rides: RIVAL.rides * rides,
  }));
  const others = parts.map((x) => sum(Object.values(x)));
  const win = times(mixed, mixed.map((x, i) => (x > 0 ? others[i] + RIVAL.bend[0] * Math.log(x) + RIVAL.bend[1] * Math.log(x) ** 2 : 0)));
  return mixed.map((x, i) => ({ mixed: x, win: win[i], parts: { bend: x > 0 ? Math.log(win[i] / x) - others[i] : 0, ...parts[i] } }));
}

/**
 * 1 レース分を計算する。horses は [{ num, frame, name, scratched, win(前日予想の勝率) }]。単勝か複勝のオッズがまだ無ければ null。
 * race(日付・競馬場とコースの条件)と form(過去の成績の表)があれば、馬ごとに足し引きする(horses に id・sex・age・load・jockey が要る)。
 * 戻り値の rows は直前の勝率の高い順。place は複勝圏に入る確率、pay は当たったときの平均見込みの倍率、ev は複勝の期待値。
 * skip は、★を付けない理由(few: 7頭以下 / jump: 障害)。
 */
export function liveModel(horses, odds, { jump = false, race = null, form = null } = {}) {
  const live = horses.filter((x) => !x.scratched);
  const market = marketWin(odds.win, live.map((x) => x.num));
  if (market.filter((x) => x > 0).length < 5 || !Object.keys(odds.place ?? {}).length) return null;
  const told = live.filter((x) => x.win > 0).length >= live.length * 0.8;
  const before = told && live.map((x) => Math.max(x.win ?? 0, 0.0005));
  const base = market.map((m, i) => (m <= 0 ? 0 : told ? m ** MODEL.odds * before[i] ** MODEL.before : m ** MODEL.alone));
  const nudges = jump ? null : nudgesOf(race, live, market, form);
  const win = times(base, live.map((_, i) => nudges?.[i].total ?? 0));
  const inPlace = times(base, live.map((_, i) => MODEL.nudge * (nudges?.[i].total ?? 0)));
  const rival = told && nudges ? rivalOf(market, before, nudges) : null; // 前日予想か成績が無いと、再現にならない
  const byNum = new Map(live.map((x, i) => [x.num, inPlace[i]]));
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
      rival: rival && price ? { ...rival[i], ev: rival[i].win * price, star: rival[i].win * price >= RIVAL.line - 1e-9 } : null,
    };
  }).sort((a, b) => b.win - a.win);
  return { rows, told, formed: Boolean(nudges), skip, placeCount };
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
 * 過去のレースで、最終オッズで計算しても★になった馬を全部買ったことにした成績([名前, 点数, 的中率, 回収率, 回収率の誤差])。
 * 払戻は実際のもの。足し引きの重みは、そのレースより前の成績だけから学ばせた。「うち増えた馬」は、足し引きをしなければ★にならなかった馬。
 */
export const PAST = {
  races: '2024年8月から2026年10月までの平地6,732レース',
  rows: [
    ['複勝', 486, 0.539, 1.095, 0.054], ['うち増えた馬', 210, 0.548, 1.095, 0.077],
    ['馬単 3頭へながし', 486, 0.189, 1.166, 0.134], ['うち増えた馬', 210, 0.195, 1.248, 0.211],
    ['3連単 15点', 486, 0.148, 1.181, 0.169], ['うち増えた馬', 210, 0.148, 1.242, 0.27],
  ],
  others: [['ワイド 5頭へ', 486, 0.516, 1.018, 0.062], ['単勝', 486, 0.267, 1.005, 0.086], ['馬連 5頭へ', 486, 0.362, 1.001, 0.09], ['3連複 5頭へ', 486, 0.327, 0.951, 0.099]],
};

/** 決めた買い目を、記録の 1 件にする。rival は、比べるために買ったことにするもの(1 点 100 円)。開発者の方式の単勝と、★の3連単。 */
export const liveEntry = ({ rows, formed }, slips, at) => ({
  at, slips, formed, // formed は、馬ごとの足し引きを入れて決めたか
  rival: [
    ...rows.filter((x) => x.rival?.star).map((x) => ({ type: 'win', num: x.num, stake: 100 })),
    ...slips.filter((x) => x.type === 'place').map(({ num }) => ({ ...formation(num, partnersOf(rows, num), FORMS[0]), stake: 100 })),
  ],
  end: null, // 締め切り後の最終オッズで計算し直した、複勝の期待値
  result: null,
});
