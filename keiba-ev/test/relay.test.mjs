import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { loadOdds, MEETINGS_TOKEN, oddsToken, parseMeetings } from '../public/lib/jra.js';
import { createRelay } from '../relay.mjs';
import { start } from '../server.mjs';
import { makeMarket, videoField } from './market.mjs';
import { oddsPage, startMockJra } from './mock-jra.mjs';

const race = { date: '20261226', track: 6, meeting: 5, day: 7, number: 11 };
const market = makeMarket(videoField());
const state = { requests: [], meetings: [race], pages: (screen, r) => oddsPage(screen, r, market), fail: null };
let jra;
before(async () => { jra = await startMockJra(state); });
after(() => jra.close());
beforeEach(() => { state.requests = []; state.fail = null; });

const get = (relay, path, init) => relay(new Request(`http://app.test${path}`, init));
const jraPath = (screen, token) => `/relay/jra?screen=${screen}&cname=${encodeURIComponent(token)}`;
const pageGetter = (relay) => async (screen, token) => {
  const r = await get(relay, jraPath(screen, token));
  if (!r.ok) throw new Error((await r.json()).error);
  return new TextDecoder(r.headers.get('x-source-charset')).decode(await r.arrayBuffer());
};

test('JRA → 中継 → 読み取りまで通すと、全券種のオッズがそろう', async () => {
  const relay = createRelay({ JRA_BASE: jra.base });
  const snap = await loadOdds(pageGetter(relay), race);
  assert.deepEqual(snap.odds.trifecta, market.odds.trifecta);
  assert.deepEqual(snap.odds.place, market.odds.place);
  assert.equal(snap.horses[1].name, 'ウマ2');
  assert.equal(state.requests.length, 7);
  assert.ok(state.requests.every((r) => r.method === 'POST' && r.screen === 'O'));
  assert.deepEqual(parseMeetings(await pageGetter(relay)('D', MEETINGS_TOKEN)).map((m) => m.date), ['20261226']);
});

test('20 秒以内の再取得は JRA に行かない', async () => {
  let t = 1_000_000;
  const relay = createRelay({ JRA_BASE: jra.base }, { now: () => t });
  const path = jraPath('O', oddsToken(race, 1));
  const first = await get(relay, path);
  t += 19_000;
  assert.equal((await get(relay, path)).headers.get('x-fetched-at'), first.headers.get('x-fetched-at'));
  assert.equal(state.requests.length, 1);
  t += 2_000;
  assert.notEqual((await get(relay, path)).headers.get('x-fetched-at'), first.headers.get('x-fetched-at'));
  assert.equal(state.requests.length, 2);
});

test('片方の JRA ドメインが使えなければ、もう片方を使い続ける', async () => {
  const relay = createRelay({ JRA_BASE: `http://127.0.0.1:1,${jra.base}` });
  assert.equal((await get(relay, jraPath('O', oddsToken(race, 1)))).status, 200);
  assert.equal((await get(relay, jraPath('O', oddsToken(race, 4)))).status, 200);
});

test('JRA の失敗は理由を付けて返し、覚えない', async () => {
  const relay = createRelay({ JRA_BASE: jra.base });
  state.fail = new Set(['1']);
  const bad = await get(relay, jraPath('O', oddsToken(race, 1)));
  assert.equal(bad.status, 502);
  assert.match((await bad.json()).error, /HTTP 503/);
  state.fail = null;
  assert.equal((await get(relay, jraPath('O', oddsToken(race, 1)))).status, 200);
});

test('決まった相手以外は中継しない', async () => {
  const seen = [];
  const relay = createRelay({}, { fetchImpl: async (url) => { seen.push(url); return new Response('x'); } });
  const status = async (path, init) => (await get(relay, path, init)).status;
  assert.equal(await status('/relay/jra?screen=O&cname=pw151ou10/00'), 400);
  assert.equal(await status('/relay/jra?screen=U&cname=pw01dud002024107134/A4'), 400);
  for (const url of ['https://evil.example/', 'http://aikeiba-blog.com/', 'https://aikeiba-blog.com:8443/', 'https://xaikeiba-blog.com/',
    'https://aikeiba-blog.com@169.254.169.254/', 'file:///etc/passwd']) {
    assert.equal(await status(`/relay/page?url=${encodeURIComponent(url)}`), 403, url);
  }
  assert.equal(await status('/relay/page?url=abc'), 400);
  assert.equal(await status('/relay/other'), 404);
  assert.equal(await status(jraPath('O', oddsToken(race, 1)), { method: 'POST' }), 405);
  assert.deepEqual(seen, []);
  assert.equal(await get(relay, '/index.html'), null);
});

test('許可したサイトから許可していないサイトへの転送は追わない', async () => {
  const relay = createRelay({}, { fetchImpl: async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }) });
  assert.equal((await get(relay, '/relay/page?url=https://aikeiba-blog.com/a/')).status, 403);
});

test('相手の HTML は文字として返す(こちらの画面では実行されない)', async () => {
  const relay = createRelay({}, { fetchImpl: async () => new Response('<script>1</script>', { headers: { 'content-type': 'text/html; charset=UTF-8' } }) });
  const r = await get(relay, '/relay/page?url=https://aikeiba-blog.com/a/');
  assert.match(r.headers.get('content-type'), /^text\/plain/);
  assert.equal(r.headers.get('x-source-charset'), 'UTF-8');
});

test('合言葉を設定すると、知っている人だけが使える', async () => {
  const relay = createRelay({ JRA_BASE: jra.base, ACCESS_KEY: 'himitsu' });
  const path = jraPath('O', oddsToken(race, 1));
  assert.equal((await get(relay, path)).status, 401);
  assert.equal((await get(relay, path, { headers: { 'x-access-key': 'himitsu' } })).status, 200);
});

test('サーバーは画面のファイルだけを返し、フォルダの外は見せない', async () => {
  const server = await start({ port: 0, host: '127.0.0.1', env: { JRA_BASE: jra.base } });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const lib = await fetch(`${base}/lib/engine.js`);
    assert.equal(lib.status, 200);
    assert.match(lib.headers.get('content-type'), /javascript/);
    assert.match(lib.headers.get('content-security-policy'), /default-src 'self'/);
    for (const path of ['/../server.mjs', '/%2e%2e/server.mjs', '/..%2fpackage.json', '/_headers', '/lib', '/%']) {
      assert.equal((await fetch(base + path)).status, 404, path);
    }
    assert.equal((await fetch(base + jraPath('O', oddsToken(race, 8)))).status, 200);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
