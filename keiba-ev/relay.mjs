// 中継。ブラウザは JRA や予想サイトを直接読めない(CORS)ので、決まった相手だけ代わりに取りに行く。
// 解析も計算もブラウザ側で行い、ここは「決まった相手から取ってきて、少しの間だけ覚えておく」ことに徹する。
// Node(server.mjs)と Cloudflare Workers(worker.mjs)で同じものを使う。

import { isAllowedToken } from './public/lib/jra.js';

const AGENT = 'keiba-ev/1.0 (personal use)';
const MAX_BYTES = 12 * 1024 * 1024;
const TIMEOUT_MS = 20_000;
// 同じ画面を続けて取りに行かない秒数。JRA への負荷を抑えるための下限でもある。
const TTL = { O: 20, D: 300, page: 60 };

class RelayError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const list = (value, fallback) => (value ? value.split(',').map((s) => s.trim()).filter(Boolean) : fallback);

export function createRelay(env = {}, { fetchImpl = (...args) => fetch(...args), now = Date.now } = {}) {
  const jraBases = list(env.JRA_BASE, ['https://www.jra.go.jp', 'https://jra.jp']);
  const pageHosts = list(env.PREDICTION_HOSTS, ['aikeiba-blog.com']);
  const memory = new Map();
  let goodBase = 0;

  async function read(response) {
    const type = response.headers.get('content-type') ?? '';
    const body = new Uint8Array(await response.arrayBuffer());
    if (body.length > MAX_BYTES) throw new RelayError(502, '相手のページが大きすぎます');
    return { body, type };
  }

  async function send(url, init) {
    try {
      return await fetchImpl(url, {
        ...init,
        redirect: 'manual',
        headers: { 'user-agent': AGENT, 'accept-language': 'ja', ...init?.headers },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      const host = new URL(url).hostname;
      if (error?.name === 'TimeoutError') throw new RelayError(504, `${host} の応答がありません(${TIMEOUT_MS / 1000}秒)`);
      throw new RelayError(502, `${host} に接続できません`);
    }
  }

  async function fromJra(screen, token) {
    let failure;
    for (let i = 0; i < jraBases.length; i++) {
      const base = (goodBase + i) % jraBases.length;
      try {
        const response = await send(`${jraBases[base]}/JRADB/access${screen}.html`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: `cname=${encodeURIComponent(token)}`,
        });
        if (response.status !== 200) throw new RelayError(502, `JRA が応答しません(HTTP ${response.status})`);
        const page = await read(response);
        goodBase = base;
        return page;
      } catch (error) {
        failure = error;
      }
    }
    throw failure;
  }

  const hostAllowed = (host) => pageHosts.some((h) => host === h || host.endsWith(`.${h}`));

  async function fromPage(address) {
    let url;
    try {
      url = new URL(address);
    } catch {
      throw new RelayError(400, 'URL の形が正しくありません');
    }
    for (let hop = 0; hop < 4; hop++) {
      if (url.protocol !== 'https:' || url.port || !hostAllowed(url.hostname)) {
        throw new RelayError(403, `${url.hostname} は読み込みを許可していないサイトです(PREDICTION_HOSTS で追加できます)`);
      }
      const response = await send(url.href);
      const next = response.status >= 300 && response.status < 400 && response.headers.get('location');
      if (next) {
        url = new URL(next, url);
        continue;
      }
      if (response.status !== 200) throw new RelayError(502, `予想ページを開けません(HTTP ${response.status})`);
      return read(response);
    }
    throw new RelayError(502, '予想ページの転送が多すぎます');
  }

  async function remember(key, seconds, load) {
    const t = now();
    for (const [k, v] of memory) if (v.expires <= t) memory.delete(k);
    const hit = memory.get(key);
    if (hit) return hit;
    const page = { ...(await load()), fetched: now() };
    memory.set(key, { ...page, expires: now() + seconds * 1000 });
    return page;
  }

  const reply = (status, body, headers) => new Response(body, {
    status,
    headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers },
  });

  /** /relay/ 以外の要求には null を返す(呼び出し側が画面のファイルを返す)。 */
  return async function relay(request) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/relay/')) return null;
    try {
      if (request.method !== 'GET') throw new RelayError(405, 'GET だけ受け付けます');
      if (env.ACCESS_KEY && request.headers.get('x-access-key') !== env.ACCESS_KEY) {
        throw new RelayError(401, '合言葉が必要です');
      }
      let page;
      if (url.pathname === '/relay/jra') {
        const screen = url.searchParams.get('screen');
        const token = url.searchParams.get('cname') ?? '';
        if (!isAllowedToken(screen, token)) throw new RelayError(400, 'オッズ以外の画面は中継しません');
        page = await remember(`${screen} ${token}`, TTL[screen], () => fromJra(screen, token));
      } else if (url.pathname === '/relay/page') {
        const address = url.searchParams.get('url') ?? '';
        page = await remember(`page ${address}`, TTL.page, () => fromPage(address));
      } else {
        throw new RelayError(404, 'その中継先はありません');
      }
      // 相手の HTML をこちらの画面として実行させないよう、文字として返す
      const charset = /charset=["']?([\w-]+)/i.exec(page.type)?.[1] ?? '';
      return reply(200, page.body, {
        'content-type': 'text/plain; charset=x-user-defined',
        'x-source-charset': charset,
        'x-fetched-at': String(page.fetched),
      });
    } catch (error) {
      const known = error instanceof RelayError;
      if (!known) console.error(error);
      return reply(known ? error.status : 500, JSON.stringify({ error: known ? error.message : '中継に失敗しました' }), {
        'content-type': 'application/json; charset=utf-8',
      });
    }
  };
}
