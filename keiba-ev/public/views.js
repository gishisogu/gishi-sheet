// 画面の描画。計算や通信はせず、state を受け取って表示し、操作は actions に渡す。

import {
  EV_STEPS, PROB_STEPS, SORTS, betId, clockJst, dateLabel, direction, inOrder, isFresh, isOver, newlyMatched, nextRace, oddsClock, oddsState, pickBets, startOf, todayJst,
} from './lib/board.js';
import { TYPES, TYPE_KEYS } from './lib/engine.js';
import { comma, formatDuration, formatEv, formatOdds, formatOnce, formatProb, formatRange } from './lib/format.js';
import { byGrade, summarize, swing } from './lib/ledger.js';
import { BUY, DECIDE, GRADES, LAST, PAST, phaseOf, staleFrames } from './lib/plan.js';
import { FIELDS } from './lib/prediction.js';
import { TRACKS, parseRaceId, raceId, raceLabel, sameRace } from './lib/race.js';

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
  byId('race').onclick = actions.openPicker;
  byId('refresh').onclick = actions.refresh;
  const label = { before: ['発売前'], previousDay: ['前日オッズ ', true], live: ['オッズ ', true], final: ['最終オッズ ', true] };

  return {
    update(state) {
      const { race, snapshot, loading, error, cards } = state;
      const info = race && cards[raceId(race)]?.info;
      byId('race').textContent = race ? raceLabel(race) : 'レースを選ぶ';
      byId('race-name').textContent = !race ? '' : [race.date !== todayJst() || !info ? dateLabel(race.date) : null, info?.name, info?.grade].filter(Boolean).join(' ');
      byId('refresh').disabled = !race || loading;
      byId('lamp').dataset.state = loading ? 'loading' : error ? 'error' : !snapshot ? '' : Object.keys(snapshot.failed).length ? 'old' : 'live';

      const time = byId('odds-time');
      const [text, withClock] = snapshot ? label[oddsState(snapshot)] : [race ? (loading ? 'オッズを取得中' : 'オッズ未取得') : 'レース未選択'];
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

const startLabel = (race, cards) => `${raceLabel(race)}${cards[raceId(race)]?.info?.start ? `(${cards[raceId(race)].info.start}発走)` : ''}`;

/** 注意の文に添える操作。 */
function remedy(action, state, actions) {
  if (action === 'next') {
    const next = nextRace(state.races.filter((r) => r.date === state.race.date), state.cards);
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
  byId('alerts').replaceChildren(...state.notices.map(({ bad, text, action }) => h('div', { className: bad ? 'note bad' : 'note' }, h('p', null, text), remedy(action, state, actions))));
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
const PHASES = { before: '仮', now: '買い目確定', last: '締切まぎわ', over: '発走済み' };
const phaseLabel = (phase) => h('span', { className: `phase ${phase}` }, PHASES[phase]);
const gradeBadge = (grade) => h('b', { className: `grade g${grade}` }, `設定${grade}`);
/** レースの横に出す短い結果。 */
const gradeLabel = (board) => (!board ? '…' : board.plan?.grade ? `設定${board.plan.grade}` : '–');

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

/** 設定判別の欄。金額の選択は、更新のたびに閉じてしまわないよう作り直さない。 */
function planPanel(actions, state) {
  const body = h('div');
  const payout = choice('1点が当たったときの払戻の目安', PAYOUTS.map((v) => [v, `約${comma(v)}円`]), state.settings.payout, (v) => actions.setSetting({ payout: +v }));
  const panel = h('section', { className: 'plan', 'aria-label': '設定判別' }, body, payout);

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
  const races = h('div', { className: 'chips', role: 'group', 'aria-label': 'レース' });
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
  const plan = planPanel(actions, state);
  const title = h('div', { className: 'title' }, h('h2', null, '期待値の一覧'), h('p', null, LIST_NOTE));
  root.append(races, plan.panel, title, chips, filters, summary, table, more, empty);

  let shown = PAGE;
  let current = state;
  let view = ''; // 見ているレース。変わったら一覧を頭から出し直す
  const open = new Set();

  /** 上に並べるレース: これから発走するものと、いま見ているもの。 */
  function drawRaces(boards) {
    const { race, scope, cards } = current;
    const date = race?.date;
    const list = current.races.filter((r) => r.date === date && (sameRace(r, race) || !isOver(r, cards)));
    races.hidden = list.length < 2;
    if (races.hidden) return;
    const left = races.scrollLeft;
    const best = boards.reduce((n, x) => Math.max(n, x.plan?.grade ?? 0), 0);
    const all = button(['全レース', best > 0 && h('b', { className: best >= BUY ? '' : 'zero' }, `最高は設定${best}`)], () => { shown = PAGE; actions.showAll(); }, 'chip');
    press(all, scope === 'all');
    races.replaceChildren(all, ...list.map((r) => {
      const board = boards.find((x) => sameRace(x.race, r)) ?? (sameRace(r, race) ? current.boards.get(raceId(r)) : null);
      const chip = button([raceLabel(r), h('small', null, cards[raceId(r)]?.info?.start ?? ''), h('b', { className: board?.plan?.grade >= BUY ? '' : 'zero' }, gradeLabel(board))], () => actions.chooseRace(r), 'chip');
      press(chip, scope === 'race' && sameRace(r, race));
      return chip;
    }));
    races.scrollLeft = left;
    const key = scope === 'all' ? 'all' : raceId(race);
    if (key === view) return;
    view = key;
    shown = PAGE;
    const pressed = races.querySelector('[aria-pressed="true"]');
    if (pressed) races.scrollLeft = pressed.offsetLeft - races.offsetLeft - (races.clientWidth - pressed.offsetWidth) / 2;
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
    drawRaces(upcoming);
    const here = current.race && current.boards.get(raceId(current.race));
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

const yen = (n) => `${comma(n)}円`;
const resultText = ({ back, key, refund }) => (key ? `的中しました(枠連 ${key})。${yen(back)}戻りました。` : refund ? `取消などで${yen(refund)}が返還されました。` : 'はずれました。');

export function recordView(root) {
  const box = h('div');
  root.append(box);
  const row = (name, { races, hitRate, rate, staked, back }) => h('tr', null, h('th', { scope: 'row' }, name), h('td', null, comma(races)),
    ...(races ? [h('td', null, formatProb(hitRate)), h('td', { className: rate >= 1 ? 'ev' : 'ev under' }, formatEv(rate)), h('td', null, `${back >= staked ? '+' : '−'}${comma(Math.abs(back - staked))}円`)] : ['–', '–', '–'].map((x) => h('td', null, x))));
  const pastText = ([races, hitRate, rate, error]) => `${races}レースで的中率${Math.round(hitRate * 100)}%・回収率${formatEv(rate)}(誤差±${Math.round(error * 100)}%)`;
  const past = () => [
    h('div', { className: 'block' }, h('h3', null, '過去のレースで試した成績'), h('p', null,
      `${PAST.races}を、この買い方で買ったことにした結果です。設定5と6を合わせると、${pastText(PAST.hot.all)}でした。`), h('p', null,
      `ただし、これには締め切りまぎわに除外の馬が出て、実際には買えなかったかもしれないレースが混ざっています。それを抜くと${pastText(PAST.hot.calm)}です。計算も締め切り後の最終オッズなので、実際の成績はこれより悪くなることがあります。`)),
    h('div', { className: 'scroll' }, h('table', { className: 'record' },
      h('thead', null, h('tr', null, ['', 'レース', '的中率', '回収率', '誤差'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', null, PAST.rows.map(([name, races, hitRate, rate, error]) => h('tr', null, h('th', { scope: 'row' }, name),
        h('td', null, comma(races)), h('td', null, formatProb(hitRate)), h('td', { className: rate >= 1 ? 'ev' : 'ev under' }, formatEv(rate)), h('td', null, `±${Math.round(error * 100)}%`)))))),
  ];
  let drawn = '';

  return ({ records, cards, settings }) => {
    const entries = Object.entries(records).sort(([a], [b]) => b.localeCompare(a));
    const key = JSON.stringify([entries.map(([id, x]) => [id, x.result, x.total]), settings.payout]);
    if (key === drawn) return;
    drawn = key;
    const all = entries.map(([, x]) => x);
    const total = summarize(all);
    const good = summarize(all.filter((x) => x.grade >= BUY));
    const days = new Map();
    for (const [id, entry] of entries.slice(0, 200)) days.set(id.slice(0, 8), [...(days.get(id.slice(0, 8)) ?? []), [id, entry]]);
    box.replaceChildren(
      h('div', { className: 'block' }, h('h2', null, '成績'), h('p', null, total.races
        ? `設定${BUY}は${good.races}レースです。${good.races ? `この件数だと、運だけで回収率が±${Math.round(swing(good.races) * 100)}%くらい動きます。` : ''}`
        : 'まだ結果がありません。発走6分前に決まった買い目を、買っても買わなくても全レース記録し、払戻が出ると自動で答え合わせをします。')),
      h('div', { className: 'scroll' }, h('table', { className: 'record' },
        h('thead', null, h('tr', null, ['', 'レース', '的中率', '回収率', '収支'].map((t) => h('th', { scope: 'col' }, t)))),
        h('tbody', null, byGrade(all).map((x) => row(`設定${x.grade}`, x)), row('全部', total)))),
      ...[...days].map(([date, list]) => h('div', { className: 'block' }, h('h3', null, dateLabel(date)), h('ul', { className: 'results' }, list.map(([id, x]) => h('li', { className: x.result?.key ? 'won' : '' },
        h('span', null, raceLabel(parseRaceId(id))), gradeBadge(x.grade), h('span', null, yen(x.total)),
        h('b', null, !x.result ? '結果待ち' : x.result.key ? `${yen(x.result.back)}` : x.result.refund ? '返還' : 'はずれ')))))),
      ...past(),
      h('p', { className: 'block' }, '見ている端末ごとに記録します。パソコンでこの画面を開いたままにしておくと、全レースが残ります。'));
  };
}

function emptyMessage(state, actions) {
  const say = (title, text, ...buttons) => [h('h2', null, title), text && h('p', null, text), ...buttons].filter(Boolean);
  const read = button('予想を読み込む', () => actions.show('prediction'), 'button main');
  if (state.finding) return say('予想とレースを調べています', '少しお待ちください。');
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
  const discountNow = h('p');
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
      '期待値は「予想の的中率 × いまのオッズ」。100%なら賭けた額と同じだけ戻る計算です。',
      '期待値が正しいかどうかは予想の正確さしだいです。予想が実際より強気なら、期待値も実際より高く出ます。',
      'オッズは締切まで動きます。買う直前に、その馬券の「見送りの目安」を下回っていないか確かめてください。',
      `設定1〜6は、枠連を的中率30%くらいになるように買ったときの推定回収率です。${GRADES.slice(0, -1).map(([grade, from]) => `設定${grade}は${formatEv(from)}`).join('、')}以上。票の多い馬連のオッズから妥当な枠連オッズを出し、それより高く付いている組を選びます。`,
      '金額は、どれが当たっても同じくらい戻るように決めます。',
      '推定回収率が100%を超えていても、もうかるとは限りません。3回に2回は外れる買い方なので、当たらない日も、負け続ける週もあります。',
      'おすすめ順は、期待値の高さと当たりやすさの両方で並べます(ケリー基準の資金成長率)。期待値だけで並べると、めったに当たらない大穴が上に来ます。',
    ].map((t) => h('li', null, t)))));
  return (next) => {
    const { lan, local } = next.server;
    phone.hidden = !local || !lan.length;
    phone.replaceChildren(h('label', null, 'iPhone でも見る'), ...lan.map((address) => h('p', { className: 'address' }, address)),
      h('p', null, 'パソコンと同じ Wi-Fi につないだ iPhone の Safari で、上のアドレスを開きます。はじめて起動したときに Windows が通信の許可を求めたら「許可」を選んでください。'));
    const d = next.result?.discount;
    discountNow.textContent = d
      ? `いまの計算: 2着 ${d.lambda.toFixed(2)}・3着 ${d.tau.toFixed(2)}${d.source === 'stern4' ? '(3連単オッズがまだ無いので一般的な補正)' : ''}。小さいほど、人気馬が2着・3着に来る確率を低く見ます。`
      : '人気馬が2着・3着に来る確率は、勝率から単純に計算すると高く出すぎるので補正します。';
  };
}

/* ---------- レース選択 ---------- */

export function pickerView(actions) {
  const dialog = byId('picker');
  const list = h('div');
  dialog.append(h('div', { className: 'picker-head' }, h('h2', null, 'レースを選ぶ'), button('閉じる', () => dialog.close(), 'button small')), list);
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });

  function draw(state, note) {
    const { cards, predictions, boards, race: current } = state;
    const today = todayJst();
    const races = new Map([...Object.values(cards).map((c) => c.race), ...state.races].filter((r) => r.date >= today).map((r) => [raceId(r), r]));
    const groups = new Map();
    for (const race of inOrder([...races.values()], cards).sort((a, b) => a.date.localeCompare(b.date) || a.track - b.track)) {
      const title = `${dateLabel(race.date)} ${TRACKS[race.track - 1]}`;
      groups.set(title, [...(groups.get(title) ?? []), race]);
    }
    const right = (id) => {
      if (cards[id]?.cancelled) return '中止';
      const board = boards.get(id);
      if (!board?.plan || !isFresh(board)) return predictions[id] ? '予想あり' : '予想なし';
      return board.plan.grade >= BUY ? h('b', null, gradeLabel(board)) : gradeLabel(board);
    };
    list.replaceChildren(...[note].filter(Boolean), ...[...groups].map(([title, items]) => h('div', { className: 'meeting' }, h('h3', null, title),
      items.map((race) => {
        const id = raceId(race);
        const info = cards[id]?.info;
        return button([h('span', { className: 'num' }, `${race.number}R`), h('span', null, info?.start ?? ''), h('span', { className: 'title' }, [info?.name, info?.grade].filter(Boolean).join(' ')), h('small', null, right(id))],
          () => { dialog.close(); actions.chooseRace(race); }, isOver(race, cards) ? 'race-row over' : 'race-row', { 'aria-pressed': String(sameRace(current, race)), 'data-race': id });
      }))));
    list.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'center' });
  }

  return async function open(state) {
    draw(state, h('p', null, '開催を調べています…'));
    if (!dialog.open) dialog.showModal();
    try {
      await actions.loadCards();
      draw(state, Object.keys(state.cards).length ? null : h('p', null, 'きょうとあすの開催はありません。'));
    } catch (error) {
      draw(state, h('p', { className: 'message bad' }, `出馬表を取得できません。${error.message}`));
    }
  };
}
