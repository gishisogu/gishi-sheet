// 画面の裏側の判断。どのレースか、どの予想を当てはめてよいか、どの馬券を見せるか。

import { TYPES, TYPE_KEYS } from './engine.js';
import { READY } from './live.js';
import { phaseOf } from './plan.js';
import { raceId, raceLabel, sameRace } from './race.js';

export const SORTS = {
  growth: { label: 'おすすめ順', value: (b) => b.growth },
  ev: { label: '期待値が高い順', value: (b) => b.ev },
  prob: { label: '当たりやすい順', value: (b) => b.prob },
  odds: { label: 'オッズが高い順', value: (b) => b.odds },
};

// 画面で選べる条件
export const EV_STEPS = [0.8, 1, 1.1, 1.2, 1.5, 2, 3];
export const PROB_STEPS = [0, 0.001, 0.005, 0.01, 0.03, 0.05, 0.1, 0.2];

export const betId = (b) => `${b.type}:${b.key}`;
const fits = (bet, { minEv = 1, minProb = 0 }) => bet.ev >= minEv && bet.prob >= minProb;

/**
 * 期待値と的中率の条件に合う馬券を選び、券種ごとの点数も数える。
 * sources はレースごとの計算結果 { race, bets, … } の並び。rows の 1 件は { bet, source }。
 */
export function pickBets(sources, { type = 'all', sort = 'growth', ...filter }) {
  const counts = Object.fromEntries(TYPE_KEYS.map((t) => [t, 0]));
  const rows = [];
  let total = 0;
  for (const source of sources) {
    for (const bet of source.bets) {
      if (!fits(bet, filter)) continue;
      counts[bet.type]++;
      total++;
      if (type === 'all' || bet.type === type) rows.push({ bet, source });
    }
  }
  const { value } = SORTS[sort];
  rows.sort((a, b) => value(b.bet) - value(a.bet) || b.bet.ev - a.bet.ev);
  return { rows, counts, total };
}

/** 直前の更新では条件に届いていなかった馬券。 */
export function newlyMatched(before, after) {
  if (!before) return new Set();
  return new Set([...after].filter((id) => !before.has(id)));
}

const pad = (n) => String(n).padStart(2, '0');
const jst = (time) => new Date(time + 9 * 3600_000).toISOString();
export const todayJst = (now = Date.now()) => jst(now).slice(0, 10).replace(/-/g, '');
export const dayAfter = (date) => todayJst(startTime({ date }, '12:00') + 86400_000);

/** 発走時刻(UTC のミリ秒)。 */
export function startTime(race, clock) {
  if (!race || !clock) return null;
  const [h, m] = clock.split(':').map(Number);
  return Date.UTC(+race.date.slice(0, 4), +race.date.slice(4, 6) - 1, +race.date.slice(6), h - 9, m);
}

/** 出馬表にある発走時刻。分からないときの並べ方には、おおよその時刻(1R が 10 時、以後 30 分ごと)を使う。 */
export const startOf = (race, cards) => startTime(race, cards[raceId(race)]?.info?.start);
const begins = (race, cards) => startOf(race, cards) ?? startTime(race, '10:00') + (race.number - 1) * 30 * 60_000;
export const inOrder = (races, cards) => [...races].sort((a, b) => begins(a, cards) - begins(b, cards) || a.track - b.track);

/** 発走したか、中止になったか。発走時刻が分からないレースは、早まって「発走した」と言わないよう 1 時間の余裕を見る。 */
export function isOver(race, cards, now = Date.now()) {
  const margin = startOf(race, cards) ? 60_000 : 3600_000;
  return begins(race, cards) + margin < now || Boolean(cards[raceId(race)]?.cancelled);
}

/** 次に発走するレース。すべて終わっていれば最後のレース。 */
export function nextRace(races, cards, now = Date.now()) {
  const list = inOrder(races, cards);
  return list.find((r) => !isOver(r, cards, now)) ?? list.at(-1) ?? null;
}

/** 発走順で step だけ前後のレース。端なら null。race が一覧に無くても(日付が変わったあとの前日のレースなど)、時刻の順で決める。 */
export function neighbor(races, cards, race, step) {
  const list = inOrder([...races.filter((r) => !sameRace(r, race)), race], cards);
  return list[list.indexOf(race) + step] ?? null;
}

/** その日のレースがすべて終わったか。レースが 1 つも分からない日は、まだとみなす。 */
export function isDone(date, races, cards, now = Date.now()) {
  const mine = races.filter((r) => r.date === date);
  return mine.length > 0 && mine.every((r) => isOver(r, cards, now));
}

/** 1 日分のレース表。列は競馬場、行はレース番号で、無いところは null。 */
export function raceTable(races, date) {
  const mine = races.filter((r) => r.date === date);
  const each = (key) => [...new Set(mine.map((r) => r[key]))].sort((a, b) => a - b);
  const tracks = each('track');
  return { tracks, rows: each('number').map((number) => tracks.map((track) => mine.find((r) => r.track === track && r.number === number) ?? null)) };
}

/** 裏で次に調べるレース。due はレースごとの「次に調べてよい時刻」。発走が近いレース、まだ調べていないレース、待たせているレースの順に選ぶ。 */
export function nextToScan(races, due, cards, now = Date.now()) {
  const at = (r) => due.get(raceId(r)) ?? 0;
  const near = (r) => Number(scanDelay(r, cards, now) < 300_000);
  return races.filter((r) => at(r) <= now && !isOver(r, cards, now)).sort((a, b) => near(b) - near(a) || at(a) - at(b))[0] ?? null;
}
/** 裏で調べ直す間隔。発走 30 分前からは 1 分、買い目を決める直前は 20 秒、それまでは 5 分(JRA-VAN 側の更新が 7〜12 分ごとなので十分)。 */
export function scanDelay(race, cards, now = Date.now()) {
  const left = begins(race, cards) - now;
  return left < 5 * 60_000 ? 20_000 : left < 30 * 60_000 ? 60_000 : 300_000;
}

/** 裏で調べたオッズのうち、まとめて見せてよい新しさのもの。更新に失敗し続けたレースや、画面を閉じていた間のものは外す。 */
export const isFresh = (board, now = Date.now()) => now - board.at < 10 * 60_000;

const FIELD_KEYS = ['win', 'top2', 'top3'];
const isBlank = (p) => !p || FIELD_KEYS.every((f) => p[f] == null);
const sameName = (a, b) => a.startsWith(b) || b.startsWith(a); // 長い馬名は途中で切られていることがある

/**
 * 出馬表の馬に予想を当てはめる。別のレースの予想らしいときは blocked にして計算を止める。
 * confirmed は、馬名を見比べて同じレースだと確かめられたかどうか。
 */
export function matchHorses(listed, predicted) {
  const by = new Map(predicted.map((h) => [h.num, h]));
  const problems = [];
  const horses = listed.map((h) => {
    const p = by.get(h.num);
    return { ...h, name: h.name ?? p?.name ?? null, mark: p?.mark ?? null, win: p?.win ?? null, top2: p?.top2 ?? null, top3: p?.top3 ?? null };
  });
  const compared = listed.filter((h) => h.name && by.get(h.num)?.name);
  const wrong = compared.filter((h) => !sameName(h.name, by.get(h.num).name));
  if (wrong.length && wrong.length >= compared.length / 3) {
    return { horses, blocked: true, confirmed: false, problems: [`予想と出馬表の馬名が${wrong.length}頭で違います。別のレースの予想と判断し、計算を止めました`] };
  }
  if (wrong.length) problems.push(`馬名が合わない馬がいます: ${wrong.map((h) => `${h.num}番`).join('・')}`);
  const missing = listed.filter((h) => !h.scratched && isBlank(by.get(h.num))).map((h) => `${h.num}番`);
  if (missing.length) problems.push(`予想に無い馬は的中率 0 として計算しています: ${missing.join('・')}`);
  const extra = predicted.filter((h) => !listed.some((x) => x.num === h.num)).map((h) => `${h.num}番`);
  if (extra.length) problems.push(`出馬表に無い馬の予想は使っていません: ${extra.join('・')}`);
  const gone = listed.filter((h) => h.scratched).map((h) => `${h.num}番`);
  if (gone.length) problems.push(`取消・除外: ${gone.join('・')}(残りの馬で確率を配分し直しています)`);
  return { horses, blocked: false, confirmed: compared.length >= 3, problems };
}

/** 更新に失敗した券種だけ、直前のオッズを時刻付きで残す。 */
export function keepLastGood(previous, next) {
  if (!previous || raceId(previous.race) !== raceId(next.race)) return { ...next, stale: {} };
  const merged = { ...next, odds: { ...next.odds }, times: { ...next.times }, stale: {} };
  for (const type of Object.keys(next.failed)) {
    if (!previous.odds[type]) continue;
    merged.odds[type] = previous.odds[type];
    merged.times[type] = previous.times[type];
    merged.stale[type] = next.failed[type];
  }
  if (!merged.horses.length) merged.horses = previous.horses;
  merged.info ??= previous.info;
  return merged;
}

/** オッズの状態: 発売前 / 前日 / 発売中 / 確定 */
export function oddsState(snapshot) {
  const times = Object.values(snapshot.times);
  if (!times.length) return 'before';
  if (times.every((t) => t.final)) return 'final';
  return times.some((t) => t.previousDay) ? 'previousDay' : 'live';
}

/** 次に取りに行くまでの秒数。発走 10 分前からは短くし、確定後は止める(null)。 */
export function nextDelay({ setting, state, start, now = Date.now() }) {
  if (state === 'final') return null;
  if (!start) return setting;
  if (now > start + 20 * 60_000) return null;
  return start - now < 10 * 60_000 ? Math.min(setting, 20) : setting;
}

/** 直前のオッズとの比較(単勝などの数字、複勝・ワイドの下限)。上がれば 1、下がれば -1。 */
export function direction(before, after) {
  const x = Array.isArray(before) ? before[0] : before;
  const y = Array.isArray(after) ? after[0] : after;
  return !(x > 0) || !(y > 0) || x === y ? 0 : y > x ? 1 : -1;
}

/** 表示しているオッズの時刻。JRA-VAN の発表時刻が無ければ(締め切り後など)取得した時刻。 */
export function oddsClock({ snapshot, fetchedAt }, type) {
  const times = snapshot?.times ?? {};
  return (times[type] ?? Object.values(times)[0])?.clock ?? (fetchedAt ? clockJst(fetchedAt) : null);
}

/** 発走まで 1 時間を切っているのに、届いたオッズが何分前のものか。 */
function minutesLate({ race, snapshot }, now) {
  const time = snapshot?.times.win;
  const left = startTime(race, snapshot?.info?.start) - now;
  if (!time?.clock || time.final || time.previousDay || !(left > 0 && left < 3600_000)) return 0;
  return Math.floor((now - startTime(race, time.clock)) / 60_000);
}
/** 何分前のオッズなら古いとみなすか。JRA-VAN の更新は、その競馬場で次に発走するレースが最長 2 分、ほかのレースは最長 12 分ごと。 */
function lateLimit({ race, cards }, now) {
  const waiting = Object.values(cards).some((c) => c.race.date === race.date && c.race.track === race.track && c.race.number < race.number && !isOver(c.race, cards, now));
  return waiting ? 14 : 5;
}

/** 直前モデルで★の付いた馬の番号。 */
export const starsOf = (board) => (board?.live?.slips ?? []).filter((x) => x.type === 'place').map((x) => x.num);
/** もうすぐ発走する、直前モデルの買い目があるレース(発走順)。 */
export const starsSoon = ({ boards, cards }, now = Date.now()) => inOrder([...(boards?.values() ?? [])]
  .filter((x) => starsOf(x).length && isFresh(x, now) && ['now', 'last'].includes(phaseOf(startOf(x.race, cards), now, READY))).map((x) => x.race), cards);

/** ブラウザのタブに出す題名。ほかの作業をしていても、買い目があると分かるように。 */
export function titleOf(state, now = Date.now()) {
  const [race] = starsSoon(state, now);
  return race ? `★${raceLabel(race)} 複勝${starsOf(state.boards.get(raceId(race))).join('・')}` : '期待値ボード';
}

/** 画面の上に出す注意。古い数字や欠けた数字を、最新のように見せないためのもの。 */
export function noticesOf(state, now = Date.now()) {
  const { race, snapshot, error, matched, prediction, cards, races } = state;
  const out = [];
  const add = (bad, text, action) => out.push({ bad, text, ...(action && { action }) });
  if (state.scope !== 'all') {
    for (const other of starsSoon(state, now).filter((r) => !sameRace(r, race))) {
      out.push({ good: true, text: `★ ${raceLabel(other)}(${cards[raceId(other)].info.start}発走)に買い目があります。`, action: 'open', race: other });
    }
  }
  if (error) {
    add(true, snapshot && Object.keys(snapshot.odds).length
      ? `オッズを更新できていません。いま出ているのは ${oddsClock(state, 'win')} 時点の数字です。${error.message}`
      : `オッズを取得できません。${error.message}`, error.setup ? 'setup' : error.code === 'missing' ? 'install' : null);
  } else if (race && minutesLate(state, now) >= lateLimit(state, now)) {
    add(false, `JRA-VAN から届いているオッズが ${minutesLate(state, now)}分前のものです。買う前に JRA の画面でも確かめてください。`);
  }
  if (race && isOver(race, cards, now)) {
    const next = nextRace(races, cards, now);
    const cancelled = cards[raceId(race)]?.cancelled;
    add(cancelled, `${raceLabel(race)}は${cancelled ? '中止になりました' : '発走しました'}。`, next && !isOver(next, cards, now) ? 'next' : null);
  }
  // 同じ理由で失敗した券種はまとめる
  const groups = new Map();
  for (const [type, reason] of Object.entries(snapshot?.failed ?? {})) {
    const key = `${type in snapshot.stale ? oddsClock(state, type) : ''}|${reason}`;
    groups.set(key, [...(groups.get(key) ?? []), TYPES[type].label]);
  }
  for (const [key, labels] of groups) {
    const [clock, reason] = [key.slice(0, key.indexOf('|')), key.slice(key.indexOf('|') + 1)];
    add(false, clock
      ? `${labels.join('・')}は更新できず、${clock} 時点の数字のままです。(${reason})`
      : `${labels.join('・')}を読めないので、計算に入っていません。(${reason})`);
  }
  if (snapshot?.unread) add(false, `数字として読めなかったオッズが ${snapshot.unread}点あり、計算に入っていません。`);
  if (matched) for (const text of matched.problems) add(matched.blocked, `${text}。`);
  if (matched && !matched.blocked) for (const text of prediction?.warnings ?? []) add(false, `${text}。`);
  return out;
}

export const dateLabel = (d) => {
  const day = '日月火水木金土'[new Date(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}T00:00:00Z`).getUTCDay()];
  return `${+d.slice(4, 6)}/${+d.slice(6)}(${day})`;
};
export const clockJst = (time) => {
  const d = jst(time);
  return `${pad(+d.slice(11, 13))}:${d.slice(14, 16)}`;
};
