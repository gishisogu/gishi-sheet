// 画面全体の流れ: 予想を読む → レースを決める → オッズを取り続ける → 期待値を計算する → 表示する。
// データは、パソコンで動いている本体(windows/Server.cs)から受け取る。

import {
  EV_STEPS, betId, dayAfter, inOrder, isDone, isOver, keepLastGood, matchHorses, nextDelay, nextRace, nextToScan, noticesOf, oddsState, scanDelay,
  startOf, titleOf, todayJst,
} from './lib/board.js';
import { fundsNow, stakesFor } from './lib/bankroll.js';
import { STERN4, evaluate } from './lib/engine.js';
import { createGather, isCurrent, isUsable } from './lib/gather.js';
import { decodeHtml } from './lib/html.js';
import { parseDay, parseOdds } from './lib/jv.js';
import { entryOf, judge, judgeLive, planOf, trim } from './lib/ledger.js';
import { DECIDE, READY, liveEntry, liveModel, slipsOf } from './lib/live.js';
import { BUY, phaseOf, planRace, stakeFor } from './lib/plan.js';
import { FIELDS, check, findPosts, readPrediction } from './lib/prediction.js';
import { TRACKS, parseRaceId, raceId, raceLabel, sameRace } from './lib/race.js';
import { createStudy } from './lib/study.js';
import { alertsView, betsView, headerView, oddsView, pickerView, predictionView, railView, recordView, settingsView, studyView } from './views.js';

const STORE = 'keiba-ev';
const RECORDS = 'keiba-ev-records'; // 枠連の成績の記録
const LIVES = 'keiba-ev-live'; // 直前モデルの成績の記録
const SITE = 'https://aikeiba-blog.com/'; // 予想を探すサイト
const RETRY_SECONDS = 20;
const DEFAULTS = {
  payout: 3000, interval: 30, minEv: 1, minProb: 0, sort: 'growth', rangeOdds: 'expected', discount: 'auto', marketWeight: 0, keepAwake: false,
  funds: 100_000, fundsAt: 0, pace: 'normal', // 直前モデルの資金(fundsAt に書き込んだ額)と賭け方
};
const DISCOUNTS = { auto: undefined, stern: STERN4, none: { lambda: 1, tau: 1 } };

function readStore(name) {
  try {
    return JSON.parse(localStorage.getItem(name)) ?? {};
  } catch {
    return {};
  }
}
const stored = readStore(STORE);

const state = {
  settings: { ...DEFAULTS, ...stored.settings },
  url: stored.url ?? '',
  posts: [], // 予想サイトの新着記事
  finding: true, // 予想とレースを調べている間
  guessed: false, // 出馬表を読めないまま、おおよその時刻でレースを選んだか
  findError: null,
  predictions: stored.predictions ?? {}, // レースごとの予想
  waiting: null, // どのレースのものか決まっていない予想
  predictionVersion: 0,
  cards: {}, // レースごとの出馬表(確定したレースは払戻も)
  cardsError: null,
  asking: true, // きょうとあすの開催を調べている間
  form: null, // 馬ごとの足し引きに使う、過去 1 年の成績の表
  records: readStore(RECORDS), // レースごとの、発走前に決めた枠連と結果
  lives: readStore(LIVES), // レースごとの、発走前に決めた直前モデルの買い目と結果
  race: null,
  chosen: false, // 利用者が選んだレースか。選んだあとは、予想を読み終えても勝手にほかのレースへ移らない
  scope: 'race', // 買い目を 1 レース分見るか(race)、全レース分見るか(all)
  type: 'all',
  boards: new Map(), // レースごとの最新のオッズと計算結果。at は取得した時刻
  snapshot: null,
  previous: null, // 1 つ前のオッズ(上がり下がりの表示用)
  fetchedAt: null,
  nextAt: null,
  loading: false,
  error: null,
  matched: null,
  result: null,
  before: null, // 1 つ前の計算結果(「新」の表示用)
  byKey: new Map(),
  calcError: null,
  notices: [],
  server: { local: false, lan: [], away: [] },
  get prediction() {
    return (this.race ? this.predictions[raceId(this.race)] : this.waiting) ?? null;
  },
  /** 予想か出馬表のある、きょう以降のレース(発走順)。 */
  get races() {
    const today = todayJst();
    const ids = new Set([...Object.keys(this.predictions), ...Object.keys(this.cards)]);
    return inOrder([...ids].map(parseRaceId).filter((r) => r && r.date >= today), this.cards);
  },
};

function save() {
  const { race, url, settings } = state;
  state.predictions = Object.fromEntries(Object.entries(state.predictions).sort(([a], [b]) => b.localeCompare(a)).slice(0, 72));
  try {
    localStorage.setItem(STORE, JSON.stringify({ race: race && raceId(race), url, settings, predictions: state.predictions }));
  } catch { /* プライベートブラウズなど。保存できなくても使える */ }
}
function saveRecords() {
  state.records = trim(state.records);
  state.lives = trim(state.lives);
  try {
    localStorage.setItem(RECORDS, JSON.stringify(state.records));
    localStorage.setItem(LIVES, JSON.stringify(state.lives));
  } catch { /* 同上 */ }
}

/* ---------- 本体との通信 ---------- */

class ApiError extends Error {
  constructor({ error, code, setup }) {
    super(error);
    Object.assign(this, { code, setup });
  }
}

async function api(path, init) {
  let response;
  let bytes;
  try {
    response = await fetch(path, { cache: 'no-store', signal: AbortSignal.timeout(60_000), ...init });
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch {
    const { local, lan } = state.server;
    throw new ApiError({ code: 'server', error: `パソコンの期待値ボードにつながりません。${
      !local && lan.includes(location.origin) ? 'いまのアドレスは、パソコンと同じ Wi-Fi のときだけ使えます。外では「そのほか」に出ているアドレスで開いてください。'
        : `${local ? '' : 'iPhone の Tailscale がオンか、'}パソコンで黒いウィンドウが開いたままか確かめてください。`}` });
  }
  if (response.ok) return { bytes, charset: response.headers.get('x-source-charset') };
  let reason;
  try {
    reason = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    reason = { code: 'http', error: `HTTP ${response.status}` };
  }
  throw new ApiError(reason);
}
const readPage = async (url) => {
  const { bytes, charset } = await api(`/api/page?url=${encodeURIComponent(url)}`);
  return decodeHtml(bytes, charset);
};

const days = new Map(); // 日付 → { at, error }

/** その日の出馬表を読む。取消や発走時刻の変更があるので、5 分たったら読み直す。 */
async function loadDay(date) {
  const known = days.get(date);
  if (known && Date.now() - known.at < (known.error ? 20_000 : 300_000)) {
    if (known.error) throw known.error;
    return;
  }
  const now = { at: Date.now() };
  days.set(date, now);
  try {
    const { bytes } = await api(`/api/day?date=${date}`);
    for (const card of parseDay(bytes)) state.cards[raceId(card.race)] = card;
    checkResults();
  } catch (error) {
    if (error.code === '-1') return; // 開催が無い日
    now.error = error;
    throw error;
  }
}

/** レース表に出す、きょうとあすの出馬表を読む。開いたまま日付が変わったら、その日の予想も 1 度だけ探す。 */
async function loadCards() {
  const today = todayJst();
  state.asking = true;
  render();
  const [failed] = await Promise.all([today, dayAfter(today)].map((date) => loadDay(date).catch((error) => {
    cardsAt = Date.now() + 60_000;
    return error;
  })));
  Object.assign(state, { asking: false, cardsError: failed?.message ?? null });
  render();
  if (lacks(today) && !searched.has(today)) findPredictions({ onlyNew: true, dates: [today] }).catch(() => {});
}

/** 払戻の出たレースを答え合わせする。中止になったレースは記録から外す。 */
function checkResults() {
  let changed = false;
  for (const [records, check] of [[state.records, judge], [state.lives, judgeLive]]) {
    for (const [id, entry] of Object.entries(records)) {
      const card = state.cards[id];
      if (entry.result || !(card?.payouts || card?.cancelled)) continue;
      if (card.cancelled) delete records[id];
      else entry.result = check(entry, card.payouts);
      changed = true;
    }
  }
  if (!changed) return;
  saveRecords();
  render();
}

/** 結果待ちのレースがある日。払戻が届くのは確定してから 1 週間ほど。 */
const waitingDays = (now = Date.now()) => [...new Set([...Object.entries(state.records), ...Object.entries(state.lives)]
  .filter(([, x]) => !x.result && now - x.at > 12 * 60_000 && now - x.at < 7 * 86400_000).map(([id]) => id.slice(0, 8)))];

async function loadOdds(race) {
  await loadDay(race.date).catch(() => {}); // 出馬表が読めなくてもオッズは出せる
  const card = state.cards[raceId(race)];
  try {
    return parseOdds((await api(`/api/odds?race=${raceId(race)}`)).bytes, race, card);
  } catch (error) {
    if (error.code !== '-1') throw error;
    return { race, info: card?.info ?? null, horses: card?.horses ?? [], odds: {}, times: {}, offSale: [], failed: {}, unread: 0 }; // 発売前
  }
}

/* ---------- 計算 ---------- */

function calculate(prediction, snapshot) {
  const { settings } = state;
  const out = { matched: null, result: null, calcError: null };
  if (!prediction || !snapshot?.horses.length || !Object.keys(snapshot.odds).length) return out;
  out.matched = matchHorses(snapshot.horses, prediction.horses);
  if (out.matched.blocked) return out;
  const filled = out.matched.horses.filter((x) => !x.scratched && Object.keys(FIELDS).some((f) => x[f] > 0));
  if (filled.length < 3) return { ...out, calcError: '予想の数字が 3頭分以上必要です。' };
  try {
    out.result = evaluate(out.matched.horses, snapshot.odds, {
      discount: DISCOUNTS[settings.discount], marketWeight: settings.marketWeight, rangeOdds: settings.rangeOdds,
    });
  } catch (error) {
    out.calcError = error.message;
  }
  return out;
}

const due = new Map(); // 裏で次に調べてよい時刻

/** 設定判別と買い目。発走 6 分前を過ぎて最初に届いたオッズ(at に取得)で買い目を決めて記録し、あとは見積もりだけを直す。発走したら、最後のものを残す。 */
function decide(race, snapshot, at, { result }) {
  const id = raceId(race);
  const entry = state.records[id];
  const start = startOf(race, state.cards);
  const phase = phaseOf(start);
  if (phase === 'over' || oddsState(snapshot) === 'final') return state.boards.get(id)?.plan ?? (entry ? planOf(entry) : null);
  const card = state.cards[id];
  if (card?.cancelled) return null;
  const { payout } = state.settings;
  if (isJump(card)) return { grade: null, picks: [], payout, jump: true };
  const out = snapshot.horses.filter((x) => x.scratched).length;
  // 決めたあとで除外の馬が出ると、枠連の割が大きく変わる。まだ間に合い、買うと決めていなかったレースなら決め直す
  const stale = entry && phase === 'now' && entry.grade < BUY && out > (entry.out ?? 0);
  const kept = entry && !stale && (entry.payout === payout ? entry.picks : entry.picks.map((x) => ({ ...x, stake: stakeFor(payout, x.odds) })));
  const plan = planRace(snapshot.horses, snapshot.odds, { discount: result?.discount ?? DISCOUNTS[state.settings.discount], payout, kept }) ?? (entry ? planOf(entry) : null);
  const ready = entry ? stale || entry.payout !== payout : phase !== 'before' && phaseOf(start, at) !== 'before' && oddsState(snapshot) === 'live';
  if (plan?.grade && ready) {
    state.records[id] = entryOf(plan, stale || !entry ? Date.now() : entry.at, stale || !entry ? out : entry.out);
    saveRecords();
  }
  return plan;
}

const isJump = (card) => Boolean(card?.info?.course?.startsWith('障害'));

/** 直前モデル。予想が無いレースと、別のレースの予想らしいときは、オッズだけで計算する。出馬表か過去の成績が無ければ、馬ごとの足し引きはしない。 */
function modelOf(race, snapshot, matched) {
  const card = state.cards[raceId(race)];
  return liveModel(matched && !matched.blocked ? matched.horses : snapshot.horses, snapshot.odds, { jump: isJump(card), race: card?.info && { ...race, ...card.info }, form: state.form });
}

/** 直前モデルの買い目。発走 3 分前を過ぎて最初に届いたオッズ(at に取得)で決めて記録し、あとは見積もりだけを直す。発走したら、最後のものを残す。 */
function decideLive(race, snapshot, at, matched) {
  const id = raceId(race);
  const start = startOf(race, state.cards);
  const phase = phaseOf(start, Date.now(), DECIDE);
  const closed = phase === 'over' || oddsState(snapshot) === 'final';
  const last = state.boards.get(id)?.live;
  if (closed && last) return state.lives[id] ? last : { ...last, slips: [] };
  const live = state.cards[id]?.cancelled ? null : modelOf(race, snapshot, matched);
  if (!live) return null;
  const { settings } = state;
  const stakes = stakesFor(fundsNow(settings, state.lives, id), settings.pace);
  const money = `${settings.fundsAt} ${settings.funds} ${settings.pace}`;
  let entry = state.lives[id];
  if (!entry && !closed && !live.skip && phase !== 'before' && phaseOf(start, at, DECIDE) !== 'before' && oddsState(snapshot) === 'live') {
    entry = { ...liveEntry(live, slipsOf(live, stakes), Date.now()), money };
    state.lives[id] = entry;
    saveRecords();
  } else if (entry && !closed && entry.money !== money) { // 資金や賭け方を変えたら、決めたあとでも、馬はそのままで金額だけは直す
    const kept = new Map(entry.slips.filter((x) => x.type === 'place').map((x) => [x.num, x]));
    const slips = slipsOf({ rows: live.rows.map((x) => ({ ...x, star: kept.has(x.num) && Boolean(x.pay) })) }, stakes);
    Object.assign(entry, { at: Date.now(), money, slips: slips.map((x) => (x.type === 'place' ? { ...kept.get(x.num), stake: x.stake } : x)) });
    saveRecords();
  }
  const now = new Map(live.rows.map((x) => [x.num, x]));
  const latest = (slip) => {
    const x = !closed && slip.type === 'place' && now.get(slip.num);
    return x?.pay ? { ...slip, low: x.low, high: x.high, pay: x.pay, place: x.place, ev: x.ev } : slip;
  };
  return { ...live, slips: entry ? entry.slips.map(latest) : closed ? [] : slipsOf(live, stakes) };
}

/** レースごとの計算結果を覚える。画面で選べるいちばん低い期待値にも届かない馬券は、一覧に出ないので捨てる。 */
function remember(race, snapshot, at, calculated) {
  const { matched, result } = calculated;
  state.boards.set(raceId(race), {
    race, snapshot, at, matched, plan: decide(race, snapshot, at, calculated), live: decideLive(race, snapshot, at, matched),
    total: result?.total ?? 0, bets: result?.bets.filter((b) => b.ev >= EV_STEPS[0]) ?? [],
  });
  due.set(raceId(race), at + scanDelay(race, state.cards));
}

function compute() {
  const { race, snapshot, fetchedAt } = state;
  const { matched, result, calcError } = calculate(state.prediction, snapshot);
  Object.assign(state, { matched, result, calcError, byKey: new Map(result?.bets.map((b) => [betId(b), b])) });
  if (race && snapshot) remember(race, snapshot, fetchedAt, { matched, result });
}

/** 予想や設定が変わったレースを計算し直す。オッズの変化ではないので「新」は付けない。 */
function recompute(ids = [...state.boards.keys()]) {
  for (const id of ids) {
    const board = state.boards.get(id);
    if (board) remember(board.race, board.snapshot, board.at, calculate(state.predictions[id], board.snapshot));
  }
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
    await loadDay(state.race.date).catch(() => {});
    if (mine !== run) return;
    if (state.guessed && state.cards[raceId(state.race)]) return pickNext();
    const next = await loadOdds(state.race);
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
    state.error = error;
  }
  state.loading = false;
  schedule();
  render();
}

function schedule() {
  const { race, snapshot, error, settings, cards } = state;
  const normal = nextDelay({ setting: settings.interval, state: snapshot ? oddsState(snapshot) : 'live', start: startOf(race, cards) });
  const delay = error ? RETRY_SECONDS : normal;
  state.nextAt = delay == null ? null : Date.now() + delay * 1000;
}

let scanning = false;
let scanAt = 0;

/** 選んでいないレースも、裏で 1 つずつ調べておく(全レースの買い目と点数の表示用)。あすのレースを見ている間も、きょうの残りは買い目を記録するために調べる。 */
async function scan() {
  const others = state.races.filter((r) => !sameRace(r, state.race) && [state.race?.date, todayJst()].includes(r.date));
  const race = nextToScan(others, due, state.cards);
  if (!race) return checkEnds();
  scanning = true;
  const id = raceId(race);
  try {
    const snapshot = keepLastGood(state.boards.get(id)?.snapshot, await loadOdds(race));
    if (!sameRace(race, state.race)) remember(race, snapshot, Date.now(), calculate(state.predictions[id], snapshot));
  } catch {
    due.set(id, Date.now() + 60_000);
    scanAt = Date.now() + RETRY_SECONDS * 1000;
  }
  scanning = false;
  scanAt = Math.max(scanAt, Date.now() + (others.every((r) => state.boards.has(raceId(r))) ? 5000 : 1500));
  render();
  if (isHidden()) scan(); // 裏に回ったタブでは時計が 1 分に 1 回しか進まないので、続けて調べる
}

const endsAt = new Map(); // 最終オッズを次に取りに行ってよい時刻

/** 決めた★の期待値が締め切りまでにどれだけ残ったかを、確定した最終オッズで 1 度だけ計算して記録する。 */
async function checkEnds(now = Date.now()) {
  const [id, entry] = Object.entries(state.lives).find(([key, x]) => x.slips.length && !x.end && now - x.at > 8 * 60_000 && now - x.at < 5 * 86400_000 && (endsAt.get(key) ?? 0) <= now) ?? [];
  if (!id) return;
  scanning = true;
  endsAt.set(id, now + 300_000);
  try {
    const race = parseRaceId(id);
    const snapshot = await loadOdds(race);
    const live = oddsState(snapshot) === 'final' && modelOf(race, snapshot, state.predictions[id] && matchHorses(snapshot.horses, state.predictions[id].horses));
    if (live) {
      entry.end = entry.slips.filter((x) => x.type === 'place').map((x) => +(live.rows.find((y) => y.num === x.num)?.ev ?? 0).toFixed(4));
      saveRecords();
      render();
    }
  } catch { /* あとでまた試す */ }
  scanning = false;
}

/* ---------- 過去のオッズでの検証 ---------- */

/** レース中(きょうの最初の発走の 30 分前から最後の発走まで)なら、その終わりの時刻。JRA-VAN からは 1 件ずつしか取れないので、オッズの更新と取り合いにしない。 */
async function racingUntil() {
  const today = todayJst();
  await loadDay(today).catch(() => {});
  const starts = Object.values(state.cards).filter((c) => c.race.date === today && !c.cancelled).map((c) => startOf(c.race, state.cards)).filter(Boolean);
  const end = Math.max(...starts) + 5 * 60_000;
  return starts.length && Date.now() > Math.min(...starts) - 30 * 60_000 && Date.now() < end ? end : null;
}

const loadPast = async (path) => (await api(path, { signal: AbortSignal.timeout(300_000) })).bytes;
const past = createStudy({
  load: loadPast,
  save: (data) => api('/api/study', { method: 'POST', body: JSON.stringify(data) }).catch(() => {}),
  today: todayJst,
  hold: racingUntil,
  changed: () => showStudy(state),
});
state.study = past.study;
state.remaining = past.remaining;

/** パソコンに置いてある検証の結果を読む。 */
const loadStudy = async () => past.open(JSON.parse(new TextDecoder().decode((await api('/api/study')).bytes)));

/** 始める。同じパソコンで開いている 2 つの画面が、同時に進めないようにする。 */
function startStudy(options) {
  if (past.study.running) return past.start(options);
  return navigator.locks.request('study', { ifAvailable: true }, async (lock) => {
    if (!lock) return past.leave();
    await loadStudy().catch(() => {}); // ほかの画面で進めた分があれば、その続きから
    return past.start(options);
  });
}

/* ---------- 馬ごとの足し引きに使う成績 ---------- */

const gathering = createGather({
  load: loadPast,
  save: (form) => api('/api/form', { method: 'POST', body: JSON.stringify(form) }).catch(() => {}),
  today: todayJst,
  hold: racingUntil,
  changed: () => render(),
});
state.gather = gathering.gather;

function useForm(form) {
  if (!isUsable(form) || form.week === state.form?.week) return;
  state.form = form;
  recompute();
}

/** 過去 1 年の成績の表をそろえる。パソコンに置いてあるものを読み、無いか古ければ、パソコンの画面が作り直す(同じパソコンの 2 つの画面が、同時に作らないようにする)。 */
async function gatherForm(options) {
  if (gathering.gather.running) return gathering.start(options);
  useForm(JSON.parse(new TextDecoder().decode((await api('/api/form')).bytes)));
  if (isCurrent(state.form, todayJst()) || !state.server.local) return;
  await navigator.locks.request('form', { ifAvailable: true }, async (lock) => { if (lock) useForm(await gathering.start(options)); });
  if (gathering.gather.error) formAt = Date.now() + 3600_000; // 何度も試し直したあとなので、間を空ける
}

let phases = '';
let resultsAt = 0; // 結果とパソコン側の様子を次に調べる時刻
let cardsAt = Infinity; // レース表の出馬表を次に読む時刻
let formAt = Infinity; // 過去の成績の表を次に確かめる時刻
const isHidden = () => document.visibilityState !== 'visible';

/** パソコン側の様子を聞く。新しい版に入れ替わっていたら、開いたままの画面も読み直す(文字を入れている間は待つ)。 */
async function askServer() {
  const old = state.server.version;
  const server = JSON.parse(new TextDecoder().decode((await api('/api/status')).bytes));
  if (old != null && server.version !== old) {
    if (!document.activeElement?.matches('input, textarea, select')) location.reload();
    return;
  }
  state.server = server;
  render();
}

function tick() {
  const now = Date.now();
  header.tick(state, now);
  const current = state.races.map((r) => startOf(r, state.cards)).map((start) => [phaseOf(start, now), phaseOf(start, now, DECIDE), phaseOf(start, now, READY)]).join();
  if (current !== phases) { // 「買いどき」などは、オッズが変わらなくても時刻で変わる
    phases = current;
    render();
  }
  const hidden = isHidden();
  if (hidden && !state.server.local) return; // iPhone では休む。パソコンでは、ほかの画面を見ている間も買い目の記録を続ける
  if (now >= resultsAt) {
    resultsAt = now + 60_000;
    for (const date of waitingDays(now)) loadDay(date).catch(() => {});
    askServer().catch(() => {});
    if (document.body.dataset.view === 'record') loadStudy().catch(() => {});
  }
  if (now >= cardsAt && (state.snapshot || state.error || !state.race)) { // はじめは、見ているレースのオッズを先に取る
    cardsAt = now + 15 * 60_000;
    loadCards();
  }
  if (now >= formAt) {
    formAt = now + 10 * 60_000;
    if (!isCurrent(state.form, todayJst(now))) gatherForm().catch(() => {});
  }
  if (state.loading) return;
  const late = state.nextAt && now >= state.nextAt;
  if (late) refresh();
  if ((!late || hidden) && !scanning && now >= scanAt && state.snapshot && !state.error) scan();
}

/** 次に発走するレースを選ぶ。 */
function pickNext(races = state.races) {
  const race = nextRace(races, state.cards);
  setRace(race);
  state.guessed = !state.cards[raceId(race)];
}

let switchedAt = 0;
let waitingRefresh;

function setRace(race) {
  run++;
  const known = state.boards.get(raceId(race));
  const recent = known && Date.now() - known.at < 300_000; // 裏で調べてあれば、まずそれを出す
  Object.assign(state, {
    race, scope: 'race', snapshot: recent ? known.snapshot : null, fetchedAt: recent ? known.at : null,
    previous: null, before: null, nextAt: null, loading: false, error: null, guessed: false, chosen: false,
  });
  if (state.waiting) {
    state.predictions[raceId(race)] = state.waiting;
    state.waiting = null;
    state.predictionVersion++;
  }
  compute();
  save();
  render();
  // 続けて切り替えている間は、最後のレースだけを取りに行く(JRA-VAN からは 1 件ずつしか取れない)
  clearTimeout(waitingRefresh);
  const quick = Date.now() - switchedAt < 800;
  switchedAt = Date.now();
  if (quick) waitingRefresh = setTimeout(refresh, 400);
  else refresh();
}

/* ---------- 予想 ---------- */

/** ページに日付が無いとき、その競馬場の開催がある日をきょうから探す。 */
async function guessDate(track) {
  const today = todayJst();
  for (const date of [today, dayAfter(today)]) {
    await loadDay(date).catch(() => {});
    if (Object.values(state.cards).some((c) => c.race.date === date && c.race.track === track)) return date;
  }
  return today;
}

/** 読み取った予想をレースごとに覚える。戻り値は、覚えたレース。onlyNew なら、もう予想のあるレースはそのままにする。 */
async function adopt(found, { hint = '', onlyNew = false } = {}) {
  const good = found.races.filter((r) => r.horses.length >= 3);
  if (!good.length) throw new Error(`勝率・連対率・複勝率の表を見つけられませんでした。${hint}`);
  const kept = [];
  for (const { race: { date, track, number }, horses, columns, warnings } of good) {
    const prediction = { title: found.title, horses, columns, warnings };
    const race = track && number ? { date: date ?? await guessDate(track), track, number } : good.length === 1 ? state.race : null;
    if (race) {
      kept.push(race);
      if (!onlyNew || !state.predictions[raceId(race)]) state.predictions[raceId(race)] = prediction;
    } else if (good.length === 1) state.waiting = prediction;
  }
  state.predictionVersion++;
  const fields = Object.keys(good[0].columns).map((f) => FIELDS[f].label).join('・');
  const what = good.length > 1
    ? `${[...new Set(kept.map((r) => TRACKS[r.track - 1]))].join('・')}の${good.length}レース分`
    : `${kept.length ? `${raceLabel(kept[0])}の` : ''}${good[0].horses.length}頭分`;
  const next = !kept.length ? 'レースを特定できなかったので、「レースを選ぶ」で選んでください。'
    : kept.every((r) => r.date < todayJst()) ? 'もう終わった開催の予想です。' : '';
  return { kept, message: `${what}の予想(${fields})を読み取りました。${next}` };
}

/** 予想を読み終えたあと、見るレースを決める。いま見ているレースの予想か、stay なら、そのまま。 */
async function settle(kept, stay = false) {
  recompute(kept.map(raceId));
  const races = kept.filter((r) => r.date >= todayJst());
  if (!races.length || (state.race && (stay || kept.some((r) => sameRace(r, state.race))))) return;
  await loadDay(races[0].date).catch(() => {});
  pickNext(races);
}

async function readUrl(url, onlyNew) {
  return adopt(readPrediction(await readPage(url), { url }), { hint: 'ページの表をコピーして、下の欄に貼り付けてみてください。', onlyNew });
}

let searches = 0; // 進んでいる調べ物の数
const searched = new Map(); // 日付 → 予想を探した時刻
/** その日のこれから発走するレースに、予想の無いものがあるか。 */
const lacks = (date) => state.races.some((r) => r.date === date && !isOver(r, state.cards) && !state.predictions[raceId(r)]);

/** 予想サイトの新着から、dates の日(無ければ次の開催日)の予想をすべて読む。戻り値は、読んだレースの数。 */
async function findPredictions({ onlyNew = false, dates = [] } = {}) {
  searches++;
  Object.assign(state, { finding: true, findError: null });
  render();
  const kept = [];
  let failure = null;
  try {
    const today = todayJst();
    for (const date of dates) searched.set(date, Date.now());
    state.posts = findPosts(await readPage(SITE), SITE);
    const wanted = dates.length ? dates : state.posts.map((p) => p.date).filter((d) => d >= today && !isDone(d, state.races, state.cards)).sort().slice(0, 1);
    for (const post of state.posts.filter((p) => wanted.includes(p.date))) {
      try {
        kept.push(...(await readUrl(post.url, onlyNew)).kept);
      } catch (error) {
        failure = error;
      }
    }
  } catch (error) {
    failure = error;
  }
  if (kept.length) await settle(kept, state.chosen);
  else state.findError = failure?.message ?? null;
  state.finding = --searches > 0;
  render();
  if (failure && !kept.length) throw failure;
  return kept.length;
}

// style.css と同じ条件。railed なら左にレース表が、wide なら買い目も、いつも出ている
const railed = matchMedia('(min-width: 740px) and (min-height: 480px)');
const wide = matchMedia('(min-width: 1160px)');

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
  openPicker: () => picker.open(state),
  loadCards,
  /** 利用者がレースを選んだとき。 */
  chooseRace(race) {
    const { view } = document.body.dataset;
    if (!wide.matches && (view === 'record' || view === 'settings')) actions.show('bets'); // レースの出ない画面にいたら、出る画面へ
    window.scrollTo(0, 0);
    if (sameRace(race, state.race)) actions.showRace();
    else setRace(race);
    state.chosen = true;
    const asked = Date.now() - (searched.get(race.date) ?? 0) < 10 * 60_000;
    if (!asked && !state.predictions[raceId(race)] && !isOver(race, state.cards)) findPredictions({ onlyNew: true, dates: [race.date] }).catch(() => {});
  },
  showRace() {
    state.scope = 'race';
    render();
  },
  showAll() {
    state.scope = 'all';
    render();
  },
  setType(type) {
    state.type = type;
    render();
  },
  setSetting(change) {
    Object.assign(state.settings, change);
    if ('interval' in change && (state.snapshot || state.error)) schedule();
    if ('keepAwake' in change) keepAwake();
    if (['rangeOdds', 'discount', 'marketWeight', 'payout', 'funds', 'pace'].some((name) => name in change)) recompute();
    else {
      save();
      render();
    }
  },
  gatherForm: (options) => gatherForm(options).catch(() => {}),
  startStudy,
  stopStudy: past.stop,
  setStudyLimit: past.setLimit,
  /** 外の iPhone からの通信を Windows に許可させる。管理者の確認に答えるまで待つ。 */
  async allowPhone() {
    try {
      await api('/api/allow', { method: 'POST', signal: AbortSignal.timeout(300_000) });
      return '許可しました。iPhone でもう一度開いてください。';
    } catch (error) {
      return error.message;
    }
  },
  async openSetup() {
    await api('/api/setup', { method: 'POST' }).catch(() => {});
  },
  async findPredictions() {
    const { race, races, cards } = state;
    const count = await findPredictions({ dates: race && race.date >= todayJst() && !isDone(race.date, races, cards) ? [race.date] : [] });
    return count ? `新着の予想を${count}レース分、読み直しました。` : 'これから行われる開催の予想は、まだ載っていません。';
  },
  async readUrl(url) {
    if (!url) throw new Error('URL を入れてください。');
    state.url = url;
    const { kept, message } = await readUrl(url);
    await settle(kept);
    return message;
  },
  async readText(text) {
    if (!text.trim()) throw new Error('表を貼り付けてください。');
    const { kept, message } = await adopt(readPrediction(text), { hint: '馬番・馬名と確率が並んでいる部分をコピーしてください。' });
    await settle(kept);
    return message;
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
    recompute([]);
  },
  clearPrediction() {
    if (state.race) delete state.predictions[raceId(state.race)];
    state.waiting = null;
    state.predictionVersion++;
    recompute([]);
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
const picker = pickerView(actions);
const drawRail = railView(actions);
const showRecord = recordView(root('record'));
const showStudy = studyView(root('record'), actions); // 成績の下に続ける
const views = [
  betsView(root('bets'), actions, state),
  oddsView(root('odds'), actions),
  predictionView(root('prediction'), actions, state),
  showRecord,
  showStudy,
  settingsView(root('settings'), actions, state),
];

let pressedAt = 0; // 押し始めた時刻。離したあとは 0
let waitingRender = null;
addEventListener('pointerdown', () => { pressedAt = Date.now(); }, true);
for (const end of ['click', 'pointercancel']) addEventListener(end, () => { pressedAt = 0; }, true);

function render() {
  // 押している間に描き直すと、ボタンが作り直されて、押したことにならない。離すまで(長くても 1 秒)待つ
  if (Date.now() - pressedAt < 1000) {
    waitingRender ??= setTimeout(() => { waitingRender = null; render(); }, 100);
    return;
  }
  state.notices = noticesOf(state);
  document.title = titleOf(state);
  header.update(state);
  header.tick(state, Date.now());
  alertsView(state, actions);
  picker.update(state);
  if (railed.matches) drawRail(state);
  for (const update of views) update(state);
}

root('tabs').addEventListener('click', (e) => {
  const view = e.target.closest('button')?.dataset.view;
  if (view) actions.show(view);
});
wide.addEventListener('change', () => actions.show(document.body.dataset.view));
/** 左にレース表が出ている間は、上のレース名を押せなくする。 */
function fit() {
  root('choose').disabled = railed.matches;
  if (railed.matches) root('picker').close();
  render();
}
railed.addEventListener('change', fit);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  tick(); // 離れている間に更新時刻を過ぎていたら、すぐ取りに行く
  keepAwake();
});

async function begin() {
  actions.show('bets');
  fit();
  keepAwake();
  setInterval(tick, 1000);
  Promise.all([askServer(), loadStudy()]).then(() => {
    formAt = 0;
    if (state.server.local && past.study.on && past.remaining().length) startStudy();
  }).catch(() => {});
  const today = todayJst();
  await loadDay(today).catch(() => {});
  // きょうの開催が無いか終わっていれば、あすのレースから始める
  if (!state.races.some((r) => r.date === today && !isOver(r, state.cards))) await loadDay(dayAfter(today)).catch(() => {});
  const last = parseRaceId(stored.race);
  if (!state.race && last && last.date >= today && !isOver(last, state.cards)) {
    setRace(last);
    state.chosen = true;
  } else if (!state.race && state.races.length) pickNext();
  // 予想がそろっていなければ探す(その日はじめて開いたとき、あとから記事が増えたとき)
  const dates = [...new Set([today, state.race?.date])].filter((d) => d && lacks(d));
  state.finding = searches > 0;
  if (dates.length || !state.race) await findPredictions({ onlyNew: true, dates }).catch(() => {}); // 見つからなければ、利用者が URL か貼り付けで読み込む
  cardsAt = 0;
}
begin();
