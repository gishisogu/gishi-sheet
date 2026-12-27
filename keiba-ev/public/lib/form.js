// 馬ごとの足し引き。過去 1 年の成績から、単勝オッズが見落としている分を見積もる。
//
// 予想の開発者の「直前予想」は、オッズと前日予想を混ぜたあと、馬ごとに 2 割ほど上げ下げしてある。その上げ下げは、
// 過去のレースの結果から「単勝オッズが見落としている分」を学ばせたものと同じ向きだった(README の「馬ごとの足し引き」)。
// ここの重みは、公表されている成績から学ばせた結果の数字だけで、JRA-VAN のデータは入っていない。

import { conditionOf, records, runnerOf } from './jv.js';
import { raceId } from './race.js';

export const VERSION = 1; // 表の形や計算のしかたを変えたら増やす。前の表は捨てて、作り直す
const DAY = 86400_000;
const dayOf = (date) => Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8)) / DAY;
/** 格が上がると時計がどれだけ速くなるか(未勝利を 0 として、1,000 分の 1 単位)。新馬・未勝利・1〜3勝・オープン・GⅢ・GⅡ・GⅠ。 */
const PACE = [0, 0, 4, 8, 10, 12, 14, 15, 16];

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const highest = (xs) => (xs.length ? Math.max(...xs) : null);
function median(xs) {
  const list = [...xs].sort((a, b) => a - b);
  const half = list.length >> 1;
  return list.length % 2 ? list[half] : (list[half - 1] + list[half]) / 2;
}
function collect(map, key, value) {
  if (map.has(key)) map.get(key).push(value);
  else map.set(key, [value]);
}

/** 確定した成績(RA と SE)を読む。runners は走った馬だけを着順に並べたもの(最後まで走らなかった馬は後ろ)。 */
export function readResults(bytes) {
  const races = new Map();
  for (const r of records(bytes)) {
    if (!r.whole || !['RA', 'SE'].includes(r.type) || !(r.race.track >= 1 && r.race.track <= 10)) continue;
    const id = raceId(r.race);
    if (!races.has(id)) races.set(id, { ...r.race, runners: new Map() });
    const race = races.get(id);
    if (r.type === 'RA') Object.assign(race, conditionOf(r));
    else {
      const time = r.text(339, 4); // 分・秒・1/10 秒
      race.runners.set(r.text(29, 2), {
        ...runnerOf(r), odds: /[123]/.test(r.text(332, 1)) ? 0 : +r.text(360, 4) / 10, order: +r.text(335, 2) || 99, time: +time[0] * 60 + +time.slice(1) / 10,
      });
    }
  }
  return [...races.values()]
    .map((race) => ({ ...race, runners: [...race.runners.values()].filter((x) => x.odds > 0).sort((a, b) => a.order - b.order) }))
    .filter((race) => race.distance > 0 && race.runners.length > 1 && race.runners[0].time > 0);
}

/** 読み取った成績がもっともらしいか。仕様と違う位置を読んだ数字で足し引きしないために、使う前に確かめる。 */
export function looksRight(races) {
  const runners = races.flatMap((r) => r.runners);
  const sound = runners.filter((x) => /^\d{10}$/.test(x.id) && /^\d{5}$/.test(x.jockey) && x.sex >= 1 && x.sex <= 3 && x.age >= 2 && x.age <= 18 && x.load >= 40 && x.load <= 70);
  const inOrder = races.filter((r) => r.runners.filter((x) => x.time).every((x, i, list) => !i || x.time >= list[i - 1].time)); // 着順が下なら、時計も遅いはず(降着は例外)
  return races.length >= 1000 && sound.length >= runners.length * 0.95 && inOrder.length >= races.length * 0.9;
}

/* ---- 過去 1 年の表 ---- */

const ROW = ['day', 'track', 'level', 'distance', 'placed', 'speed1', 'behind1', 'rank1', 'speed2', 'behind2', 'rank2', 'bestTurf', 'usualTurf', 'bestDirt', 'usualDirt'];
const short = (x, digits) => (x == null || Number.isNaN(x) ? null : +x.toFixed(digits));

/**
 * 成績(readResults の結果。日付順でなくてよい)から、馬ごとの表を作る。horses は馬の id → ROW の順の数字、rides は騎手 → 騎乗数。
 * speed は時計の指数。同じ競馬場・コース・距離の時計と、その日の馬場の速さに比べて、1,000 分のいくつ速いか。
 */
export function buildForm(races) {
  const course = (r) => `${r.track} ${r.surface} ${r.distance}`;
  const meeting = (r) => `${r.date} ${r.track} ${r.surface}`;
  const times = new Map();
  for (const r of races) for (const x of r.runners) if (x.time) collect(times, course(r), x.time / (1 - PACE[r.level] / 1000));
  const usual = new Map([...times].map(([key, list]) => [key, median(list)]));
  const slow = (r, x) => (x.time / usual.get(course(r)) - 1) * 1000;
  const going = new Map(); // その日の馬場。レースごとの真ん中の馬が、ふだんよりどれだけ遅いか
  for (const r of races) {
    const list = r.runners.filter((x) => x.time).map((x) => slow(r, x));
    if (list.length) collect(going, meeting(r), median(list) + PACE[r.level]);
  }
  const runs = new Map();
  const rides = {};
  for (const r of [...races].sort((a, b) => a.date.localeCompare(b.date))) {
    const first = Math.min(...r.runners.filter((x) => x.time).map((x) => x.time));
    const base = mean(going.get(meeting(r)) ?? []);
    r.runners.forEach((x, i) => {
      collect(runs, x.id, { race: r, speed: x.time ? base - slow(r, x) : null, behind: x.time ? x.time - first : null, rank: i / (r.runners.length - 1), placed: i < 3 ? 1 : 0 });
      rides[x.jockey] = (rides[x.jockey] ?? 0) + 1;
    });
  }
  const horses = {};
  for (const [id, list] of runs) {
    const [last, second] = [list.at(-1), list.at(-2)];
    const speeds = (surface) => list.filter((x) => x.race.surface === surface && x.speed != null).map((x) => x.speed);
    const [turf, dirt] = [speeds(0), speeds(1)];
    horses[id] = [
      dayOf(last.race.date), last.race.track, last.race.level, last.race.distance, short(mean(list.map((x) => x.placed)), 3),
      short(last.speed, 1), short(last.behind, 1), short(last.rank, 3), short(second?.speed, 1), short(second?.behind, 1), short(second?.rank, 3),
      ...[turf, dirt].flatMap((xs) => [short(highest(xs.slice(-6)), 1), short(mean(xs.slice(-4)), 1)]),
    ];
  }
  return { version: VERSION, horses, rides };
}

/* ---- 足し引き ---- */

const clip = (x, low, high) => (x == null ? null : Math.min(high, Math.max(low, x)));
/** 1 頭分の項目。無いものは null。p は単勝オッズから見た勝率。 */
export function factorsOf(race, { id, sex, age, load }, p, form) {
  const x = Object.fromEntries(ROW.map((key, i) => [key, form.horses[id]?.[i] ?? null]));
  const since = x.day == null ? null : dayOf(race.date) - x.day;
  const speed = (value) => clip(value, -60, 60);
  return {
    crowd: p, crowd2: Math.log(p) ** 2,
    speed1: speed(x.speed1), speed2: speed(x.speed2), best: speed(race.surface ? x.bestDirt : x.bestTurf), usual: speed(race.surface ? x.usualDirt : x.usualTurf),
    behind1: clip(x.behind1, 0, 4), behind2: clip(x.behind2, 0, 4), rank1: x.rank1, rank2: x.rank2, placed: x.placed,
    age: age || null, mare: sex ? (sex === 2 ? 1 : 0) : null, load: load || null,
    rest: since == null ? null : Math.log(clip(since, 6, 400)), again: x.track == null ? null : x.track === race.track ? 1 : 0,
    rise: x.level == null ? null : race.level - x.level, stretch: x.distance == null ? null : Math.abs(race.distance - x.distance),
  };
}

/** 項目 → [まとめて見せるときの区分, 1 あたりの効き]。勝率の対数に足す。どの項目も、同じレースの馬の平均との差に掛ける。 */
const WEIGHTS = {
  crowd: ['crowd', 0.1169], crowd2: ['crowd', -0.009026], // 単勝オッズの癖(大穴ほど売れすぎている)
  speed1: ['speed', 0.004218], speed2: ['speed', 0.002], // 前走と 2 走前の時計
  best: ['speed', 0.00459], usual: ['speed', 0.002505], // 最近 6 走でいちばん良い時計、4 走の平均(同じ芝・ダート)
  behind1: ['finish', 0.04402], behind2: ['finish', 0.04909], // 前走と 2 走前の、1着からの遅れ(秒)
  rank1: ['finish', 0.1559], rank2: ['finish', 0.1314], // 前走と 2 走前の着順(0 が 1着、1 が最下位)
  placed: ['finish', -0.1721], // 3着以内に入った割合
  age: ['age', -0.06162], // 年齢
  mare: ['sex', -0.1339], // 牝馬
  load: ['load', -0.03777], // 負担重量(kg)
  rest: ['change', 0.02995], // 前走からの日数(対数)
  again: ['change', -0.05353], // 前走と同じ競馬場
  rise: ['change', 0.04045], // 前走より格上のレース
  stretch: ['change', 0.0000936], // 前走との距離の差(m)
};
export const PARTS = ['crowd', 'speed', 'finish', 'age', 'sex', 'load', 'change'];

/**
 * 1 レース分の足し引き。horses は出馬表の馬(取り消した馬を除く)、market は単勝オッズから見た勝率。表がまだ無ければ null。
 * 馬ごとに { parts(区分ごとの効き), form(オッズの癖を除いた合計), total(全部の合計), rides(騎手の騎乗数の対数) }。どれも勝率の対数に足す値。
 */
export function nudgesOf(race, horses, market, form) {
  if (!form || !race) return null;
  const rows = horses.map((x, i) => (market[i] > 0 ? factorsOf(race, x, market[i], form) : null));
  const usual = Object.fromEntries(Object.keys(WEIGHTS).map((key) => [key, mean(rows.filter((f) => f?.[key] != null).map((f) => f[key]))]));
  const rides = horses.map((x) => (x.jockey ? Math.log((form.rides[x.jockey] ?? 0) + 20) : null));
  const middle = mean(rides.filter((x, i) => x != null && rows[i]));
  return rows.map((f, i) => {
    const parts = Object.fromEntries(PARTS.map((part) => [part, 0]));
    if (f) for (const [key, [part, weight]] of Object.entries(WEIGHTS)) if (f[key] != null) parts[part] += weight * (f[key] - usual[key]);
    const total = PARTS.reduce((n, part) => n + parts[part], 0);
    return { parts, total, form: total - parts.crowd, rides: f && rides[i] != null ? rides[i] - middle : 0 };
  });
}
