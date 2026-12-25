// 画面全体の流れ: 予想を読む → レースを決める → オッズを取り続ける → 期待値を計算する → 表示する。

import {
  betId, keepLastGood, matchHorses, nextDelay, noticesOf, oddsState, raceCandidates, startTime, todayJst,
} from './lib/board.js';
import { STERN4, evaluate } from './lib/engine.js';
import { decodeHtml } from './lib/html.js';
import { MEETINGS_TOKEN, loadOdds, parseMeetings, parseRaceId, raceId, raceLabel } from './lib/jra.js';
import { FIELDS, check, readPrediction } from './lib/prediction.js';
import { alertsView, betsView, headerView, oddsView, pickerView, predictionView, settingsView } from './views.js';

const STORE = 'keiba-ev';
const RETRY_SECONDS = 30;
const DEFAULTS = {
  interval: 60, minEv: 1, minProb: 0, sort: 'growth', rangeOdds: 'expected', discount: 'auto', marketWeight: 0, keepAwake: false, key: '',
};
const DISCOUNTS = { auto: undefined, stern: STERN4, none: { lambda: 1, tau: 1 } };

function readStore() {
  try {
    return JSON.parse(localStorage.getItem(STORE)) ?? {};
  } catch {
    return {};
  }
}
const stored = readStore();
const storedRace = parseRaceId(stored.race);

const state = {
  settings: { ...DEFAULTS, ...stored.settings },
  url: stored.url ?? '',
  predictions: stored.predictions ?? {}, // レースごとの予想
  waiting: null, // どのレースのものか決まっていない予想
  predictionVersion: 0,
  race: storedRace && storedRace.date >= todayJst() ? storedRace : null,
  type: 'all',
  snapshot: null,
  previous: null, // 1 つ前のオッズ(上がり下がりの表示用)
  fetchedAt: null,
  nextAt: null,
  loading: false,
  error: null,
  needKey: false,
  matched: null,
  result: null,
  before: null, // 1 つ前の計算結果(「新」の表示用)
  byKey: new Map(),
  calcError: null,
  notices: [],
  get prediction() {
    return (this.race ? this.predictions[raceId(this.race)] : this.waiting) ?? null;
  },
};

function save() {
  const { race, url, settings } = state;
  state.predictions = Object.fromEntries(Object.entries(state.predictions).sort(([a], [b]) => b.localeCompare(a)).slice(0, 40));
  try {
    localStorage.setItem(STORE, JSON.stringify({ race: race && raceId(race), url, settings, predictions: state.predictions }));
  } catch { /* プライベートブラウズなど。保存できなくても使える */ }
}

/* ---------- 通信 ---------- */

async function relay(path, fallbackCharset) {
  let response;
  let bytes;
  try {
    response = await fetch(path, {
      cache: 'no-store',
      headers: state.settings.key ? { 'x-access-key': state.settings.key } : {},
      signal: AbortSignal.timeout(50_000),
    });
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch {
    throw new Error(navigator.onLine === false ? 'インターネットにつながっていません' : 'サーバーにつながりません。動いているか確かめてください');
  }
  const refused = response.status === 401;
  if (state.needKey !== refused) {
    state.needKey = refused;
    render(); // 設定に合言葉の欄を出す・しまう
  }
  if (response.ok) return decodeHtml(bytes, response.headers.get('x-source-charset'), fallbackCharset);
  let message = `HTTP ${response.status}`;
  try {
    message = JSON.parse(new TextDecoder().decode(bytes)).error ?? message;
  } catch { /* 中継以外からの応答 */ }
  throw new Error(message);
}
const jraPage = (screen, token) => relay(`/relay/jra?screen=${screen}&cname=${encodeURIComponent(token)}`, 'shift_jis');
const loadMeetings = async () => parseMeetings(await jraPage('D', MEETINGS_TOKEN));

/* ---------- 計算 ---------- */

function compute() {
  const { prediction, snapshot, settings } = state;
  Object.assign(state, { matched: null, result: null, calcError: null, byKey: new Map() });
  if (!prediction || !snapshot?.horses.length || !Object.keys(snapshot.odds).length) return;
  state.matched = matchHorses(snapshot.horses, prediction.horses);
  if (state.matched.blocked) return;
  const filled = state.matched.horses.filter((x) => !x.scratched && Object.keys(FIELDS).some((f) => x[f] > 0));
  if (filled.length < 3) {
    state.calcError = '予想の数字が 3頭分以上必要です。';
    return;
  }
  try {
    state.result = evaluate(state.matched.horses, snapshot.odds, {
      discount: DISCOUNTS[settings.discount], marketWeight: settings.marketWeight, rangeOdds: settings.rangeOdds,
    });
    state.byKey = new Map(state.result.bets.map((b) => [betId(b), b]));
  } catch (error) {
    state.calcError = error.message;
  }
}

/** 予想や設定を変えたとき。オッズの変化ではないので「新」は付けない。 */
function recompute() {
  compute();
  state.before = null;
  save();
  render();
}

/* ---------- オッズの更新 ---------- */

let run = 0; // レースを切り替えたら、前のレースの応答を捨てるための番号

async function refresh() {
  if (!state.race || state.loading) return;
  const mine = ++run;
  state.loading = true;
  render();
  try {
    const next = await loadOdds(jraPage, state.race);
    if (mine !== run) return;
    const before = state.result;
    state.previous = state.snapshot;
    state.snapshot = keepLastGood(state.snapshot, next);
    state.fetchedAt = Date.now();
    state.error = null;
    compute();
    state.before = before;
  } catch (error) {
    if (mine !== run) return;
    state.error = error.message;
  }
  state.loading = false;
  schedule();
  render();
}

function schedule() {
  const { race, snapshot, error, needKey, settings } = state;
  const normal = nextDelay({
    setting: settings.interval, state: snapshot ? oddsState(snapshot) : 'live', start: startTime(race, snapshot?.info?.start),
  });
  const delay = needKey ? null : error ? RETRY_SECONDS : normal;
  state.nextAt = delay == null ? null : Date.now() + delay * 1000;
}

function tick() {
  const now = Date.now();
  header.tick(state, now);
  if (state.nextAt && now >= state.nextAt && !state.loading && document.visibilityState === 'visible') refresh();
}

function setRace(race) {
  run++;
  Object.assign(state, {
    race, snapshot: null, previous: null, before: null, fetchedAt: null, nextAt: null, loading: false, error: null,
  });
  if (state.waiting) {
    state.predictions[raceId(race)] = state.waiting;
    state.waiting = null;
    state.predictionVersion++;
  }
  recompute();
  refresh();
}

/* ---------- 予想 ---------- */

/** 予想がどのレースのものか決める。候補が 2 つあるときは、出馬表の馬名と合うほうを選ぶ。 */
async function findRace(found) {
  const candidates = raceCandidates(found.race, await loadMeetings().catch(() => []));
  if (candidates.length < 2) return { race: candidates[0] ?? null };
  for (const race of candidates) {
    const page = await loadOdds(jraPage, race, ['1']).catch(() => null);
    if (page && matchHorses(page.horses, found.horses).confirmed) return { race, other: candidates.find((r) => r !== race), sure: true };
  }
  return { race: candidates[0], other: candidates[1] };
}

async function adopt(found, hint) {
  if (found.horses.length < 3) throw new Error(`勝率・連対率・複勝率の表を見つけられませんでした。${hint}`);
  const { race, other, sure } = await findRace(found);
  const target = race ?? state.race;
  const prediction = { title: found.title, horses: found.horses, columns: found.columns, warnings: found.warnings };
  const read = `${found.horses.length}頭分(${Object.keys(found.columns).map((f) => FIELDS[f].label).join('・')})`;
  state.predictionVersion++;
  if (!target) {
    state.waiting = prediction;
    recompute();
    return `${read}を読み取りました。レースを特定できなかったので、画面左上の「レースを選ぶ」で選んでください。`;
  }
  state.predictions[raceId(target)] = prediction;
  state.waiting = null;
  if (state.race && raceId(state.race) === raceId(target)) recompute();
  else setRace(target);
  const why = !other ? '' : sure
    ? `ページの URL と本文でレースが食い違っていた(もう一方は${raceLabel(other)})ので、馬名が合うほうを選びました。`
    : `ただし、ページの URL と本文でレースが食い違っています(もう一方は${raceLabel(other)})。違うときは画面左上で選び直してください。`;
  return `${raceLabel(target)}の予想として、${read}を読み取りました。${why}`;
}

const wide = matchMedia('(min-width: 1000px)'); // style.css の広い画面と同じ幅

const actions = {
  refresh,
  show(wanted) {
    const view = wide.matches && wanted === 'bets' ? 'odds' : wanted; // 広い画面では買い目が常に左に出ている
    document.body.dataset.view = view;
    for (const tab of document.querySelectorAll('#tabs button')) {
      if (tab.dataset.view === view) tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
    }
    window.scrollTo(0, 0);
  },
  openPicker: () => openPicker(state.race, loadMeetings),
  chooseRace: setRace,
  setType(type) {
    state.type = type;
    render();
  },
  setSetting(change) {
    Object.assign(state.settings, change);
    if ('key' in change || 'interval' in change) {
      state.nextAt = null;
      if ('key' in change) refresh();
      else if (state.snapshot || state.error) schedule();
    }
    if ('keepAwake' in change) keepAwake();
    if ('minEv' in change || 'minProb' in change || 'sort' in change) {
      save();
      render();
    } else recompute();
  },
  async readUrl(url) {
    if (!url) throw new Error('URL を入れてください。');
    state.url = url;
    const html = await relay(`/relay/page?url=${encodeURIComponent(url)}`, 'utf-8');
    return adopt(readPrediction(html, { url }), 'ページの表をコピーして、下の欄に貼り付けてみてください。');
  },
  async readText(text) {
    if (!text.trim()) throw new Error('表を貼り付けてください。');
    return adopt(readPrediction(text), '馬番・馬名と確率が並んでいる部分をコピーしてください。');
  },
  /** 表の数字を直したとき。入力欄を作り直さないよう predictionVersion は変えない。 */
  editPrediction(horses) {
    const old = state.prediction ?? { title: null, columns: {} };
    const columns = {};
    for (const field of Object.keys(FIELDS)) {
      if (horses.some((x) => x[field] != null)) columns[field] = old.columns[field] ?? '手入力';
    }
    const next = Object.keys(columns).length ? { ...old, horses, columns, warnings: check(horses, columns) } : null;
    if (!state.race) state.waiting = next;
    else if (next) state.predictions[raceId(state.race)] = next;
    else delete state.predictions[raceId(state.race)];
    recompute();
  },
  clearPrediction() {
    if (state.race) delete state.predictions[raceId(state.race)];
    state.waiting = null;
    state.predictionVersion++;
    recompute();
  },
};

let wakeLock = null;
async function keepAwake() {
  if (!state.settings.keepAwake) {
    wakeLock?.release();
    wakeLock = null;
  } else if (document.visibilityState === 'visible') {
    wakeLock = await navigator.wakeLock?.request('screen').catch(() => null);
  }
}

/* ---------- 描画 ---------- */

const root = (id) => document.getElementById(id);
const header = headerView(actions);
const openPicker = pickerView(actions);
const views = [
  betsView(root('bets'), actions, state),
  oddsView(root('odds'), actions),
  predictionView(root('prediction'), actions, state),
  settingsView(root('settings'), actions, state),
];

function render() {
  state.notices = noticesOf(state);
  header.update(state);
  header.tick(state, Date.now());
  alertsView(state);
  for (const update of views) update(state);
}

root('tabs').addEventListener('click', (e) => {
  const view = e.target.closest('button')?.dataset.view;
  if (view) actions.show(view);
});
wide.addEventListener('change', () => actions.show(document.body.dataset.view));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  tick(); // 離れている間に更新時刻を過ぎていたら、すぐ取りに行く
  keepAwake();
});

actions.show('bets');
compute();
render();
refresh();
keepAwake();
setInterval(tick, 1000);
