import assert from 'node:assert/strict';
import { test } from 'node:test';
import { combosOf, costOf, fundsNow, gainOf, pointsOf, stakesFor } from '../public/lib/bankroll.js';
import { frameOf } from '../public/lib/engine.js';
import { DECIDE, FORMS, LINE, MODEL, PARTNERS, READY, floorOf, liveEntry, liveModel, slipsOf } from '../public/lib/live.js';
import { makeMarket, videoField } from './market.mjs';

const field = videoField();
// 直前モデルと同じ 2着・3着の補正で作った市場。どの馬の複勝も、控除率ぶんだけ損になる
const { odds } = makeMarket(field, MODEL.discount);
const horses = field.map((win, i) => ({ num: i + 1, frame: frameOf(i + 1, field.length), name: `${i + 1}番の馬`, scratched: false, win }));
/** num の複勝だけを times 倍にする。 */
const generous = (num, times, prices = odds) => ({ ...prices, place: { ...prices.place, [num]: prices.place[num].map((x) => x * times) } });
const favorites = [...horses].sort((a, b) => b.win - a.win).map((x) => x.num);
const [first, second] = favorites;
const near = (a, b, within, note) => assert.ok(Math.abs(a - b) <= within, `${note ?? ''} ${a} ≠ ${b}`);
const row = (model, num) => model.rows.find((x) => x.num === num);

test('単勝と複勝が釣り合っていれば、★は付かない。複勝だけ高く付いた馬に★が付く', () => {
  const calm = liveModel(horses, odds);
  assert.deepEqual([calm.rows.length, calm.told, calm.skip, calm.placeCount], [17, true, null, 3]);
  assert.ok(calm.rows.every((x) => !x.star && x.ev < 1), calm.rows.map((x) => x.ev.toFixed(2)).join());
  assert.deepEqual(calm.rows.slice(0, 3).map((x) => x.num), favorites.slice(0, 3), '勝率の高い順');
  near(calm.rows.reduce((n, x) => n + x.win, 0), 1, 1e-9);
  near(calm.rows.reduce((n, x) => n + x.place, 0), 3 * MODEL.place, 0.02, '複勝圏は 3 頭');
  const model = liveModel(horses, generous(second, 1.5));
  assert.deepEqual(model.rows.filter((x) => x.star).map((x) => x.num), [second]);
  near(row(model, second).ev, row(calm, second).ev * 1.5, 0.02);
  assert.equal(row(model, second).place, row(calm, second).place, '確率は複勝オッズに左右されない');
});

test('★は期待値 105% から。単勝 10 倍以上の馬には付けない', () => {
  const base = row(liveModel(horses, odds), second).ev;
  const at = (ev) => row(liveModel(horses, generous(second, ev / base)), second);
  assert.deepEqual([LINE - 0.01, LINE + 0.01].map((ev) => at(ev).star), [false, true]);
  const long = horses.find((x) => odds.win[x.num] >= 10 && odds.win[x.num] < 20).num;
  const model = liveModel(horses, generous(long, 3));
  assert.ok(row(model, long).ev > 1.5 && !row(model, long).star);
  assert.deepEqual(slipsOf(model, { place: 1000, exacta: 1000, trifecta: 1500 }), []);
});

test('前日予想は 1 割だけ混ぜる。無ければオッズだけで計算する', () => {
  const bold = horses.map((x) => ({ ...x, win: x.num === second ? x.win * 3 : x.win }));
  const [mixed, plain] = [liveModel(bold, odds), liveModel(horses, odds)];
  const lift = (row(mixed, second).win / row(plain, second).win) / (row(mixed, first).win / row(plain, first).win);
  near(lift, 3 ** MODEL.before, 1e-6, '予想が 3 倍でも、確率は 1.1 倍ほど');
  assert.ok(row(mixed, second).rival.win > row(mixed, second).win, '開発者の方式は、予想をもっと強く信じる');
  const alone = liveModel(horses.map((x) => ({ ...x, win: null })), odds);
  assert.deepEqual([alone.told, alone.rows[0].before, alone.rows[0].rival], [false, null, null]);
  near(alone.rows[0].win, plain.rows[0].win, 0.01);
  assert.equal(liveModel(horses.map((x, i) => ({ ...x, win: i < 4 ? x.win : null })), odds).told, false, '数頭分しか無い予想は使わない');
});

test('対象外: 障害、7 頭以下。オッズがそろうまでは計算しない。取り消した馬は除く', () => {
  assert.equal(liveModel(horses, generous(second, 2), { jump: true }).skip, 'jump');
  assert.ok(liveModel(horses, generous(second, 2), { jump: true }).rows.every((x) => !x.star));
  const seven = field.slice(0, 7).map((x) => x / field.slice(0, 7).reduce((a, b) => a + b, 0));
  const small = makeMarket(seven, MODEL.discount).odds;
  assert.equal(liveModel(horses.slice(0, 7), generous(4, 2, small)).skip, 'few');
  assert.equal(liveModel(horses, { win: odds.win }), null);
  assert.equal(liveModel(horses, { place: odds.place }), null);
  const without = (table) => Object.fromEntries(Object.entries(table).filter(([k]) => k !== String(first)));
  const left = liveModel(horses.map((x) => ({ ...x, scratched: x.num === first })), { ...odds, win: without(odds.win), place: without(odds.place) });
  assert.equal(left.rows.length, 16);
  assert.ok(!row(left, first) && left.skip === null);
  near(left.rows.reduce((n, x) => n + x.win, 0), 1, 1e-9);
});

test('買い目は、★の複勝と、★を 1 着に固定した馬単。3連単は、買わなくても記録だけ残す。相手は勝率の高い順で、予算が足りなければ減らす', () => {
  const model = liveModel(horses, generous(second, 1.5));
  const others = favorites.filter((x) => x !== second);
  const [place, exacta] = slipsOf(model, { place: 2000, exacta: 1000, trifecta: 0 });
  const x = row(model, second);
  assert.deepEqual(place, { type: 'place', num: second, stake: 2000, low: x.low, high: x.high, pay: +x.pay.toFixed(2), place: +x.place.toFixed(4), ev: +x.ev.toFixed(4) });
  assert.deepEqual(exacta, { type: 'exacta', num: second, others: others.slice(0, PARTNERS), stake: 300 });
  assert.deepEqual(slipsOf(model, { place: 100, exacta: 200, trifecta: 0 })[1].others, others.slice(0, 2));
  assert.equal(slipsOf(model, { place: 100, exacta: 0, trifecta: 300 }).length, 1);
  assert.deepEqual(slipsOf(liveModel(horses, odds), { place: 2000, exacta: 1000, trifecta: 1500 }), []);
  const entry = liveEntry(model, [place, exacta], 123);
  assert.deepEqual([entry.at, entry.slips.length, entry.end, entry.result], [123, 2, null, null]);
  const trial = entry.rival.filter((b) => b.type === 'trifecta');
  assert.deepEqual(trial, [{ type: 'trifecta', num: second, others: others.slice(0, 3), thirds: others.slice(0, 6), stake: 100 }], '3連単は、買わなくても 15 点を記録しておく');
  assert.ok(entry.rival.every((b) => ['win', 'trifecta'].includes(b.type) && b.stake === 100));
  assert.ok(liveEntry(liveModel(horses, odds), [], 123).rival.every((b) => b.type === 'win'), '★が無ければ記録しない');
});

test('3連単は★の馬を 1 着に固定し、金額が足りる中でいちばん点数の多い形で買う', () => {
  const model = liveModel(horses, generous(second, 1.5));
  const others = favorites.filter((x) => x !== second);
  const at = (trifecta) => slipsOf(model, { place: 1000, exacta: 0, trifecta })[1];
  const shape = (x) => x && [x.others.length, x.thirds.length, pointsOf(x), x.stake];
  assert.deepEqual([300, 400, 900, 1000, 1400, 1500, 2900, 3000].map((yen) => shape(at(yen))), [
    undefined, [1, 5, 4, 100], [1, 5, 4, 200], [2, 6, 10, 100], [2, 6, 10, 100], [3, 6, 15, 100], [3, 6, 15, 100], [3, 6, 15, 200]]);
  assert.deepEqual(FORMS.map((form) => pointsOf({ num: 9, others: [1, 2, 3].slice(0, form.seconds), thirds: [1, 2, 3, 4, 5, 6].slice(0, form.thirds) })), FORMS.map((form) => form.points));
  const slip = at(1500);
  const combos = combosOf(slip);
  assert.deepEqual([slip.type, slip.num, costOf([slip])], ['trifecta', second, 1500]);
  assert.equal(new Set(combos.map(String)).size, 15);
  assert.ok(combos.every(([a, b, c]) => a === second && others.slice(0, 3).includes(b) && others.slice(0, 6).includes(c) && b !== c));
  assert.deepEqual([combosOf({ num: 4 }), combosOf({ num: 4, others: [1, 2] })], [[[4]], [[4, 1], [4, 2]]]);
});

test('見送りの目安は、期待値が 100% になる複勝の下限', () => {
  for (const [low, ev, floor] of [[1.5, 1.07, 1.5], [2.1, 1.1, 2], [3, 1.2, 2.5], [1.2, 1.05, 1.2]]) assert.equal(floorOf({ low, ev }), floor);
});

test('賭け金は、いまの資金に対する割合。100 円単位に切り捨て、複勝は最低 100 円。3連単は「標準+3連単」だけ', () => {
  assert.deepEqual(stakesFor(100_000, 'normal'), { place: 2000, exacta: 500, trifecta: 0 });
  assert.deepEqual(stakesFor(118_354, 'normal'), { place: 2300, exacta: 500, trifecta: 0 });
  assert.deepEqual(stakesFor(300_000, 'triple'), { place: 6000, exacta: 1500, trifecta: 1500 });
  assert.deepEqual(stakesFor(100_000, 'bold'), { place: 3000, exacta: 1000, trifecta: 0 });
  assert.deepEqual(stakesFor(100_000, 'careful'), { place: 1000, exacta: 0, trifecta: 0 });
  assert.deepEqual(stakesFor(3000, 'triple'), { place: 100, exacta: 0, trifecta: 0 });
  assert.deepEqual(stakesFor(0, 'normal'), { place: 100, exacta: 0, trifecta: 0 });
});

test('資金は、書き込んだあとに決めた★の損得で増減する。結果待ちの分は減らしておく', () => {
  const slips = [{ type: 'place', num: 3, stake: 2000 }, { type: 'exacta', num: 3, others: [1, 2, 4], stake: 100 }];
  const won = { slips: [{ back: 3800, refund: 0 }, { back: 0, refund: 100 }], rival: [] };
  assert.deepEqual([gainOf({ slips, result: null }), gainOf({ slips, result: won })], [-2300, 1600]);
  const lives = { a: { at: 50, slips, result: won }, b: { at: 150, slips, result: won }, c: { at: 200, slips, result: null }, d: { at: 300, slips: [], result: null } };
  const funds = (fundsAt, except) => fundsNow({ funds: 100_000, fundsAt }, lives, except);
  assert.deepEqual([funds(0), funds(100), funds(100, 'c'), funds(400)], [100_900, 99_300, 101_600, 100_000]);
  assert.equal(fundsNow({ funds: 1000, fundsAt: 0 }, { c: lives.c }), 0, 'マイナスにはしない');
});

test('決めるのは発走 3 分前、投票の用意は 10 分前から', () => {
  assert.deepEqual([DECIDE, READY], [180_000, 600_000]);
});
