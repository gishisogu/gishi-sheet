// パソコン側のプログラム(windows/Server.cs)の代わりに、同じ API を返すテスト用サーバー。
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';

const PUBLIC = join(import.meta.dirname, '../public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

/** 本物と同じ形の失敗。 */
export const problem = (status, code, error, setup = false) => ({ status, body: { error, code, setup } });
export const NOT_YET = problem(404, '-1', 'データがまだありません。');

/** site は { status, day(date), odds(raceId), page(url), past(from, to), trend(raceId), study(保存した検証の結果), form(保存した成績の表), allow(許可を付けたときの返事) }。関数が返すのは中身(Buffer か文字列)か problem()。あとで返すなら Promise。 */
export async function startMockPc(site) {
  site.requests = [];
  const answers = {
    '/api/status': () => JSON.stringify({ app: 'keiba-ev', ...site.status }),
    '/api/day': (q) => site.day(q.get('date')),
    '/api/odds': (q) => site.odds(q.get('race')),
    '/api/page': (q) => site.page(q.get('url')),
    '/api/past': (q) => site.past(q.get('from'), q.get('to')),
    '/api/trend': (q) => site.trend(q.get('race')),
    '/api/study': (q, sent) => { if (sent) site.study = sent; return site.study ?? '{}'; },
    '/api/form': (q, sent) => { if (sent) site.form = sent; return site.form ?? '{}'; },
    '/api/setup': () => '{}',
    '/api/allow': () => site.allow ?? '{}',
  };
  const server = createServer(async (request, response) => {
    const { pathname, searchParams } = new URL(request.url, 'http://localhost');
    const send = (status, body, type) => { response.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', connection: 'close' }); response.end(body); };
    if (pathname.startsWith('/api/')) {
      site.requests.push(`${request.method} ${pathname}?${searchParams}`);
      let sent = '';
      for await (const part of request.setEncoding('utf8')) sent += part;
      const answer = await answers[pathname](searchParams, sent);
      if (answer?.body) send(answer.status, JSON.stringify(answer.body), 'application/json');
      else {
        response.setHeader('x-source-charset', 'utf-8');
        send(200, answer, 'application/octet-stream');
      }
      return;
    }
    const path = join(PUBLIC, normalize(pathname === '/' ? '/index.html' : pathname));
    try {
      send(200, await readFile(path), TYPES[extname(path)] ?? 'application/octet-stream');
    } catch {
      send(404, '', 'text/plain');
    }
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return { url: `http://127.0.0.1:${server.address().port}/`, close: () => { server.close(); server.closeAllConnections(); } };
}
