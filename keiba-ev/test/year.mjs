// テスト用の、作り物の 1 年分の成績。どの週も、同じ馬が同じように走る。JRA-VAN のデータは含まない。
import { LENGTH } from '../public/lib/jv.js';
import { dayRecords } from './jvdata.mjs';

const RUNNERS = 7;
/** 1 着から順の馬番。レースごとに変える。 */
const orderOf = ({ track, number }) => Array.from({ length: RUNNERS }, (_, i) => ((i * 3 + track + number) % RUNNERS) + 1);
/** 1 週間分(20 レース)。馬の id は、テスト用の出馬表(dayRecords)で同じ競馬場・同じレース番号に出る馬と同じになる。 */
const RACES = [6, 9].flatMap((track) => Array.from({ length: 10 }, (_, i) => ({ date: '20000101', track, number: i + 3 })));
const WEEK = Buffer.concat(RACES.map((race) => dayRecords(race, {
  names: Array(RUNNERS).fill('テスト'), distance: 1600 + (race.number % 3) * 200, track: race.number % 2 ? 24 : 17, cls: ['005', '010', '703'][race.number % 3],
  horse: (num) => {
    const order = orderOf(race).indexOf(num) + 1;
    return { order, odds: 2 * order, time: 95 + (race.number % 3) * 12 + order * 0.3, sex: num % 3 ? 1 : 2, age: 3 + (num % 4), load: 54 + (num % 3) };
  },
})));

/** date に開催された 1 週間分の成績。 */
export function weekResults(date) {
  const bytes = Buffer.from(WEEK);
  for (let at = 0; at < bytes.length; at += LENGTH[bytes.toString('latin1', at, at + 2)]) bytes.write(date, at + 11, 'latin1');
  return bytes;
}
