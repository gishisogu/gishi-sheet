// JRA-VAN の過去のオッズで、買い方を確かめる。
//
// 週ごとに確定した成績と最終オッズを、レースごとに発走前のオッズの動き(時系列オッズ)を読み、
// 「発走 3 分前のオッズで決めていたらどうなったか」を実際の払戻で計算する。残すのは 1 日ごとの集計だけ。
// あわせて、回収率が 100% を超える券種がほかにないかも、最終オッズで探す。

import { PACES, combosOf, hundreds, stakesFor } from './bankroll.js';
import { TYPES, evaluate, shareWeight, stageStrengths } from './engine.js';
import { parseDay, parseOdds, records } from './jv.js';
import { judge } from './ledger.js';
import { DECIDE, FORMS, LINE, MAX_ODDS, MODEL, PARTNERS, formation, liveModel, partnersOf } from './live.js';
import { GRADES, DECIDE as SET, planRace } from './plan.js';
import { raceId } from './race.js';

export const VERSION = 2; // 計算のしかたを変えたら増やす。前の集計は捨てて、計算し直す
/** 買い方を決めるのに使った期間の終わり。これより後のレースは、決めたあとの答え合わせに使える。 */
export const LEARNED = '20261010';
const RULE = DECIDE / 60_000; // 買い方で★を決めている時刻(発走の何分前か)
export const MINUTES = [10, 5, RULE, 1, 0]; // ★を決める時刻をずらして比べる。0 は最終オッズ
export const SET_AT = SET / 60_000; // 設定判別で買い目を決めている時刻(同じく、発走の何分前か)
const TOO_OLD = 15; // 決める時刻より何分以上前のオッズしか無ければ、そのレースでは決めなかったことにするか
export const BANDS = [0, 0.8, 0.9, 1, LINE, 1.1, 1.2]; // 期待値の区切り
const POOLS = ['win', 'place', 'bracket', 'quinella', 'wide', 'exacta', 'trio']; // 3連単のオッズは大きすぎるので読まない
/** オッズから馬ごとの強さを読み取れる券種と、そこから分かる確率。複勝は倍率の刻みが粗く、枠連は馬を分けられないので使わない。 */
const HINTS = { win: 'win', exacta: 'win', quinella: 'top2', wide: 'top3', trio: 'top3' };
const VIEWS = ['win', 'all']; // 当たる確率を、単勝オッズだけから出すか、その券種を除く全部の券種のオッズから出すか
export const ENOUGH = 50; // 100% を超えたとみなすのに要るレースの数

/** ★の馬から買う券種。combos は、★の馬と、勝率の高い順に並べた相手から、買う組を作る。points は点数(買い目に出している券種だけ)。 */
const FIVE = 5;
const wheel = (count) => (star, others) => others.slice(0, count).map((x) => [star, x]);
export const TICKETS = [
  { type: 'place', label: '複勝', points: 1, combos: (star) => [[star]] },
  { type: 'exacta', label: `馬単 ${PARTNERS}頭へ`, points: PARTNERS, combos: wheel(PARTNERS) },
  ...FORMS.map((form) => ({ type: 'trifecta', label: `3連単 ${form.points}点`, points: form.points, combos: (star, others) => combosOf(formation(star, others, form)) })),
  { type: 'win', label: '単勝', combos: (star) => [[star]] },
  { type: 'wide', label: `ワイド ${FIVE}頭へ`, combos: wheel(FIVE) },
  { type: 'quinella', label: `馬連 ${FIVE}頭へ`, combos: wheel(FIVE) },
  { type: 'trio', label: `3連複 ${FIVE}頭へ`, combos: (star, others) => others.slice(0, FIVE).flatMap((a, i, list) => list.slice(i + 1).map((b) => [star, a, b])) },
];

/* ---- 期間 ---- */

const DAY = 86400_000;
const compact = (ms) => new Date(ms).toISOString().slice(0, 10).replaceAll('-', '');
const utc = (date) => Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8));

/**
 * JRA-VAN から読む単位(新しい順)。成績は開催の次の月曜か火曜に出て、1 年間残る(時系列オッズも同じ)。
 * from(月曜)から to(木曜)までに出たデータに、first(前の週の月曜)から後の開催の成績が入っている。
 */
export function weeksOf(today) {
  const now = utc(today);
  const monday = now - ((new Date(now).getUTCDay() + 6) % 7) * DAY;
  return Array.from({ length: 53 }, (_, i) => monday - i * 7 * DAY).filter((from) => from + 3 * DAY <= now && from > now - 364 * DAY)
    .map((from) => ({ from: compact(from), to: compact(from + 3 * DAY), first: compact(from - 7 * DAY) }));
}

/* ---- 合計 ---- */

// [件数, 当たり, 賭けた額, 戻り, 賭けた額², 賭けた額×戻り, 戻り²]。誤差まで出せるように、2 乗も足しておく
const blank = (size = 7) => Array(size).fill(0);
function put(sum, staked, back) {
  [1, back > 0 ? 1 : 0, staked, back, staked ** 2, staked * back, back ** 2].forEach((x, i) => { sum[i] += x; });
}
const merge = (sums, size) => sums.reduce((all, x) => all.map((v, i) => v + x[i]), blank(size));
/** 件数・的中率・回収率と、その誤差(標準誤差)。 */
export function rateOf([count, hits, s, b, ss, sb, bb]) {
  const rate = s ? b / s : 0;
  return { count, hitRate: count ? hits / count : 0, rate, error: s ? Math.sqrt(Math.max(0, bb - 2 * rate * sb + rate ** 2 * ss)) / s : 0 };
}
const total = (backs) => {
  const sum = blank();
  for (const back of backs) if (back != null) put(sum, 1, back);
  return rateOf(sum);
};
const short = (sum) => sum.map((x) => +x.toFixed(4));

/* ---- 1 日分 ---- */

const ORDERED = new Set(['win', 'place', 'exacta', 'trifecta']);
/** どの組にも同じ額を賭けたときの、1 円あたりの戻り。返還の組は除き、全部返還なら null。 */
function backOf(type, combos, { paid, flat, refund }) {
  let [count, back] = [0, 0];
  for (const nums of combos) {
    const times = paid[type][(ORDERED.has(type) ? nums : [...nums].sort((a, b) => a - b)).join('-')];
    if (times == null && nums.some((x) => refund.horses.includes(x))) continue;
    count++;
    back += times ?? flat[type] ?? 0;
  }
  return count ? back / count : null;
}

/** 1 週間分のデータから、払戻の出たレースを取り出す(発走順)。odds は最終オッズの組。 */
export function readWeek(bytes) {
  const odds = new Map();
  for (const r of records(bytes)) {
    if (!/^O[1-5]$/.test(r.type)) continue;
    const id = raceId(r.race);
    odds.set(id, [...(odds.get(id) ?? []).filter((x) => x.type !== r.type), r]);
  }
  return parseDay(bytes).filter((x) => x.payouts && !x.cancelled && x.info?.start && odds.has(raceId(x.race)))
    .map((x) => ({ ...x, jump: Boolean(x.info.course?.startsWith('障害')), final: join(odds.get(raceId(x.race)).map((r) => r.raw)) }))
    .sort((a, b) => a.race.date.localeCompare(b.race.date) || a.info.start.padStart(5, '0').localeCompare(b.info.start.padStart(5, '0')));
}
function join(parts) {
  const out = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
  let at = 0;
  for (const x of parts) {
    out.set(x, at);
    at += x.length;
  }
  return out;
}

const minutesOf = (hhmm) => +hhmm.slice(0, 2) * 60 + +hhmm.slice(2);

/** 時系列オッズ(records の結果)のうち、発走の minutes 分前までに発表されたいちばん新しいもの。{ snapshot, age(発走の何分前に発表されたか) } か null。 */
export function oddsBefore(list, { race, info }, minutes) {
  const start = minutesOf(info.start.replace(':', '').padStart(4, '0'));
  let best = null;
  for (const r of list) {
    const stamp = r.text(28, 8); // 発表月日時分
    if (r.type !== 'O1' || !r.whole || raceId(r.race) !== raceId(race) || !/^\d{8}$/.test(stamp) || stamp.slice(0, 4) !== race.date.slice(4)) continue;
    const age = start - minutesOf(stamp.slice(4));
    if (age >= minutes && age < minutes + TOO_OLD && (!best || age <= best.age)) best = { age, raw: r.raw };
  }
  return best && { snapshot: parseOdds(best.raw, race), age: best.age };
}

/** 券種 type のオッズだけから読み取った、馬ごとの勝率(numbers の順)。発売が無ければ null。 */
export function hintOf(type, table, numbers) {
  const shares = new Map(numbers.map((num) => [num, 0]));
  for (const [key, odds] of Object.entries(table ?? {})) {
    const share = Array.isArray(odds) ? shareWeight(...odds, TYPES[type].rate, 3) : 1 / odds;
    for (const num of key.split('-').slice(0, type === 'exacta' ? 1 : 3)) if (shares.has(+num)) shares.set(+num, shares.get(+num) + share);
  }
  const sum = [...shares.values()].reduce((a, b) => a + b, 0);
  const column = HINTS[type];
  return sum > 0 ? stageStrengths({ [column]: [...shares.values()].map((x) => (x / sum) * { win: 1, top2: 2, top3: 3 }[column]) }, MODEL.discount).p : null;
}

export const newDay = () => ({
  races: 0, // 計算したレース
  trends: 0, // そのうち、発走前のオッズの動きも読めたレース
  pools: Object.fromEntries(VIEWS.map((view) => [view, Object.fromEntries(POOLS.map((type) => [type, BANDS.map(() => blank())]))])),
  goods: Object.fromEntries(VIEWS.map((view) => [view, Object.fromEntries(POOLS.map((type) => [type, blank()]))])), // 期待値が LINE 以上の組の合計
  grades: Object.fromEntries(['early', 'final'].map((at) => [at, Object.fromEntries(GRADES.map(([grade]) => [grade, blank()]))])), // SET_AT 分前と、最終オッズで判定した設定
  ages: Object.fromEntries(MINUTES.map((m) => [m, [0, 0]])), // 使ったオッズの [レース数, 発走の何分前に発表されたかの合計]
  stars: Object.fromEntries(MINUTES.map((m) => [m, []])), // [場所とレース番号, 発走時刻, 馬番, 期待値, 最終オッズでの期待値, …TICKETS の順の戻り]
});

/** 1 レース分を day に足す。trend は時系列オッズ(無ければ null)。障害と 7 頭以下のレースは、買い方の対象外なので数えない。 */
export function addRace(day, entry, trend) {
  const { race, info, jump, payouts } = entry;
  const final = parseOdds(entry.final, race);
  const last = liveModel(final.horses, final.odds, { jump });
  if (!last || last.skip) return;
  day.races++;

  // どの券種が高く付いていたか。当たる確率は、単勝オッズだけから出したものと、その券種を除く全部の券種のオッズを合わせて出したものの 2 通り
  const numbers = last.rows.map((x) => x.num);
  const price = (view, wins, types) => {
    const horses = final.horses.map((x) => ({ ...x, win: wins[numbers.indexOf(x.num)] ?? null, top2: null, top3: null }));
    const { bets } = evaluate(horses, final.odds, { discount: MODEL.discount, types: types.filter((type) => final.odds[type]) });
    const sums = new Map(); // 「券種 区切り」→ [賭けた額, 戻り]
    const count = (id, p, back) => {
      const sum = sums.get(id) ?? [0, 0];
      sums.set(id, [sum[0] + p, sum[1] + p * back]); // 当たりやすい組ほど多く買う。同じ額ずつだと、めったに当たらない組の運だけで決まってしまう
    };
    for (const { type, key, prob, odds } of bets) {
      const p = type === 'place' ? prob * MODEL.place : prob;
      const back = payouts.paid[type][key] ?? payouts.flat[type] ?? 0;
      count(`${type} ${BANDS.findLastIndex((from) => p * odds >= from - 1e-9)}`, p, back);
      if (p * odds >= LINE - 1e-9) count(`${type} good`, p, back);
    }
    for (const [id, [staked, back]] of sums) {
      const [type, band] = id.split(' ');
      put(band === 'good' ? day.goods[view][type] : day.pools[view][type][band], staked, back);
    }
  };
  price('win', last.rows.map((x) => x.win), POOLS);
  const hints = Object.keys(HINTS).map((type) => [type, hintOf(type, final.odds[type], numbers)]).filter(([, wins]) => wins);
  for (const type of POOLS) {
    const rest = hints.filter(([other]) => other !== type).map(([, wins]) => wins);
    if (rest.length) price('all', numbers.map((_, i) => rest.reduce((n, wins) => n * wins[i], 1) ** (MODEL.alone / rest.length)), [type]);
  }

  const list = trend ? records(trend) : [];
  if (list.length) day.trends++;
  for (const [at, prices] of [['early', oddsBefore(list, entry, SET_AT)?.snapshot], ['final', final]]) {
    const plan = prices && planRace(prices.horses, prices.odds, { discount: MODEL.discount, payout: 3000 });
    if (!plan?.grade) continue;
    const { back, refund } = judge(plan, payouts);
    if (plan.total > refund) put(day.grades[at][plan.grade], plan.total - refund, back);
  }

  const ends = new Map(last.rows.map((x) => [x.num, x.ev]));
  for (const minutes of MINUTES) {
    const found = minutes ? oddsBefore(list, entry, minutes) : { age: 0 };
    const model = minutes ? found && liveModel(found.snapshot.horses, found.snapshot.odds, { jump }) : last;
    if (!model || model.skip) continue;
    day.ages[minutes][0]++;
    day.ages[minutes][1] += found.age;
    for (const { num, odds, ev } of model.rows) {
      if (!(odds < MAX_ODDS && ev >= 1 - 1e-9)) continue;
      const others = partnersOf(model.rows, num);
      const backs = TICKETS.map(({ type, combos }) => backOf(type, combos(num, others), payouts)).map((x) => (x == null ? null : +x.toFixed(3)));
      day.stars[minutes].push([raceId(race).slice(8), info.start.padStart(5, '0'), num, +ev.toFixed(4), +(ends.get(num) ?? 0).toFixed(4), ...backs]);
    }
  }
}

/** 覚えておくために、桁を減らす。 */
export function packDay(day) {
  return {
    ...day,
    pools: Object.fromEntries(Object.entries(day.pools).map(([view, types]) => [view, Object.fromEntries(Object.entries(types).map(([type, sums]) => [type, sums.map(short)]))])),
    goods: Object.fromEntries(Object.entries(day.goods).map(([view, types]) => [view, Object.fromEntries(Object.entries(types).map(([type, sum]) => [type, short(sum)]))])),
    grades: Object.fromEntries(Object.entries(day.grades).map(([at, sums]) => [at, Object.fromEntries(Object.entries(sums).map(([grade, sum]) => [grade, short(sum)]))])),
  };
}

/* ---- まとめ ---- */

/** ★の複勝・馬単・3連単を、その時点の資金の割合で買い続けたときの、最後の資金と、途中のいちばん大きな落ち込み。 */
function grow(stars, pace, start) {
  let [funds, top, drop] = [start, start, 0];
  for (const star of stars) {
    let gain = 0;
    for (const [type, stake] of Object.entries(stakesFor(funds, pace))) {
      const i = TICKETS.findIndex((x) => x.type === type && x.points * 100 <= stake); // 金額が足りる中で、いちばん点数の多いもの
      if (i >= 0) gain += hundreds(stake / TICKETS[i].points) * TICKETS[i].points * ((star[5 + i] ?? 1) - 1);
    }
    funds = Math.max(0, funds + gain);
    top = Math.max(top, funds);
    drop = Math.max(drop, 1 - funds / top);
  }
  return { funds, drop };
}

/** days(日付 → 1 日分の集計)のうち、limit までの日をまとめる。funds は、資金の増え方を試すときの元手。1 日も無ければ null。 */
export function report(days, limit, funds) {
  const list = Object.entries(days).filter(([date, x]) => date <= limit && x.races).sort(([a], [b]) => a.localeCompare(b));
  if (!list.length) return null;
  const all = list.map(([, x]) => x);
  const starsAt = (minutes, line = LINE) => all.flatMap((x) => [...x.stars[minutes]].sort((a, b) => a[1].localeCompare(b[1])).filter((s) => s[3] >= line - 1e-9));
  const rule = starsAt(RULE);
  const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const races = all.reduce((n, x) => n + x.races, 0);
  const halves = [[], []]; // 前半と後半。レースの数が同じくらいになる日で分ける
  all.reduce((n, x) => {
    halves[n * 2 < races ? 0 : 1].push(x);
    return n + x.races;
  }, 0);
  return {
    from: list[0][0], to: list.at(-1)[0], races,
    trends: all.reduce((n, x) => n + x.trends, 0),
    minutes: MINUTES.map((m) => {
      const [races, sum] = merge(all.map((x) => x.ages[m]), 2);
      return { minutes: m, rule: m === RULE, age: races ? sum / races : null, ...total(starsAt(m).map((s) => s[5])) };
    }),
    lines: [1, LINE, 1.1].map((line) => ({ line, ...total(starsAt(RULE, line).map((s) => s[5])) })),
    tickets: TICKETS.map(({ type, label }, i) => ({ type, label, ...total(rule.map((s) => s[5 + i])) })),
    drift: rule.length ? { decided: mean(rule.map((s) => s[3])), end: mean(rule.map((s) => s[4])) } : null,
    growth: rule.length ? Object.entries(PACES).map(([key, { label }]) => ({ key, label, ...grow(rule, key, funds) })) : [],
    pools: Object.fromEntries(VIEWS.map((view) => [view, POOLS.map((type) => {
      const goodIn = (part) => rateOf(merge(part.map((x) => x.goods[view][type])));
      const made = { type, label: TYPES[type].label, good: goodIn(all), halves: halves.map(goodIn), bands: BANDS.map((_, i) => rateOf(merge(all.map((x) => x.pools[view][type][i])))) };
      return { ...made, hope: made.good.count >= ENOUGH && made.good.rate - made.good.error > 1 && made.halves.every((x) => x.rate > 1) };
    })])),
    grades: GRADES.map(([grade]) => ({ grade, early: rateOf(merge(all.map((x) => x.grades.early[grade]))), final: rateOf(merge(all.map((x) => x.grades.final[grade]))) })),
  };
}
