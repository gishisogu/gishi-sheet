// テスト用に、JV-Data と同じ並びのレコードを作る。中身は仮想市場のオッズで、JRA-VAN のデータは含まない。
import { frameOf } from '../public/lib/engine.js';
import { LENGTH, PAID, PLACES } from '../public/lib/jv.js';

// Shift_JIS の符号化表を、復号器を逆引きして作る
const encodeTable = new Map();
{
  const dec = new TextDecoder('shift_jis');
  for (let hi = 0x81; hi <= 0xfc; hi++) {
    if (hi >= 0xa0 && hi <= 0xdf) continue;
    for (let lo = 0x40; lo <= 0xfc; lo++) {
      const ch = dec.decode(new Uint8Array([hi, lo]));
      if (ch.length === 1 && ch !== '\ufffd' && !encodeTable.has(ch)) encodeTable.set(ch, [hi, lo]);
    }
  }
}
export const toSjis = (s) => Buffer.from([...s].flatMap((ch) => (ch.charCodeAt(0) < 0x80 ? [ch.charCodeAt(0)] : encodeTable.get(ch) ?? [0x3f])));

const pad = (n, width = 2) => String(n).padStart(width, '0');

function blank(type, race, kind) {
  const record = Buffer.alloc(LENGTH[type], 0x20);
  record.write('\r\n', LENGTH[type] - 2);
  const put = (at, value, size = null) => {
    const bytes = toSjis(String(value));
    if (size != null && bytes.length > size) throw new Error(`${type} ${at}: ${value}`);
    bytes.copy(record, at - 1);
  };
  put(1, `${type}${kind}${race.date}${race.date}${pad(race.track)}${pad(race.meeting ?? 5)}${pad(race.day ?? 7)}${pad(race.number)}`);
  return { record, put };
}

/**
 * 出馬表(RA と SE)。horse(馬番) は、その馬の { id, sex, age, load, jockey } と、確定した成績なら { order, time, odds }(着順・走破タイム(秒)・単勝オッズ)。
 */
export function dayRecords(race, { name = 'テスト記念', short = '', grade = ' ', start = '1545', distance = 2000, track = 17, age = 11, cls = 703, names, scratched = [], kind = '2', count = names.length, horse = () => ({}) } = {}) {
  const ra = blank('RA', race, kind);
  ra.put(33, name, 60);
  ra.put(573, name, 20);
  ra.put(593, short, 12);
  ra.put(615, grade);
  ra.put(617, pad(age));
  ra.put(635, pad(cls, 3));
  ra.put(698, pad(distance, 4));
  ra.put(706, pad(track));
  ra.put(874, start);
  const horses = names.map((title, i) => {
    const se = blank('SE', race, kind);
    se.put(28, frameOf(i + 1, count));
    se.put(29, pad(i + 1));
    se.put(41, title, 36);
    se.put(332, scratched.includes(i + 1) ? 1 : 0);
    const { id = `2022${pad(race.track)}${pad(race.number)}${pad(i + 1)}`, sex = 1, age = 4, load = 56, jockey = `010${pad(i + 1)}`, order = 0, time = 0, odds = 0 } = horse(i + 1);
    for (const [at, value, size] of [[31, id, 10], [79, sex, 1], [83, age, 2], [289, Math.round(load * 10), 3], [297, jockey, 5], [335, order, 2],
      [339, Math.floor(time / 60) * 1000 + Math.round((time % 60) * 10), 4], [360, Math.round(odds * 10), 4]]) se.put(at, pad(value, size), size);
    return se.record;
  });
  return Buffer.concat([ra.record, ...horses]);
}

/** オッズ(O1〜O6)。time は発表月日時分(12260318 など)。 */
export function oddsRecords(race, odds, { time = `${race.date.slice(4)}0318`, kind = '1', scratched = [], gone = '*', closed = [], only = null } = {}) {
  const n = Object.keys(odds.win).length;
  const list = new Map();
  for (const [type, [recordType, flagAt, tableAt, count, keyDigits, oddsDigits, size]] of Object.entries(PLACES)) {
    if (!list.has(recordType)) {
      const made = blank(recordType, race, kind);
      made.put(28, `${time}${pad(n)}${pad(n - scratched.length)}`);
      list.set(recordType, made);
    }
    const { put } = list.get(recordType);
    put(flagAt, closed.includes(type) || !Object.keys(odds[type]).length ? 0 : 7);
    const digits = (x) => pad(Math.min(Math.round(x * 10), 10 ** oddsDigits - 1), oddsDigits);
    const keys = Object.keys(odds[type]).map((key) => key.split('-').map(Number))
      .sort((a, b) => a.reduce((d, x, i) => d || x - b[i], 0));
    if (keys.length > count) throw new Error(`${type}: ${keys.length}件`);
    keys.forEach((nums, i) => {
      const at = tableAt + i * size;
      put(at, nums.map((x) => pad(x, keyDigits === 2 && nums.length === 2 ? 1 : 2)).join(''), keyDigits);
      const value = odds[type][nums.join('-')];
      const out = type !== 'bracket' && nums.some((x) => scratched.includes(x));
      const cells = [value].flat().map((x) => (out ? gone.repeat(oddsDigits) : digits(x))).join('');
      put(at + keyDigits, cells);
    });
  }
  return Buffer.concat([...list].filter(([type]) => !only || only.includes(type)).map(([, { record }]) => record));
}

/** 確定した 1 レース分(出馬表・払戻・3連単を除く最終オッズ)。過去のデータとして届く形。 */
export const settledRecords = (race, { names, odds, paid, day = {}, pay = {} }) => Buffer.concat([
  dayRecords(race, { names, ...day }), payoutRecord(race, paid, pay), oddsRecords(race, odds, { time: '00000000', kind: '5', only: ['O1', 'O2', 'O3', 'O4', 'O5'] }),
]);

/** 時系列オッズ。list は [時刻(1542 など), オッズ] の並び。 */
export const trendRecords = (race, list) => Buffer.concat(list.map(([clock, odds]) => oddsRecords(race, odds, { time: `${race.date.slice(4)}${clock}`, only: ['O1'] })));

/** 払戻(HR)。paid は { win: { 3: 7.7 }, bracket: { '3-5': 12.3 }, … }(倍率)、void_ は不成立、consolation は特払になった券種。 */
export function payoutRecord(race, paid, { kind = '2', void_ = [], consolation = {}, horses = [], frames = [], pairs = [] } = {}) {
  const { record, put } = blank('HR', race, kind);
  const flags = ['win', 'place', 'bracket', 'quinella', 'wide', null, 'exacta', 'trio', 'trifecta'];
  flags.forEach((type, i) => {
    put(32 + i, void_.includes(type) ? 1 : 0);
    put(41 + i, type in consolation ? 1 : 0);
    put(50 + i, 0);
  });
  for (const [at, count, marked] of [[59, 28, horses], [87, 8, frames], [95, 8, pairs]]) for (let i = 0; i < count; i++) put(at + i, marked.includes(i + 1) ? 1 : 0);
  for (const [type, [at, count, digits, size]] of Object.entries(PAID)) {
    const rows = type in consolation ? [[null, consolation[type]]] : Object.entries(paid[type] ?? {});
    if (rows.length > count) throw new Error(`${type}: ${rows.length}件`);
    rows.forEach(([key, value], i) => {
      const nums = key == null ? [] : key.split('-').map(Number);
      if (nums.length) put(at + i * size, nums.map((x) => pad(x, digits / nums.length)).join(''), digits);
      put(at + i * size + digits, pad(Math.round(value * 100), 9), 9);
    });
  }
  return record;
}
