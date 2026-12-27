// JRA-VAN Data Lab.(JV-Link)のレコードを読む。
// 位置と長さは JV-Data 仕様書どおり(位置は 1 から数えるバイト位置、文字は Shift_JIS、各レコードは CR LF で終わる)。

import { raceId } from './race.js';
import { TYPE_KEYS, frameOf } from './engine.js';

export const LENGTH = { RA: 1272, SE: 555, HR: 719, O1: 962, O2: 2042, O3: 2654, O4: 4031, O5: 12293, O6: 83285 };

// 券種ごとの場所: [レコード, 発売フラグの位置, 表の位置, 件数, 組番の桁数, オッズの桁数, 1 件の長さ]
export const PLACES = {
  win: ['O1', 40, 44, 28, 2, 4, 8],
  place: ['O1', 41, 268, 28, 2, 4, 12],
  bracket: ['O1', 42, 604, 36, 2, 5, 9],
  quinella: ['O2', 40, 41, 153, 4, 6, 13],
  wide: ['O3', 40, 41, 153, 4, 5, 17],
  exacta: ['O4', 40, 41, 306, 4, 6, 13],
  trio: ['O5', 40, 41, 816, 6, 6, 15],
  trifecta: ['O6', 40, 41, 4896, 6, 7, 17],
};
const RANGE = new Set(['place', 'wide']);
// 払戻(HR)の場所: [表の位置, 件数, 組番の桁数, 1 件の長さ]。払戻金は組番のあとの 9 桁(100 円あたりの円)
export const PAID = {
  win: [103, 3, 2, 13], place: [142, 5, 2, 13], bracket: [207, 3, 2, 13], quinella: [246, 3, 4, 16], wide: [294, 7, 4, 16],
  exacta: [454, 6, 4, 16], trio: [550, 3, 6, 18], trifecta: [604, 6, 6, 19],
};
const FLAGS = ['win', 'place', 'bracket', 'quinella', 'wide', null, 'exacta', 'trio', 'trifecta']; // 不成立・特払の印の並び
const KIND = {
  1: { label: 'オッズ' }, 2: { label: '前日の最終オッズ' }, 3: { label: '最終オッズ', final: true },
  4: { label: '確定オッズ', final: true }, 5: { label: '確定オッズ', final: true },
};
const GRADES = { A: 'GⅠ', B: 'GⅡ', C: 'GⅢ', D: '重賞', F: 'J・GⅠ', G: 'J・GⅡ', H: 'J・GⅢ', L: '(L)' };
const AGES = { 11: '2歳', 12: '3歳', 13: '3歳以上', 14: '4歳以上', 18: '障害3歳以上', 19: '障害4歳以上' };
const SHORT_AGES = { 11: '2歳', 12: '3歳', 18: '障害', 19: '障害' };
const CLASSES = { '005': '1勝クラス', '010': '2勝クラス', '016': '3勝クラス', 701: '新馬', 702: '未出走', 703: '未勝利', 999: 'オープン' };

const sjis = new TextDecoder('shift_jis');
const latin = new TextDecoder('latin1'); // 1 バイトを 1 文字にする

/** 続けて並んだレコードを 1 件ずつに分ける。text(位置, 長さ) は英数字、name(位置, 長さ) は日本語を取り出す。 */
export function records(bytes) {
  const out = [];
  let from = 0;
  for (let i = 0; i <= bytes.length; i++) {
    if (i < bytes.length && !(bytes[i] === 13 && bytes[i + 1] === 10)) continue;
    const body = bytes.subarray(from, i);
    const raw = bytes.subarray(from, i + 2);
    from = i + 2;
    i++;
    if (body.length < 27) continue;
    const plain = latin.decode(body);
    const type = plain.slice(0, 2);
    const text = (at, length) => plain.slice(at - 1, at - 1 + length);
    out.push({
      type,
      kind: text(3, 1), // データ区分
      race: { date: text(12, 8), track: +text(20, 2), number: +text(26, 2) },
      whole: body.length + 2 === LENGTH[type],
      raw,
      text,
      name: (at, length) => sjis.decode(body.subarray(at - 1, at - 1 + length)).replace(/[\s\u3000]+$/, '') || null,
    });
  }
  return out;
}

const LEVELS = { A: 8, B: 7, C: 6, 701: 0, 702: 1, 703: 1, '005': 2, '010': 3, '016': 4 };
/** レースの条件(RA から)。surface は芝 0・ダート 1・障害 2、level は格で、新馬 0・未勝利 1・1〜3勝クラス 2〜4・オープン 5・GⅢ 6・GⅡ 7・GⅠ 8。 */
export function conditionOf(r) {
  const code = +r.text(706, 2);
  return { surface: code >= 51 ? 2 : code >= 23 ? 1 : 0, distance: +r.text(698, 4), level: LEVELS[r.text(615, 1)] ?? LEVELS[r.text(635, 3)] ?? 5 };
}
/** 出走馬(SE から)。id は血統登録番号、sex は牡 1・牝 2・せん 3、load は負担重量(kg)、jockey は騎手コード。 */
export const runnerOf = (r) => ({ id: r.text(31, 10), sex: +r.text(79, 1), age: +r.text(83, 2), load: +r.text(289, 3) / 10, jockey: r.text(297, 5) });

const clock = (hhmm) => (/^([01]\d|2[0-3])[0-5]\d$/.test(hhmm) && hhmm !== '0000' ? `${+hhmm.slice(0, 2)}:${hhmm.slice(2)}` : null);
function course(code, distance) {
  const kind = code >= 10 && code <= 22 ? '芝' : code >= 23 && code <= 29 ? 'ダート' : code >= 51 && code <= 59 ? '障害' : '';
  return distance > 0 ? `${kind}${distance}m` : null;
}

/** 払戻。paid は組番 → 倍率、flat は当たりが無かった券種で全員に戻る倍率(特払)、refund は返還になった馬番と枠番。 */
function payouts(r) {
  const out = { paid: {}, flat: {}, refund: { horses: [], frames: [], pairs: [] } };
  for (const [type, [at, count, digits, size]] of Object.entries(PAID)) {
    out.paid[type] = {};
    const flag = FLAGS.indexOf(type);
    const amount = (i) => +r.text(at + i * size + digits, 9) / 100;
    if (r.text(32 + flag, 1) === '1') out.flat[type] = 1; // 不成立は全額戻る
    else if (r.text(41 + flag, 1) === '1') out.flat[type] = amount(0);
    for (let i = 0; i < count; i++) {
      const key = r.text(at + i * size, digits);
      const id = !key.trim() ? null : type === 'win' || type === 'place' ? (+key || null) : comboKey(key, digits);
      if (id != null && amount(i) > 0) out.paid[type][id] = amount(i);
    }
  }
  const marked = (at, count) => [...r.text(at, count)].flatMap((x, i) => (x === '1' ? [i + 1] : []));
  Object.assign(out.refund, { horses: marked(59, 28), frames: marked(87, 8), pairs: marked(95, 8) });
  return out;
}

/** 1 日分の出馬表と、確定したレースの払戻。同じレースのデータが何度も届いたときは、後のもの(新しいもの)を使う。 */
export function parseDay(bytes) {
  const races = new Map();
  for (const r of records(bytes)) {
    if (!r.whole || !['RA', 'SE', 'HR'].includes(r.type) || !(r.race.track >= 1 && r.race.track <= 10)) continue;
    const id = raceId(r.race);
    if (!races.has(id)) races.set(id, { race: r.race, info: null, cancelled: false, payouts: null, byNumber: new Map() });
    const entry = races.get(id);
    if (r.type === 'RA') {
      entry.cancelled = r.kind === '9' || r.kind === '0';
      const titled = r.name(573, 20) ?? r.name(33, 60);
      const [age, level] = [r.text(617, 2), CLASSES[r.text(635, 3)] ?? ''];
      entry.info = {
        name: titled ?? (`${AGES[age] ?? ''}${level}` || null),
        short: r.name(593, 12) ?? titled ?? (`${SHORT_AGES[age] ?? ''}${level}` || null), // 6 文字までの短い名前
        grade: GRADES[r.text(615, 1)] ?? null,
        start: clock(r.text(874, 4)),
        course: course(+r.text(706, 2), +r.text(698, 4)),
        ...conditionOf(r),
      };
    } else if (r.type === 'HR') {
      entry.payouts = r.kind === '1' || r.kind === '2' ? payouts(r) : null;
    } else {
      const num = +r.text(29, 2);
      if (!(num >= 1 && num <= 18)) continue; // 枠順が決まる前
      if (r.kind === '0') entry.byNumber.delete(num);
      else entry.byNumber.set(num, { ...runnerOf(r), num, frame: +r.text(28, 1) || null, name: r.name(41, 36), scratched: /[123]/.test(r.text(332, 1)) });
    }
  }
  return [...races.values()].map(({ byNumber, ...entry }) => ({ ...entry, horses: [...byNumber.values()].sort((a, b) => a.num - b.num) }))
    .sort((a, b) => (a.info?.start ?? '').padStart(5, '0').localeCompare((b.info?.start ?? '').padStart(5, '0')) || raceId(a.race).localeCompare(raceId(b.race)));
}

/** 「0012」→ 1.2。無投票と発売なしは null、数字として読めないものは undefined。 */
function odds(s) {
  if (/^\d+$/.test(s)) return +s ? +s / 10 : null;
  return /^( +|-+|\*+)$/.test(s) ? null : undefined;
}
const comboKey = (s, digits) => {
  const step = digits === 2 ? 1 : 2;
  const nums = [];
  for (let i = 0; i < s.length; i += step) nums.push(+s.slice(i, i + step));
  return nums.every((n) => n > 0) ? nums.join('-') : null;
};

/**
 * 1 レース分のオッズを画面用の形にする。card は出馬表(parseDay の 1 件)で、無ければ馬名なしで組み立てる。
 */
export function parseOdds(bytes, race, card = null) {
  const list = records(bytes).filter((r) => r.type in LENGTH && raceId(r.race) === raceId(race));
  if (!list.length) throw new Error(`${bytes.length ? '別のレースのデータが返ってきました' : 'オッズのデータが空でした'}`);
  const snapshot = { race, info: card?.info ?? null, horses: [], odds: {}, times: {}, offSale: [], failed: {}, unread: 0 };
  const latest = new Map();
  for (const r of list) latest.set(r.type, r);
  const scratched = new Set();
  const runners = [];
  for (const type of TYPE_KEYS) {
    const [recordType, flagAt, tableAt, count, keyDigits, oddsDigits, size] = PLACES[type];
    const r = latest.get(recordType);
    if (!r) {
      snapshot.failed[type] = 'JRA-VAN からデータが届いていません';
      continue;
    }
    if (!r.whole) {
      snapshot.failed[type] = 'データの長さが仕様と違います';
      continue;
    }
    if (r.kind === '9' || r.kind === '0') {
      snapshot.offSale.push(type);
      continue;
    }
    const table = {};
    for (let i = 0; i < count; i++) {
      const at = tableAt + i * size;
      const key = r.text(at, keyDigits);
      if (!key.trim()) continue;
      const id = type === 'win' || type === 'place' ? (+key || null) : comboKey(key, keyDigits);
      if (id == null) continue;
      const first = r.text(at + keyDigits, oddsDigits);
      if (type === 'win') {
        runners.push(id);
        if (/^(-+|\*+)$/.test(first)) scratched.add(id);
      }
      const values = [odds(first)];
      if (RANGE.has(type)) values.push(odds(r.text(at + keyDigits + oddsDigits, oddsDigits)));
      if (values.includes(undefined)) snapshot.unread++;
      else if (!values.includes(null)) table[id] = RANGE.has(type) ? values : values[0];
    }
    if (r.text(flagAt, 1) !== '7') {
      snapshot.offSale.push(type);
      continue;
    }
    snapshot.odds[type] = table;
    const stamp = r.text(28, 8); // 発表月日時分。締め切り後のオッズには入っていない
    const kind = KIND[r.kind] ?? KIND[1];
    snapshot.times[type] = {
      label: kind.label,
      clock: /^\d{8}$/.test(stamp) && +stamp ? `${stamp.slice(4, 6)}:${stamp.slice(6)}` : null,
      final: Boolean(kind.final),
      previousDay: r.kind === '2' || (/^\d{8}$/.test(stamp) && +stamp > 0 && stamp.slice(0, 4) !== race.date.slice(4)),
    };
  }
  const total = Math.max(0, ...runners);
  snapshot.horses = card?.horses.length
    ? card.horses.map((x) => ({ ...x, scratched: x.scratched || scratched.has(x.num) }))
    : runners.map((num) => ({ num, frame: frameOf(num, total), name: null, scratched: scratched.has(num) }));
  return snapshot;
}
