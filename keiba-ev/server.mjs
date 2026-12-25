// パソコンで動かすためのサーバー。  node server.mjs
// 同じ Wi-Fi の iPhone からも、表示された http://192.168.x.x:8787 を開けば使える。

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { createRelay } from './relay.mjs';

const PUBLIC = fileURLToPath(new URL('./public/', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

/** public/_headers(Cloudflare と共用)の「/*」に書かれた見出しを読む。 */
async function siteHeaders() {
  const text = await readFile(join(PUBLIC, '_headers'), 'utf8');
  return Object.fromEntries([...text.matchAll(/^[ \t]+([\w-]+):[ \t]*(.+)$/gm)].map((m) => [m[1].toLowerCase(), m[2].trim()]));
}

async function staticFile(pathname) {
  let path;
  try {
    path = normalize(join(PUBLIC, decodeURIComponent(pathname)));
  } catch {
    return null;
  }
  if (path === PUBLIC || path + sep === PUBLIC) path = join(PUBLIC, 'index.html');
  const type = TYPES[extname(path)];
  if (!path.startsWith(PUBLIC) || !type) return null;
  try {
    return { type, body: await readFile(path) };
  } catch {
    return null;
  }
}

export async function start({ port = 8787, host = '0.0.0.0', env = process.env, relay = createRelay(env) } = {}) {
  const headers = await siteHeaders();
  const server = createServer(async (req, res) => {
    const finish = (status, head, body) => {
      const small = body.length > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
      res.writeHead(status, { ...head, vary: 'accept-encoding', ...(small && { 'content-encoding': 'gzip' }) });
      res.end(req.method === 'HEAD' ? undefined : small ? gzipSync(body) : body);
    };
    try {
      const url = new URL(req.url, 'http://localhost');
      const key = req.headers['x-access-key'];
      const relayed = await relay(new Request(url, { method: req.method, headers: key ? { 'x-access-key': key } : {} }));
      if (relayed) {
        finish(relayed.status, Object.fromEntries(relayed.headers), Buffer.from(await relayed.arrayBuffer()));
        return;
      }
      const file = ['GET', 'HEAD'].includes(req.method) && await staticFile(url.pathname);
      if (file) finish(200, { ...headers, 'content-type': file.type, 'cache-control': 'no-cache' }, file.body);
      else finish(404, { 'content-type': 'text/plain; charset=utf-8' }, Buffer.from('ページがありません'));
    } catch (error) {
      console.error(error);
      if (!res.headersSent) finish(500, { 'content-type': 'text/plain; charset=utf-8' }, Buffer.from('サーバーでエラーが起きました'));
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, host, resolve));
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT) || 8787;
  try {
    await start({ port, host: process.env.HOST || '0.0.0.0' });
  } catch (error) {
    console.error(error.code === 'EADDRINUSE' ? `ポート ${port} は使用中です。PORT=8788 node server.mjs のように変えてください` : error);
    process.exit(1);
  }
  const lan = Object.values(networkInterfaces()).flat().filter((x) => x.family === 'IPv4' && !x.internal).map((x) => x.address);
  console.log(`期待値ボードを起動しました
  このパソコン      http://localhost:${port}
${lan.map((ip) => `  同じWi-Fiのスマホ  http://${ip}:${port}`).join('\n')}
止めるときは Ctrl + C`);
}
