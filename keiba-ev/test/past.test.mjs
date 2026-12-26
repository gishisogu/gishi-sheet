import assert from 'node:assert/strict';
import { test } from 'node:test';
import { records } from '../public/lib/jv.js';
import { MODEL, liveModel } from '../public/lib/live.js';
import { ENOUGH, LEARNED, MINUTES, SET_AT, TICKETS, addRace, hintOf, newDay, oddsBefore, packDay, rateOf, readWeek, report, weeksOf } from '../public/lib/past.js';
import { ALL, createStudy } from '../public/lib/study.js';
import { dayRecords, oddsRecords, settledRecords, trendRecords as trendOf } from './jvdata.mjs';
import { makeMarket, videoField } from './market.mjs';

const field = videoField();
const { odds } = makeMarket(field, MODEL.discount);
const NAMES = field.map((_, i) => `${i + 1}番の馬`);
const horses = field.map((_, i) => ({ num: i + 1, frame: null, scratched: false }));
const [first, second, third, fourth] = field.map((win, i) => [win, i + 1]).sort(([a], [b]) => b - a).map(([, num]) => num);
const near = (a, b, within, note) => assert.ok(Math.abs(a - b) <= within, `${note ?? ''} ${a} ≠ ${b}`);
const pair = (...xs) => xs.sort((a, b) => a - b).join('-');
/** num の複勝の期待値を ev にしたオッズ。 */
const priced = (num, ev) => {
  const times = ev / liveModel(horses, odds).rows.find((x) => x.num === num).ev;
  return { ...odds, place: { ...odds.place, [num]: odds.place[num].map((x) => x * times) } };
};
const PAID = {
  win: { [second]: 3.2 }, place: { [second]: 1.9, [first]: 1.4, [fourth]: 2.8 }, bracket: { '1-2': 9 }, quinella: { [pair(first, second)]: 5 }, wide: { [pair(first, second)]: 2, [pair(second, fourth)]: 6, [pair(first, fourth)]: 5 },
  exacta: { [`${second}-${first}`]: 12 }, trio: { [pair(first, second, fourth)]: 20 }, trifecta: { [`${second}-${first}-${fourth}`]: 70 },
};
const race = (date, number = 11) => ({ date, track: 6, number });
const settled = (r, { prices = odds, paid = PAID, ...rest } = {}) => settledRecords(r, { names: NAMES, odds: prices, paid, ...rest });

test('週の区切り: 月曜から木曜までに出たデータを、新しい週から約 1 年分', () => {
  const weeks = weeksOf('20261226');
  assert.deepEqual(weeks[0], { from: '20261221', to: '20261224', first: '20261214' });
  assert.equal(weeksOf('20261223')[0].from, '20261214', '水曜は、まだ今週の分がそろっていない');
  assert.deepEqual([weeks.length, weeks.at(-1).from], [52, '20251229']);
  assert.ok(weeks.every((x) => new Date(`${x.from.replace(/(....)(..)(..)/, '$1-$2-$3')}T00:00Z`).getUTCDay() === 1));
});

test('1 週間分から、払戻の出たレースだけを発走順に取り出す', () => {
  const [a, b, c, d] = [9, 10, 11, 12].map((n) => race('20261220', n));
  const list = readWeek(Buffer.concat([
    settled(b, { day: { start: '1500' } }), settled(a, { day: { start: '0950', track: 52 } }), settled(race('20261219'), {}),
    settled(c, { day: { kind: '9' } }), dayRecords(d, { names: NAMES }), oddsRecords(d, odds, { only: ['O1'] }),
  ]));
  assert.deepEqual(list.map((x) => [x.race.date, x.race.number, x.info.start, x.jump]), [['20261219', 11, '15:45', false], ['20261220', 9, '9:50', true], ['20261220', 10, '15:00', false]], '中止と、まだ確定していないレースは入れない');
  assert.deepEqual(records(list[0].final).map((x) => [x.type, x.kind]), [['O1', '5'], ['O2', '5'], ['O3', '5'], ['O4', '5'], ['O5', '5']]);
});

test('時系列オッズから、発走の何分か前までに発表された、いちばん新しいオッズを選ぶ', () => {
  const r = race('20261220');
  const [entry] = readWeek(settled(r, { day: { start: '1003' } }));
  const list = records(Buffer.concat([
    trendOf(r, [['0941', priced(first, 1)], ['0953', priced(first, 1.1)], ['0958', priced(first, 1.2)], ['1000', priced(first, 1.3)], ['1003', priced(first, 1.4)]]),
    trendOf(race('20261220', 12), [['0959', odds]]), oddsRecords(r, odds, { time: '12190959', only: ['O1'] }),
  ]));
  assert.deepEqual([10, 5, 3, 2, 1].map((m) => oddsBefore(list, entry, m)?.age), [10, 5, 3, 3, 3], '別のレースと前の日の分は使わない');
  near(oddsBefore(list, entry, 5).snapshot.odds.place[first][0], priced(first, 1.2).place[first][0], 0.06);
  assert.equal(oddsBefore(list.slice(0, 1), entry, 5), null, '古すぎるオッズでは決めない');
});

test('★をその時刻のオッズで決め、実際の払戻で計算する', () => {
  const r = race('20261220');
  const [entry] = readWeek(settled(r, { prices: priced(second, 0.97) }));
  const day = newDay();
  addRace(day, entry, trendOf(r, [['1534', odds], ['1539', priced(second, 1.02)], ['1542', priced(second, 1.12)], ['1544', priced(third, 1.12)]]));
  assert.deepEqual([day.races, day.trends], [1, 1]);
  assert.deepEqual(MINUTES.map((m) => day.stars[m].map((x) => [x[2], x[3] >= 1.05])), [[], [[second, false]], [[second, true]], [[third, true]], []]);
  const [id, start, , ev, end, ...backs] = day.stars[3][0];
  assert.deepEqual([id, start], ['0611', '15:45']);
  near(ev, 1.12, 0.03);
  near(end, 0.97, 0.03);
  // 複勝、馬単 3頭へ、3連単 15・10・4点、単勝、ワイド 5頭へ、馬連 5頭へ、3連複 5頭へ(10点)
  assert.deepEqual(TICKETS.map((x) => [x.type, x.points]), [['place', 1], ['exacta', 3], ['trifecta', 15], ['trifecta', 10], ['trifecta', 4], ['win', undefined], ['wide', undefined], ['quinella', undefined], ['trio', undefined]]);
  assert.ok(TICKETS.every((x) => !x.points || x.combos(second, [first, third, fourth, 1, 2, 3].map((n, i) => 100 + i)).length === x.points));
  assert.deepEqual(backs, [1.9, 4, 4.667, 7, 17.5, 3.2, 1.6, 1, 2]);
  assert.deepEqual(day.stars[1][0].slice(5), Array(9).fill(0));
  assert.deepEqual(day.ages[3], [1, 3]);
});

test('取消の馬への流しは返還として除き、不成立は戻す。障害と少頭数は数えない', () => {
  const r = race('20261220');
  const trend = trendOf(r, [['1542', priced(second, 1.12)]]);
  const backs = (options) => {
    const day = newDay();
    addRace(day, readWeek(settled(r, options))[0], trend);
    return day.stars[3][0]?.slice(5);
  };
  assert.deepEqual(backs({ pay: { horses: [third] } }).slice(0, 8), [1.9, 6, 8.75, 17.5, 23.333, 3.2, 2, 1.25], '決めたあとで除外になった相手の分は、賭けなかったことになる');
  assert.equal(backs({ paid: { ...PAID, place: {} }, pay: { horses: [second] } })[0], null, '★の馬が除外なら、全部返還');
  assert.equal(backs({ paid: { ...PAID, exacta: {} }, pay: { void_: ['exacta'] } })[1], 1);
  assert.equal(backs({ day: { track: 52 } }), undefined);
  const day = newDay();
  const few = makeMarket(field.slice(0, 7).map((x) => x / field.slice(0, 7).reduce((a, b) => a + b)), MODEL.discount).odds;
  addRace(day, readWeek(settled(r, { prices: few, day: { names: NAMES.slice(0, 7) } }))[0], null);
  assert.equal(day.races, 0);
});

test('券種ごとの集計: 当たりやすい組ほど多く買ったときの、期待値の高さごとの回収率', () => {
  const day = newDay();
  addRace(day, readWeek(settled(race('20261220'), { prices: priced(second, 1.12) }))[0], null);
  const sum = (type, view = 'win') => day.pools[view][type].reduce((all, x) => all.map((v, i) => v + x[i]));
  near(sum('win')[2], 1, 1e-9, '単勝を確率のとおりに全部買えば、賭けた額は 1');
  near(sum('win')[3], 3.2 * field[second - 1] ** 1.05 / field.reduce((n, x) => n + x ** 1.05, 0), 0.005);
  near(sum('wide')[2], 3, 1e-6, 'ワイドは 3 組当たる');
  near(sum('trio', 'all')[2], 1, 1e-6);
  for (const view of ['win', 'all']) near(day.goods[view].place[3], 1.9 * day.goods[view].place[2], 1e-9, '105% 以上なのは★の馬だけ');
  assert.equal(day.trends, 0);
  assert.equal(day.stars[0].length, 1);
});

test('ほかの券種のオッズからも、馬ごとの勝率を読み取れる', () => {
  const numbers = field.map((_, i) => i + 1);
  for (const type of ['win', 'exacta', 'quinella', 'trio', 'wide']) {
    const wins = hintOf(type, odds[type], numbers);
    near(wins.reduce((a, b) => a + b), 1, 1e-9, type);
    for (const [i, x] of wins.entries()) near(x, field[i], type === 'wide' ? 0.01 : 0.002, `${type} ${i + 1}番`); // ワイドは倍率に幅があるので、少し粗い
  }
  assert.equal(hintOf('trio', {}, numbers), null);
  assert.equal(hintOf('trio', undefined, numbers), null);
  const left = numbers.filter((x) => x !== first);
  near(hintOf('quinella', Object.fromEntries(Object.entries(odds.quinella).filter(([k]) => !k.split('-').includes(String(first)))), left).reduce((a, b) => a + b), 1, 1e-9, '取り消した馬は数えない');
});

test('探す: 期待値の高い組が、前半も後半も 100% を超えて戻った券種だけを候補にする', () => {
  const key = pair(second, third);
  const generous = { ...odds, wide: { ...odds.wide, [key]: odds.wide[key].map((x) => x * 1.6) } };
  const run = (races, hits) => { // 2 日に分けて、同じレースを繰り返す。hits は、その日にワイドが当たったか
    const days = {};
    for (const [i, hit] of hits.entries()) {
      const day = newDay();
      const [entry] = readWeek(settled(race(`2026100${3 + i}`), { prices: generous, paid: { ...PAID, wide: { [hit ? key : pair(1, 2)]: 8 } } }));
      for (let n = 0; n < races; n++) addRace(day, entry, null);
      days[`2026100${3 + i}`] = JSON.parse(JSON.stringify(packDay(day)));
    }
    return report(days, LEARNED, 100000).pools;
  };
  const both = run(ENOUGH / 2, [true, true]);
  for (const view of ['win', 'all']) {
    const wide = both[view].find((x) => x.type === 'wide');
    assert.deepEqual([wide.good.count, wide.hope, wide.halves.map((x) => x.count)], [ENOUGH, true, [ENOUGH / 2, ENOUGH / 2]], view);
    near(wide.good.rate, 8, 0.01);
    assert.deepEqual(both[view].filter((x) => x.hope).map((x) => x.type), ['wide']);
  }
  assert.deepEqual(run(ENOUGH / 2, [true, false]).all.filter((x) => x.hope), [], '後半が 100% に届かない');
  assert.deepEqual(run(ENOUGH / 2 - 1, [true, true]).all.filter((x) => x.hope), [], 'レースが足りない');
});

test('枠連の設定は、6 分前と最終オッズの両方で決める', () => {
  const r = race('20261220');
  const popular = Object.entries(odds.bracket).sort(([, a], [, b]) => a - b).map(([k]) => k).slice(2, 5);
  const generous = { ...odds, bracket: Object.fromEntries(Object.entries(odds.bracket).map(([k, v]) => [k, popular.includes(k) ? v * 2.2 : v])) };
  const day = newDay();
  addRace(day, readWeek(settled(r, { paid: { ...PAID, bracket: { [popular[0]]: 10 } } }))[0], trendOf(r, [[`15${45 - SET_AT}`, generous]]));
  const graded = (at) => Object.entries(day.grades[at]).filter(([, x]) => x[0]).map(([grade, x]) => [grade, x[0], x[1]]);
  assert.deepEqual([graded('early'), graded('final')].map(([[grade]]) => +grade > 4), [true, false]);
  assert.deepEqual(graded('early')[0].slice(1), [1, 1], '割のよい組が当たった');
});

test('まとめ: 点数・回収率・誤差・資金の増え方。決めた日より後のレースは、選んだときだけ入れる', () => {
  const days = {};
  const add = (date, options) => {
    const r = race(date);
    const day = newDay();
    addRace(day, readWeek(settled(r, options))[0], trendOf(r, [['1542', priced(second, 1.12)]]));
    days[date] = JSON.parse(JSON.stringify(packDay(day)));
  };
  add('20261003');
  add('20261010', { paid: { ...PAID, place: { [first]: 1.4 }, exacta: { [`${first}-${third}`]: 9 } } });
  add('20261220');
  const made = report(days, LEARNED, 100000);
  assert.deepEqual([made.from, made.to, made.races, made.trends], ['20261003', '20261010', 2, 2]);
  const rule = made.minutes.find((x) => x.rule);
  assert.deepEqual([rule.minutes, rule.age, rule.count, rule.hitRate, rule.rate], [3, 3, 2, 0.5, 0.95]);
  near(rule.error, 0.95 / Math.SQRT2, 1e-9);
  assert.deepEqual(made.tickets.map((x) => [x.label, x.rate]).slice(0, 2), [['複勝', 0.95], ['馬単 3頭へ', 2]]);
  near(made.drift.decided, 1.12, 0.03);
  near(made.drift.end, liveModel(horses, odds).rows.find((x) => x.num === second).ev, 1e-4);
  const [careful, normal, triple] = made.growth;
  assert.deepEqual([careful.funds, normal.funds], [100900 - 1000, 101800 + 3 * 300 - 2000 - 300], '控えめは 1%、標準は 2% と 0.5%(300円単位)');
  assert.deepEqual([triple.key, triple.funds], ['triple', 109300 - 2100 - 300 + 6600], '3連単は 0.5% で足りる 4 点を 100 円ずつ。2 回とも 70 倍が当たった');
  near(normal.drop, 2300 / 102700, 1e-9);
  assert.equal(made.grades.reduce((n, x) => n + x.final.count, 0), 2);
  assert.equal(report(days, ALL, 100000).races, 3);
  assert.equal(report(days, '20261002', 100000), null);
  assert.deepEqual(rateOf([0, 0, 0, 0, 0, 0, 0]), { count: 0, hitRate: 0, rate: 0, error: 0 });
});

/* ---- 進める係 ---- */

const TODAY = '20261226';
/** 週に 1 日(前の週の日曜)だけ開催があることにした JRA-VAN。 */
function fakeSite({ weeks = 52 } = {}) {
  const site = { asked: [], fail: [], saved: null, holds: [], waits: [] };
  const known = new Map(weeksOf(TODAY).slice(0, weeks).map((x) => [x.from, new Date(Date.UTC(+x.from.slice(0, 4), +x.from.slice(4, 6) - 1, +x.from.slice(6) - 1)).toISOString().slice(0, 10).replaceAll('-', '')]));
  site.dates = [...known.values()];
  site.make = () => createStudy({
    today: () => TODAY, changed: () => {}, hold: async () => site.holds.shift() ?? null, sleep: async (ms) => { site.waits.push(ms / 1000); },
    save: (x) => { site.saved = JSON.parse(JSON.stringify(x)); },
    load: async (path) => {
      site.asked.push(path);
      await site.on?.(path);
      const failure = site.fail.shift();
      if (failure) throw Object.assign(new Error('だめ'), failure);
      const from = path.match(/from=(\d+)/)?.[1];
      if (!from) return trendOf(race(path.match(/race=(\d{8})/)[1]), [['1542', priced(second, 1.12)]]);
      if (!known.has(from)) throw Object.assign(new Error('無い'), { code: '-1' });
      return settled(race(known.get(from)));
    },
  });
  return site;
}

test('決めた日までの週を新しい順に読み、終わった日から保存する。次に開いたら続きから進む', async () => {
  const site = fakeSite();
  const runner = site.make();
  assert.equal(runner.remaining().length, 42);
  site.on = (path) => { if (site.asked.length === 6) runner.stop(); };
  await runner.start();
  assert.deepEqual(site.asked, ['20261012', '20261005', '20260928'].flatMap((from, i) => [`/api/past?from=${from}&to=${['20261015', '20261008', '20261001'][i]}`, `/api/trend?race=${['20261011', '20261004', '20260927'][i]}0611`]).filter((x) => !x.includes('20261011')).concat('/api/past?from=20260921&to=20260924').slice(0, 6), '10月11日のレースは、決めた日より後なので読まない');
  assert.deepEqual([runner.study.running, runner.study.on, site.saved.on, Object.keys(site.saved.days)], [false, false, false, ['20260927', '20261004']]);
  assert.equal(runner.remaining().length, 39);

  site.on = null;
  site.asked = [];
  const again = site.make();
  again.open(site.saved);
  await again.start();
  assert.equal(site.asked[0], '/api/past?from=20260921&to=20260924');
  assert.deepEqual([again.study.running, again.study.on, again.study.error, again.study.step, again.remaining().length, Object.keys(again.study.days).length], [false, true, null, null, 0, 41]);
  assert.equal(report(site.saved.days, LEARNED, 100000).races, 41);

  site.asked = [];
  again.setLimit(ALL);
  assert.equal(again.remaining().length, 11, '決めた日より後も足すと、その分だけ残りに戻る');
  await again.start();
  assert.deepEqual([site.asked.length, again.remaining().length, site.saved.limit], [22, 0, ALL]);
});

test('失敗したら待って試し直し、続けてだめなら止めて理由を残す。データの無い週は飛ばす', async () => {
  const site = fakeSite({ weeks: 12 });
  const runner = site.make();
  site.fail = [{ code: '-411' }, { code: 'server' }];
  const shown = [];
  site.on = () => shown.push(runner.study.error?.code ?? null);
  await runner.start();
  assert.deepEqual(site.waits, [7, 20]);
  assert.deepEqual(shown.slice(0, 4), [null, '-411', 'server', null], '試し直している間は理由を出し、直ったら消す');
  assert.deepEqual([runner.study.error, runner.remaining().length, Object.keys(runner.study.days).length], [null, 0, 1]);

  const late = fakeSite({ weeks: 0 }).make();
  late.setLimit(ALL);
  await late.start();
  assert.deepEqual(late.remaining().map((x) => x.from), ['20261221'], '先週の分は、まだ出ていないだけかもしれない');

  const second_ = fakeSite();
  const stuck = second_.make();
  second_.fail = Array(7).fill({ code: '-411' });
  await stuck.start();
  assert.deepEqual([second_.waits, stuck.study.error.message, stuck.study.running, stuck.study.on], [[7, 20, 60, 600, 600, 600], 'だめ', false, true]);
  second_.fail = [{ code: '-303', setup: true }];
  second_.waits = [];
  await stuck.start();
  assert.deepEqual([second_.waits, stuck.study.error.setup], [[], true], '設定が要る失敗は、待っても直らない');
});

test('レース中は待つ。「いますぐ」なら待たない。前の版の集計は捨てて計算し直す', async () => {
  const site = fakeSite();
  const runner = site.make();
  site.holds = [111, 111];
  const seen = [];
  site.on = () => { seen.push(runner.study.holding); if (site.asked.length === 3) runner.stop(); };
  await runner.start();
  assert.deepEqual([site.waits, seen[0], runner.study.holding], [[15, 15], null, null]);

  const eager = site.make();
  site.asked = [];
  site.waits = [];
  site.holds = Array(99).fill(111);
  site.on = () => { if (site.asked.length === 3) eager.stop(); };
  await eager.start({ atOnce: true });
  assert.deepEqual([site.waits, site.asked.length], [[], 3]);

  const old = site.make();
  old.open({ version: 0, on: true, limit: ALL, weeks: { 20261221: ['20261220'] }, days: { 20261220: {} } });
  assert.deepEqual([old.study.stale, old.study.on, old.study.days, old.remaining().length], [true, true, {}, 52]);
  old.open({});
  assert.equal(old.study.limit, ALL, 'まだ何も保存されていなければ、そのまま');
});
