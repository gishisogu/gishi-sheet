// 実際のブラウザで、模擬 JRA と模擬の予想ページを相手に通しで確かめる。
// Playwright が入っていない環境では飛ばす(アプリ自体は何も入れずに動く)。
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, before, beforeEach, test } from 'node:test';
import { evaluate } from '../public/lib/engine.js';
import { createRelay } from '../relay.mjs';
import { start } from '../server.mjs';
import { makeMarket, videoField } from './market.mjs';
import { oddsPage, startMockJra } from './mock-jra.mjs';

let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)('playwright'));
} catch { /* 下で skip する */ }
const options = { skip: chromium ? false : 'Playwright がありません', timeout: 40_000 };

const TODAY = '20261226';
const NOW = Date.UTC(2026, 11, 25, 18, 20); // 日本時間 12/26 03:20
const BLOG = 'https://aikeiba-blog.com/202606050712-2/'; // URL は 12R、本文は 11R
const NAMES = 'アイウエオカキクケコサシスセソタチ'.split('').map((c) => `${c}テストホース`);
const market = videoField();
const drift = (shift) => {
  const x = market.map((p, i) => p * (1 + shift * Math.sin(i * 1.7 + 1)));
  const total = x.reduce((a, b) => a + b, 0);
  return x.map((p) => p / total);
};
const tilt = market.map((p, i) => p * (1 + 0.4 * Math.sin(i * 2.3)));
const model = tilt.map((p) => +(p / tilt.reduce((a, b) => a + b, 0)).toFixed(4));
const table = (names = NAMES) => `<table><tr><th>印</th><th>馬番</th><th>馬名</th><th>AI勝率</th></tr>${
  model.map((p, i) => `<tr><td>${i ? '' : '◎'}</td><td>${i + 1}</td><td>${names[i]}</td><td>${(p * 100).toFixed(2)}%</td></tr>`).join('')}</table>`;
const blog = `<!DOCTYPE html><title>AI予想</title><h1>【AI予想】中山11R テスト記念</h1><time>2026年12月26日</time>${table()}`;

let browser;
let jra;
let server;
let page;
let errors;
const site = { requests: [], meetings: [{ date: TODAY, track: 6, meeting: 5, day: 7 }, { date: TODAY, track: 9, meeting: 5, day: 7 }] };
let elapsed = 0;

site.pages = (screen, race) => oddsPage(screen, race, makeMarket(drift(site.shift)), {
  names: race.number === 11 && race.track === 6 ? NAMES : NAMES.map((n) => `ベツ${n}`), time: site.time, scratched: site.scratched,
});

const expected = (shift, minEv = 1) => {
  const horses = model.map((win, i) => ({ num: i + 1, frame: null, win, top2: null, top3: null }));
  return evaluate(horses, makeMarket(drift(shift)).odds).bets.filter((b) => b.ev >= minEv);
};
const text = (selector) => page.locator(selector).first().innerText();
const until = (selector, pattern) => page.waitForFunction(([s, p]) => new RegExp(p).test(document.querySelector(s)?.textContent ?? ''), [selector, pattern]);
/** ブラウザと中継の時計をそろえて進める。 */
async function pass(seconds) {
  elapsed += seconds * 1000;
  await page.clock.fastForward(seconds * 1000);
}
async function open({ relayEnv = {}, viewport = { width: 390, height: 700 } } = {}) {
  server?.close();
  server?.closeAllConnections();
  const fetchImpl = async (url, init) => (url.startsWith('https://aikeiba-blog.com/')
    ? new Response(site.blog, { headers: { 'content-type': 'text/html; charset=UTF-8' } }) : fetch(url, init));
  const relay = createRelay({ JRA_BASE: jra.base, ...relayEnv }, { fetchImpl, now: () => NOW + elapsed });
  server = await start({ port: 0, host: '127.0.0.1', relay });
  const context = await browser.newContext({ viewport, locale: 'ja-JP', timezoneId: 'America/New_York' }); // 端末の時差に影響されないこと
  page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of (401|502)/.test(m.text())) errors.push(m.text()); });
  await page.clock.install({ time: NOW });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
}
async function readBlog() {
  await page.click('#tabs [data-view=prediction]');
  await page.fill('input[type=url]', BLOG);
  await page.click('#prediction form button');
  await until('#prediction .message', '読み取りました');
  await until('#odds-time', '時点');
  await page.click('#tabs [data-view=bets]');
}

before(async () => {
  if (!chromium) return;
  [browser, jra] = await Promise.all([chromium.launch(), startMockJra(site)]);
});
beforeEach(() => {
  Object.assign(site, { shift: 0, time: '3時18分現在オッズ', fail: null, scratched: [], blog });
  elapsed = 0;
  errors = [];
});
after(async () => {
  await browser?.close();
  server?.close();
  server?.closeAllConnections();
  await jra?.close();
});

test('予想の URL を入れると、馬名の合うレースを選び、全点の期待値を出す', options, async () => {
  await open();
  assert.match(await text('#bets .empty'), /はじめに予想を読み込みます/);
  await readBlog();
  assert.equal(await text('#race'), '中山11R', 'URL の 12R ではなく、馬名の合う 11R');
  assert.match(await page.locator('#prediction .message').first().textContent(), /食い違っていた\(もう一方は中山12R\)/);
  assert.match(await text('#odds-time'), /オッズ\s*03:18\s*時点/);
  assert.equal(await text('#start'), '15:45発走');
  const want = expected(0);
  assert.equal(await text('#bets .summary'), `全5,374点を計算し、条件に合うのは ${want.length}点`);
  await page.selectOption('#bets select >> nth=2', 'ev');
  const best = want.sort((a, b) => b.ev - a.ev)[0];
  const row = page.locator('.bet').first();
  assert.equal(await row.locator('button').getAttribute('data-bet'), `${best.type}:${best.key}`);
  assert.equal(await row.locator('.ev').innerText(), `${Math.floor(best.ev * 100).toLocaleString('ja-JP')}%`);
  await row.click();
  assert.match(await text('.detail'), /見送りの目安/);
  assert.equal(await page.locator('.new').count(), 0);
  await page.click('#bets .chips >> text="3連単"');
  assert.equal(await page.locator('.bet').count(), Math.min(100, want.filter((b) => b.type === 'trifecta').length));
  await page.reload();
  await until('#bets .summary', '全5,374点');
  assert.equal(await text('#race'), '中山11R', '開き直しても覚えている');
  assert.deepEqual(errors, []);
});

test('オッズが動くと自動で計算し直し、上がり下がりと新しい買い目を示す', options, async () => {
  await open();
  await readBlog();
  Object.assign(site, { shift: 0.08, time: '3時19分現在オッズ' });
  const asked = site.requests.length;
  await pass(50);
  assert.equal(site.requests.length, asked, '1分たつまでは取りに行かない');
  await pass(11);
  await until('#odds-time', '03:19');
  const ids = (bets) => new Set(bets.map((b) => `${b.type}:${b.key}`));
  const [old, now] = [ids(expected(0)), ids(expected(0.08))];
  assert.equal(await text('#bets .summary b'), `${now.size}点`);
  while (await page.locator('#bets .more').isVisible()) await page.click('#bets .more');
  assert.equal(await page.locator('.new').count(), [...now].filter((id) => !old.has(id)).length);
  assert.match(await page.locator('#strip').innerText(), /[▲▼]/);
  assert.deepEqual(errors, []);
});

test('更新に失敗したら、古い数字であることを時刻付きで示し、直れば元に戻る', options, async () => {
  await open();
  await readBlog();
  Object.assign(site, { time: '3時19分現在オッズ', fail: new Set(['8']) });
  await pass(61);
  await until('#alerts', '3連単は更新できず、03:18 時点の数字のまま');
  assert.match(await text('#odds-time'), /03:19/, 'ほかの券種は新しくなる');
  site.fail = new Set(['1', '3', '4', '5', '6', '7', '8']);
  site.time = '3時20分現在オッズ';
  await pass(61);
  await until('#alerts', 'オッズを更新できていません。いま出ているのは 03:19 時点');
  assert.equal(await page.locator('#lamp').getAttribute('data-state'), 'error');
  assert.match(await text('#bets .summary'), /全5,374点/, '直前の数字は残す');
  site.fail = null;
  await pass(31);
  await until('#odds-time', '03:20');
  assert.equal(await page.locator('#alerts').innerText(), '');
  assert.deepEqual(errors, []);
});

test('最終オッズになったら自動更新を止める。取消馬がいれば知らせる', options, async () => {
  Object.assign(site, { time: '最終オッズ', scratched: [4] });
  await open();
  await readBlog();
  assert.match(await text('#odds-time'), /最終オッズ/);
  assert.equal(await text('#next'), '自動更新は終了');
  assert.match(await text('#alerts'), /取消・除外: 4番/);
  assert.match(await page.locator('#strip li').nth(3).innerText(), /取消/);
  const asked = site.requests.length;
  await pass(600);
  assert.equal(site.requests.length, asked);
  assert.deepEqual(errors, []);
});

test('別のレースの予想を当てはめようとしたら計算しない', options, async () => {
  await open();
  await page.click('#race');
  await page.click('#picker .meeting >> nth=1 >> text="9R"');
  await until('#odds-time', '時点');
  assert.match(await text('#bets .empty'), /阪神9Rの予想がまだありません/);
  await page.click('#tabs [data-view=prediction]');
  await page.fill('textarea', NAMES.map((n, i) => `${i + 1}\t${n}\t${(model[i] * 100).toFixed(1)}%`).join('\n'));
  await page.click('text="読み取る"');
  await until('#alerts', '別のレースの予想と判断し、計算を止めました');
  await page.click('#tabs [data-view=bets]');
  assert.match(await text('#bets .empty'), /予想とレースが合っていません/);
  assert.equal(await page.locator('.bet').count(), 0);
  assert.deepEqual(errors, []);
});

test('表の貼り付けと、数字の手直しで計算できる', options, async () => {
  await open();
  await page.click('#race');
  await page.click('#picker .meeting >> nth=0 >> text="11R"');
  await until('#odds-time', '時点');
  await page.click('#tabs [data-view=prediction]');
  assert.equal(await page.locator('.input-table input').count(), 17 * 3, '予想が無くても手で入れられる');
  await page.evaluate((html) => {
    const data = new DataTransfer();
    data.setData('text/html', html);
    data.setData('text/plain', 'くずれた文字');
    document.querySelector('textarea').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, table());
  await until('#prediction .block:nth-child(2) .message', '中山11Rの予想として、17頭分\\(勝率\\)を読み取りました');
  const count = () => page.locator('#bets .chip b').first().textContent();
  const first = await count();
  assert.equal(first, String(expected(0).length));
  const box = page.locator('.input-table input').first();
  await box.fill('60');
  await page.keyboard.press('Tab');
  assert.notEqual(await count(), first);
  assert.match(await text('#alerts'), /勝率の合計が \d+% です/);
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), '1番の連対率(%)', '入力欄が作り直されない');
  await box.fill('abc');
  await page.keyboard.press('Tab');
  assert.equal(await box.getAttribute('aria-invalid'), 'true');
  await page.click('text=この予想を消す');
  await page.click('#tabs [data-view=bets]');
  assert.match(await text('#bets .empty'), /予想がまだありません/);
  assert.deepEqual(errors, []);
});

test('合言葉を設定したサーバーでは、入れるまで何も取れない', options, async () => {
  await open({ relayEnv: { ACCESS_KEY: 'himitsu' } });
  await page.click('#race');
  await until('#picker', '合言葉が必要です');
  await page.click('#picker >> text=閉じる');
  await page.click('#tabs [data-view=settings]');
  await page.fill('#access-key', 'chigau');
  await page.keyboard.press('Tab');
  await page.click('#race');
  await until('#alerts', '合言葉が違います');
  await page.click('#picker >> text=閉じる');
  await page.fill('#access-key', 'himitsu');
  await page.keyboard.press('Tab');
  await readBlog();
  assert.match(await text('#bets .summary'), /全5,374点/);
  assert.deepEqual(errors, []);
});

test('スマホ・小さいスマホ・パソコンの幅で横にはみ出さない', options, async () => {
  await open();
  await readBlog();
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
  assert.deepEqual(errors, []);
});
