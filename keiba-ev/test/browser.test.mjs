// 実際のブラウザで、パソコン側プログラムと予想サイトの代役を相手に通しで確かめる。
// Playwright が入っていない環境では飛ばす(アプリ自体は何も入れずに動く)。
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, before, beforeEach, test } from 'node:test';
import { TYPES, evaluate } from '../public/lib/engine.js';
import { parseOdds } from '../public/lib/jv.js';
import { planRace } from '../public/lib/plan.js';
import { parseRaceId, raceId } from '../public/lib/race.js';
import { SITE, blogPage, topPage } from './blog.mjs';
import { dayRecords, oddsRecords } from './jvdata.mjs';
import { makeMarket, videoField } from './market.mjs';
import { NOT_YET, problem, startMockPc } from './mock-pc.mjs';

let engine; // BROWSER=webkit で、iPhone の Safari と同じ種類のブラウザになる
try {
  engine = createRequire(import.meta.url)('playwright')[process.env.BROWSER ?? 'chromium'];
} catch { /* 下で skip する */ }
const options = { skip: engine ? false : 'Playwright がありません', timeout: 40_000 };

const TODAY = '20261226';
const NOW = Date.UTC(2026, 11, 26, 6, 0); // 日本時間 12/26 15:00
const STARTS = { 9: '14:20', 10: '14:55', 11: '15:30', 12: '16:10' };
const race = (track, number) => ({ date: TODAY, track, number });
const ID = raceId(race(6, 11)); // 主に見るレース: 中山11R(15:45 発走)
const clockOf = ({ track, number }) => (track === 6 && number === 11 ? '15:45' : STARTS[number]);

// レースごとに違う馬・違うオッズにして、取り違えたら必ず食い違うようにする
const field = videoField();
const mix = (values, by) => {
  const x = values.map((p, i) => p * (1 + by(i)));
  const total = x.reduce((a, b) => a + b, 0);
  return x.map((p) => p / total);
};
const LETTERS = 'アイウエオカキクケコサシスセソタチ';
const nameOf = ({ track, number }, i) => `${LETTERS[i]}${LETTERS[number]}${track === 6 ? 'ナカヤマ' : 'ハンシン'}`;
const own = ({ track, number }) => mix(field, (i) => 0.3 * Math.sin(i * number + track));
const marketOf = (r, shift = 0) => makeMarket(mix(own(r), (i) => shift * Math.sin(i * 1.7 + 1)));
const LIKED = [10, 13]; // 中山11R だけ、予想がオッズよりずっと高く買っている馬(11番と14番)。作戦の買い目が出るレースになる
const predicted = (r) => {
  const win = mix(own(r), (i) => (raceId(r) === ID && LIKED.includes(i) ? 2 : 0.4 * Math.sin(i * 2.3 + r.number)));
  const top3 = makeMarket(win).prob.top3;
  return win.map((p, i) => ({ num: i + 1, name: nameOf(r, i), win: +p.toFixed(6), top3: +top3[i].toFixed(6) }));
};
const inputs = (r, shift = 0) => [
  predicted(r).map(({ num, win, top3 }) => ({ num, frame: null, win, top2: null, top3 })), parseOdds(oddsRecords(r, marketOf(r, shift).odds), r).odds,
];
const expected = (r, shift) => evaluate(...inputs(r, shift)).bets.filter((b) => b.ev >= 1);
/** 作戦の買い目。画面と同じ順に「券種:組み合わせ 金額」。 */
const planned = (r, shift, payout = 3000) => {
  const [horses, odds] = inputs(r, shift);
  return planRace(horses, odds, { discount: evaluate(horses, odds).discount, payout });
};
const points = (bets) => bets.length.toLocaleString('ja-JP');

const posts = [[9, '阪神', '202609050712'], [6, '中山', '202606050712']].map(([track, name, id]) => ({
  track, name, url: `${SITE}${id}-2/`, title: `【2026 AI予想】12月26日 ${name} 全レース 競馬予想`,
}));
const pages = new Map([[SITE, topPage(posts)], ...posts.map(({ track, name, url }) => [url, blogPage({
  day: '12月26日', track: name, races: Object.keys(STARTS).map((n) => ({ number: +n, horses: predicted(race(track, +n)) })),
})])]);

const site = {
  status: { local: true, lan: ['http://192.168.1.23:8787'] },
  day: (date) => {
    if (site.fail) return site.fail;
    if (date !== TODAY) return NOT_YET;
    return Buffer.concat([6, 9].flatMap((track) => Object.keys(STARTS).map((n) => {
      const r = race(track, +n);
      return dayRecords(r, { name: `テスト${n}Ｒ`, start: clockOf(r).replace(':', ''), names: LETTERS.split('').map((_, i) => nameOf(r, i)), scratched: raceId(r) === ID ? site.scratched : [] });
    })));
  },
  odds: (id) => {
    if (site.fail) return site.fail;
    if (site.broken?.includes(id)) return problem(502, '-411', 'JRA-VAN のサーバーが混み合っています。');
    if (site.closed?.includes(id)) return NOT_YET;
    const mine = id === ID;
    return oddsRecords(parseRaceId(id), marketOf(parseRaceId(id), mine ? site.shift : 0).odds, { time: `1226${site.time}`, ...(mine && { kind: site.kind, scratched: site.scratched, only: site.only }) });
  },
  page: (url) => site.down ?? pages.get(url) ?? problem(502, 'http', 'ページを読めません(HTTP 404)。'),
};

let browser;
let pc;
let page;
let errors;
let waiting; // 返事を待っている通信
const text = (selector) => page.locator(selector).first().innerText();
const until = (selector, pattern) => page.waitForFunction(([s, p]) => new RegExp(p).test(document.querySelector(s)?.textContent ?? ''), [selector, pattern]);
const show = (view) => page.click(`#tabs [data-view=${view}]`);
const asked = (id = ID) => site.requests.filter((x) => x.includes(`/api/odds?race=${id}`)).length;
/** 時計を進める。通信の返事は実時間で届くので、そのつど待つ。 */
async function pass(seconds) {
  for (let i = 0; i < seconds; i++) {
    await page.clock.runFor(1000);
    for (let n = 0; waiting.size && n < 500; n++) await new Promise((resolve) => { setTimeout(resolve, 3); });
  }
}
async function open({ viewport = { width: 390, height: 700 }, at = NOW } = {}) {
  await page?.context().close(); // 前のテストの画面が裏で動き続けないように
  errors = [];
  const context = await browser.newContext({ viewport, locale: 'ja-JP', timezoneId: 'America/New_York' }); // 端末の時差に影響されないこと
  page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror', (e) => errors.push(String(e)));
  const mine = new Set();
  waiting = mine;
  page.on('request', (r) => mine.add(r));
  for (const end of ['requestfinished', 'requestfailed']) page.on(end, (r) => mine.delete(r));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of (404|502)/.test(m.text())) errors.push(m.text()); });
  await page.clock.install({ time: at });
  await page.goto(pc.url);
}
/** 開いて、中山11R を選ぶところまで。 */
async function openRace() {
  await open();
  await until('#race', '\\d+R');
  await page.click('#race');
  await page.click(`#picker [data-race="${ID}"]`);
  await until('#race', '中山11R');
  await until('#next', '次の更新|自動更新は終了'); // 選んだ直後の取り直しが終わるまで
}

before(async () => {
  if (!engine) return;
  [browser, pc] = await Promise.all([engine.launch(), startMockPc(site)]);
});
beforeEach(() => {
  Object.assign(site, { shift: 0, time: '1459', kind: '1', scratched: [], only: null, fail: null, closed: null, broken: null, down: null, requests: [] });
  errors = [];
});
after(async () => {
  await browser?.close();
  pc?.close();
});

test('開くだけで、きょうの全予想を読み、次のレースの買い目を全点から出す', options, async () => {
  await open();
  await until('#bets .summary', '条件に合うのは');
  assert.equal(await text('#race'), '阪神11R', '15:00 に開いたら、次に発走する 15:30 のレース');
  assert.match(await text('#start'), /^15:30発走 あと(30|29)分$/);
  assert.match(await text('#odds-time'), /オッズ\s*14:59\s*時点/);
  const want = expected(race(9, 11));
  assert.equal(await text('#bets .summary'), `全5,374点を計算し、条件に合うのは ${points(want)}点`);
  await page.selectOption('.filters select >> nth=2', 'ev');
  const best = want.sort((a, b) => b.ev - a.ev)[0];
  const row = page.locator('.bet').first();
  assert.equal(await row.locator('button').getAttribute('data-bet'), `${raceId(race(9, 11))}:${best.type}:${best.key}`);
  assert.equal(await row.locator('.ev').innerText(), `${Math.floor(best.ev * 100 + 1e-9).toLocaleString('ja-JP')}%`);
  await row.click();
  assert.match(await text('.detail'), /見送りの目安/);
  assert.equal(await page.locator('.new').count(), 0);
  assert.match(await text('.plan h2'), /^作戦の買い目\s*見送り$/, '条件に合う馬券が無ければ、見送りと理由を出す');
  assert.match(await text('.plan p'), /^条件に合う馬券がありません。いちばん近い馬連 2-11で期待値 103%\(110%から買い\)。$/);
  await page.click('#bets .chips >> text="3連単"');
  assert.equal(await page.locator('.bet').count(), Math.min(100, want.filter((b) => b.type === 'trifecta').length));
  const reads = site.requests.filter((x) => x.includes('/api/page')).length;
  await page.reload();
  await until('#bets .summary', '全5,374点');
  assert.equal(site.requests.filter((x) => x.includes('/api/page')).length, reads, '予想は覚えているので読み直さない');
  assert.deepEqual(errors, []);
});

test('ほかのレースも裏で調べ、全レースの買い目を 1 つの一覧で見せる', options, async () => {
  await open();
  await until('#bets .summary', '条件に合うのは');
  await pass(10);
  const left = [race(9, 11), race(6, 11), race(6, 12), race(9, 12)];
  const wants = left.map((r) => expected(r));
  const total = points(wants.flat());
  const picks = left.map((r) => planned(r).picks.length);
  assert.deepEqual(await page.locator('[aria-label=レース] .chip').allTextContents(),
    [`全レース${picks.reduce((a, b) => a + b)}点`, ...['阪神11R15:30', '中山11R15:45', '中山12R16:10', '阪神12R16:10'].map((label, i) => label + (picks[i] ? `${picks[i]}点` : '見送り'))]);
  await page.click('text=全レース');
  assert.equal(await text('#bets .summary'), `これから発走する4レースの全21,496点を計算し、条件に合うのは ${total}点(オッズは 14:59 時点)`);
  await page.selectOption('.filters select >> nth=2', 'ev');
  const best = left.flatMap((r, i) => wants[i].map((b) => [r, b])).sort((a, b) => b[1].ev - a[1].ev)[0];
  const row = page.locator('.bet').first();
  assert.equal(await row.locator('button').getAttribute('data-bet'), `${raceId(best[0])}:${best[1].type}:${best[1].key}`);
  await row.click();
  await page.click('.detail button');
  await until('#race', `${best[0].track === 6 ? '中山' : '阪神'}${best[0].number}R`);
  assert.match(await text('#bets .summary'), /^全5,374点/);
  assert.ok(site.requests.every((x) => !x.includes(raceId(race(6, 9)))), '発走済みのレースは調べない');
  assert.deepEqual(errors, []);
});

test('作戦の買い目: 金額と見送りの線を出す。発走 6 分前に「買いどき」となり、発走後は最後の買い目を残す', options, async () => {
  const r = race(6, 11);
  const minute = 60_000;
  const wanted = (payout) => planned(r, 0, payout).picks.map((b) => [TYPES[b.type].label, b.key, `${b.stake.toLocaleString('ja-JP')}円`]);
  const shown = () => page.locator('.picks li').evaluateAll((rows) => rows.map((row) => [
    row.querySelector('.type').textContent, [...row.querySelectorAll('.combo .n')].map((n) => n.textContent).join('-'), row.querySelector('.stake').textContent]));
  assert.ok(wanted().length >= 2);
  await open({ at: NOW + 38 * minute });
  await until('.plan h2', '作戦の買い目仮');
  assert.equal(await text('#race'), '中山11R');
  assert.match(await text('.plan p'), /買うのは15:39を過ぎてから/);
  assert.deepEqual(await shown(), wanted());
  const [first] = planned(r).picks;
  assert.match(await page.locator('.picks li').first().innerText(), new RegExp(`${first.odds.toFixed(1)}倍。${first.limit.toFixed(1)}倍を切ったら見送り`));
  await page.selectOption('.plan select', '10000');
  assert.deepEqual(await shown(), wanted(10000), '払戻の目安を変えると、金額も変わる');
  await pass(80);
  await until('.plan h2', '買いどき');
  assert.match(await text('.plan p'), /15:43まで/);
  await page.click('text=全レース');
  assert.deepEqual(await page.locator('.plan h3').allInnerTexts().then((x) => x.map((t) => t.replace(/\s+/g, ' '))), ['中山11R(15:45発走) 買いどき']);
  assert.equal(await text('.plan .skip'), '見送り: 中山12R、阪神12R');
  assert.deepEqual(await shown(), wanted(10000));

  await open({ at: NOW + 43.5 * minute });
  await until('.plan h2', '締切まぎわ');
  const last = await shown();
  site.shift = 0.4;
  site.kind = '4'; // 確定オッズ
  await pass(110);
  await until('.plan h2', '発走済み');
  assert.deepEqual(await shown(), last, '確定したオッズで選び直さない');
  assert.deepEqual(errors, []);
});

test('裏で調べているレースの更新が失敗し続けたら、古いオッズの買い目は一覧から外す', options, async () => {
  await openRace();
  await until('#bets .summary', '条件に合うのは');
  await pass(10);
  await page.click('text=全レース');
  assert.match(await text('#bets .summary'), /これから発走する4レース/);
  site.broken = [raceId(race(6, 12))];
  await pass(300);
  assert.match(await text('#bets .summary'), /これから発走する4レース/, '少しの間は、時刻を添えて残す');
  await pass(350);
  assert.match(await text('#bets .summary'), /これから発走する3レース/);
  assert.match(await page.locator('[aria-label=レース] .chip', { hasText: '中山12R' }).innerText(), /…/);
  site.broken = null;
  await pass(90);
  assert.match(await text('#bets .summary'), /これから発走する4レース/);
  assert.deepEqual(errors, []);
});

test('予想サイトを読めないときは、理由を出す', options, async () => {
  site.down = problem(502, 'http', '予想サイトを読めません(HTTP 503)。');
  await open();
  await until('#bets .empty', '予想が見つかりませんでした予想サイトを読めません\\(HTTP 503\\)。予想ページの URL を入れるか');
  site.down = null;
  await page.click('text=予想を読み込む');
  await page.click('text=新着を調べ直す');
  await until('#prediction', '新着の予想を8レース分、読み直しました');
  await until('#odds-time', '時点');
  assert.equal(await text('#race'), '阪神11R');
  assert.deepEqual(errors, []);
});

test('オッズが動くと自動で計算し直し、上がり下がりと新しい買い目を示す', options, async () => {
  await openRace();
  await until('#bets .summary', '条件に合うのは');
  Object.assign(site, { shift: 0.08, time: '1500' });
  const before = asked();
  await pass(25);
  assert.equal(asked(), before, '30 秒たつまでは取りに行かない');
  await pass(6);
  await until('#odds-time', '15:00');
  const ids = (bets) => new Set(bets.map((b) => `${b.type}:${b.key}`));
  const [old, now] = [ids(expected(race(6, 11))), ids(expected(race(6, 11), 0.08))];
  assert.equal(await text('#bets .summary b'), `${points([...now])}点`);
  while (await page.locator('#bets .more').isVisible()) await page.click('#bets .more');
  assert.equal(await page.locator('.new').count(), [...now].filter((id) => !old.has(id)).length);
  assert.match(await page.locator('#strip').innerText(), /[▲▼]/);
  assert.deepEqual(errors, []);
});

test('更新に失敗したら、古い数字であることを時刻付きで示し、直れば元に戻る', options, async () => {
  await openRace();
  await until('#bets .summary', '全5,374点');
  Object.assign(site, { time: '1500', only: ['O1', 'O2', 'O3', 'O4', 'O5'] });
  await pass(31);
  await until('#alerts', '3連単は更新できず、14:59 時点の数字のまま');
  assert.match(await text('#odds-time'), /15:00/, 'ほかの券種は新しくなる');
  Object.assign(site, { time: '1501', only: null, fail: problem(502, '-411', 'JRA-VAN のサーバーが混み合っています。') });
  await pass(31);
  await until('#alerts', 'オッズを更新できていません。いま出ているのは 15:00 時点の数字です。JRA-VAN のサーバーが混み合っています');
  assert.equal(await page.locator('#lamp').getAttribute('data-state'), 'error');
  assert.match(await text('#bets .summary'), /全5,374点/, '直前の数字は残す');
  site.fail = null;
  await pass(21);
  await until('#odds-time', '15:01');
  assert.equal(await page.locator('#alerts').innerText(), '');
  assert.deepEqual(errors, []);
});

test('利用キーが無いときは、理由と、設定を開くボタンを出す', options, async () => {
  site.fail = problem(502, '-303', '利用キーが設定されていません。', true);
  await open();
  await until('#alerts', '利用キーが設定されていません');
  await page.click('#alerts >> text=JV-Link の設定を開く');
  await until('#alerts button', '設定画面を開きました');
  assert.ok(site.requests.includes('POST /api/setup?'));
  site.fail = null;
  await pass(21);
  await until('#bets .summary', '全5,374点');
  assert.equal(await page.locator('#alerts').innerText(), '');
  assert.deepEqual(errors, []);
});

test('最終オッズになったら自動更新を止め、次のレースへ進める。取消馬がいれば知らせる', options, async () => {
  await openRace();
  await until('#bets .summary', '全5,374点');
  Object.assign(site, { kind: '4', time: '1546', scratched: [4] });
  await page.clock.fastForward(47 * 60_000); // 画面を消していて、15:47 に戻ってきた
  await pass(5);
  assert.match(await text('#odds-time'), /最終オッズ/);
  assert.equal(await text('#next'), '自動更新は終了');
  assert.match(await text('#start'), /発走済み/);
  assert.match(await page.locator('#strip li').nth(3).innerText(), /取消/);
  assert.match(await page.locator('#alerts').innerText(), /取消・除外: 4番/);
  const before = asked();
  await pass(120);
  assert.equal(asked(), before);
  await page.click('#alerts >> text=次の中山12R(16:10発走)を見る');
  await until('#bets .summary', '全5,374点');
  assert.equal(await text('#race'), '中山12R');
  assert.deepEqual(errors, []);
});

test('発売前のレースと、予想の無いレース', options, async () => {
  site.closed = [raceId(race(6, 12))];
  await open();
  await until('#bets .summary', '全5,374点');
  await page.click('#race');
  await page.click(`#picker [data-race="${site.closed[0]}"]`);
  await until('#odds-time', '発売前');
  assert.match(await text('#bets .empty'), /まだオッズが出ていません/);
  await show('prediction');
  await page.click('text=この予想を消す');
  site.closed = null;
  await show('bets');
  await pass(31);
  await until('#odds-time', '時点');
  assert.match(await text('#bets .empty'), /中山12Rの予想がまだありません/);
  assert.deepEqual(errors, []);
});

test('別のレースの予想を貼り付けても、馬名が違えば計算しない', options, async () => {
  await openRace();
  await show('prediction');
  await page.fill('textarea', predicted(race(9, 9)).map((x) => `${x.num}\t${x.name}\t${(x.win * 100).toFixed(1)}%`).join('\n'));
  await page.click('text="読み取る"');
  await until('#alerts', '別のレースの予想と判断し、計算を止めました');
  await show('bets');
  assert.match(await text('#bets .empty'), /予想とレースが合っていません/);
  assert.equal(await page.locator('.bet').count(), 0);
  assert.deepEqual(errors, []);
});

test('表の貼り付けと、数字の手直しで計算できる。直した予想は自動で上書きしない', options, async () => {
  await openRace();
  await show('prediction');
  await page.click('text=この予想を消す');
  assert.equal(await page.locator('.input-table input').count(), 17 * 3, '予想が無くても手で入れられる');
  const rows = predicted(race(6, 11));
  await page.evaluate((html) => {
    const data = new DataTransfer();
    data.setData('text/html', html);
    data.setData('text/plain', 'くずれた文字');
    document.querySelector('textarea').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, `<table><tr><th>馬番</th><th>馬名</th><th>勝馬率</th><th>三着内率</th></tr>${rows.map((x) => `<tr><td>${x.num}</td><td>${x.name}</td><td>${x.win}</td><td>${x.top3}</td></tr>`).join('')}</table>`);
  await until('#prediction', '中山11Rの17頭分の予想\\(勝率・複勝率\\)を読み取りました');
  await show('bets');
  assert.equal(await text('#bets .summary b'), `${points(expected(race(6, 11)))}点`);
  await show('prediction');
  const box = page.locator('.input-table input').first();
  await box.fill('60');
  await page.keyboard.press('Tab');
  assert.match(await text('#alerts'), /勝率の合計が \d+% です/);
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), '1番の連対率(%)', '入力欄が作り直されない');
  await box.fill('abc');
  await page.keyboard.press('Tab');
  assert.equal(await box.getAttribute('aria-invalid'), 'true');
  await page.evaluate(() => { const s = JSON.parse(localStorage['keiba-ev']); delete s.predictions['202612260612']; localStorage['keiba-ev'] = JSON.stringify(s); });
  await page.reload();
  await until('#race', '中山11R');
  await page.waitForFunction(() => '202612260612' in JSON.parse(localStorage['keiba-ev']).predictions); // 足りないレースの予想だけ読み足す
  await show('prediction');
  assert.equal(await box.inputValue(), '60');
  assert.deepEqual(errors, []);
});

test('スマホ・小さいスマホ・パソコンの幅で横にはみ出さない', options, async () => {
  await openRace();
  await until('#bets .summary', '全5,374点');
  await pass(10);
  await page.click('text=全レース');
  for (const width of [320, 375, 430, 1000, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    for (const view of ['bets', 'odds', 'prediction', 'settings']) {
      const tab = page.locator(`#tabs [data-view=${view}]`);
      if (!await tab.isVisible()) continue;
      await tab.click();
      const [content, screen] = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
      assert.ok(content <= screen, `${width}px の ${view}: ${content}px`);
    }
  }
  await show('settings');
  assert.match(await text('#settings'), /http:\/\/192\.168\.1\.23:8787/);
  assert.deepEqual(errors, []);
});
