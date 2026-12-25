// 画面の裏側の判断。どのレースか、どの予想を当てはめてよいか、どの馬券を見せるか。

import { TYPES, TYPE_KEYS } from './engine.js';
import { parseShortId } from './jra.js';

export const SORTS = {
  growth: { label: 'おすすめ順', value: (b) => b.growth },
  ev: { label: '期待値が高い順', value: (b) => b.ev },
  prob: { label: '当たりやすい順', value: (b) => b.prob },
  odds: { label: 'オッズが高い順', value: (b) => b.odds },
};

export const betId = (b) => `${b.type}:${b.key}`;

/** 期待値と的中率の条件に合う馬券を選び、券種ごとの点数も数える。 */
export function pickBets(bets, { type = 'all', minEv = 1, minProb = 0, sort = 'growth' }) {
  const matched = bets.filter((b) => b.ev >= minEv && b.prob >= minProb);
  const counts = Object.fromEntries(TYPE_KEYS.map((t) => [t, 0]));
  for (const b of matched) counts[b.type]++;
  const { value } = SORTS[sort];
  const rows = matched.filter((b) => type === 'all' || b.type === type)
    .sort((a, b) => value(b) - value(a) || b.ev - a.ev);
  return { rows, counts, total: matched.length };
}

/** 直前の更新では条件に届いていなかった馬券。 */
export function newlyMatched(before, after) {
  if (!before) return new Set();
  return new Set([...after].filter((id) => !before.has(id)));
}

const pad = (n) => String(n).padStart(2, '0');
const jst = (time) => new Date(time + 9 * 3600_000).toISOString();
export const todayJst = (now = Date.now()) => jst(now).slice(0, 10).replace(/-/g, '');

/** 発走時刻(UTC のミリ秒)。 */
export function startTime(race, clock) {
  if (!race || !clock) return null;
  const [h, m] = clock.split(':').map(Number);
  return Date.UTC(+race.date.slice(0, 4), +race.date.slice(4, 6) - 1, +race.date.slice(6), h - 9, m);
}

/**
 * 予想がどのレースのものか、候補を確からしい順に返す。
 * ページ本文の「中山11R」と、URL の 12 桁(年+場+回+日+R)の両方を見る。食い違えば 2 つ返す。
 */
export function raceCandidates(hint, meetings, today = todayJst()) {
  const out = [];
  const add = (m, number) => {
    if (!m || out.some((r) => r.date === m.date && r.track === m.track && r.number === number)) return;
    out.push({ date: m.date, track: m.track, meeting: m.meeting, day: m.day, number });
  };
  if (hint.track && hint.number) {
    // 本文の日付は記事の投稿日のこともあるので、合う開催が無ければ次の開催とみなす
    const here = meetings.filter((m) => m.track === hint.track);
    add(here.find((m) => m.date === hint.date) ?? here.find((m) => m.date >= today), hint.number);
  }
  const short = parseShortId(hint.shortId);
  if (short) {
    const listed = meetings.find((m) => m.date.startsWith(short.year) && m.track === short.track
      && m.meeting === short.meeting && m.day === short.day);
    // 開催一覧を読めなかったときは、本文の日付で補う
    add(listed ?? (!meetings.length && hint.date?.startsWith(short.year) ? { ...short, date: hint.date } : null), short.number);
  }
  return out;
}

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
  if (!previous || JSON.stringify(previous.race) !== JSON.stringify(next.race)) return { ...next, stale: {} };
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
  return start - now < 10 * 60_000 ? Math.min(setting, 30) : setting;
}

/** 直前のオッズとの比較(単勝などの数字、複勝・ワイドの下限)。上がれば 1、下がれば -1。 */
export function direction(before, after) {
  const x = Array.isArray(before) ? before[0] : before;
  const y = Array.isArray(after) ? after[0] : after;
  return !(x > 0) || !(y > 0) || x === y ? 0 : y > x ? 1 : -1;
}

/** 表示しているオッズの時刻。JRA の表示時刻が読めなければ取得した時刻。 */
export function oddsClock({ snapshot, fetchedAt }, type) {
  const times = snapshot?.times ?? {};
  return (times[type] ?? Object.values(times)[0])?.clock ?? (fetchedAt ? clockJst(fetchedAt) : null);
}

/** 画面の上に出す注意。古い数字や欠けた数字を、最新のように見せないためのもの。 */
export function noticesOf(state) {
  const { snapshot, error, needKey, matched, prediction } = state;
  const out = [];
  const add = (bad, text) => out.push({ bad, text });
  if (needKey) add(true, `合言葉が${state.settings.key ? '違います' : '必要です'}。「設定」で入力してください。`);
  else if (error) {
    add(true, snapshot
      ? `オッズを更新できていません。いま出ているのは ${oddsClock(state, 'win')} 時点の数字です。(${error})`
      : `オッズを取得できません。(${error})`);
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
