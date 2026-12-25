import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MEETINGS_TOKEN, SCREENS, isAllowedToken, loadOdds, oddsToken, parseMeetings, parseOddsPage,
  parseRaceId, parseShortId, raceId, raceLabel, signToken,
} from '../public/lib/jra.js';
import { makeMarket, videoField } from './market.mjs';
import { header, meetingsPage, oddsPage } from './mock-jra.mjs';

const race = { date: '20261226', track: 6, meeting: 5, day: 7, number: 11 };
const market = makeMarket(videoField());
const pages = (options) => async (_, token) => oddsPage(token[4], race, market, options);

test('署名が、JRA の実際のリンクに付いていた値と一致する', () => {
  // 出馬表のリンクとして公開されていた本物のトークン(馬・調教師・騎手)
  for (const token of ['pw01dud002024107134/A4', 'pw01dud002024101879/E0', 'pw05cmk001140/67', 'pw05cmk001148/C7',
    'pw04kmk001037/43', 'pw04kmk001124/7E']) {
    assert.equal(signToken(token.slice(0, -3)), token);
  }
});

test('中継してよいトークンは、オッズと開催一覧だけ', () => {
  assert.ok(isAllowedToken('D', MEETINGS_TOKEN));
  for (const screen of Object.keys(SCREENS)) assert.ok(isAllowedToken('O', oddsToken(race, screen)), screen);
  assert.ok(oddsToken(race, 8).startsWith('pw158ou1006202605071120261226Z/'));
  assert.ok(!isAllowedToken('O', oddsToken(race, 8).slice(0, -2) + '00'), '署名が違う');
  assert.ok(!isAllowedToken('U', 'pw01dud002024107134/A4'), '対象外の画面');
  assert.ok(!isAllowedToken('O', `${oddsToken(race, 8)}\n&x=1`));
});

test('レースID の読み書き', () => {
  assert.equal(raceId(race), '2026122606050711');
  assert.deepEqual(parseRaceId('2026122606050711'), race);
  assert.deepEqual(parseShortId('202606050712'), { year: '2026', track: 6, meeting: 5, day: 7, number: 12 });
  assert.equal(raceLabel(race), '中山11R');
  for (const bad of ['202699050712', '202606050713', '2026', '', null]) assert.equal(parseShortId(bad), null, String(bad));
  assert.equal(parseRaceId('2026122611050711'), null);
});

test('7 画面から全 5,374 点のオッズを読み取る', async () => {
  const snap = await loadOdds(pages(), race);
  for (const type of Object.keys(market.odds)) assert.deepEqual(snap.odds[type], market.odds[type], type);
  assert.equal(Object.values(snap.odds).reduce((a, x) => a + Object.keys(x).length, 0), 5374);
  assert.deepEqual(snap.failed, {});
  assert.equal(snap.unread, 0);
  assert.deepEqual(snap.info, { name: 'テスト記念', grade: 'GⅠ', start: '15:45', course: '2,000 メートル （芝・右）'.replace(/ /g, '') });
  assert.deepEqual(snap.times.trifecta, { label: '3時18分現在オッズ', clock: '03:18', final: false, previousDay: false });
  assert.deepEqual(snap.horses[16], { num: 17, frame: 8, name: 'ウマ17', scratched: false });
  assert.equal(snap.horses[14].frame, 8);
  assert.equal(snap.horses[1].frame, 1, '結合セルの枠番を引き継ぐ');
});

test('取消馬は印を付け、オッズに入れない', async () => {
  const snap = await loadOdds(pages({ scratched: [4] }), race);
  assert.equal(snap.horses[3].scratched, true);
  assert.equal(snap.odds.win[4], undefined);
  assert.equal(snap.odds.trifecta['1-4-2'], undefined);
  assert.equal(Object.keys(snap.odds.trifecta).length, 16 * 15 * 14);
  assert.ok(snap.unread > 0);
});

test('発売前と、発売の無い券種を区別して扱う', async () => {
  const before = await loadOdds(async () => `${header(race)}発売前</div>`, race);
  assert.deepEqual(before.odds, {});
  assert.equal(before.offSale.length, 8);
  const few = makeMarket([0.3, 0.2, 0.2, 0.1, 0.1, 0.05, 0.05]);
  const snap = await loadOdds(async (_, t) => oddsPage(t[4] === '3' ? '1' : t[4], race, few), race);
  assert.deepEqual(snap.offSale, ['bracket'], '7頭立てに枠連は無い');
  assert.ok(snap.odds.trio);
});

test('時刻の表示を読み分ける', () => {
  const time = (label) => parseOddsPage(oddsPage('1', race, market, { time: label }), '1', race).time;
  assert.deepEqual(time('最終オッズ'), { label: '最終オッズ', clock: null, final: true, previousDay: false });
  assert.deepEqual(time('前日最終オッズ'), { label: '前日最終オッズ', clock: null, final: false, previousDay: true });
  assert.equal(time('15時38分現在オッズ').clock, '15:38');
});

test('違うレースやエラー画面が返ってきたら、表示せずに止める', async () => {
  const other = { ...race, number: 12 };
  assert.throws(() => parseOddsPage(oddsPage('1', other, market), '1', race), /別のレース/);
  assert.throws(() => parseOddsPage('<title>パラメータエラー　JRA</title>', '1', race), /エラー画面/);
  assert.throws(() => parseOddsPage(`${header(race)}<p>?</p></div>`, '4', race), /構造が変わった/);
  await assert.rejects(loadOdds(async () => { throw new Error('通信できません'); }, race), /通信できません/);
});

test('一部の画面だけ失敗しても、残りの券種は使える', async () => {
  const get = pages();
  const snap = await loadOdds(async (s, t) => { if (t[4] === '8') throw new Error('混雑'); return get(s, t); }, race);
  assert.deepEqual(snap.failed, { trifecta: '混雑' });
  assert.ok(snap.odds.trio);
});

test('開催一覧から、日付の無いレースID に日付を補える', () => {
  const list = parseMeetings(meetingsPage([race, { ...race, date: '20261227', day: 8 }, { ...race, track: 9 }]));
  assert.deepEqual(list.map((m) => [m.date, m.track, m.day]), [['20261226', 6, 7], ['20261226', 9, 7], ['20261227', 6, 8]]);
});
