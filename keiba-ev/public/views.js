// 画面の描画。計算や通信はせず、state を受け取って表示し、操作は actions に渡す。

import {
  EV_STEPS, PROB_STEPS, SORTS, betId, clockJst, dateLabel, dayAfter, direction, isFresh, isOver, neighbor, newlyMatched, nextRace, oddsClock, oddsState,
  pickBets, raceTable, starsOf, startOf, todayJst,
} from './lib/board.js';
import { PACES, costOf, fundsNow, pointsOf, stakesFor } from './lib/bankroll.js';
import { TYPES, TYPE_KEYS } from './lib/engine.js';
import { comma, formatDuration, formatEv, formatOdds, formatOnce, formatProb, formatRange } from './lib/format.js';
import { isCurrent } from './lib/gather.js';
import { byGrade, liveRows, rivalRows, summarize, swing, tally } from './lib/ledger.js';
import * as live from './lib/live.js';
import { BUY, DECIDE, GRADES, LAST, PAST, phaseOf, staleFrames } from './lib/plan.js';
import { BANDS, ENOUGH, LEARNED, SET_AT, report } from './lib/past.js';
import { FIELDS } from './lib/prediction.js';
import { TRACKS, parseRaceId, raceId, raceLabel, sameRace } from './lib/race.js';
import { ALL } from './lib/study.js';

/** 要素を作る。文字は必ずテキストとして入れるので、外から来た文字列が HTML として動くことはない。 */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key in el) el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat().filter((c) => c != null && c !== false));
  return el;
}
const button = (label, onclick, className = 'button', props = {}) => h('button', { type: 'button', className, onclick, ...props }, label);
const badge = (num, frame) => h('span', { className: `n f${frame}` }, String(num));
const byId = (id) => document.getElementById(id);
const press = (el, on) => el.setAttribute('aria-pressed', String(on));

const drawn = new WeakMap();
/** 中身のもとになる値が変わったときだけ描き直す。 */
function redraw(el, value, make) {
  const key = JSON.stringify(value);
  if (drawn.get(el) === key) return;
  drawn.set(el, key);
  el.replaceChildren(...make().flat().filter((c) => c != null && c !== false));
}

// 渡すのは state か、レースごとの計算結果(どちらも snapshot と matched を持つ)
const framesOf = ({ snapshot }) => new Map((snapshot?.horses ?? []).map((x) => [x.num, x.frame]));
const namesOf = ({ snapshot, matched }) => new Map((matched?.horses ?? snapshot?.horses ?? []).map((x) => [x.num, x.name]));
const typeNames = (types) => types.map((t) => TYPES[t].label).join('・');

function move(state, type, key) {
  const d = direction(state.previous?.odds[type]?.[key], state.snapshot?.odds[type]?.[key]);
  return h('span', { className: 'move', title: d > 0 ? '前回より上がった' : d < 0 ? '前回より下がった' : null }, d > 0 ? '▲' : d < 0 ? '▼' : '');
}

/* ---------- 上部のオッズ板 ---------- */

export function headerView(actions) {
  byId('choose').onclick = actions.openPicker;
  byId('refresh').onclick = actions.refresh;
  const steps = [[byId('earlier'), -1, '前'], [byId('later'), 1, '次']].map(([el, by, word]) => {
    let to = null;
    el.onclick = () => actions.chooseRace(to);
    return ({ race, races, cards }) => {
      to = race && neighbor(races, cards, race, by);
      el.disabled = !to;
      el.lastElementChild.textContent = to ? raceLabel(to) : '';
      el.title = to ? `${word}のレース: ${startLabel(to, cards)}` : '';
      el.setAttribute('aria-label', el.title || `${word}のレース`);
    };
  });
  const label = { before: ['発売前'], previousDay: ['前日オッズ ', true], live: ['オッズ ', true], final: ['最終オッズ ', true] };

  return {
    update(state) {
      const { race, snapshot, loading, error, cards } = state;
      const info = race && cards[raceId(race)]?.info;
      byId('race').textContent = race ? raceLabel(race) : 'レースを選ぶ';
      byId('race-name').textContent = !race ? '' : [race.date !== todayJst() || !info ? dateLabel(race.date) : null, info?.name, info?.grade].filter(Boolean).join(' ');
      for (const step of steps) step(state);
      byId('refresh').disabled = !race || loading;
      byId('lamp').dataset.state = loading ? 'loading' : error ? 'error' : !snapshot ? '' : Object.keys(snapshot.failed).length ? 'old' : 'live';

      const time = byId('odds-time');
      const [text, withClock] = snapshot ? label[oddsState(snapshot)] : [!race ? 'レース未選択' : error ? 'オッズ未取得' : 'オッズを取得中'];
      time.replaceChildren(text, ...(withClock ? [h('b', null, oddsClock(state, 'win')), ' 時点'] : []));

      const strip = byId('strip');
      const win = snapshot?.odds.win ?? {};
      strip.hidden = !snapshot?.horses.length;
      const left = strip.scrollLeft;
      strip.replaceChildren(...(snapshot?.horses ?? []).map((x) => h('li', { title: x.name },
        badge(x.num, x.frame), h('b', null, x.scratched ? '取消' : formatOdds(win[x.num])), move(state, 'win', x.num))));
      strip.scrollLeft = left;
    },
    tick(state, now) {
      const { race, snapshot, loading, nextAt, cards } = state;
      const start = race && startOf(race, cards);
      const left = start - now;
      byId('start').textContent = !start ? '' : `${cards[raceId(race)].info.start}発走${left <= 0 ? '済み' : left < 3600_000 ? ` あと${formatDuration(left)}` : ''}`;
      byId('next').textContent = !race ? '' : loading ? '更新中' : nextAt ? `次の更新 ${Math.max(0, Math.ceil((nextAt - now) / 1000))}秒` : snapshot ? '自動更新は終了' : '';
    },
  };
}

const startLabel = (race, cards) => `${race.date === todayJst() ? '' : `${dateLabel(race.date)} `}${raceLabel(race)}${cards[raceId(race)]?.info?.start ? `(${cards[raceId(race)].info.start}発走)` : ''}`;

/** 注意の文に添える操作。 */
function remedy({ action, race }, state, actions) {
  if (action === 'open') return button('買い目を見る', () => { actions.chooseRace(race); actions.show('bets'); }, 'button small');
  if (action === 'next') {
    const next = nextRace(state.races, state.cards);
    return button(`次の${startLabel(next, state.cards)}を見る`, () => actions.chooseRace(next), 'button small');
  }
  if (action === 'install') return h('a', { className: 'button small', href: 'https://jra-van.jp/dlb/', target: '_blank', rel: 'noopener' }, 'JRA-VAN Data Lab. の公式ページを開く');
  if (action !== 'setup') return null;
  if (!state.server.local) return h('p', null, 'パソコンの画面でこのページを開くと、JV-Link の設定を開くボタンが出ます。');
  const open = button('JV-Link の設定を開く', () => {
    open.disabled = true;
    open.textContent = '設定画面を開きました(隠れているときはタスクバーから)';
    actions.openSetup();
  }, 'button small');
  return open;
}

let shownNotices = '';
export function alertsView(state, actions) {
  const key = JSON.stringify([state.notices, state.server.local]); // 同じ内容なら描き直さない(ボタンの状態と読み上げのため)
  if (key === shownNotices) return;
  shownNotices = key;
  byId('alerts').replaceChildren(...state.notices.map((x) => h('div', { className: x.bad ? 'note bad' : x.good ? 'note good' : 'note' }, h('p', null, x.text), remedy(x, state, actions))));
}

/* ---------- 買い目 ---------- */

const PAGE = 100;
const LIST_NOTE = '予想をそのまま信じたときの計算です。予想がオッズより強気な馬ほど期待値が高く出るので、参考として見てください。';

function combo(bet, frames) {
  return h('span', { className: 'combo' }, bet.nums.flatMap((n, i) => [
    i > 0 && h('i', null, TYPES[bet.type].ordered ? '→' : '-'),
    badge(n, bet.type === 'bracket' ? n : frames.get(n)),
  ]));
}

function choice(label, options, value, onchange) {
  const select = h('select', { onchange: () => onchange(select.value) }, options.map(([v, text]) => h('option', { value: v }, text)));
  select.value = String(value);
  return h('label', null, label, select);
}

/* 設定判別 */

const PAYOUTS = [1000, 2000, 3000, 5000, 10000, 20000, 30000, 50000, 100000];
const PHASES = { before: '仮', ready: '投票の用意', now: '買い目確定', last: '締切まぎわ', over: '発走済み' };
const phaseLabel = (phase) => h('span', { className: `phase ${phase}` }, PHASES[phase]);
const gradeBadge = (grade) => h('b', { className: `grade g${grade}` }, `設定${grade}`);

/** このレースをどうするか。 */
function advice({ grade }, start, phase) {
  if (grade === BUY - 1 && phase !== 'over') return `設定${grade}は、長く買うとトントンか少し負けの見込みです。買うなら少額にしてください。`;
  if (grade < BUY) return `買うのは設定${BUY}だけです。下は${phase === 'over' ? '記録用に決めた' : '記録用の'}買い目で、買いません。`;
  if (phase === 'over') return '発走前に決めた買い目です。';
  if (phase === 'now') return `買うなら、いまから${clockJst(start - LAST)}までです。過ぎると締め切りに間に合わないことがあります。`;
  if (phase === 'last') return 'まもなく締め切りです。';
  return `買い目は${start ? clockJst(start - DECIDE) : '発走6分前'}に決まります。それまではオッズが動くので仮のものです。`;
}

const NO_BRACKET = '出走馬が8頭以下のレースなどで、枠連の発売がありません。判別の対象外です。';
const JUMP = '障害レースは、過去の成績が悪かったので判別の対象外にしています。';
const staleNote = (list) => h('p', { className: 'note' }, `${list.map((x) => `${x.nums.map((n) => `${n}番`).join('・')}が取消・除外になり、${x.frame}枠に票が残っています`).join('。')}。人気の馬だったときは、ほかの枠連が高く付きます。`);
const times = (x) => `${x.toFixed(1)}倍`;

function pickList({ plan, snapshot }, result) {
  const inside = (f) => snapshot.horses.filter((x) => x.frame === f && !x.scratched).map((x) => x.num).join('・');
  return h('ul', { className: plan.grade < BUY ? 'picks paper' : 'picks' }, plan.picks.map((pick) => h('li', { className: result?.key === pick.key ? 'won' : '' },
    h('span', { className: 'what' }, h('span', { className: 'type' }, TYPES[pick.type].label), combo(pick),
      h('span', { className: 'who' }, `馬番 ${[...new Set(pick.nums)].map(inside).join(' と ')}`)),
    h('b', { className: 'stake' }, `${comma(pick.stake)}円`),
    h('small', null, `${formatOdds(pick.odds)}倍(妥当な値は${formatOdds(pick.fair)}倍)`),
    h('small', { className: 'value' }, `的中 ${formatProb(pick.prob)}`))));
}

/** 当たり方と戻り方の見込み。 */
const outlook = ({ picks, total, hit }) => {
  const back = picks.map((x) => x.stake * x.odds);
  return h('p', { className: 'sum' }, `${picks.length}点・合計 `, h('b', null, `${comma(total)}円`), `。的中の見込み ${formatProb(hit)}、当たれば約${times(Math.min(...back) / total)}〜${times(Math.max(...back) / total)}`);
};

/* 直前モデル */

const yen = (n) => `${comma(n)}円`;
const SKIPS = { jump: '障害レースは対象外です。', few: '出走馬が7頭以下のレースは、複勝が2着までなので対象外です。' };
const NEAR = 1; // ★まであと少しとして並べる期待値の下限
const TOP = 8; // はじめに出す頭数

/** 直前モデルでの時期。設定判別より遅く決め、その前に投票の用意をしてもらう。 */
function livePhase(start, now) {
  const phase = phaseOf(start, now, live.DECIDE);
  return phase === 'before' && phaseOf(start, now, live.READY) === 'now' ? 'ready' : phase;
}

function liveAdvice({ slips, skip }, start, phase, entry) {
  const { result } = entry ?? {};
  if (result && slips.length) {
    const [cost, back] = [costOf(slips), result.slips.reduce((n, x) => n + x.back + x.refund, 0)];
    return back ? `${yen(cost)}賭けて、${yen(back)}戻りました。` : `はずれました(−${yen(cost)})。`;
  }
  if (skip) return SKIPS[skip];
  if (!slips.length) {
    return phase === 'before' || phase === 'ready' ? 'いまのところ、買う馬はいません。オッズが動くと出てくることがあります。' : phase === 'over' ? entry ? '見送ったレースです。' : '発走前のオッズを受け取れなかったので、買い目は決めていません。' : 'このレースは見送りです。';
  }
  if (phase === 'over') return '発走前に決めた買い目です。';
  if (entry && slips.some((x) => x.ev < 1)) return 'オッズが下がり、期待値が100%を切りました。まだ買っていなければ見送ってください。';
  if (phase === 'last') return 'まもなく締め切りです。';
  if (phase === 'now') return `決まりました。${clockJst(start - LAST)}までに買ってください。`;
  const fixed = start ? clockJst(start - live.DECIDE) : '発走3分前';
  return phase === 'ready' ? `投票の画面に下の買い目を入れて待ち、${fixed}に決まったら、変わっていないか確かめて買ってください。`
    : `買い目は${fixed}に決まります。それまではオッズが動くので仮のものです。`;
}

function slipList({ slips, result }, frames, names) {
  const badges = (nums) => nums.map((n) => badge(n, frames.get(n)));
  return h('ul', { className: 'picks' }, slips.map((x, i) => {
    const place = x.type === 'place';
    const leg = (label, nums) => h('span', { className: 'leg' }, h('i', null, label), badges(nums));
    return h('li', { className: result?.slips[i]?.back ? 'won' : '' },
      h('span', { className: 'what' }, h('span', { className: 'type' }, TYPES[x.type].label),
        x.thirds ? h('span', { className: 'legs' }, leg('1着', [x.num]), leg('2着', x.others), leg('3着', x.thirds))
          : [...badges([x.num]), ...(place ? [h('span', { className: 'who' }, names.get(x.num) ?? '')] : [h('i', null, '→'), ...badges(x.others)])]),
      h('b', { className: 'stake' }, place ? yen(x.stake) : `各${yen(x.stake)}`),
      h('small', null, place ? `${formatRange(x.low, x.high)}倍・下限が${formatOdds(live.floorOf(x))}倍を切ったら見送り` : `${x.thirds ? 'フォーメーション' : '1着ながし'}・${pointsOf(x)}点(計${yen(x.stake * pointsOf(x))})`),
      h('small', { className: 'value' }, place ? `的中 ${formatProb(x.place)}・期待値 ${formatEv(x.ev)}` : ''));
  }));
}

const REASONS = { bend: '人気', rides: '騎手', speed: '時計', finish: '着順', age: '年齢', sex: '性別', load: '斤量', change: '条件' };
const signed = (x) => `${x < 0 ? '−' : '+'}${Math.abs(Math.round(x * 100))}`;
/** 開発者風の勝率ができるまで。上げ下げの内訳は、効きの大きい順。 */
function reasons({ before, rival: { mixed, win, parts } }) {
  const list = Object.entries(parts).filter(([, x]) => Math.abs(x) >= 0.005).sort(([, a], [, b]) => Math.abs(b) - Math.abs(a));
  return [`前日${formatProb(before)}・オッズと混ぜて${formatProb(mixed)}・調整${signed(win / mixed - 1)}%`, ...list.flatMap(([key, x]) => [' ', h('span', null, `${REASONS[key]}${signed(x)}`)])];
}

/** 馬の一覧の見かた。rows は、来そうな順の { num, star, price(オッズ), ev, prob(来る確率), need(元が取れる確率), why }。 */
const LISTS = {
  place: {
    label: '複勝(★)', price: '複勝オッズ', chance: '複勝圏に来る確率', full: () => 1,
    rows({ rows, slips }) {
      const chosen = new Set(slips.map((x) => x.num));
      return rows.map((x) => ({ num: x.num, star: chosen.has(x.num) || x.star, price: x.low ? formatRange(x.low, x.high) : '–', ev: x.pay ? x.ev : null, prob: x.place, need: x.pay && 1 / x.pay }));
    },
    legend: ({ told, formed }) => [`棒は3着以内に来る確率、縦の線はいまの複勝オッズで元が取れる確率。棒が線を超えるほど得で、期待値${formatEv(live.LINE)}以上に★を付けます(単勝${live.MAX_ODDS}倍未満の馬だけ)。確率は${
      told ? '単勝オッズ9割・前日予想1割' : '単勝オッズだけ(前日予想なし)'}${formed ? 'に、過去1年の成績からの足し引きを加えて' : 'で'}計算しています。`],
  },
  win: {
    label: '単勝(開発者風)', price: '単勝オッズ', chance: '勝つ確率', full: (rows) => Math.max(...rows.flatMap((x) => [x.prob, x.need])),
    rows: ({ rows }) => rows.filter((x) => x.rival).sort((a, b) => b.rival.win - a.rival.win)
      .map((x) => ({ num: x.num, star: x.rival.star, price: formatOdds(x.odds), ev: x.rival.ev, prob: x.rival.win, need: 1 / x.odds, why: reasons(x) })),
    legend: () => [
      `開発者の「直前予想」を、公開された画像(65頭分)から推定した式で再現したものです。オッズ${live.RIVAL.odds * 10}割・前日予想${(1 - live.RIVAL.odds) * 10}割で混ぜたあと、馬ごとに上げ下げします。棒は勝つ確率、縦の線は元が取れる確率で、期待値${formatEv(live.RIVAL.line)}以上に★を付けます。`,
      '調整のうしろは、その内訳(%)です。人気は、本命と大穴を下げて中くらいの人気を上げる分。騎手は、この1年の騎乗数が少ないほど下げる分。ほかは、この1年の成績から見て単勝オッズが見落としている分です(条件は、間隔・競馬場・クラス・距離の変わり方)。',
      `過去の${comma(live.RIVAL.past.races)}レースで、この単勝を全部買ったことにすると、回収率は${formatEv(live.RIVAL.past.rate)}(誤差±${Math.round(live.RIVAL.past.error * 100)}%)でした。買い目には入れていません。`,
    ],
  },
};

/** 馬ごとの、来る確率(棒)と、いまのオッズで元が取れる確率(縦の線)。 */
function field({ rows, price, chance, full }, frames, names, open) {
  const percent = (p) => `${Math.min(100, (p / full) * 100).toFixed(1)}%`;
  return h('ul', { className: 'field' },
    h('li', { className: 'head' }, h('span', null, '馬'), h('span', null, price), h('span', null, '期待値')),
    rows.map((x, i) => (open || i < TOP || x.star) && h('li', { className: x.star ? 'star' : '' },
      h('span', { className: 'mark' }, live.MARKS[i] ?? ''), badge(x.num, frames.get(x.num)), h('span', { className: 'who' }, names.get(x.num) ?? ''),
      h('span', { className: 'price' }, x.price), h('b', { className: x.ev >= 1 ? 'ev' : 'ev under' }, x.star && '★', x.ev == null ? '–' : formatEv(x.ev)),
      h('span', { className: 'bar', title: x.need ? `${chance} ${formatProb(x.prob)}。${formatProb(x.need)}より高ければ得` : null },
        h('i', { style: `width:${percent(x.prob)}` }), x.need && h('u', { style: `left:${percent(x.need)}` })),
      h('small', null, formatProb(x.prob)), x.why && h('small', { className: 'why' }, ...x.why))));
}

/** 馬ごとの足し引きに使う成績を、まだ読めていないときの説明。 */
function formNote({ form, gather: { running, holding, error, done, weeks }, server }, actions) {
  if (isCurrent(form, todayJst())) return null;
  const what = '馬ごとの足し引きに使う、過去1年の成績';
  const note = (text, action) => h('p', { className: 'legend' }, text, action);
  if (!server.local) return form ? null : note(`${what}がまだありません。パソコンの画面が読み終えると、ここにも出ます。`);
  if (holding) return note(`${what}は、レース中はオッズの更新を優先するので、${clockJst(holding)}ごろから読みます。`, button('いますぐ読む', () => actions.gatherForm({ atOnce: true }), 'button small'));
  if (running) return note(error ? `${error.message}自動で試し直しています。` : `${what}を読んでいます(${weeks}週のうち${done}週)。`);
  return error && note(`${what}を読めませんでした。${error.message}`, button('もう一度読む', () => actions.gatherForm({ atOnce: true }), 'button small'));
}

/** 直前モデルの欄。資金の入力は、更新のたびに消えてしまわないよう作り直さない。 */
function livePanel(actions, state) {
  const body = h('div');
  const funds = h('input', { type: 'text', inputMode: 'numeric', autocomplete: 'off', onchange: () => {
    const value = Math.round(Number(funds.value.normalize('NFKC').replace(/[,円\s]/g, '')));
    const ok = value >= 100 && value <= 1e9;
    funds.setAttribute('aria-invalid', String(!ok));
    if (ok) actions.setSetting({ funds: value, fundsAt: Date.now() });
  } });
  const pace = choice('賭け方', Object.entries(PACES).map(([key, x]) => [key, x.label]), state.settings.pace, (v) => actions.setSetting({ pace: v }));
  const note = h('p');
  const money = h('div', { className: 'money' }, h('label', null, 'いまの資金(円)', funds), pace, note);
  const panel = h('section', { className: 'panel live', 'aria-label': '直前モデル' }, body, money);
  let open = false; // 全頭を出すか
  let shown = 'place'; // 馬の一覧の見かた
  let current = null;
  const tabs = () => h('div', { className: 'switch', role: 'group', 'aria-label': '馬の一覧' },
    Object.entries(LISTS).map(([key, { label }]) => button(label, () => { shown = key; draw(...current); }, '', { 'aria-pressed': String(key === shown) })));

  /** 1 レース分の馬の一覧と、その見かた。 */
  function horsesOf({ live: model }, frames, names) {
    const list = LISTS[shown];
    const rows = list.rows(model);
    const missing = model.skip === 'jump' ? SKIPS.jump : !model.told ? 'このレースは前日予想が無いので、計算できません。' : '過去1年の成績がそろうと、ここに出ます。';
    return rows.length ? [
      field({ ...list, rows, full: list.full(rows) }, frames, names, open),
      rows.length > TOP && button(open ? '上位だけにする' : `全${rows.length}頭を見る`, () => { open = !open; draw(...current); }, 'button small'),
      ...list.legend(model).map((x) => h('p', { className: 'legend' }, x)),
    ] : [h('p', { className: 'legend' }, missing)];
  }

  function one(next, source, now) {
    const { cards, lives } = next;
    const start = startOf(source.race, cards);
    const phase = livePhase(start, now);
    const { slips } = source.live;
    const entry = lives[raceId(source.race)];
    const result = entry?.result;
    const [frames, names] = [framesOf(source), namesOf(source)];
    return [
      h('h2', null, slips.length ? h('b', { className: 'grade g6' }, '★ 買い') : h('b', { className: 'grade' }, '見送り'), '直前モデル', slips.length > 0 && phaseLabel(phase)),
      h('p', null, liveAdvice(source.live, start, phase, entry)),
      slips.length > 0 && slipList({ slips, result }, frames, names),
      slips.length > 0 && h('p', { className: 'sum' }, '合計 ', h('b', null, yen(costOf(slips)))),
      tabs(),
      ...horsesOf(source, frames, names),
      formNote(next, actions),
    ];
  }

  /** 全レースの★を発走順に。★の無いレースは、あと少しのものだけ出す。 */
  function every(next, list, now) {
    const { cards, lives } = next;
    const near = (x) => (starsOf(x).length || x.live.skip ? [] : x.live.rows.filter((y) => y.odds < live.MAX_ODDS && y.ev >= NEAR));
    const places = list.map((x) => (starsOf(x).length ? { race: x.race, star: true, bets: x.live.slips.filter((y) => y.type === 'place') } : { race: x.race, star: false, bets: near(x) }));
    const wins = list.map((x) => ({ race: x.race, star: true, bets: x.live.rows.filter((y) => y.rival?.star).map((y) => ({ num: y.num, ev: y.rival.ev })) }));
    const rows = (shown === 'place' ? places : wins).filter((x) => x.bets.length);
    const count = rows.filter((x) => x.star).length;
    const today = tally(liveRows(Object.entries(lives).filter(([id]) => id.startsWith(todayJst(now))).map(([, x]) => x)));
    const heading = (title) => h('h2', null, count ? h('b', { className: 'grade g6' }, `★ ${count}レース`) : h('b', { className: 'grade' }, '★なし'), title);
    return [
      ...(shown === 'place' ? [heading('直前モデル'),
        h('p', null, count ? '★のレースを、発走の10分前から投票の用意をして、3分前に決まった内容で買ってください。' : 'いまのところ、買うレースはありません。締め切りが近づくとオッズが動いて出てくることがあります。')]
        : [heading('開発者風の単勝'), h('p', null, `再現した直前予想で、単勝の期待値が${formatEv(live.RIVAL.line)}以上の馬です。買い目には入れていません。`)]),
      tabs(),
      h('ul', { className: 'ranking' }, rows.map(({ race, star, bets }) => h('li', null, button([
        h('b', { className: star ? 'grade g6' : 'grade' }, star ? '★' : 'あと少し'),
        h('span', null, raceLabel(race), h('small', null, cards[raceId(race)]?.info?.start ?? ''), h('small', { className: 'horses' }, `${shown === 'place' ? '複勝' : '単勝'} ${bets.map((y) => y.num).join('・')}番`)),
        h('b', null, formatEv(Math.max(...bets.map((y) => y.ev)))),
        phaseLabel(livePhase(startOf(race, cards), now))], () => actions.chooseRace(race), 'rank')))),
      shown === 'place' && today.races > 0 && h('p', { className: 'sum' }, `きょうの★: ${today.races}点で的中${today.hits}、${yen(today.staked)} → `, h('b', null, yen(today.back))),
      formNote(next, actions),
    ];
  }

  function draw(next, sources, now = Date.now()) {
    current = [next, sources];
    const list = sources.filter((x) => x.live);
    panel.hidden = !list.length;
    if (panel.hidden) return;
    const { settings, lives } = next;
    const have = fundsNow(settings, lives);
    const stakes = stakesFor(have, settings.pace);
    if (document.activeElement !== funds) funds.value = comma(have);
    const shares = ['place', 'exacta', 'trifecta'].filter((type) => PACES[settings.pace][type])
      .map((type) => `${TYPES[type].label}に${type === 'place' ? '資金の' : ''}${+(PACES[settings.pace][type] * 100).toFixed(2)}%(${yen(stakes[type])}${type === 'place' ? '' : 'まで'})`);
    note.textContent = `★1頭につき、${shares.join('、')}。結果が出るたびに資金も金額も自動で変わります。実際の残高と違うときは書き直してください。`;
    body.replaceChildren(...(next.scope === 'all' ? every(next, list, now) : one(next, list[0], now)).filter(Boolean));
  }
  return { panel, draw };
}

/** 設定判別の欄。金額の選択は、更新のたびに閉じてしまわないよう作り直さない。 */
function planPanel(actions, state) {
  const body = h('div');
  const payout = choice('1点が当たったときの払戻の目安', PAYOUTS.map((v) => [v, `約${comma(v)}円`]), state.settings.payout, (v) => actions.setSetting({ payout: +v }));
  const panel = h('section', { className: 'panel plan', 'aria-label': '設定判別' }, body, payout);

  function one({ cards, records }, source, now) {
    const { plan, race } = source;
    if (!plan.grade) return [h('h2', null, '設定判別'), h('p', null, plan.jump ? JUMP : NO_BRACKET)];
    const start = startOf(race, cards);
    const phase = phaseOf(start, now);
    const result = records[raceId(race)]?.result;
    const stale = phase === 'over' ? [] : staleFrames(source.snapshot.horses);
    return [
      h('h2', null, gradeBadge(plan.grade), h('span', { className: 'rate' }, '推定回収率 ', h('b', null, formatEv(plan.rate))), plan.grade < BUY && phase !== 'over' ? h('span', { className: 'phase' }, '見送り') : phaseLabel(phase)),
      h('p', null, result ? resultText(result) : advice(plan, start, phase)), stale.length ? staleNote(stale) : null, pickList(source, result), outlook(plan)].filter(Boolean);
  }

  /** 全レースを、推定回収率の高い順に並べる。 */
  function every({ cards }, list, now) {
    const rows = list.filter((x) => x.plan.grade).sort((a, b) => b.plan.rate - a.plan.rate);
    const good = rows.filter((x) => x.plan.grade >= BUY);
    return [
      h('h2', null, '設定判別'),
      h('p', null, good.length ? `設定${BUY}は ${good.map((x) => startLabel(x.race, cards)).join('、')} です。` : `いまのところ、設定${BUY}のレースはありません。めったに出ないので、無い日は買いません。`),
      h('ul', { className: 'ranking' }, rows.map((x) => h('li', null, button([
        gradeBadge(x.plan.grade), h('span', { className: 'where' }, raceLabel(x.race), h('small', null, cards[raceId(x.race)]?.info?.start ?? '')),
        h('b', null, formatEv(x.plan.rate)), phaseLabel(phaseOf(startOf(x.race, cards), now))], () => actions.chooseRace(x.race), 'rank')))),
      rows.length < list.length && h('p', { className: 'sum' }, `対象外(枠連の発売が無い・障害): ${list.filter((x) => !x.plan.grade).map((x) => raceLabel(x.race)).join('、')}`)].filter(Boolean);
  }

  function draw(next, sources, now = Date.now()) {
    const list = sources.filter((x) => x.plan);
    panel.hidden = !list.length;
    if (panel.hidden) return;
    const all = next.scope === 'all';
    payout.hidden = all || !list[0].plan.grade;
    body.replaceChildren(...(all ? every(next, list, now) : one(next, list[0], now)));
  }
  return { panel, draw };
}

export function betsView(root, actions, state) {
  const [one, every] = [actions.showRace, actions.showAll].map((act) => button('', () => { shown = PAGE; act(); }, ''));
  const scopes = h('div', { className: 'switch scopes', role: 'group', 'aria-label': '見る範囲' }, one, every);
  const chips = h('div', { className: 'chips', role: 'group', 'aria-label': '券種' });
  const counts = new Map();
  for (const type of ['all', ...TYPE_KEYS]) {
    const count = h('b');
    const chip = button([type === 'all' ? '全券種' : TYPES[type].label, count], () => { shown = PAGE; actions.setType(type); }, 'chip');
    counts.set(type, { chip, count });
    chips.append(chip);
  }
  const { settings } = state;
  const reset = (change) => { shown = PAGE; actions.setSetting(change); };
  const filters = h('div', { className: 'filters' },
    choice('期待値', EV_STEPS.map((v) => [v, `${v * 100}%以上`]), settings.minEv, (v) => reset({ minEv: +v })),
    choice('的中率', PROB_STEPS.map((v) => [v, v ? `${+(v * 100).toFixed(1)}%以上` : '指定なし']), settings.minProb, (v) => reset({ minProb: +v })),
    choice('並べ替え', Object.entries(SORTS).map(([k, s]) => [k, s.label]), settings.sort, (v) => reset({ sort: v })));
  const summary = h('p', { className: 'summary' });
  const body = h('tbody');
  const table = h('table', { className: 'bets' },
    h('thead', null, h('tr', null, ['買い目', 'オッズ', '的中率', '期待値'].map((t) => h('th', { scope: 'col' }, t)))), body);
  const more = button('もっと見る', () => { shown += PAGE; draw(); }, 'button more');
  const empty = h('div', { className: 'empty' });
  const [model, plan] = [livePanel(actions, state), planPanel(actions, state)];
  const title = h('div', { className: 'title' }, h('h2', null, '期待値の一覧'), h('p', null, LIST_NOTE));
  root.append(scopes, model.panel, plan.panel, title, chips, filters, summary, table, more, empty);

  let shown = PAGE;
  let current = state;
  let view = ''; // 見ているレース。変わったら一覧を頭から出し直す
  const open = new Set();

  /** 上の切り替え。見ているレースだけか、その日のこれから発走する全レースか。 */
  function drawScopes(boards) {
    const { race, scope } = current;
    scopes.hidden = !race || current.races.filter((r) => r.date === race.date).length < 2;
    const stars = boards.filter((x) => starsOf(x).length).length;
    const good = boards.some((x) => x.plan?.grade >= BUY);
    one.textContent = race ? raceLabel(race) : '';
    redraw(every, [stars, good], () => ['全レース', stars > 0 && h('b', null, `★${stars}`), good && h('b', null, `設定${BUY}`)]);
    press(one, scope === 'race');
    press(every, scope === 'all');
    const key = scope === 'all' || !race ? scope : raceId(race);
    if (key !== view) shown = PAGE;
    view = key;
  }

  function detail(bet, source) {
    const { minEv } = current.settings;
    const { range, ordered } = TYPES[bet.type];
    const names = namesOf(source);
    const line = (term, value) => [h('dt', null, term), h('dd', null, value)];
    return h('tr', { className: 'detail' }, h('td', { colSpan: 4 }, h('dl', null,
      line(bet.type === 'bracket' ? '枠' : '馬', bet.type === 'bracket'
        ? bet.nums.map((f) => `${f}枠(${source.snapshot.horses.filter((x) => x.frame === f).map((x) => `${x.num} ${x.name ?? ''}`).join('、')})`).join(' - ')
        : bet.nums.map((n) => `${n} ${names.get(n) ?? ''}`).join(ordered ? ' → ' : ' - ')),
      line('見送りの目安', `${range ? '平均' : ''}${formatOdds(Math.ceil((minEv / bet.prob) * 10 - 1e-9) / 10)}倍を下回ったとき`),
      line('当たる頻度', formatOnce(bet.prob)),
      line('100円あたり', `平均 ${comma(bet.ev * 100)}円戻る計算`),
      range
        ? line('倍率の幅', `${formatRange(bet.low, bet.high)}倍(計算には${bet.odds === bet.low ? '下限' : `当たったときの平均見込み ${formatOdds(bet.odds)}倍`}を使用)`)
        : line('予想とオッズの差', `的中率は予想 ${formatProb(bet.prob)}、オッズからは ${formatProb(TYPES[bet.type].rate / bet.odds)}`),
      current.scope === 'all' && line('レース', button(`${raceLabel(source.race)}を開く(オッズは ${oddsClock({ snapshot: source.snapshot, fetchedAt: source.at }, bet.type)} 時点)`, () => actions.chooseRace(source.race), 'button small')))));
  }

  function draw() {
    const { result, settings: s, scope, cards } = current;
    const all = scope === 'all';
    const upcoming = current.races.filter((r) => r.date === current.race?.date && !isOver(r, cards)).map((r) => current.boards.get(raceId(r))).filter((x) => x && isFresh(x));
    drawScopes(upcoming);
    const here = current.race && current.boards.get(raceId(current.race));
    model.draw(current, all ? upcoming : here ? [here] : []);
    plan.draw(current, all ? upcoming : here ? [here] : []);
    const sources = all ? upcoming.filter((x) => x.total) : result && here ? [here] : [];
    for (const el of [title, chips, filters, summary, table, more]) el.hidden = !sources.length;
    empty.hidden = true;
    if (!sources.length) {
      body.replaceChildren();
      empty.hidden = false;
      empty.replaceChildren(...emptyMessage(current, actions));
      return;
    }
    const picked = pickBets(sources, { type: current.type, ...s });
    for (const [type, { chip, count }] of counts) {
      const n = type === 'all' ? picked.total : picked.counts[type];
      count.textContent = comma(n);
      count.className = n ? '' : 'zero';
      press(chip, type === current.type);
    }
    const matches = (r) => r && new Set(r.bets.filter((b) => b.ev >= s.minEv && b.prob >= s.minProb).map(betId));
    const fresh = all ? new Set() : newlyMatched(matches(current.before), matches(result));
    const frames = new Map(sources.map((x) => [x, framesOf(x)]));
    const off = all ? [] : current.snapshot.offSale;
    const points = sources.reduce((n, x) => n + x.total, 0);
    const clocks = all ? sources.map((x) => oddsClock({ snapshot: x.snapshot, fetchedAt: x.at }, 'win')).sort() : [];
    summary.replaceChildren(`${all ? `これから発走する${sources.length}レースの` : ''}全${comma(points)}点を計算し、条件に合うのは `, h('b', null, `${comma(picked.total)}点`),
      off.length ? `(発売なし: ${typeNames(off)})` : '', all ? `(オッズは ${[...new Set([clocks[0], clocks.at(-1)])].join('〜')} 時点)` : '');
    const focused = document.activeElement?.dataset?.bet;
    body.replaceChildren(...picked.rows.slice(0, shown).flatMap(({ bet, source }) => {
      const id = `${raceId(source.race)}:${betId(bet)}`;
      const isNew = fresh.has(betId(bet));
      const names = namesOf(source);
      const toggle = () => { if (!open.delete(id)) open.add(id); draw(); };
      const row = h('tr', { className: isNew ? 'bet fresh' : 'bet', onclick: toggle },
        h('td', { className: 'pick' }, isNew && h('span', { className: 'new', title: '直前の更新で条件に合うようになった' }, '新'),
          h('button', { type: 'button', 'aria-expanded': String(open.has(id)), 'data-bet': id },
            h('span', { className: 'type' }, all && h('small', null, raceLabel(source.race)), TYPES[bet.type].label), combo(bet, frames.get(source)),
            bet.type !== 'bracket' && h('span', { className: 'names' }, bet.nums.map((n) => names.get(n) ?? n).join(TYPES[bet.type].ordered ? '→' : ' - ')))),
        h('td', null, !all && move(current, bet.type, bet.key), formatOdds(bet.odds)),
        h('td', null, formatProb(bet.prob)),
        h('td', { className: bet.ev >= 1 ? 'ev' : 'ev under' }, formatEv(bet.ev)));
      return open.has(id) ? [row, detail(bet, source)] : [row];
    }));
    if (focused) body.querySelector(`[data-bet="${focused}"]`)?.focus({ preventScroll: true });
    const rest = picked.rows.length - shown;
    more.hidden = rest <= 0;
    more.textContent = `もっと見る(残り${comma(rest)}点)`;
    table.hidden = !picked.rows.length;
    if (!picked.rows.length) {
      empty.hidden = false;
      empty.replaceChildren(h('h2', null, 'いま条件に合う馬券はありません'), h('p', null, 'オッズが動くと出てくることがあります。上の条件をゆるめると、近いものを確認できます。'));
    }
  }
  return (next) => { current = next; draw(); };
}

/* ---------- 成績 ---------- */

const resultText = ({ back, key, refund }) => (key ? `的中しました(枠連 ${key})。${yen(back)}戻りました。` : refund ? `取消などで${yen(refund)}が返還されました。` : 'はずれました。');

const bodyRow = (name, ...cells) => h('tr', null, h('th', { scope: 'row' }, name), cells.map((x) => (x instanceof Node ? x : h('td', null, x))));
const sheet = (heads, rows) => h('div', { className: 'scroll' }, h('table', { className: 'record' },
  h('thead', null, h('tr', null, ['', ...heads].map((t) => h('th', { scope: 'col' }, t)))), h('tbody', null, rows)));
const rateCell = (rate) => h('td', { className: rate >= 1 ? 'ev' : 'ev under' }, formatEv(rate));
/** これまでの合計の 1 行。 */
const totalRow = (name, { races, hitRate, rate, staked, back }) => bodyRow(name, comma(races),
  ...(races ? [formatProb(hitRate), rateCell(rate), `${back >= staked ? '+' : '−'}${comma(Math.abs(back - staked))}円`] : ['–', '–', '–']));
/** 過去のレースで試した成績の 1 行。 */
const pastRow = ([name, count, hitRate, rate, error]) => bodyRow(name, comma(count), formatProb(hitRate), rateCell(rate), `±${Math.round(error * 100)}%`);
const PAST_HEADS = ['的中率', '回収率', '誤差'];
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** 直前モデルの★の成績。 */
function starRecord({ lives, settings }) {
  const entries = Object.entries(lives).sort(([a], [b]) => b.localeCompare(a));
  const all = entries.map(([, x]) => x);
  const rows = liveRows(all);
  const mine = tally(rows);
  const of = (type, list = rows) => tally(list.filter((x) => x.type === type));
  const trial = rivalRows(all);
  const rebuilt = rivalRows(all.filter((x) => x.formed)); // 前の版の記録は、混ぜただけの計算だったので入れない
  const ended = all.filter((x) => x.end?.length);
  const fixed = ended.flatMap((x) => x.slips.filter((y) => y.type === 'place').map((y) => y.ev));
  const starred = entries.filter(([, x]) => x.slips.length).slice(0, 100);
  return [
    h('div', { className: 'block' }, h('h2', null, '★の成績(直前モデル)'), h('p', null, mine.races
      ? `いまの資金は${yen(fundsNow(settings, lives))}です。${of('place').races ? `この点数だと、運だけで回収率が±${Math.round(200 / Math.sqrt(of('place').races))}%くらい動きます。` : ''}`
      : 'まだ結果がありません。発走3分前に決まった★を自動で記録し、払戻が出ると答え合わせをします。買わずに見ているだけでも記録されます。')),
    sheet(['点数', '的中率', '回収率', '収支'], [totalRow('★の複勝', of('place')), totalRow('★の馬単', of('exacta')), of('trifecta').races > 0 && totalRow('★の3連単', of('trifecta')), totalRow('★の合計', mine),
      totalRow('3連単の試し', of('trifecta', trial)), totalRow('開発者風の単勝', of('win', rebuilt))].filter(Boolean)),
    h('div', { className: 'block' }, h('p', null, `「3連単の試し」は、★の3連単${live.FORMS[0].points}点を、買っても買わなくても100円ずつ買ったことにした参考です。「開発者風の単勝」は、開発者の直前予想を再現した勝率×単勝オッズが${live.RIVAL.line.toFixed(2)}以上の馬を、100円ずつ買ったことにした参考です(過去1年の成績を読み終えてからのレースだけ)。式は公開された画像からの推定で、公表されたものではありません。`)),
    fixed.length > 0 && h('div', { className: 'block' }, h('p', null, `★の期待値は、決めたとき平均${formatEv(mean(fixed))}、締め切り後の最終オッズでは平均${formatEv(mean(ended.flatMap((x) => x.end)))}でした(${fixed.length}点)。`)),
    starred.length > 0 && h('div', { className: 'block' }, h('ul', { className: 'results' }, starred.map(([id, x]) => {
      const back = x.result?.slips.reduce((n, y) => n + y.back + y.refund, 0);
      return h('li', { className: back ? 'won' : '' }, h('span', null, `${dateLabel(id.slice(0, 8))} ${raceLabel(parseRaceId(id))}`), h('span', null, `複勝${x.slips.filter((y) => y.type === 'place').map((y) => y.num).join('・')}`),
        h('span', null, yen(costOf(x.slips))), h('b', null, !x.result ? '結果待ち' : back ? yen(back) : 'はずれ'));
    }))),
    h('div', { className: 'block' }, h('h3', null, '過去のレースで試した★の成績'), h('p', null,
      `${live.PAST.races}で、最終オッズで計算しても★になった馬を全部買ったことにした結果です。馬ごとの足し引きは、それより前の成績だけから学ばせた重みで計算しています。「うち増えた馬」は、足し引きをしなければ★にならなかった馬です。`), h('p', null,
      '実際は発走3分前のオッズで決めるので、これより下がります。オッズが3〜5%ずれるとして計算し直すと、回収率は平均で、複勝103〜106%・馬単106〜115%・3連単112〜121%でした。')),
    sheet(['点数', ...PAST_HEADS], live.PAST.rows.map(pastRow)),
    h('div', { className: 'block' }, h('p', null, '3連単は、★の馬を1着に固定し、勝ちそうな順に2着へ3頭、3着へ6頭を置いた場合です。当たるのは7回に1回くらいで、26回続けてはずれたこともあります。半年ごとに見ると、100%を下回った時期もありました。')),
    h('div', { className: 'block' }, h('p', null, '同じ馬からほかの券種を買った場合。100%前後にとどまったので、買い目には入れていません。')),
    sheet(['点数', ...PAST_HEADS], live.PAST.others.map(pastRow)),
  ];
}

/** 枠連の設定判別の成績。 */
function gradeRecord({ records }) {
  const entries = Object.entries(records).sort(([a], [b]) => b.localeCompare(a));
  const all = entries.map(([, x]) => x);
  const total = summarize(all);
  const good = summarize(all.filter((x) => x.grade >= BUY));
  const days = new Map();
  for (const [id, entry] of entries.slice(0, 200)) days.set(id.slice(0, 8), [...(days.get(id.slice(0, 8)) ?? []), [id, entry]]);
  const pastText = ([races, hitRate, rate, error]) => `${races}レースで的中率${Math.round(hitRate * 100)}%・回収率${formatEv(rate)}(誤差±${Math.round(error * 100)}%)`;
  return [
    h('div', { className: 'block' }, h('p', null, total.races
      ? `設定${BUY}は${good.races}レースです。${good.races ? `この件数だと、運だけで回収率が±${Math.round(swing(good.races) * 100)}%くらい動きます。` : ''}`
      : 'まだ結果がありません。発走6分前に決まった買い目を、買っても買わなくても全レース記録し、払戻が出ると自動で答え合わせをします。')),
    sheet(['レース', '的中率', '回収率', '収支'], [...byGrade(all).map((x) => totalRow(`設定${x.grade}`, x)), totalRow('全部', total)]),
    ...[...days].map(([date, list]) => h('div', { className: 'block' }, h('h3', null, dateLabel(date)), h('ul', { className: 'results' }, list.map(([id, x]) => h('li', { className: x.result?.key ? 'won' : '' },
      h('span', null, raceLabel(parseRaceId(id))), gradeBadge(x.grade), h('span', null, yen(x.total)),
      h('b', null, !x.result ? '結果待ち' : x.result.key ? `${yen(x.result.back)}` : x.result.refund ? '返還' : 'はずれ')))))),
    h('div', { className: 'block' }, h('h3', null, '過去のレースで試した設定の成績'), h('p', null,
      `${PAST.races}を、この買い方で買ったことにした結果です。設定5と6を合わせると、${pastText(PAST.hot.all)}でした。締め切りまぎわに除外の馬が出たレースを抜くと、${pastText(PAST.hot.calm)}です。`), h('p', null,
      '計算は締め切り後の最終オッズなので、実際の成績はこれより悪くなることがあります。')),
    sheet(['レース', ...PAST_HEADS], PAST.rows.map(pastRow)),
  ];
}

export function recordView(root) {
  const stars = h('div', { className: 'stars' });
  const grades = h('div', { className: 'grades' });
  root.append(stars, h('details', null, h('summary', null, '枠連の成績(設定判別)'), grades),
    h('p', { className: 'block foot' }, '見ている端末ごとに記録します。パソコンでこの画面を開いたままにしておくと、全レースが残ります。'));
  return (state) => {
    const { lives, records, settings } = state;
    redraw(stars, [Object.entries(lives).map(([id, x]) => [id, x.result, x.end, costOf(x.slips)]), settings.funds, settings.fundsAt], () => starRecord(state));
    redraw(grades, Object.entries(records).map(([id, x]) => [id, x.result, x.total, x.grade]), () => gradeRecord(state));
  };
}

/* 過去のオッズで確かめる */

const longDate = (date) => `${+date.slice(0, 4)}年${+date.slice(4, 6)}月${+date.slice(6)}日`;
/** 試した成績の 1 行。1 点も無ければ「–」にする。 */
const triedCells = (x) => (x.count ? [comma(x.count), formatProb(x.hitRate), rateCell(x.rate), `±${Math.round(x.error * 100)}%`] : ['0', '–', '–', '–']);
/** いま使っている決まりの行を太字にする。 */
const main = (on, row) => {
  row.classList.toggle('main', on);
  return row;
};
/** 買い目に出している券種か。 */
const bought = (type, pace) => type === 'bracket' || PACES[pace][type] > 0;
/** 探すときの見かた。それぞれ、高く付いていた組の表の題と、期待値の高さごとの表の題。 */
const VIEWS = [['all', 'ほかの全部の券種のオッズから見て、高く付いていた組', 'ほかの全部の券種のオッズから見た期待値'], ['win', '単勝のオッズだけから見て、高く付いていた組', '単勝のオッズだけから見た期待値']];

function studyReport({ from, to, races, trends, minutes, tickets, drift, growth, pools, grades }, { funds, pace }) {
  const rule = minutes.find((x) => x.rule);
  const percent = (x) => `${Math.round(x * 100)}%`;
  const bands = BANDS.map((x, i) => (i === 0 ? `${percent(BANDS[1])}未満` : BANDS[i + 1] ? `${percent(x)}〜` : `${percent(x)}以上`));
  const block = (title, ...texts) => h('div', { className: 'block' }, title && h('h3', null, title), ...texts.map((x) => h('p', null, x)));
  const found = [...new Set(VIEWS.flatMap(([view]) => pools[view]).filter((x) => x.hope && !bought(x.type, pace)).map((x) => x.label))];
  const rateOrNone = (x) => (x.count ? rateCell(x.rate) : '–');
  return [
    block('★の複勝は、いつのオッズで決めるとよいか',
      `${longDate(from)}から${longDate(to)}までの、平地で8頭以上の${comma(races)}レースで計算しました(発走前のオッズの動きが分かるのは${comma(trends)}レース)。払戻は実際のものです。`,
      ...(drift ? [`発走${rule.minutes}分前に決めた★の期待値は平均${formatEv(drift.decided)}で、同じ馬の締め切り後の期待値は平均${formatEv(drift.end)}でした。`] : []),
      '太字がいまの決まりです。差が誤差(±)より小さければ、どれがよいかはまだ決められません。「使ったオッズ」は、そのとき手に入ったいちばん新しいオッズが、平均で発走の何分前のものだったかです。'),
    sheet(['使ったオッズ', '点数', ...PAST_HEADS], minutes.map((x) => main(x.rule, bodyRow(x.minutes ? `${x.minutes}分前` : '最終オッズ', !x.minutes ? '締切後' : x.age == null ? '–' : `${x.age.toFixed(1)}分前`, ...triedCells(x))))),
    block(`${rule.minutes}分前に決めた★から、何を買うとよいか`,
      `「頭へ」は、勝ちそうな順にその数の相手へ流し、どの組も同じ額ずつ買った場合です。3連単は★の馬を1着に固定し、勝ちそうな順に、${live.FORMS.map((x) => `${x.points}点は2着${x.seconds}頭・3着${x.thirds}頭`).join('、')}を置いた場合です。太字は、いま買い目に出している券種です。`),
    sheet(['点数', ...PAST_HEADS], tickets.map((x) => main(bought(x.type, pace), bodyRow(x.label, ...triedCells(x))))),
    ...(growth.length ? [
      block(`資金${yen(funds)}は、いくらになっていたか`, `${rule.minutes}分前に決めた★を、資金に対する割合で買い続けた場合(複利)です。「最大の落ち込み」は、途中でいちばん増えたときから、どれだけ減ったかです。`),
      sheet(['最後の資金', '倍率', '最大の落ち込み'], growth.map((x) => main(x.key === pace, bodyRow(x.label, yen(x.funds), rateCell(x.funds / funds), `−${percent(x.drop)}`)))),
    ] : []),
    block('ほかの券種で、100%を超えるものを探す', h('b', null, found.length ? `新しい候補: ${found.join('・')}` : '新しい候補は、いまのところありません。'),
      `それぞれの券種のオッズを、ほかの券種のオッズから出した的中率と比べ、期待値${formatEv(live.LINE)}以上に見えた組を全部、当たりやすい組ほど多く買った場合の回収率です。`,
      `候補(太字)は、${ENOUGH}レース以上あって、前半も後半も100%を超え、合計から誤差を引いても100%を超えた券種です。締め切り後のオッズでの計算なので、実際はこれより下がります。3連単は、オッズのデータが大きすぎるので調べていません。`),
    ...VIEWS.flatMap(([view, title]) => [block(null, title), sheet(['レース', '回収率', '誤差', '前半', '後半'], pools[view].filter((x) => x.type !== view)
      .map((x) => main(x.hope, bodyRow(x.label, comma(x.good.count), rateOrNone(x.good), x.good.rate ? `±${percent(x.good.error)}` : '–', ...x.halves.map(rateOrNone)))))]),
    h('details', null, h('summary', null, '期待値の高さごとの、実際の回収率'),
      block(null, '上と同じ計算を、期待値の高さで分けたものです。期待値の高い列でも回収率が低い券種は、オッズの見かけほど得になりません。太字は、いま買い目に出している券種です。', `複勝の行には、★の対象から外している単勝${live.MAX_ODDS}倍以上の馬も入っています。`),
      ...VIEWS.flatMap(([view, , title]) => [block(null, title), sheet(bands, pools[view].map((x) => main(bought(x.type, pace), bodyRow(x.label, ...x.bands.map((b) => (b.count ? formatEv(b.rate) : '–'))))))])),
    h('details', null, h('summary', null, '枠連の設定ごとの成績'),
      ...[['early', `発走${SET_AT}分前に決めた場合`, '妥当なオッズは、単勝オッズから出しています(馬連の途中のオッズは取っていません)。'],
        ['final', '最終オッズで決めた場合', '妥当なオッズは、馬連のオッズから出しています。']].flatMap(([at, title, text]) => [
        block(title, text), sheet(['レース', ...PAST_HEADS], grades.map((x) => main(x.grade >= BUY, bodyRow(`設定${x.grade}`, ...triedCells(x[at])))))])),
  ];
}

export function studyView(root, actions) {
  const status = h('p', { role: 'status' });
  const bar = h('progress', { max: 1, 'aria-label': '進み具合' });
  const start = button('始める', () => actions.startStudy(), 'button main');
  const hurry = button('いますぐ進める', () => actions.startStudy({ atOnce: true }));
  const stop = button('止める', actions.stopStudy);
  const limit = h('select', { onchange: () => actions.setStudyLimit(limit.value) }, h('option', { value: LEARNED }, `${longDate(LEARNED)}まで`), h('option', { value: ALL }, 'きのうまで全部'));
  const about = h('div', null, h('label', null, '確かめるレース', limit),
    h('p', null, `${longDate(LEARNED)}より後のレースは、買い方を決めるのに使っていません。決めたあとの答え合わせに取っておけるよう、はじめは外してあります。`));
  const results = h('div');
  root.append(h('div', { className: 'block study' }, h('h2', null, '過去のオッズで確かめる'),
    h('p', null, 'JRA-VAN に残っている約1年分の確定オッズと払戻、発走前のオッズの動きを取り、「その時刻のオッズで決めて買っていたらどうなったか」を計算します。前日予想と馬ごとの足し引きは入れず、オッズだけで決めます。'),
    status, bar, h('div', { className: 'row' }, start, hurry, stop), about), results);
  let drawn = null;
  return ({ study, server, settings, remaining }) => {
    const { running, elsewhere, holding, error, step, stale, days } = study;
    const some = Object.keys(days).length > 0;
    const rest = remaining();
    const left = step?.left == null ? '' : `・残り約${formatDuration(step.left)}`;
    status.textContent = !server.local ? (some ? `パソコンで計算した結果です。${rest.length ? `あと${rest.length}週分あります。` : ''}` : 'パソコンの画面の「成績」で始めてください。結果はここにも出ます。')
      : holding ? `レース中はオッズの更新を優先するので、${clockJst(holding)}ごろから進めます。`
      : running && error ? `${error.message}自動で試し直しています。`
      : running ? (step ? `${step.weeks}週のうち${step.week}週目${step.date ? `(${dateLabel(step.date)} ${step.done}/${step.races}レース)` : 'の成績とオッズを受け取っています'}${left}` : '準備しています。')
      : !rest.length ? 'すべて計算しました。'
      : elsewhere ? 'ほかの画面で計算しています。'
      : error ? `途中で止まりました。${error.message}`
      : some ? `あと${rest.length}週分あります。続きから始められます。`
      : stale ? '計算のしかたが新しくなったので、計算し直します。取ったデータは残っているので、前より早く終わります。'
      : 'はじめは1時間前後かかる見込みです。途中で画面を閉じても、次に開いたときに続きから進みます。';
    bar.hidden = !running || !step;
    if (step) bar.value = (step.week - 1 + (step.races ? step.done / step.races : 0)) / step.weeks;
    start.hidden = !server.local || running || !rest.length;
    start.textContent = some ? '続きから始める' : '過去のオッズを取って計算する';
    hurry.hidden = !holding;
    stop.hidden = !running;
    limit.value = study.limit;
    about.hidden = !server.local || running;
    const key = JSON.stringify([Object.keys(days), study.limit, settings.funds, settings.pace]);
    if (key === drawn) return;
    drawn = key;
    const made = report(days, study.limit, settings.funds);
    const opened = [...results.querySelectorAll('details')].map((x) => x.open); // 計算が進んで書き直しても、開いた所は開いたままにする
    results.replaceChildren(...(made ? studyReport(made, settings) : []));
    results.querySelectorAll('details').forEach((x, i) => { x.open = Boolean(opened[i]); });
  };
}

function emptyMessage(state, actions) {
  const say = (title, text, ...buttons) => [h('h2', null, title), text && h('p', null, text), ...buttons].filter(Boolean);
  const read = button('予想を読み込む', () => actions.show('prediction'), 'button main');
  if (!state.prediction && state.finding) return say(state.race ? `${raceLabel(state.race)}の予想を探しています` : '予想とレースを調べています', '少しお待ちください。');
  if (!state.prediction) {
    return state.race
      ? say(`${raceLabel(state.race)}の予想がまだありません`, `${state.findError ?? ''}予想を読み込むと、全券種・全組み合わせの期待値を計算します。`, read)
      : say('予想が見つかりませんでした', `${state.findError ?? ''}予想ページの URL を入れるか、表を貼り付けてください。`, read);
  }
  if (!state.race) return say('どのレースの予想か分かりませんでした', 'レースを選ぶと計算を始めます。', button('レースを選ぶ', actions.openPicker, 'button main'));
  if (state.matched?.blocked) return say('予想とレースが合っていません', '予想を読み直すか、正しいレースを選んでください。', read, ' ', button('レースを選ぶ', actions.openPicker));
  if (state.calcError) return say('計算できませんでした', state.calcError, read);
  if (state.snapshot && oddsState(state.snapshot) === 'before') return say('まだオッズが出ていません', '発売が始まると自動で計算します。');
  return state.loading ? say('オッズを取得しています') : say('オッズを取得できていません', '自動でもう一度取りに行きます。');
}

/* ---------- オッズ表 ---------- */

const ODDS_TABS = [['win', '単複'], ...TYPE_KEYS.slice(2).map((t) => [t, TYPES[t].label])];

export function oddsView(root, actions) {
  let type = 'win';
  let axis = null;
  let showEv = false;
  let current = null;
  const tabs = h('div', { className: 'chips', role: 'group', 'aria-label': '券種' });
  const tabButtons = new Map(ODDS_TABS.map(([key, label]) => [key, button(label, () => { type = key; draw(); }, 'chip')]));
  tabs.append(...tabButtons.values());
  const modes = [button('オッズ', () => { showEv = false; draw(); }, ''), button('期待値', () => { showEv = true; draw(); }, '')];
  const mode = h('div', { className: 'switch', role: 'group', 'aria-label': '表示する数字' }, modes);
  const stale = h('p', { className: 'stale' });
  const picker = h('div', { className: 'axis', role: 'group' });
  const area = h('div');
  root.append(tabs, mode, stale, picker, area);

  const bet = (key, t = type) => current.byKey?.get(`${t}:${key}`);
  const isHit = (b) => Boolean(b && b.ev >= current.settings.minEv && b.prob >= current.settings.minProb);
  const oddsText = (o) => (Array.isArray(o) ? formatRange(...o) : formatOdds(o));

  function winPlace(frames, names) {
    const { odds, horses } = current.snapshot;
    const model = new Map((current.result?.horses ?? []).map((x) => [x.num, x]));
    const cell = (t, num) => {
      const b = bet(num, t);
      return h('td', { className: isHit(b) ? 'hit' : '' }, t === 'win' && move(current, t, num), oddsText(odds[t]?.[num]), b && h('small', null, formatEv(b.ev)));
    };
    return h('div', { className: 'scroll' }, h('table', { className: 'runners' },
      h('thead', null, h('tr', null, ['馬', '単勝', '複勝', model.size ? ['勝率', h('small', null, '予想/市場')] : null].filter(Boolean).map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', null, horses.map((x) => h('tr', { className: x.scratched ? 'gone' : '' },
        h('td', null, h('span', { className: 'who' }, badge(x.num, frames.get(x.num)), h('span', null, names.get(x.num) ?? ''))),
        x.scratched ? h('td', { colSpan: model.size ? 3 : 2 }, '取消・除外') : [cell('win', x.num), cell('place', x.num),
          model.size > 0 && h('td', null, formatProb(model.get(x.num)?.win), h('small', null, formatProb(model.get(x.num)?.market)))])))));
  }

  /** 相手ごとの小さな表。caption は軸、rows は [相手の番号, 馬券のキー]。 */
  function block(caption, rows, frames, own) {
    const table = current.snapshot.odds[type];
    return h('table', { className: 'grid' }, caption, h('tbody', null, rows.filter(([, key]) => table[key]).map(([num, key]) => {
      const b = bet(key);
      return h('tr', { className: isHit(b) ? 'hit' : '' }, h('th', { scope: 'row' }, badge(num, own ? num : frames.get(num))),
        h('td', { title: b ? `オッズ ${oddsText(table[key])}・期待値 ${formatEv(b.ev)}` : null }, showEv && b ? formatEv(b.ev) : oddsText(table[key])));
    })));
  }

  function draw() {
    if (!current) return;
    const { snapshot } = current;
    for (const [key, el] of tabButtons) press(el, key === type);
    press(modes[0], !showEv);
    press(modes[1], showEv);
    const three = type === 'trio' || type === 'trifecta';
    mode.hidden = !current.result || type === 'win';
    picker.hidden = true;
    stale.textContent = '';
    if (!snapshot) {
      area.replaceChildren(h('div', { className: 'empty' }, h('p', null, !current.race ? 'レースを選ぶとオッズを表示します。' : current.loading ? 'オッズを取得しています。' : 'オッズを取得できていません。')));
      return;
    }
    if (snapshot.stale[type]) stale.textContent = `この券種は更新できず、${oddsClock(current, type)} 時点のままです(${snapshot.stale[type]})`;
    if (!snapshot.odds[type]) {
      const why = snapshot.failed[type] ? `オッズを読めていません(${snapshot.failed[type]})` : `${TYPES[type].label}は発売されていません。`;
      area.replaceChildren(h('div', { className: 'empty' }, h('p', null, why)));
      return;
    }
    const frames = framesOf(current);
    const names = namesOf(current);
    const nums = snapshot.horses.filter((x) => !x.scratched).map((x) => x.num);
    const head = (num, own) => h('caption', { className: `f${own ? num : frames.get(num)}` }, h('span', null, h('b', null, num), own ? '枠' : names.get(num) ?? ''));
    if (type === 'win') {
      area.replaceChildren(winPlace(frames, names));
      return;
    }
    const sorted = (...xs) => xs.sort((a, b) => a - b).join('-');
    let blocks;
    if (type === 'bracket') {
      const f = [1, 2, 3, 4, 5, 6, 7, 8];
      blocks = f.map((a) => [a, f.filter((b) => b >= a).map((b) => [b, `${a}-${b}`])]);
    } else if (!three) {
      blocks = nums.map((a) => [a, nums.filter((b) => (type === 'exacta' ? b !== a : b > a)).map((b) => [b, `${a}-${b}`])]);
    } else {
      if (!nums.includes(axis)) [axis] = nums;
      picker.hidden = false;
      picker.setAttribute('aria-label', type === 'trio' ? '軸の馬' : '1着の馬');
      picker.replaceChildren(h('span', null, type === 'trio' ? '軸の馬' : '1着'), ...nums.map((n) => button(badge(n, frames.get(n)), () => { axis = n; draw(); }, '',
        { 'aria-pressed': String(n === axis), 'aria-label': `${n}番 ${names.get(n) ?? ''}` })));
      const others = nums.filter((n) => n !== axis);
      blocks = others.map((a) => [a, others.filter((b) => (type === 'trio' ? b > a : b !== a)).map((b) => [b, type === 'trio' ? sorted(axis, a, b) : `${axis}-${a}-${b}`])]);
    }
    const own = type === 'bracket';
    area.replaceChildren(h('div', { className: type === 'wide' ? 'grids wide' : 'grids' },
      blocks.map(([num, rows]) => [num, rows.filter(([, key]) => snapshot.odds[type][key])]).filter(([, rows]) => rows.length)
        .map(([num, rows]) => block(head(num, own), rows, frames, own))));
  }
  return (next) => { current = next; draw(); };
}

/* ---------- 予想 ---------- */

export function predictionView(root, actions, state) {
  const url = h('input', { type: 'url', inputMode: 'url', autocomplete: 'off', placeholder: 'https://aikeiba-blog.com/…', 'aria-label': '予想ページの URL', value: state.url });
  const load = h('button', { type: 'submit', className: 'button main' }, '読み込む');
  const urlMessage = h('p', { className: 'message', role: 'status', hidden: true });
  const text = h('textarea', { 'aria-label': '予想の貼り付け', placeholder: '馬番・馬名・勝率・連対率・複勝率の表' });
  const textMessage = h('p', { className: 'message', role: 'status', hidden: true });
  const say = (el, kind, message) => { el.hidden = false; el.className = `message ${kind}`; el.textContent = message; };

  async function run(message, control, work) {
    control.disabled = true;
    say(message, '', '読み込んでいます…');
    try {
      say(message, '', await work());
    } catch (error) {
      say(message, 'bad', error.message);
    }
    control.disabled = false;
  }
  const form = h('form', { onsubmit: (e) => { e.preventDefault(); url.blur(); run(urlMessage, load, () => actions.readUrl(url.value.trim())); } },
    h('div', { className: 'row' }, url, load));
  const read = button('読み取る', () => run(textMessage, read, () => actions.readText(text.value)));
  // 表をコピーして貼ると、文字だけにすると列が崩れる。HTML が一緒に入っていればそちらを使う。
  text.addEventListener('paste', (e) => {
    const html = e.clipboardData?.getData('text/html');
    if (!html || !/<table/i.test(html)) return;
    e.preventDefault();
    text.value = e.clipboardData.getData('text/plain');
    run(textMessage, read, () => actions.readText(html));
  });
  const summary = h('div', { className: 'block' });
  const box = h('div');
  const clear = h('div', { className: 'block' }, button('この予想を消す', actions.clearPrediction, 'button more'));
  const posts = h('div');
  const find = button('新着を調べ直す', () => run(urlMessage, find, actions.findPredictions), 'button small');
  root.append(
    summary, box, clear,
    h('div', { className: 'block' }, h('h2', null, '予想ページを読み込む'),
      h('p', null, 'その日はじめて開いたときに、予想サイトの新着から全レース分を自動で読み込みます。ほかのページは、ここから選ぶか URL を入れてください。'), posts, form, urlMessage, find),
    h('div', { className: 'block' }, h('h2', null, '表を貼り付ける'), h('p', null, 'URL から読めないサイトは、ページの表をコピーしてここに貼り付けます。'), text, read, textMessage));

  let drawn = null;
  function table(next) {
    const { prediction, snapshot } = next;
    const listed = snapshot?.horses.length ? snapshot.horses : prediction?.horses ?? [];
    const own = new Map((prediction?.horses ?? []).map((x) => [x.num, x]));
    const total = h('tr');
    const sums = () => total.replaceChildren(h('td', null, '合計'), ...Object.entries(FIELDS).map(([f, { total: want }]) => {
      const values = listed.map((x) => own.get(x.num)?.[f]).filter((v) => v != null);
      return h('td', { title: `本来は約${want * 100}%` }, values.length ? `${(values.reduce((a, b) => a + b, 0) * 100).toFixed(0)}%` : '–');
    }));
    const rows = listed.map((x) => h('tr', null,
      h('td', null, h('span', { className: 'who' }, x.frame ? badge(x.num, x.frame) : h('span', { className: 'n' }, x.num), h('span', null, x.name ?? own.get(x.num)?.name ?? ''))),
      Object.entries(FIELDS).map(([field, { label }]) => {
        const value = own.get(x.num)?.[field];
        const input = h('input', {
          type: 'text', inputMode: 'decimal', autocomplete: 'off', 'aria-label': `${x.num}番の${label}(%)`,
          value: value == null ? '' : String(+(value * 100).toFixed(2)),
          onchange: () => {
            const typed = input.value.normalize('NFKC').replace(/[%\s]/g, '');
            const v = typed === '' ? null : Number(typed) / 100;
            const ok = v === null || (v >= 0 && v <= 1);
            input.setAttribute('aria-invalid', String(!ok));
            if (!ok) return;
            own.set(x.num, { num: x.num, name: x.name ?? null, mark: null, win: null, top2: null, top3: null, ...own.get(x.num), [field]: v });
            sums();
            actions.editPrediction([...own.values()]);
          },
        });
        return h('td', null, input);
      })));
    sums();
    return h('div', { className: 'scroll' }, h('table', { className: 'input-table' },
      h('thead', null, h('tr', null, ['馬', ...Object.values(FIELDS).map((f) => `${f.label}(%)`)].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', null, rows, total)));
  }

  let listed = null;
  return (next) => {
    const { prediction, race, snapshot } = next;
    if (listed !== next.posts) {
      listed = next.posts;
      posts.replaceChildren(...listed.slice(0, 6).map((post) => {
        const control = button(post.title, () => run(urlMessage, control, () => actions.readUrl(post.url)), 'post');
        return control;
      }));
    }
    const something = Boolean(prediction || snapshot?.horses.length);
    summary.hidden = !something;
    clear.hidden = !prediction;
    summary.replaceChildren(
      h('h2', null, race ? `${raceLabel(race)} の予想` : '読み取った予想(レース未選択)'),
      prediction
        ? h('p', { className: 'source' }, [prediction.title, Object.entries(prediction.columns).map(([f, c]) => `${FIELDS[f].label}←「${c}」`).join('、')].filter(Boolean).join(' / '))
        : h('p', null, '数字を直接入れても計算できます。勝率・連対率・複勝率のどれか 1 つだけでも構いません。'),
      ...[...(prediction?.warnings ?? []), ...(next.result?.notes ?? [])].map((n) => h('p', { className: 'message warn' }, n)),
      ...(next.result ? [button('買い目を見る', () => actions.show('bets'), 'button main to-bets')] : []));
    // 入力中に作り直すと文字が消えるので、表は予想か出走馬が変わったときだけ描き直す
    const key = JSON.stringify([race && raceId(race), next.predictionVersion, snapshot?.horses.map((x) => [x.num, x.name])]);
    if (key === drawn) return;
    drawn = key;
    box.replaceChildren(...(something ? [table(next)] : []));
  };
}

/* ---------- 設定 ---------- */

/** パソコンでは「iPhone でも見る」、iPhone では「外でも見る」の説明。away は、家の外からも使える Tailscale のアドレス。 */
function phoneHelp({ local, lan, away }, actions) {
  const site = h('a', { className: 'button small', href: 'https://tailscale.com/download', target: '_blank', rel: 'noopener' }, 'Tailscale の公式ページを開く');
  const join = '外でも見るには、Tailscale(個人は無料)をパソコンと iPhone の両方に入れ、同じアカウントでサインインします。終わると、外でも使えるアドレスがここに出ます。';
  const apart = '資金と成績は開いたアドレスごとに別々に残るので、これからは';
  if (!local) {
    const title = h('label', null, '外でも見る');
    if (away.includes(location.origin) || /[a-z]/i.test(location.hostname)) { // 名前で開いているのも Tailscale
      return [title, h('p', null, `いまのアドレスは、iPhone の Tailscale がオンなら、家でも外でも開けます。${navigator.standalone ? '' : 'Safari の共有ボタンの「ホーム画面に追加」で、次からすぐ開けます。資金と成績は Safari とは別に残るので、資金は追加したアイコンから開いて入れてください。'}`)];
    }
    if (!away.length) return [title, h('p', null, `いまのアドレスは、パソコンと同じ Wi-Fi のときだけ開けます。${join}`), site];
    return [title, away.map((url) => h('p', { className: 'address' }, h('a', { href: url }, url))),
      h('p', null, `iPhone の Tailscale をオンにしてから、上のアドレスを開きます。家でも外でも使えます。${apart}上のアドレスだけを使ってください。`)];
  }
  const allow = button('開けないときは、Windows の許可を付ける', async () => {
    allow.disabled = true;
    told.textContent = 'Windows の確認が出たら「はい」を選んでください。Tailscale を通って来る通信だけを許可します。';
    told.textContent = await actions.allowPhone();
    allow.disabled = false;
  }, 'button small');
  const told = h('p', { role: 'status' });
  return [h('label', null, 'iPhone でも見る'),
    away.map((url) => h('p', { className: 'address' }, url)),
    away.length > 0 && [h('p', null, 'iPhone の Tailscale をオンにして、Safari で上のアドレスを開きます。家でも外でも使えます。'), allow, told],
    lan.map((url) => h('p', { className: 'address' }, url)),
    lan.length > 0 && h('p', null, away.length ? `こちらは、パソコンと同じ Wi-Fi のときだけ開けます。${apart}上のアドレスだけを使ってください。`
      : 'パソコンと同じ Wi-Fi につないだ iPhone の Safari で、上のアドレスを開きます。はじめて起動したときに Windows が通信の許可を求めたら「許可」を選んでください。'),
    !away.length && [h('p', null, join), site]];
}

export function settingsView(root, actions, state) {
  const { settings } = state;
  const pick = (name, label, options, help, parse = (v) => v) => {
    const field = choice(label, options, settings[name], (v) => actions.setSetting({ [name]: parse(v) }));
    return h('div', { className: 'setting' }, field, help);
  };
  const weight = h('output', null, `${settings.marketWeight * 100}%`);
  const slider = h('input', { type: 'range', min: 0, max: 100, step: 5, value: settings.marketWeight * 100, id: 'market-weight',
    oninput: () => { weight.textContent = `${slider.value}%`; }, onchange: () => actions.setSetting({ marketWeight: slider.value / 100 }) });
  const awake = h('input', { type: 'checkbox', checked: settings.keepAwake, onchange: () => actions.setSetting({ keepAwake: awake.checked }) });
  const phone = h('div', { className: 'setting' });
  let shown = '';
  const discountNow = h('p');
  const version = h('p', { className: 'block foot' });
  root.append(
    phone,
    pick('interval', 'オッズの更新間隔', [[20, '20秒'], [30, '30秒'], [60, '1分'], [120, '2分']], h('p', null, '発走10分前からは20秒ごとに更新します。JRA-VAN の側で新しくなるのは、混み具合により10秒〜2分ごとです。'), Number),
    pick('rangeOdds', '複勝・ワイドの倍率', [['expected', '当たったときの平均見込み'], ['low', '表示の下限(控えめ)']],
      h('p', null, '複勝とワイドは、一緒に来た馬の人気で倍率が変わります。')),
    pick('discount', '2着・3着の計算', [['auto', '3連単オッズから推定'], ['stern', '一般的な補正(0.88・0.82)'], ['none', '補正なし']], discountNow),
    h('div', { className: 'setting' }, h('label', { htmlFor: 'market-weight' }, 'オッズの見立てを混ぜる ', weight), slider,
      h('p', null, '0%は予想どおり。予想が強気すぎると感じるときに上げると、期待値が控えめになります。')),
    h('div', { className: 'setting' }, h('label', { className: 'check' }, awake, '表示中は画面を消灯しない'),
      'wakeLock' in navigator ? null : h('p', null, 'iPhone では使えません。iPhone の「設定 → 画面表示と明るさ → 自動ロック」を「なし」にしてください。')),
    h('div', { className: 'guide' }, h('h2', null, '数字の見かた'), h('ul', null, [
      `★(直前モデル)は、3着以内に来る確率に比べて複勝が高く付いている馬です。確率は、単勝オッズ9割・前日予想1割で混ぜ、過去1年の成績から馬ごとに足し引きして出します。期待値${formatEv(live.LINE)}以上に付けます。`,
      '馬ごとの足し引きは、単勝オッズが見落としている分です。時計のわりに着順が悪かった馬は足し、着順がよいだけの馬・牝馬・年上の馬・重い斤量の馬は引きます。重みは、公表されている過去の成績から学ばせました。',
      '★は発走3分前に決まり、そのあとは変わりません。馬単は、★の馬を1着に固定して、勝ちそうな順に3頭へ流します。',
      `賭け方で「標準+3連単」を選ぶと、★の馬を1着に固定した3連単も出ます。${live.FORMS.map((x) => `資金${comma(x.points * 100 / PACES.triple.trifecta)}円からは2着${x.seconds}頭・3着${x.thirds}頭の${x.points}点`).reverse().join('、')}です。`,
      `賭ける額は、いまの資金に対する割合です(控えめ: 複勝1%、標準: 複勝2%+馬単0.5%、標準+3連単: さらに3連単0.5%、攻め: 複勝3%+馬単1%)。当たって資金が増えれば次の額も増え、減れば小さくなります。割合を上げたり3連単を足したりしても、増え方はあまり変わらず、途中の落ち込みが大きくなります。`,
      `設定1〜6は、枠連を的中率30%くらいになるように買ったときの推定回収率です。${GRADES.slice(0, -1).map(([grade, from]) => `設定${grade}は${formatEv(from)}`).join('、')}以上。票の多い馬連のオッズから妥当な枠連オッズを出し、それより高く付いている組を選びます。`,
      '「期待値の一覧」は、前日予想をそのまま信じて「予想の的中率 × いまのオッズ」を計算したものです。予想が実際より強気なら、期待値も実際より高く出ます。',
      'オッズは締切まで動きます。買う直前に「見送り」の目安を下回っていないか確かめてください。',
      '期待値が100%を超えていても、必ずもうかるわけではありません。負け続ける週もあります。なくなっても困らない金額にしてください。',
      '一覧のおすすめ順は、期待値の高さと当たりやすさの両方で並べます(ケリー基準の資金成長率)。期待値だけで並べると、めったに当たらない大穴が上に来ます。',
    ].map((t) => h('li', null, t)))), version);
  return (next) => {
    const { server } = next;
    version.textContent = server.version ? `版${server.version}。パソコンで start.bat を開くたびに、新しい版があれば自動で入れ替わります。` : '';
    phone.hidden = server.version == null; // まだパソコンに聞けていない
    const about = JSON.stringify(server);
    if (!phone.hidden && about !== shown) { // 同じ内容なら描き直さない(ボタンの状態のため)
      shown = about;
      phone.replaceChildren(...phoneHelp(server, actions).flat().filter(Boolean));
    }
    const d = next.result?.discount;
    discountNow.textContent = d
      ? `いまの計算: 2着 ${d.lambda.toFixed(2)}・3着 ${d.tau.toFixed(2)}${d.source === 'stern4' ? '(3連単オッズがまだ無いので一般的な補正)' : ''}。小さいほど、人気馬が2着・3着に来る確率を低く見ます。`
      : '人気馬が2着・3着に来る確率は、勝率から単純に計算すると高く出すぎるので補正します。';
  };
}

/* ---------- レース選択 ---------- */

/**
 * 1 日分の全レースを、競馬場ごとの列に並べた表。1 回押すだけで選べる。
 * オッズが届くたびにボタンを作り直すと、押している間に消えて押したことにならないので、中身だけを書き換える。
 */
function raceBoard(choose) {
  const days = h('div', { className: 'days', role: 'group', 'aria-label': '開催日' });
  const status = h('p', { role: 'status' });
  const grid = h('div', { className: 'races' });
  const cells = new Map(); // レース → ボタン
  let date = null; // 出している日
  let followed = null; // 最後に合わせたレース
  let current = null;

  function drawCell({ race, el }, isNext) {
    const { cards, boards } = current;
    const id = raceId(race);
    const { info, cancelled } = cards[id] ?? {};
    const over = isOver(race, cards);
    const board = !over && boards.get(id);
    const [star, good] = board && isFresh(board) ? [starsOf(board).length > 0, board.plan?.grade >= BUY] : [];
    redraw(el, [info, cancelled, star, good, isNext], () => [
      h('b', null, `${race.number}R`), h('span', { className: 'at' }, cancelled ? '中止' : info?.start ?? ''), h('span', { className: 'buy' }, [good && `設定${BUY}`, star && '★'].filter(Boolean).join(' ')),
      h('small', null, isNext && h('em', null, '次'), [info?.short, info?.grade].filter(Boolean).join(' '))]);
    el.setAttribute('aria-label', [startLabel(race, cards), info?.name, info?.grade, cancelled && '中止', over && !cancelled && '発走済み', isNext && '次に発走', star && '★買い目あり', good && `設定${BUY}`].filter(Boolean).join(' '));
    el.classList.toggle('over', over);
    press(el, sameRace(race, current.race));
  }

  function draw(state) {
    current = state;
    const { race, races, cards } = state;
    const today = todayJst();
    const dates = [...new Set(races.map((r) => r.date))];
    const id = race && raceId(race);
    if (followed !== id) [followed, date] = [id, race?.date]; // レースが変わったら、その日を出す
    if (!dates.includes(date)) [date] = dates;
    redraw(days, [dates, today], () => dates.map((d) => {
      const label = [h('b', null, d === today ? 'きょう' : d === dayAfter(today) ? 'あす' : ''), dateLabel(d)];
      return dates.length === 1 ? h('h2', null, label) : button(label, () => { date = d; draw(current); }, '', { 'data-date': d });
    }));
    for (const day of days.querySelectorAll('button')) press(day, day.dataset.date === date);
    status.textContent = state.cardsError ? `出馬表を取得できません。${state.cardsError}` : races.length ? '' : state.asking ? '開催を調べています…' : 'きょうとあすの開催はありません。';
    const { tracks, rows } = raceTable(races, date);
    grid.style.setProperty('--tracks', tracks.length);
    grid.classList.toggle('dense', tracks.length > 2);
    redraw(grid, [date, tracks, rows], () => {
      cells.clear();
      return [...tracks.map((t) => h('h3', null, TRACKS[t - 1])), ...rows.flat().map((r) => {
        if (!r) return h('span');
        const el = button('', () => choose(r), 'cell', { 'data-race': raceId(r) });
        cells.set(raceId(r), { race: r, el });
        return el;
      })];
    });
    const next = date === today ? nextRace(rows.flat().filter(Boolean), cards) : null;
    for (const cell of cells.values()) drawCell(cell, sameRace(cell.race, next) && !isOver(next, cards));
  }
  return { days, body: h('div', { className: 'races-body' }, status, grid), draw, follow() { followed = null; } };
}

/** iPhone などの狭い画面で、上のレース名を押すと開く表。 */
export function pickerView(actions) {
  const dialog = byId('picker');
  const board = raceBoard((race) => { dialog.close(); actions.chooseRace(race); });
  dialog.append(h('div', { className: 'picker-head' }, board.days, button('閉じる', () => dialog.close(), 'close')), board.body);
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  return {
    open(state) {
      board.follow();
      board.draw(state);
      if (!dialog.open) dialog.showModal();
      dialog.querySelector('.cell[aria-pressed="true"]')?.focus();
      actions.loadCards();
    },
    update(state) { if (dialog.open) board.draw(state); },
  };
}

/** パソコンの広い画面で、左にいつも出しておく表。 */
export function railView(actions) {
  const board = raceBoard(actions.chooseRace);
  byId('rail').append(board.days, board.body);
  return board.draw;
}
