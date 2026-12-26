import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  dateLabel, dayAfter, direction, isDone, isOver, keepLastGood, matchHorses, neighbor, newlyMatched, nextDelay, nextRace, nextToScan, noticesOf,
  oddsState, pickBets, raceTable, scanDelay, starsSoon, startTime, titleOf, todayJst,
} from '../public/lib/board.js';
import { formatDuration, formatEv, formatOdds, formatProb } from '../public/lib/format.js';
import { raceId } from '../public/lib/race.js';

const bet = (type, key, prob, odds, growth) => ({ type, key, prob, odds, ev: prob * odds, growth });
const bets = [bet('win', '4', 0.4, 2.9, 0.012), bet('win', '2', 0.2, 3, 0), bet('trifecta', '5-8-9', 0.00002, 236041.8, 0.00001), bet('trio', '2-4-15', 0.05, 24.7, 0.001)];

test('条件に合う馬券を選び、並べ替え、券種ごとに数える', () => {
  const keys = (options) => pickBets([{ bets }], options).rows.map((r) => r.bet.key);
  const all = pickBets([{ bets }], {});
  assert.deepEqual(keys({}), ['4', '2-4-15', '5-8-9'], 'おすすめ順では大穴が下に来る');
  assert.equal(all.counts.win, 1);
  assert.equal(all.total, 3);
  assert.equal(keys({ sort: 'ev' })[0], '5-8-9');
  assert.deepEqual(keys({ minProb: 0.01 }), ['4', '2-4-15']);
  const only = pickBets([{ bets }], { type: 'trio' });
  assert.deepEqual([only.rows.length, only.total], [1, 3]);
  assert.equal(pickBets([{ bets: [{ ...bets[1], ev: 1 }] }], {}).total, 1, 'ちょうど 100% も含む');
});

test('何レース分でも 1 つの一覧にまとめて並べ、どのレースのものか分かる', () => {
  const [a, b] = [{ id: 'a', bets: [bets[0], bets[1]] }, { id: 'b', bets: [bets[3], bet('win', '7', 0.3, 5, 0.05)] }];
  const found = pickBets([a, b], {});
  assert.deepEqual(found.rows.map((r) => [r.source.id, r.bet.key]), [['b', '7'], ['a', '4'], ['b', '2-4-15']]);
  assert.equal(found.counts.win, 2);
  assert.equal(found.total, 3);
});

test('新しく条件を満たした馬券だけに印を付ける', () => {
  assert.deepEqual([...newlyMatched(new Set(['a']), new Set(['a', 'b']))], ['b']);
  assert.equal(newlyMatched(null, new Set(['a'])).size, 0, '最初の読み込みでは付けない');
});

const race = (track, number, date = '20261226') => ({ date, track, number });
const card = (r, start, cancelled = false) => [raceId(r), { race: r, info: { start }, horses: [], cancelled }];
const at = (clock) => startTime({ date: '20261226' }, clock);

test('次に発走するレースを選ぶ。中止と発走済みは飛ばす', () => {
  const [n10, h11, n11] = [race(6, 10), race(9, 11), race(6, 11)];
  const cards = Object.fromEntries([card(n10, '15:05'), card(h11, '15:30'), card(n11, '15:45')]);
  const next = (clock, from = cards) => nextRace([n11, h11, n10], from, at(clock));
  assert.deepEqual([next('09:00'), next('15:05'), next('15:07'), next('15:40')], [n10, n10, h11, n11]);
  assert.deepEqual(next('17:00'), n11, '全部終わったら最後のレース');
  assert.deepEqual(next('15:07', { ...cards, ...Object.fromEntries([card(h11, '15:30', true)]) }), n11);
  assert.equal(nextRace([], cards), null);
  assert.deepEqual(nextRace([race(6, 9), race(6, 1), race(6, 1, '20261227')], {}, at('11:05')), race(6, 9), '出馬表が読めなくても、おおよその時刻で選ぶ');
  assert.deepEqual([isOver(race(6, 12), {}, at('16:20')), isOver(race(6, 1), {}, at('11:05'))], [false, true], '発走時刻が分からなければ余裕を見る');
});

test('レースを選ぶ表と、発走順で前後のレース', () => {
  const [n10, h11, n11, n1] = [race(6, 10), race(9, 11), race(6, 11), race(6, 1, '20261227')];
  const cards = Object.fromEntries([card(n10, '15:05'), card(h11, '15:30'), card(n11, '15:45'), card(n1, '09:50')]);
  const races = [n1, n11, h11, n10];
  assert.deepEqual(raceTable(races, '20261226'), { tracks: [6, 9], rows: [[n10, null], [n11, h11]] }, '列は競馬場、行はレース番号');
  assert.deepEqual(raceTable(races, '20261228'), { tracks: [], rows: [] });
  const step = (r, by) => neighbor(races, cards, r, by);
  assert.deepEqual([step(n10, -1), step(n10, 1), step(h11, 1), step(n11, 1), step(n1, 1)], [null, h11, n11, n1, null], '最後のレースの次は、あすの最初のレース');
  assert.deepEqual(step(race(9, 12, '20261225'), 1), n10, '日付が変わったあとも、きょうのレースへ進める');
  assert.deepEqual(['16:00', '15:40'].map((clock) => isDone('20261226', races, cards, at(clock))), [true, false]);
  assert.equal(isDone('20261228', races, cards, at('16:00')), false, '開催が分からない日は、終わったと言わない');
});

test('裏で調べる順番: 発走が近いレースが先、次にまだのレース、あとは待たせている順。発走が近いほど短い間隔で調べ直す', () => {
  const [near, far, last, done] = [race(9, 11), race(6, 12), race(9, 12), race(6, 9)];
  const cards = Object.fromEntries([card(near, '15:30'), card(far, '16:25'), card(last, '16:30'), card(done, '14:35')]);
  const now = at('15:10');
  const pick = (due) => nextToScan([done, far, last, near], new Map(Object.entries(due).map(([id, seconds]) => [id, now + seconds * 1000])), cards, now);
  const [a, b, c] = [raceId(near), raceId(far), raceId(last)];
  assert.deepEqual([pick({}), pick({ [a]: -1, [b]: -500 })], [near, near], '発走 30 分前からは、ほかを待たせてでも先に調べる');
  assert.deepEqual(pick({ [a]: 10 }), far, 'どちらもまだなら、発走の早い順');
  assert.deepEqual(pick({ [a]: 10, [b]: -500 }), last);
  assert.deepEqual(pick({ [a]: 10, [b]: -10, [c]: -20 }), last);
  assert.equal(pick({ [a]: 10, [b]: 20, [c]: 20 }), null);
  assert.deepEqual([near, far].map((r) => scanDelay(r, cards, now)), [60_000, 300_000]);
  assert.equal(scanDelay(near, cards, at('15:26')), 20_000, '買い目を決める前後は 20 秒ごと');
});

test('★のあるレースは、発走 10 分前から題名と知らせに出す', () => {
  const [near, far] = [race(9, 11), race(6, 12)];
  const cards = Object.fromEntries([card(near, '15:30'), card(far, '16:25')]);
  const board = (r, clock) => [raceId(r), { race: r, at: at(clock), live: { slips: [{ type: 'place', num: 7 }, { type: 'exacta', num: 7, others: [1] }, { type: 'place', num: 3 }] } }];
  const state = (clock) => ({ race: far, races: [near, far], cards, snapshot: null, boards: new Map([board(near, clock), board(far, clock)]) });
  assert.deepEqual([starsSoon(state('15:18'), at('15:19')), titleOf(state('15:18'), at('15:19'))], [[], '期待値ボード']);
  assert.deepEqual([starsSoon(state('15:20'), at('15:21')), titleOf(state('15:20'), at('15:21'))], [[near], '★阪神11R 複勝7・3']);
  assert.deepEqual(starsSoon(state('15:10'), at('15:21')), [], '古いオッズのものは出さない');
  assert.deepEqual(starsSoon(state('15:30'), at('15:31')), []);
  const [notice] = noticesOf(state('15:20'), at('15:21'));
  assert.deepEqual([notice.good, notice.text, notice.action, notice.race], [true, '★ 阪神11R(15:30発走)に買い目があります。', 'open', near]);
  assert.deepEqual(noticesOf({ ...state('15:20'), race: near }, at('15:21')).filter((x) => x.good), [], 'いま見ているレースのことは知らせない');
  assert.deepEqual(noticesOf({ ...state('15:20'), scope: 'all' }, at('15:21')).filter((x) => x.good), [], '全レースの一覧には、もう出ている');
});

test('注意: 古いオッズ、発走後、取得の失敗を黙っていない', () => {
  const r = race(6, 11);
  const info = { start: '15:45' };
  const snapshot = { race: r, info, horses: [], odds: { win: { 1: 2 } }, times: { win: { clock: '15:20', final: false, previousDay: false } }, failed: {}, stale: {}, unread: 0 };
  const state = { race: r, snapshot, races: [r, race(6, 12)], cards: Object.fromEntries([card(r, '15:45'), card(race(6, 12), '16:25')]), fetchedAt: at('15:21') };
  const texts = (clock, change) => noticesOf({ ...state, ...change }, at(clock));
  assert.deepEqual(texts('15:24'), []);
  assert.match(texts('15:28')[0].text, /8分前のもの/);
  const waiting = { cards: { ...state.cards, ...Object.fromEntries([card(race(6, 10), '15:30')]) } };
  assert.deepEqual(texts('15:28', waiting), [], 'その競馬場の次のレースでなければ、JRA-VAN の更新は 7〜12 分ごと');
  assert.match(texts('15:35', waiting)[0].text, /15分前のもの/);
  const over = texts('15:50');
  assert.deepEqual([over.length, over[0].action, over[0].text], [1, 'next', '中山11Rは発走しました。']);
  assert.equal(texts('15:50', { races: [r] })[0].action, undefined, '次のレースが無ければ案内しない');
  assert.equal(texts('15:50', { races: [r, race(6, 1, '20261227')] })[0].action, 'next', 'あすの開催があれば、そこへ案内する');
  const error = Object.assign(new Error('利用キーが設定されていません。'), { setup: true });
  const [failed] = texts('15:21', { error });
  assert.deepEqual([failed.bad, failed.action], [true, 'setup']);
  assert.match(failed.text, /いま出ているのは 15:20 時点の数字です。利用キー/);
  assert.match(texts('15:21', { error, snapshot: null })[0].text, /^オッズを取得できません。利用キー/);
  assert.equal(texts('15:21', { error: Object.assign(new Error('入っていません。'), { code: 'missing' }) })[0].action, 'install');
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
  const race = { date: '20261226', track: 6, number: 11 };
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
  assert.equal(at(-5), 20);
  assert.equal(at(3), 20, '締切後も確定までは見に行く');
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
  assert.deepEqual([dayAfter('20261226'), dayAfter('20261231')], ['20261227', '20270101']);
  assert.deepEqual([2.9, 1945, 35406.2, 999999.9, undefined].map(formatOdds), ['2.9', '1,945.0', '35,406', '99万超', '–']);
  assert.deepEqual([0.234, 0.0123, 0.0042, 0.00042, 0.000001, 0].map(formatProb), ['23.4%', '1.2%', '0.42%', '0.042%', '0.001%未満', '0%']);
  assert.deepEqual([1, 1.2899, 28.7].map(formatEv), ['100%', '128%', '2,870%']);
  assert.deepEqual([30_000, 12 * 60_000, 747 * 60_000, 5 * 86400_000].map(formatDuration), ['1分以内', '12分', '12時間27分', '5日']);
});
