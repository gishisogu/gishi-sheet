import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDay } from '../public/lib/jv.js';
import { byGrade, entryOf, judge, planOf, summarize, swing, trim } from '../public/lib/ledger.js';
import { dayRecords, payoutRecord } from './jvdata.mjs';

const RACE = { date: '20261226', track: 6, number: 11 };
const NAMES = 'アイウエオカキクケコサシスセソタチ'.split('').map((c) => `${c}テストホース`);
/** 払戻のレコードを、アプリと同じ道筋で読む。 */
const payouts = (paid, options) => parseDay(Buffer.concat([dayRecords(RACE, { names: NAMES }), payoutRecord(RACE, paid, options)]))[0].payouts;
const bets = { picks: [{ key: '3-5', stake: 300 }, { key: '4-4', stake: 100 }, { key: '2-7', stake: 200 }] };

test('払戻を全券種、同着や最低人気の大きな配当まで読む', () => {
  const paid = {
    win: { 7: 7.7 }, place: { 7: 2.1, 12: 3.4, 1: 1.1 }, bracket: { '3-5': 12.3 }, quinella: { '7-12': 45.6 }, wide: { '7-12': 12.9, '1-7': 3.2, '1-12': 5.5 },
    exacta: { '7-12': 88.8 }, trio: { '1-7-12': 1234.5 }, trifecta: { '7-12-1': 298329.5 },
  };
  assert.deepEqual(payouts(paid), { paid, flat: {}, refund: { horses: [], frames: [], pairs: [] } });
  const tie = { ...paid, win: { 7: 3.1, 12: 2.2 }, exacta: { '7-12': 20, '12-7': 18.4 }, trifecta: { '7-12-1': 99.9, '12-7-1': 88.8 } };
  assert.deepEqual(payouts(tie).paid, tie);
  assert.equal(payouts(paid, { kind: '9' }), null, 'レース中止');
  assert.deepEqual(payouts(paid, { kind: '1' }).paid, paid, '速報の成績でも読む');
  assert.equal(parseDay(dayRecords(RACE, { names: NAMES }))[0].payouts, null, 'まだ確定していない');
});

test('答え合わせ: 的中・はずれ・同着・返還・不成立・特払', () => {
  assert.deepEqual(judge(bets, payouts({ bracket: { '3-5': 12.3 } })), { back: 3690, refund: 0, key: '3-5' });
  assert.deepEqual(judge(bets, payouts({ bracket: { '1-5': 12.3 } })), { back: 0, refund: 0, key: null });
  assert.deepEqual(judge(bets, payouts({ bracket: { '2-7': 5.1, '3-5': 6.2 } })), { back: 1860 + 1020, refund: 0, key: '2-7' });
  assert.deepEqual(judge(bets, payouts({ bracket: { '1-5': 12.3 } }, { frames: [7] })), { back: 0, refund: 200, key: null });
  assert.deepEqual(judge(bets, payouts({ bracket: { '1-5': 12.3 } }, { pairs: [4] })), { back: 0, refund: 100, key: null });
  assert.deepEqual(judge(bets, payouts({}, { void_: ['bracket'] })), { back: 600, refund: 0, key: null });
  assert.deepEqual(judge(bets, payouts({}, { consolation: { bracket: 0.8 } })), { back: 480, refund: 0, key: null });
});

test('合計: 結果待ちと、全部返還になったレースは数えない', () => {
  const at = (grade, total, result) => ({ grade, total, result });
  const all = [at(6, 1000, { back: 3300, refund: 0, key: '1-2' }), at(6, 1000, { back: 0, refund: 200, key: null }), at(4, 900, { back: 0, refund: 900, key: null }), at(1, 1000, null), at(1, 1200, { back: 0, refund: 0, key: null })];
  assert.deepEqual(summarize(all), { races: 3, hits: 1, staked: 3000, back: 3300, hitRate: 1 / 3, rate: 1.1 });
  assert.deepEqual(byGrade(all).map((x) => [x.grade, x.races]), [[6, 2], [5, 0], [4, 0], [3, 0], [2, 0], [1, 1]]);
  assert.deepEqual(summarize([]), { races: 0, hits: 0, staked: 0, back: 0, hitRate: 0, rate: 0 });
  assert.ok(swing(100) > 0.25 && swing(100) < 0.3);
});

test('記録から買い目を戻せる。多すぎる記録は古いものから捨てる', () => {
  const plan = { grade: 4, rate: 1.01234, hit: 0.31, total: 500, payout: 3000, picks: [{ type: 'bracket', key: '3-5', nums: [3, 5], prob: 0.1, odds: 10.5, fair: 7.7512, stake: 300 }, { type: 'bracket', key: '4-4', nums: [4, 4], prob: 0.05, odds: 17, fair: 14, stake: 200 }] };
  const entry = JSON.parse(JSON.stringify(entryOf(plan, 123)));
  assert.deepEqual([entry.at, entry.result], [123, null]);
  assert.deepEqual(planOf(entry), { ...plan, rate: 1.0123, picks: [{ ...plan.picks[0], fair: 7.75 }, plan.picks[1]] });
  const many = Object.fromEntries(Array.from({ length: 3100 }, (_, i) => [String(202601010101 + i), entry]));
  assert.equal(Object.keys(trim(many)).length, 3000);
  assert.ok(!('202601010101' in trim(many)) && '202601013200' in trim(many));
});
