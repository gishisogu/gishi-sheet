import assert from 'node:assert/strict';
import { test } from 'node:test';
import { frameOf } from '../public/lib/engine.js';
import { PARTS, buildForm, looksRight, nudgesOf, readResults } from '../public/lib/form.js';
import { createGather, isCurrent, isUsable } from '../public/lib/gather.js';
import { MODEL, RIVAL, liveModel } from '../public/lib/live.js';
import { weeksOf } from '../public/lib/past.js';
import { dayRecords } from './jvdata.mjs';
import { makeMarket, videoField } from './market.mjs';
import { weekResults } from './year.mjs';

const near = (a, b, within, note) => assert.ok(Math.abs(a - b) <= within, `${note ?? ''} ${a} ≠ ${b}`);
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const NAMES = Array.from({ length: 8 }, (_, i) => `${i + 1}番の馬`);
/** 着順どおりに並べた runners を持つレース。times は 1 着からの走破タイム(0 は最後まで走らなかった馬)、ids は同じ順の馬。 */
const raceOf = (date, ids, times, { track = 6, surface = 0, distance = 2000, level = 1 } = {}) => ({
  date, track, number: 11, surface, distance, level, runners: ids.map((id, i) => ({ id, jockey: `J${i}`, time: times[i], odds: 5 })),
});

test('成績のデータから、走った馬だけを着順に読む', () => {
  const race = { date: '20261220', track: 9, number: 7 };
  const [read, ...rest] = readResults(Buffer.concat([
    dayRecords(race, {
      names: NAMES, scratched: [2], distance: 1400, track: 24, cls: '010',
      horse: (num) => ({ id: `202210000${num}`, sex: num === 3 ? 2 : 1, age: num + 2, load: 54.5, jockey: `0100${num}`, order: [4, 0, 1, 3, 0, 2, 5, 6][num - 1], time: num === 5 ? 0 : 84.5 + num / 10, odds: num === 2 ? 0 : num * 3.1 }),
    }),
    dayRecords({ ...race, track: 44 }, { names: NAMES, horse: () => ({ order: 1, time: 90, odds: 2 }) }), dayRecords({ ...race, number: 8 }, { names: NAMES }),
  ]));
  assert.deepEqual(rest, [], '地方競馬と、まだ走っていないレースは入れない');
  assert.deepEqual([read.date, read.track, read.number, read.surface, read.distance, read.level], ['20261220', 9, 7, 1, 1400, 3]);
  assert.equal(read.runners.map((x) => x.id.slice(-1)).join(''), '3641785', '取り消した馬は除き、最後まで走らなかった馬は後ろ');
  assert.deepEqual(read.runners[0], { id: '2022100003', sex: 2, age: 5, load: 54.5, jockey: '01003', odds: 9.3, order: 1, time: 84.8 });
  assert.deepEqual([read.runners.at(-1).time, read.runners.at(-1).order], [0, 99]);
});

test('時計の指数は、コースの違い・その日の馬場・クラスの分をならしてから比べる', () => {
  const slowDay = [120, 120.6, 121.2].map((x) => x + 1.2);
  const form = buildForm([
    raceOf('20260608', ['d', 'e', 'f'], slowDay), raceOf('20260601', ['a', 'b', 'c'], [120, 120.6, 121.2]), // 日付順でなくてもよい
    raceOf('20260601', ['g', 'h', 'i'], [70, 70.7, 71.4], { track: 9, surface: 1, distance: 1200, level: 8 }),
  ]);
  const speed = (id) => form.horses[id][5];
  near(speed('a'), 5, 0.1);
  assert.deepEqual(['b', 'e'].map(speed), [0, 0]);
  assert.equal(speed('a'), speed('d'), '馬場が遅かった日の馬も、同じだけ速く走っている');
  near(speed('h'), 16, 0.1, 'GⅠの真ん中の馬は、未勝利の真ん中の馬より 1,000 分の 16 速い');
  assert.deepEqual(form.rides, { J0: 3, J1: 3, J2: 3 });
});

test('馬ごとの表: 前走と 2 走前、3着以内の割合、芝とダートのいちばん良い時計と平均', () => {
  const others = ['x', 'y', 'z'];
  const form = buildForm([
    raceOf('20260301', ['a', ...others], [120, 120.5, 121, 121.5]),
    raceOf('20260405', [...others, 'a'], [120, 120.5, 121, 123]),
    raceOf('20260510', [...others, 'a'], [70, 70.2, 70.4, 0], { surface: 1, distance: 1200, level: 4 }), // 途中でやめた
  ]);
  const [day, track, level, distance, placed, speed1, behind1, rank1, speed2, behind2, rank2, bestTurf, usualTurf, bestDirt, usualDirt] = form.horses.a;
  assert.deepEqual([day, track, level, distance, placed], [Date.UTC(2026, 4, 10) / 86400_000, 6, 4, 1200, 0.333]);
  assert.deepEqual([speed1, behind1, rank1, behind2, rank2], [null, null, 1, 3, 1]);
  assert.ok(speed2 < 0 && bestTurf > 0 && speed2 < usualTurf && usualTurf < bestTurf);
  assert.deepEqual([bestDirt, usualDirt], [null, null]);
});

const RACE = { date: '20260705', track: 6, number: 11, surface: 0, distance: 2000, level: 1 };
const HISTORY = buildForm([
  raceOf('20260405', ['good', 'mid', 'poor', 'last'], [119, 120, 121, 122]), raceOf('20260601', ['good', 'mid', 'poor', 'last'], [119, 120, 121, 122]),
]);
const card = (over = []) => ['good', 'mid', 'poor', 'last', 'new'].map((id, i) => ({ num: i + 1, id, sex: 1, age: 4, load: 56, jockey: `J${i}`, ...over[i] }));
const even = Array(5).fill(0.2);

test('足し引き: 内訳の合計が全体になり、同じレースの中では差し引き 0。成績の無い馬は、分かる項目だけで決める', () => {
  const list = nudgesOf(RACE, card([{ sex: 2 }, { age: 6 }, { load: 58 }]), [0.4, 0.25, 0.2, 0.1, 0.05], HISTORY);
  for (const { parts, total, form } of list) {
    assert.deepEqual(Object.keys(parts), PARTS);
    near(sum(Object.values(parts)), total, 1e-12);
    near(total - parts.crowd, form, 1e-12);
  }
  for (const part of PARTS) near(sum(list.map((x) => x.parts[part])), 0, 1e-12, part);
  near(sum(list.map((x) => x.rides)), 0, 1e-12);
  assert.deepEqual(['speed', 'finish', 'change'].map((part) => list[4].parts[part]), [0, 0, 0], 'はじめて走る馬');
  assert.ok(list[0].parts.speed > 0 && list[3].parts.speed < 0, '時計の良い馬は足す');
  assert.ok(list[0].parts.finish < 0 && list[3].parts.finish > 0, '着順の良かった馬は、もうオッズに織り込まれている');
  assert.ok(list[0].parts.sex < 0 && list[1].parts.age < 0 && list[2].parts.load < 0, '牝馬・年上・重い斤量は引く');
  assert.ok(list[4].parts.crowd < 0, '大穴は引く');
});

test('足し引き: 同じ条件なら 0。取り消した馬や、オッズの無い馬には付けない。表かレースの条件が無ければ計算しない', () => {
  const same = nudgesOf(RACE, card(['good', 'mid', 'poor', 'last', 'new'].map(() => ({ id: 'mid', jockey: 'J1' }))), even, HISTORY);
  assert.ok(same.every((x) => Math.abs(x.total) < 1e-12 && Math.abs(x.rides) < 1e-12));
  const some = nudgesOf(RACE, card(), [0.5, 0.3, 0.2, 0, 0], HISTORY);
  assert.deepEqual([some[3].total, some[3].rides], [0, 0]);
  near(sum(some.map((x) => x.total)), 0, 1e-12, 'オッズの無い馬は、平均にも入れない');
  assert.deepEqual([nudgesOf(RACE, card(), even, null), nudgesOf(null, card(), even, HISTORY)], [null, null]);
});

test('読み取った成績がおかしければ使わない(仕様と違う位置を読んだときの用心)', () => {
  const races = weeksOf('20261226').flatMap(({ first }) => readResults(weekResults(first)));
  assert.equal(races.length, 1040);
  assert.equal(looksRight(races), true);
  const broken = (change) => races.map((r) => ({ ...r, runners: r.runners.map(change) }));
  assert.equal(looksRight(races.slice(0, 500)), false, '1 年分に足りない');
  assert.equal(looksRight(broken((x) => ({ ...x, jockey: 'ルメール' }))), false);
  assert.equal(looksRight(broken((x) => ({ ...x, load: x.load * 10 }))), false);
  assert.equal(looksRight(broken((x, i) => ({ ...x, time: 100 - i }))), false, '着順と時計が逆');
});

test('直前モデル: 勝率には足し引きを全部、複勝には半分入れる。成績が無ければ、これまでどおりオッズと前日予想だけ', () => {
  const field = videoField();
  const { odds } = makeMarket(field, MODEL.discount);
  const horses = field.map((win, i) => ({ num: i + 1, frame: frameOf(i + 1, field.length), name: `${i + 1}番の馬`, scratched: false, win, id: ['good', 'mid', 'poor', 'last'][i % 5] ?? 'new', sex: 1 + (i % 2), age: 3 + (i % 4), load: 56, jockey: `J${i % 4}` }));
  const [plain, formed] = [{}, { race: RACE, form: HISTORY }].map((options) => liveModel(horses, odds, options));
  assert.deepEqual([plain.formed, formed.formed, plain.rows[0].rival, liveModel(horses, odds, { race: RACE, form: HISTORY, jump: true }).formed], [false, true, null, false]);
  const row = (model, num) => model.rows.find((x) => x.num === num);
  const market = field.map((_, i) => 1 / odds.win[i + 1]);
  const nudges = nudgesOf(RACE, horses, market.map((x) => x / sum(market)), HISTORY);
  const lift = (key) => Math.log(row(formed, 4)[key] / row(plain, 4)[key] / (row(formed, 2)[key] / row(plain, 2)[key]));
  near(lift('win'), nudges[3].total - nudges[1].total, 1e-9);
  assert.ok(Math.abs(nudges[3].total - nudges[1].total) > 0.05);
  const place = liveModel(horses.map((x, i) => ({ ...x, win: 10 * x.win * Math.exp((MODEL.nudge * nudges[i].total) / MODEL.before) })), odds); // 半分の足し引きを、前日予想に混ぜたのと同じ
  for (const x of formed.rows) near(x.place, row(place, x.num).place, 1e-9);
});

test('開発者の直前予想の再現: オッズ 6 割・前日予想 4 割で混ぜ、山形・成績・騎手の騎乗数で上げ下げする', () => {
  const field = videoField();
  const { odds } = makeMarket(field, MODEL.discount);
  const horses = field.map((win, i) => ({ num: i + 1, name: '', scratched: false, win: win * (i % 3 ? 0.8 : 1.4), id: ['good', 'mid', 'poor', 'last'][i % 5] ?? 'new', sex: 1 + (i % 2), age: 3 + (i % 4), load: 55 + (i % 3), jockey: ['J0', 'J3', 'JX'][i % 3] }));
  const { rows } = liveModel(horses, odds, { race: RACE, form: { ...HISTORY, rides: { J0: 700, J3: 100 } } });
  const one = (xs) => xs.map((x) => x / sum(xs));
  const market = one(field.map((_, i) => 1 / odds.win[i + 1]));
  const told = one(horses.map((x) => x.win));
  const nudges = nudgesOf(RACE, horses, market, { ...HISTORY, rides: { J0: 700, J3: 100 } });
  const mixed = one(market.map((m, i) => 0.6 * m + 0.4 * told[i]));
  const want = one(mixed.map((x, i) => x * Math.exp(RIVAL.bend[0] * Math.log(x) + RIVAL.bend[1] * Math.log(x) ** 2 + RIVAL.form * nudges[i].form + RIVAL.rides * Math.log(({ J0: 700, J3: 100 }[horses[i].jockey] ?? 0) + 20))));
  for (const { num, odds: price, rival } of rows) {
    near(rival.win, want[num - 1], 1e-9);
    near(rival.mixed, mixed[num - 1], 1e-9);
    near(rival.ev, want[num - 1] * price, 1e-9);
    assert.equal(rival.star, rival.ev >= RIVAL.line);
    assert.deepEqual(Object.keys(rival.parts), ['bend', ...PARTS.slice(1), 'rides']);
  }
  for (const { rival } of rows) near(sum(Object.values(rival.parts)), Math.log(rival.win / rival.mixed), 1e-9, '内訳を足すと、混ぜただけの勝率からの上げ下げになる');
});

/* ---- 1 年分を読む ---- */

const TODAY = '20261226';
function fakePc({ weeks = 52 } = {}) {
  const pc = { asked: [], waits: [], fail: [], holds: [], saved: null, on: null, today: TODAY };
  const list = weeksOf(TODAY).slice(0, weeks);
  pc.make = () => createGather({
    today: () => pc.today, changed: () => {}, sleep: async (ms) => { pc.waits.push(ms / 1000); }, hold: async () => pc.holds.shift() ?? null, save: async (form) => { pc.saved = form; },
    load: async (path) => {
      pc.asked.push(path);
      pc.on?.();
      const failure = pc.fail.shift();
      if (failure) throw Object.assign(new Error('だめ'), failure);
      const week = list.find(({ from, to }) => path === `/api/past?from=${from}&to=${to}`);
      if (!week) throw Object.assign(new Error('データがまだありません。'), { code: '-1' });
      return weekResults(week.first);
    },
  });
  return pc;
}

test('1 年分の成績を新しい週から読んで表を作り、置いておく。新しい週の成績が出たら古いとみなす', async () => {
  const pc = fakePc();
  const { gather, start } = pc.make();
  const steps = [];
  pc.on = () => steps.push([gather.running, gather.done, gather.weeks]);
  const form = await start();
  assert.equal(pc.saved, form);
  assert.deepEqual([pc.asked.length, pc.asked[0], steps[0], steps[51], gather], [52, '/api/past?from=20261221&to=20261224', [true, 0, 52], [true, 51, 52], { running: false, holding: null, error: null, done: 52, weeks: 52 }]);
  assert.equal(Object.keys(form.horses).length, 140);
  assert.equal(form.rides['01001'], 1040);
  const read = JSON.parse(JSON.stringify(form)); // 本体に置いてから読んでも、同じように使える
  assert.deepEqual([isUsable(read), isCurrent(read, TODAY), isCurrent(read, '20261230'), isCurrent(read, '20261231')], [true, true, true, false]);
  assert.deepEqual([isUsable({}), isUsable(null), isUsable({ ...read, version: 0 }), isCurrent({ ...read, version: 0 }, TODAY)], [false, false, false, false]);
});

test('失敗したら待って試し直す。レース中は待ち、「いますぐ」なら待たない。だめなら、理由を残して何も置かない', async () => {
  const pc = fakePc();
  pc.fail = [{ code: '-411' }, { code: 'server' }];
  assert.ok(await pc.make().start());
  assert.deepEqual([pc.waits, pc.asked.length], [[7, 20], 54]);

  const busy = fakePc();
  const { gather, start } = busy.make();
  busy.holds = [111, 111];
  const seen = [];
  busy.on = () => seen.push(gather.holding);
  await start();
  assert.deepEqual([busy.waits, seen[0]], [[15, 15], null]);
  Object.assign(busy, { waits: [], holds: Array(99).fill(111) });
  await start({ atOnce: true });
  assert.deepEqual(busy.waits, []);

  const stuck = fakePc();
  const one = stuck.make();
  stuck.fail = Array(5).fill({ code: '-411' });
  assert.equal(await one.start(), null);
  assert.deepEqual([stuck.waits, one.gather.error.message, one.gather.running, stuck.saved], [[7, 20, 60, 600], 'だめ', false, null]);
  stuck.fail = [{ code: '-303', setup: true }];
  stuck.waits = [];
  await one.start();
  assert.deepEqual([stuck.waits, one.gather.error.setup], [[], true], '設定が要る失敗は、待っても直らない');

  const few = fakePc({ weeks: 10 });
  const two = few.make();
  assert.equal(await two.start(), null);
  assert.deepEqual([two.gather.error.message, few.saved], ['過去の成績を正しく読み取れませんでした。', null]);
});
