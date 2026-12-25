// 画面の描画。計算や通信はせず、state を受け取って表示し、操作は actions に渡す。

import { SORTS, betId, dateLabel, direction, newlyMatched, oddsClock, oddsState, pickBets, startTime } from './lib/board.js';
import { TYPES, TYPE_KEYS } from './lib/engine.js';
import { comma, formatDuration, formatEv, formatOdds, formatOnce, formatProb, formatRange } from './lib/format.js';
import { TRACKS, raceId, raceLabel } from './lib/jra.js';
import { FIELDS } from './lib/prediction.js';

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

const framesOf = (state) => new Map((state.snapshot?.horses ?? []).map((x) => [x.num, x.frame]));
const namesOf = (state) => new Map((state.matched?.horses ?? state.snapshot?.horses ?? []).map((x) => [x.num, x.name]));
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
      const { race, snapshot, loading, error } = state;
      byId('race').textContent = race ? raceLabel(race) : 'レースを選ぶ';
      byId('race-name').textContent = race ? [snapshot?.info?.name, snapshot?.info?.grade, snapshot?.info ? null : dateLabel(race.date)].filter(Boolean).join(' ') : '';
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
      const { race, snapshot, loading, nextAt } = state;
      const start = startTime(race, snapshot?.info?.start);
      const left = start - now;
      byId('start').textContent = !start ? '' : `${snapshot.info.start}発走${left <= 0 ? '済み' : left < 3600_000 ? ` あと${formatDuration(left)}` : ''}`;
      byId('next').textContent = !race ? '' : loading ? '更新中' : nextAt ? `次の更新 ${Math.max(0, Math.ceil((nextAt - now) / 1000))}秒` : snapshot ? '自動更新は終了' : '';
    },
  };
}

export function alertsView(state) {
  byId('alerts').replaceChildren(...state.notices.map(({ bad, text }) => h('p', { className: bad ? 'note bad' : 'note' }, text)));
}

/* ---------- 買い目 ---------- */

const PAGE = 100;
const EV_STEPS = [0.8, 1, 1.1, 1.2, 1.5, 2, 3];
const PROB_STEPS = [0, 0.001, 0.005, 0.01, 0.03, 0.05, 0.1, 0.2];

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

export function betsView(root, actions, state) {
  const chips = h('div', { className: 'chips', role: 'group', 'aria-label': '券種' });
  const counts = new Map();
  for (const type of ['all', ...TYPE_KEYS]) {
    const count = h('b');
    const chip = button([type === 'all' ? 'すべて' : TYPES[type].label, count], () => { shown = PAGE; actions.setType(type); }, 'chip');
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
  root.append(chips, filters, summary, table, more, empty);

  let shown = PAGE;
  let current = state;
  const open = new Set();

  function detail(bet, names) {
    const { minEv } = current.settings;
    const range = TYPES[bet.type].range;
    const line = (term, value) => [h('dt', null, term), h('dd', null, value)];
    return h('tr', { className: 'detail' }, h('td', { colSpan: 4 }, h('dl', null,
      line(bet.type === 'bracket' ? '枠' : '馬', bet.type === 'bracket'
        ? bet.nums.map((f) => `${f}枠(${current.snapshot.horses.filter((x) => x.frame === f).map((x) => `${x.num} ${x.name ?? ''}`).join('、')})`).join(' - ')
        : bet.nums.map((n) => `${n} ${names.get(n) ?? ''}`).join(TYPES[bet.type].ordered ? ' → ' : ' - ')),
      line('見送りの目安', `${range ? '平均' : ''}${formatOdds(Math.ceil((minEv / bet.prob) * 10 - 1e-9) / 10)}倍を下回ったとき`),
      line('当たる頻度', formatOnce(bet.prob)),
      line('100円あたり', `平均 ${comma(bet.ev * 100)}円戻る計算`),
      range
        ? line('倍率の幅', `${formatRange(bet.low, bet.high)}倍(計算には${bet.odds === bet.low ? '下限' : `当たったときの平均見込み ${formatOdds(bet.odds)}倍`}を使用)`)
        : line('予想とオッズの差', `的中率は予想 ${formatProb(bet.prob)}、オッズからは ${formatProb(TYPES[bet.type].rate / bet.odds)}`))));
  }

  function draw() {
    const { result, settings: s } = current;
    const message = emptyMessage(current, actions);
    for (const el of [chips, filters, summary, table, more]) el.hidden = !result;
    empty.hidden = true;
    if (!result) {
      empty.hidden = false;
      empty.replaceChildren(...message);
      return;
    }
    const picked = pickBets(result.bets, { type: current.type, ...s });
    for (const [type, { chip, count }] of counts) {
      const n = type === 'all' ? picked.total : picked.counts[type];
      count.textContent = comma(n);
      count.className = n ? '' : 'zero';
      press(chip, type === current.type);
    }
    const matches = (r) => r && new Set(r.bets.filter((b) => b.ev >= s.minEv && b.prob >= s.minProb).map(betId));
    const fresh = newlyMatched(matches(current.before), matches(result));
    const frames = framesOf(current);
    const names = namesOf(current);
    const off = current.snapshot.offSale;
    summary.replaceChildren(`全${comma(result.total)}点を計算し、条件に合うのは `, h('b', null, `${comma(picked.total)}点`),
      off.length ? `(発売なし: ${typeNames(off)})` : '');
    const focused = document.activeElement?.dataset?.bet;
    body.replaceChildren(...picked.rows.slice(0, shown).flatMap((bet) => {
      const id = betId(bet);
      const isNew = fresh.has(id);
      const toggle = () => { if (!open.delete(id)) open.add(id); draw(); };
      const row = h('tr', { className: isNew ? 'bet fresh' : 'bet', onclick: toggle },
        h('td', { className: 'pick' }, isNew && h('span', { className: 'new', title: '直前の更新で条件に合うようになった' }, '新'),
          h('button', { type: 'button', 'aria-expanded': String(open.has(id)), 'data-bet': id },
            h('span', { className: 'type' }, TYPES[bet.type].label), combo(bet, frames),
            bet.type !== 'bracket' && h('span', { className: 'names' }, bet.nums.map((n) => names.get(n) ?? n).join(TYPES[bet.type].ordered ? '→' : ' - ')))),
        h('td', null, move(current, bet.type, bet.key), formatOdds(bet.odds)),
        h('td', null, formatProb(bet.prob)),
        h('td', { className: bet.ev >= 1 ? 'ev' : 'ev under' }, formatEv(bet.ev)));
      return open.has(id) ? [row, detail(bet, names)] : [row];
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

function emptyMessage(state, actions) {
  const say = (title, text, ...buttons) => [h('h2', null, title), text && h('p', null, text), ...buttons].filter(Boolean);
  const read = button('予想を読み込む', () => actions.show('prediction'), 'button main');
  if (!state.prediction) {
    return state.race
      ? say(`${raceLabel(state.race)}の予想がまだありません`, '予想を読み込むと、全券種・全組み合わせの期待値を計算します。', read)
      : say('はじめに予想を読み込みます', '予想ページの URL を入れると、レースとオッズは自動で選びます。', read);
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
  root.append(
    h('div', { className: 'block' }, h('h2', null, '予想ページを読み込む'), h('p', null, 'ページにある勝率・連対率・複勝率の表を読み取り、レースも自動で選びます。'), form, urlMessage),
    h('div', { className: 'block' }, h('h2', null, '表を貼り付ける'), h('p', null, 'URL から読めないときは、ページの表をコピーしてここに貼り付けます。'), text, read, textMessage),
    summary, box, clear);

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

  return (next) => {
    const { prediction, race, snapshot } = next;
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
  const key = h('input', { type: 'password', autocomplete: 'off', id: 'access-key', value: settings.key, onchange: () => actions.setSetting({ key: key.value.trim() }) });
  const keyBox = h('div', { className: 'setting' }, h('label', { htmlFor: 'access-key' }, '合言葉'), key, h('p', null, 'このサーバーに設定した合言葉です。'));
  const discountNow = h('p');
  root.append(
    keyBox,
    pick('interval', 'オッズの更新間隔', [[30, '30秒'], [60, '1分'], [120, '2分'], [300, '5分']], h('p', null, '発走10分前からは30秒ごとに更新します。'), Number),
    pick('rangeOdds', '複勝・ワイドの倍率', [['expected', '当たったときの平均見込み'], ['low', '表示の下限(控えめ)']],
      h('p', null, '複勝とワイドは、一緒に来た馬の人気で倍率が変わります。')),
    pick('discount', '2着・3着の計算', [['auto', '3連単オッズから推定'], ['stern', '一般的な補正(0.88・0.82)'], ['none', '補正なし']], discountNow),
    h('div', { className: 'setting' }, h('label', { htmlFor: 'market-weight' }, 'オッズの見立てを混ぜる ', weight), slider,
      h('p', null, '0%は予想どおり。予想が強気すぎると感じるときに上げると、期待値が控えめになります。')),
    h('div', { className: 'setting' }, h('label', { className: 'check' }, awake, '表示中は画面を消灯しない'),
      'wakeLock' in navigator ? null : h('p', null, 'この開き方では使えません(https か、サーバーを動かしているパソコン自身で開いたときだけ使えます)。')),
    h('div', { className: 'guide' }, h('h2', null, '数字の見かた'), h('ul', null, [
      '期待値は「予想の的中率 × いまのオッズ」。100%なら賭けた額と同じだけ戻る計算です。',
      '期待値が正しいかどうかは予想の正確さしだいです。予想が実際より強気なら、期待値も実際より高く出ます。',
      'オッズは締切まで動きます。買う直前に、その馬券の「見送りの目安」を下回っていないか確かめてください。',
      'おすすめ順は、期待値の高さと当たりやすさの両方で並べます(ケリー基準の資金成長率)。期待値だけで並べると、めったに当たらない大穴が上に来ます。',
    ].map((t) => h('li', null, t)))));
  return (next) => {
    keyBox.hidden = !next.needKey && !next.settings.key;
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
  return async function open(current, loadMeetings) {
    list.replaceChildren(h('p', null, '開催を調べています…'));
    if (!dialog.open) dialog.showModal();
    let meetings;
    try {
      meetings = await loadMeetings();
    } catch (error) {
      list.replaceChildren(h('p', { className: 'message bad' }, `開催の一覧を取得できません。${error.message}`), button('もう一度', () => open(current, loadMeetings), 'button more'));
      return;
    }
    if (!meetings.length) {
      list.replaceChildren(h('p', null, 'いま JRA のページに載っている開催はありません。'));
      return;
    }
    list.replaceChildren(...meetings.map((m) => h('div', { className: 'meeting' },
      h('h3', null, `${dateLabel(m.date)} ${m.meeting}回${TRACKS[m.track - 1]}${m.day}日`),
      h('div', { className: 'races' }, Array.from({ length: 12 }, (_, i) => {
        const race = { date: m.date, track: m.track, meeting: m.meeting, day: m.day, number: i + 1 };
        return button(`${i + 1}R`, () => { dialog.close(); actions.chooseRace(race); }, '', { 'aria-pressed': String(Boolean(current) && raceId(current) === raceId(race)) });
      })))));
  };
}
