// 過去のオッズでの検証を、新しい週から 1 レースずつ進める係。途中で止めても、終わった日の分は残る。

import { LEARNED, VERSION, addRace, newDay, packDay, readWeek, weeksOf } from './past.js';
import { raceId } from './race.js';

const RACES_A_WEEK = 65; // 残り時間の見積もりに使う
const WAITS = [7, 20, 60, 600, 600, 600]; // 失敗したときに、待ってから試し直す秒数。それでもだめなら止める
export const ALL = '99999999'; // きのうまで全部

/**
 * load(道) はデータを取る関数(失敗は code の付いた Error)、save(中身) は集計を保存する関数、today() はきょうの日付、
 * hold() はレース中ならその終わりの時刻(ほかの時間は null)、changed() は様子が変わったときに呼ぶ関数。
 */
export function createStudy({ load, save, today, hold, changed, sleep = (ms) => new Promise((done) => { setTimeout(done, ms); }), now = Date.now }) {
  const study = {
    on: false, // 始めてから止めるまで true。画面を閉じても、次に開いたときに続きから進める
    limit: LEARNED, // この日までのレースで確かめる
    weeks: {}, // 読んだ週 → その週に成績の出た開催日
    days: {}, // 開催日 → 集計
    stale: false, // 前の版の計算だったので、集計を捨てたか
    running: false,
    elsewhere: false, // 同じパソコンの、ほかの画面が進めているか
    holding: null, // レース中で待っているなら、始める時刻
    error: null,
    step: null, // いま何週目の、どの日の、何レース目か
  };
  let turn = 0; // 止めたあとに届いた返事を捨てるための番号
  let hurry = false; // レース中でも進める

  const missing = (date) => date <= study.limit && !study.days[date];
  /** まだ読む必要のある週。 */
  const remaining = () => weeksOf(today()).filter(({ from, first }) => (study.weeks[from] ? study.weeks[from].some(missing) : first <= study.limit));
  const keep = () => save({ version: VERSION, on: study.on, limit: study.limit, weeks: study.weeks, days: study.days });

  /** 1 件取る。JRA-VAN にデータが無ければ null。通信の失敗は、少し待って試し直す。 */
  async function fetchOne(path, mine) {
    for (let attempt = 0; ; attempt++) {
      for (let until; mine === turn && !hurry && (until = await hold());) {
        study.holding = until;
        changed();
        await sleep(15_000);
      }
      if (mine !== turn) return null;
      study.holding = null;
      try {
        const bytes = await load(path);
        study.error = null;
        return bytes;
      } catch (error) {
        study.error = error.code === '-1' ? null : error;
        if (!study.error) return null;
        if (error.setup || attempt >= WAITS.length || mine !== turn) throw error;
        changed();
        await sleep(WAITS[attempt] * 1000);
      }
    }
  }

  async function run(mine) {
    const weeks = remaining();
    let [read, taken] = [0, 0]; // 読んだレースの数と、かかった時間
    const left = (races) => (read > 20 ? (taken / read) * races : null);
    for (const [i, week] of weeks.entries()) {
      const later = RACES_A_WEEK * (weeks.length - i - 1); // このあとの週のレースの数
      study.step = { week: i + 1, weeks: weeks.length, date: null, done: 0, races: 0, left: left(later + RACES_A_WEEK) };
      changed();
      const bytes = await fetchOne(`/api/past?from=${week.from}&to=${week.to}`, mine);
      if (mine !== turn) return;
      const races = bytes ? readWeek(bytes) : [];
      const dates = [...new Set(races.map((x) => x.race.date))];
      for (const date of dates.filter(missing)) {
        const day = newDay();
        const list = races.filter((x) => x.race.date === date);
        for (const [done, entry] of list.entries()) {
          Object.assign(study.step, { date, done, races: list.length, left: left(later + list.length - done) });
          changed();
          const from = now();
          const trend = await fetchOne(`/api/trend?race=${raceId(entry.race)}`, mine);
          if (mine !== turn) return;
          addRace(day, entry, trend);
          read++;
          taken += now() - from;
        }
        study.days[date] = packDay(day);
        keep();
      }
      if (dates.length || week.from !== weeksOf(today())[0].from) study.weeks[week.from] = dates; // 先週の分が空なら、まだ出ていないだけかもしれないので、次にまた見る
      keep();
    }
  }

  function finish(rest) {
    hurry = false;
    Object.assign(study, { running: false, holding: null, step: null, ...rest });
    changed();
  }

  return {
    study,
    remaining,
    /** 保存してあった集計を入れる。進めている間は、手元のほうが新しいので何もしない。 */
    open(saved) {
      if (study.running || saved.version == null) return;
      const usable = saved.version === VERSION;
      Object.assign(study, { on: Boolean(saved.on), limit: saved.limit === ALL ? ALL : LEARNED, weeks: usable ? saved.weeks : {}, days: usable ? saved.days : {}, stale: !usable });
      changed();
    },
    /** 始める(止めたあとは続きから)。atOnce なら、レース中でも待たずに進める。 */
    async start({ atOnce = false } = {}) {
      hurry ||= atOnce;
      if (study.running) return;
      const mine = ++turn;
      Object.assign(study, { on: true, running: true, elsewhere: false, stale: false, error: null });
      keep();
      changed();
      let error = null;
      try {
        await run(mine);
      } catch (e) {
        error = e;
      }
      if (mine === turn) finish({ error });
    },
    stop() {
      turn++;
      study.on = false;
      keep();
      finish({ error: null });
    },
    leave() {
      study.elsewhere = true;
      changed();
    },
    setLimit(limit) {
      study.limit = limit;
      keep();
      changed();
    },
  };
}
