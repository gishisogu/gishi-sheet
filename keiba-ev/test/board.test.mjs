import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  dateLabel, direction, keepLastGood, matchHorses, newlyMatched, nextDelay, oddsState, pickBets, raceCandidates,
  startTime, todayJst,
} from '../public/lib/board.js';
import { formatDuration, formatEv, formatOdds, formatProb } from '../public/lib/format.js';

const bet = (type, key, prob, odds, growth) => ({ type, key, prob, odds, ev: prob * odds, growth });
const bets = [bet('win', '4', 0.4, 2.9, 0.012), bet('win', '2', 0.2, 3, 0), bet('trifecta', '5-8-9', 0.00002, 236041.8, 0.00001), bet('trio', '2-4-15', 0.05, 24.7, 0.001)];

test('条件に合う馬券を選び、並べ替え、券種ごとに数える', () => {
  const all = pickBets(bets, {});
  assert.deepEqual(all.rows.map((b) => b.key), ['4', '2-4-15', '5-8-9'], '資金効率では大穴が下に来る');
  assert.equal(all.counts.win, 1);
  assert.equal(all.total, 3);
  assert.equal(pickBets(bets, { sort: 'ev' }).rows[0].key, '5-8-9');
  assert.deepEqual(pickBets(bets, { minProb: 0.01 }).rows.map((b) => b.key), ['4', '2-4-15']);
  const only = pickBets(bets, { type: 'trio' });
  assert.deepEqual([only.rows.length, only.total], [1, 3]);
  assert.equal(pickBets([{ ...bets[1], ev: 1 }], {}).total, 1, 'ちょうど 100% も含む');
});

test('新しく条件を満たした馬券だけに印を付ける', () => {
  assert.deepEqual([...newlyMatched(new Set(['a']), new Set(['a', 'b']))], ['b']);
  assert.equal(newlyMatched(null, new Set(['a'])).size, 0, '最初の読み込みでは付けない');
});

const meetings = [
  { date: '20261226', track: 6, meeting: 5, day: 7, token: 'x' }, { date: '20261226', track: 9, meeting: 5, day: 7, token: 'x' },
  { date: '20261227', track: 6, meeting: 5, day: 8, token: 'x' },
];
test('本文と URL から、日付付きのレースの候補を出す', () => {
  const race = (number, day = 7) => ({ date: day === 7 ? '20261226' : '20261227', track: 6, meeting: 5, day, number });
  const today = '20261226';
  assert.deepEqual(raceCandidates({ shortId: '202606050712' }, meetings, today), [race(12)]);
  assert.deepEqual(raceCandidates({ track: 6, number: 11, date: '20261227' }, meetings, today), [race(11, 8)]);
  assert.deepEqual(raceCandidates({ track: 6, number: 11 }, meetings, '20261227'), [race(11, 8)], '過ぎた開催は選ばない');
  assert.deepEqual(raceCandidates({ track: 6, number: 11, date: '20261225' }, meetings, today), [race(11)], '投稿日しか無いときは次の開催');
  assert.deepEqual(raceCandidates({ shortId: '202606050712', track: 6, number: 11 }, meetings, today), [race(11), race(12)], '食い違えば本文を先に、両方返す');
  assert.deepEqual(raceCandidates({ shortId: '202606050712', track: 6, number: 12 }, meetings, today), [race(12)]);
  assert.deepEqual(raceCandidates({ shortId: '202605050712' }, meetings, today), [], '開催の無い競馬場');
  assert.deepEqual(raceCandidates({}, meetings, today), []);
  assert.deepEqual(raceCandidates({ shortId: '202606050712', date: '20261226' }, [], today), [race(12)], '開催一覧を読めなくても決められる');
});

test('別のレースの予想は当てはめない', () => {
  const listed = ['ノヴァヴェローチェ', 'オンユアマークス', 'デアグランツ', 'ショウナンガレオン'].map((name, i) => ({ num: i + 1, frame: i + 1, name, scratched: false }));
  const pred = (names) => names.map((name, i) => ({ num: i + 1, name, win: 0.25, top2: null, top3: null }));
  assert.equal(matchHorses(listed, pred(['ベツノウマ', 'タニンノソラニ', 'デアグランツ', 'ショウナンガレオン'])).blocked, true);
  const ok = matchHorses(listed, pred(['ノヴァヴェロー', 'オンユアマーク', 'デアグランツ']));
  assert.equal(ok.blocked, false, '途中で切れた馬名は同じ馬とみなす');
  assert.equal(ok.confirmed, true);
  assert.equal(matchHorses(listed, pred([null, null, null, null])).confirmed, false, '馬名が無ければ確かめられない');
  assert.match(ok.problems.join(), /予想に無い馬.*4番/);
  assert.equal(ok.horses[3].win, null);
  const gone = matchHorses(listed.map((h) => ({ ...h, scratched: h.num === 2 })), pred(listed.map((h) => h.name)));
  assert.match(gone.problems.join(), /取消・除外: 2番/);
});

test('一部の更新に失敗したら、その券種だけ直前の値を残して印を付ける', () => {
  const race = { date: '20261226', number: 11 };
  const old = { race, info: {}, horses: [{ num: 1 }], odds: { win: { 1: 2 }, trio: { a: 9 } }, times: { win: { clock: '10:00' }, trio: { clock: '10:00' } }, failed: {} };
  const next = { race, info: {}, horses: [{ num: 1 }], odds: { win: { 1: 3 } }, times: { win: { clock: '10:01' } }, failed: { trio: '混雑' } };
  const merged = keepLastGood(old, next);
  assert.equal(merged.odds.win[1], 3);
  assert.deepEqual(merged.odds.trio, { a: 9 });
  assert.deepEqual(merged.stale, { trio: '混雑' });
  assert.equal(merged.times.trio.clock, '10:00');
  assert.equal(keepLastGood(old, { ...next, race: { ...race, number: 12 } }).odds.trio, undefined, '違うレースの値は残さない');
});

test('更新の間隔: 発走が近づくと短く、確定したら止める', () => {
  const start = startTime({ date: '20261226' }, '15:45');
  assert.equal(new Date(start).toISOString(), '2026-12-26T06:45:00.000Z');
  const at = (minutes, extra) => nextDelay({ setting: 60, state: 'live', start, now: start + minutes * 60_000, ...extra });
  assert.equal(at(-60), 60);
  assert.equal(at(-5), 30);
  assert.equal(at(-5, { setting: 20 }), 20);
  assert.equal(at(3), 30, '締切後も確定までは見に行く');
  assert.equal(at(30), null);
  assert.equal(at(3, { state: 'final' }), null);
});

test('オッズの状態と変化の向き', () => {
  const t = (x) => ({ final: false, previousDay: false, ...x });
  assert.equal(oddsState({ times: {} }), 'before');
  assert.equal(oddsState({ times: { a: t({ final: true }), b: t({ final: true }) } }), 'final');
  assert.equal(oddsState({ times: { a: t({ final: true }), b: t() } }), 'live');
  assert.equal(oddsState({ times: { a: t({ previousDay: true }) } }), 'previousDay');
  assert.deepEqual([direction(2, 3), direction([2, 3], [1.9, 3]), direction(2, 2), direction(undefined, 2)], [1, -1, 0, 0]);
});

test('日付と数字の表示', () => {
  assert.equal(todayJst(Date.UTC(2026, 11, 25, 18, 20)), '20261226');
  assert.equal(dateLabel('20261226'), '12/26(土)');
  assert.deepEqual([2.9, 1945, 35406.2, 999999.9, undefined].map(formatOdds), ['2.9', '1,945.0', '35,406', '99万超', '–']);
  assert.deepEqual([0.234, 0.0123, 0.0042, 0.00042, 0.000001, 0].map(formatProb), ['23.4%', '1.2%', '0.42%', '0.042%', '0.001%未満', '0%']);
  assert.deepEqual([1, 1.2899, 28.7].map(formatEv), ['100%', '128%', '2,870%']);
  assert.deepEqual([30_000, 12 * 60_000, 747 * 60_000, 5 * 86400_000].map(formatDuration), ['1分以内', '12分', '12時間27分', '5日']);
});
