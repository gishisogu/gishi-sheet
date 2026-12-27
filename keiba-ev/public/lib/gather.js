// 馬ごとの足し引きに使う、過去 1 年の成績の表(form.js)を作る係。パソコンの画面が作って本体に置き、iPhone はできたものを読む。

import { VERSION, buildForm, looksRight, readResults } from './form.js';
import { weeksOf } from './past.js';

const WAITS = [7, 20, 60, 600]; // 失敗したときに、待ってから試し直す秒数。それでもだめなら、次の機会にまわす

/** 使える表か。まだ無いときや、前の版の計算で作ったものは使わない。 */
export const isUsable = (form) => form?.version === VERSION;
/** いちばん新しい表か。成績の出た週が増えたら、作り直す。 */
export const isCurrent = (form, today) => isUsable(form) && form.week === weeksOf(today)[0].from;

/**
 * load(道) はデータを取る関数(失敗は code の付いた Error)、save(表) は表を置く関数、today() はきょうの日付、
 * hold() はレース中ならその終わりの時刻(ほかの時間は null)、changed() は様子が変わったときに呼ぶ関数。
 */
export function createGather({ load, save, today, hold, changed, sleep = (ms) => new Promise((done) => { setTimeout(done, ms); }) }) {
  const gather = {
    running: false,
    holding: null, // レース中で待っているなら、始める時刻
    error: null,
    done: 0, // 読み終えた週の数
    weeks: 0,
  };
  let hurry = false; // レース中でも進める

  async function fetchWeek({ from, to }) {
    for (let attempt = 0; ; attempt++) {
      for (let until; !hurry && (until = await hold());) {
        gather.holding = until;
        changed();
        await sleep(15_000);
      }
      gather.holding = null;
      try {
        const bytes = await load(`/api/past?from=${from}&to=${to}`);
        gather.error = null;
        return bytes;
      } catch (error) {
        if (error.code === '-1') return null; // 開催が無かった週
        gather.error = error;
        if (error.setup || attempt >= WAITS.length) throw error;
        changed();
        await sleep(WAITS[attempt] * 1000);
      }
    }
  }

  return {
    gather,
    /** 表を作る。できた表を返す(だめなら null)。atOnce なら、レース中でも待たずに進める。 */
    async start({ atOnce = false } = {}) {
      hurry ||= atOnce;
      if (gather.running) return null;
      const weeks = weeksOf(today());
      Object.assign(gather, { running: true, error: null, done: 0, weeks: weeks.length });
      changed();
      try {
        const races = [];
        for (const week of weeks) {
          const bytes = await fetchWeek(week);
          if (bytes) for (const race of readResults(bytes)) races.push(race);
          gather.done++;
          changed();
        }
        if (!looksRight(races)) throw new Error('過去の成績を正しく読み取れませんでした。');
        const form = { ...buildForm(races), week: weeks[0].from };
        await save(form);
        return form;
      } catch (error) {
        gather.error = error;
        return null;
      } finally {
        hurry = false;
        Object.assign(gather, { running: false, holding: null });
        changed();
      }
    },
  };
}
