import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDay, parseOdds, records } from '../public/lib/jv.js';
import { TYPE_KEYS } from '../public/lib/engine.js';
import { dayRecords, oddsRecords } from './jvdata.mjs';
import { makeMarket, videoField } from './market.mjs';

const RACE = { date: '20261226', track: 6, number: 11 };
const NAMES = 'アイウエオカキクケコサシスセソタチ'.split('').map((c) => `${c}テストホース`);
const market = makeMarket(videoField());

test('6 種類のオッズレコードから、全 5,374 点を 1 点も違えずに読む', () => {
  const s = parseOdds(oddsRecords(RACE, market.odds), RACE);
  assert.deepEqual(Object.keys(s.odds), TYPE_KEYS);
  let points = 0;
  for (const type of TYPE_KEYS) {
    assert.deepEqual(Object.keys(s.odds[type]).sort(), Object.keys(market.odds[type]).sort(), type);
    // 単勝・複勝は 4 桁なので 999.9 倍、枠連・ワイドは 9999.9 倍が上限
    const top = { win: 999.9, place: 999.9, wide: 9999.9, bracket: 9999.9, quinella: 99999.9, exacta: 99999.9, trio: 99999.9 }[type] ?? 999999.9;
    for (const [key, value] of Object.entries(s.odds[type])) {
      const want = [market.odds[type][key]].flat().map((x) => Math.min(x, top));
      [value].flat().forEach((x, i) => assert.ok(Math.abs(x - want[i]) < 1e-6, `${type} ${key}: ${x} ≠ ${want[i]}`));
      points++;
    }
  }
  assert.equal(points, 5374);
  assert.equal(s.unread, 0);
  assert.deepEqual(s.times.win, { label: 'オッズ', clock: '03:18', final: false, previousDay: false });
  assert.deepEqual(s.horses.slice(-3).map((h) => [h.num, h.frame]), [[15, 8], [16, 8], [17, 8]], '出馬表が無くても枠を割り出せる');
});

test('出馬表: 馬名・枠・発走時刻・距離・取消。新しいデータで上書きする', () => {
  const later = { ...RACE, number: 12 };
  const day = parseDay(Buffer.concat([
    dayRecords(later, { name: '', start: '1625', distance: 1800, track: 24, age: 13, cls: '005', names: NAMES.slice(0, 9) }),
    dayRecords(RACE, { name: 'ホープフルＳ', grade: 'A', names: NAMES }),
    dayRecords(RACE, { name: 'ホープフルＳ', short: 'ホープＳ', grade: 'A', start: '1550', names: NAMES, scratched: [3] }),
    dayRecords({ ...RACE, track: 44 }, { names: NAMES }),
  ]));
  assert.deepEqual(day.map((r) => [r.race.number, r.info.start, r.horses.length]), [[11, '15:50', 17], [12, '16:25', 9]], '地方競馬は入れず、発走順に並べる');
  assert.deepEqual(day[0].info, { name: 'ホープフルＳ', short: 'ホープＳ', grade: 'GⅠ', start: '15:50', course: '芝2000m', surface: 0, distance: 2000, level: 8 });
  assert.deepEqual(day[0].horses[2], { num: 3, frame: 2, name: NAMES[2], scratched: true, id: '2022061103', sex: 1, age: 4, load: 56, jockey: '01003' });
  assert.deepEqual(day[1].info, { name: '3歳以上1勝クラス', short: '1勝クラス', grade: null, start: '16:25', course: 'ダート1800m', surface: 1, distance: 1800, level: 2 });
  const short = (options) => parseDay(dayRecords(RACE, { names: NAMES, ...options }))[0].info.short;
  assert.deepEqual([short({ name: '門松Ｓ' }), short({ name: '' }), short({ name: '', age: 18, track: 54 })], ['門松Ｓ', '2歳未勝利', '障害未勝利'], '短い名前が無ければ、レース名か条件から作る');
  assert.equal(parseDay(dayRecords(RACE, { names: NAMES, kind: '9' }))[0].cancelled, true);
});

test('取消馬・発売の無い券種・締め切り後・前日のオッズ', () => {
  const [card] = parseDay(dayRecords(RACE, { names: NAMES }));
  const s = parseOdds(oddsRecords(RACE, market.odds, { scratched: [4], closed: ['bracket'], kind: '4', time: '00000000' }), RACE, card);
  assert.deepEqual(s.horses.filter((h) => h.scratched).map((h) => [h.num, h.name]), [[4, NAMES[3]]]);
  assert.equal(s.odds.win[4], undefined);
  assert.equal(Object.keys(s.odds.trifecta).length, 16 * 15 * 14);
  assert.deepEqual(s.offSale, ['bracket']);
  assert.equal(s.odds.bracket, undefined);
  assert.deepEqual(s.times.trio, { label: '確定オッズ', clock: null, final: true, previousDay: false });
  assert.equal(s.unread, 0);
  assert.equal(parseOdds(oddsRecords(RACE, market.odds, { time: '12252210' }), RACE).times.win.previousDay, true);
  assert.equal(parseOdds(oddsRecords(RACE, market.odds, { kind: '2' }), RACE).times.win.previousDay, true);
});

test('届かなかった・壊れたデータは、読めたふりをしない', () => {
  const some = parseOdds(oddsRecords(RACE, market.odds, { only: ['O1', 'O2'] }), RACE);
  assert.deepEqual(Object.keys(some.odds), ['win', 'place', 'bracket', 'quinella']);
  assert.match(some.failed.trifecta, /届いていません/);
  const cut = oddsRecords(RACE, market.odds, { only: ['O1', 'O4'] });
  const broken = parseOdds(Buffer.concat([cut.subarray(0, 962), cut.subarray(962, 4000), Buffer.from('\r\n')]), RACE);
  assert.match(broken.failed.exacta, /長さ/);
  const odd = oddsRecords(RACE, market.odds);
  odd.write('12x4', 43 + 2);
  const s = parseOdds(odd, RACE);
  assert.equal(s.unread, 1);
  assert.equal(s.odds.win[1], undefined);
  assert.throws(() => parseOdds(Buffer.alloc(0), RACE), /空/);
  assert.throws(() => parseOdds(oddsRecords({ ...RACE, number: 10 }, market.odds), RACE), /別のレース/);
  assert.equal(records(Buffer.from('ゴミ\r\n\r\nabc')).length, 0);
});

test('読み取りは速い(17 頭立ての全オッズを 1 回 60 ミリ秒以内)', () => {
  const bytes = oddsRecords(RACE, market.odds);
  parseOdds(bytes, RACE);
  const from = performance.now();
  for (let i = 0; i < 5; i++) parseOdds(bytes, RACE);
  assert.ok((performance.now() - from) / 5 < 60);
});
