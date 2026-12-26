import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDay } from '../public/lib/jv.js';
import { byGrade, entryOf, judge, judgeLive, liveRows, planOf, rivalRows, summarize, swing, tally, trim } from '../public/lib/ledger.js';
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

test('直前モデルの答え合わせ: 複勝・馬単ながし・開発者の方式の単勝を、返還や同着も含めて計算する', () => {
  const entry = { slips: [{ type: 'place', num: 7, stake: 2000 }, { type: 'exacta', num: 7, others: [12, 1, 3], stake: 200 }], rival: [{ type: 'win', num: 7, stake: 100 }, { type: 'win', num: 2, stake: 100 }] };
  const of = (paid, options) => { const { slips, rival } = judgeLive(entry, payouts(paid, options)); return [...slips, ...rival].map((x) => [x.back, x.refund]); };
  const paid = { win: { 7: 7.7 }, place: { 7: 2.1, 12: 3.4, 1: 1.1 }, exacta: { '7-12': 88.8 } };
  assert.deepEqual(of(paid), [[4200, 0], [17760, 0], [770, 0], [0, 0]]);
  assert.deepEqual(of({ win: { 12: 3 }, place: { 12: 1.5, 1: 1.1, 7: 1.3 }, exacta: { '12-7': 20 } }), [[2600, 0], [0, 0], [0, 0], [0, 0]], '2着なら馬単ははずれ');
  assert.deepEqual(of({ ...paid, win: { 7: 3, 12: 2 }, exacta: { '7-12': 20, '12-7': 15 } })[1], [4000, 0], '1着同着');
  assert.deepEqual(of(paid, { horses: [3] })[1], [17760, 200], '相手の 1 頭が除外なら、その分だけ返還');
  assert.deepEqual(of({ win: { 1: 2 }, place: { 1: 1.1, 3: 1.2, 12: 2 }, exacta: { '1-3': 9 } }, { horses: [7] }), [[0, 2000], [0, 600], [0, 100], [0, 0]], '★の馬が除外なら全部返還');
  assert.deepEqual(of(paid, { consolation: { exacta: 0.7 } })[1], [420, 0], '特払は、どの組にも 100 円につき 70 円');

  const form = { type: 'trifecta', num: 7, others: [12, 1, 3], thirds: [12, 1, 3, 5, 8, 2], stake: 200 };
  const three = (paid, options) => judgeLive({ slips: [form], rival: [] }, payouts(paid, options)).slips[0];
  assert.deepEqual(three({ trifecta: { '7-12-5': 80.5 } }), { back: 16100, refund: 0 });
  assert.deepEqual(three({ trifecta: { '7-5-12': 80.5 } }), { back: 0, refund: 0 }, '2着は 3 頭だけ');
  assert.deepEqual(three({ trifecta: { '12-7-5': 60 } }), { back: 0, refund: 0 }, '★が 1着でなければはずれ');
  assert.deepEqual(three({ trifecta: { '7-12-1': 30, '7-1-12': 25 } }), { back: 11000, refund: 0 }, '同着');
  assert.deepEqual(three({ trifecta: { '7-12-5': 80.5 } }, { horses: [3] }), { back: 16100, refund: 7 * 200 }, '除外の馬が入った 7 組は返還');
  assert.deepEqual(three({ trifecta: { '1-2-3': 9 } }, { horses: [7] }), { back: 0, refund: 15 * 200 });

  const done = [{ ...entry, result: judgeLive(entry, payouts(paid)) }, { ...entry, result: judgeLive(entry, payouts({ win: { 1: 2 }, place: { 1: 1.1 }, exacta: { '1-3': 9 } }, { horses: [7] })) }, { ...entry, result: null }];
  assert.deepEqual(tally(liveRows(done)), { races: 2, hits: 2, staked: 2600, back: 21960, hitRate: 1, rate: 21960 / 2600 }, '返還と結果待ちは数えない');
  assert.deepEqual(tally(rivalRows(done)), { races: 3, hits: 1, staked: 300, back: 770, hitRate: 1 / 3, rate: 770 / 300 });
  assert.deepEqual(tally([]), { races: 0, hits: 0, staked: 0, back: 0, hitRate: 0, rate: 0 });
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
