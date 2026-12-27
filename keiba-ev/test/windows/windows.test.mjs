// 本物の Windows で、start.bat から JV-Link(偽物)までを通しで確かめる。GitHub Actions が build.cmd の後に動かす。
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseDay, parseOdds } from '../../public/lib/jv.js';
import { readWeek } from '../../public/lib/past.js';
import { dayRecords, oddsRecords, payoutRecord, trendRecords } from '../jvdata.mjs';
import { makeMarket, videoField } from '../market.mjs';

const built = process.env.FAKE_JV_BUILD; // build.cmd の出力先
const options = { skip: process.platform === 'win32' && built ? false : '偽の JV-Link を用意した Windows でだけ動かす', timeout: 120_000 };
const APP = fileURLToPath(new URL('../../', import.meta.url));
const CLSID = '{5C2D3B52-7F0B-4B63-9A0B-6A2B1C0E7A03}';
const RACE = { date: '20261226', track: 6, number: 11 };
const NAMES = 'アイウエオカキクケコサシスセソタチ'.split('').map((c) => `${c}テストホース`);
const market = makeMarket(videoField());
const cleanup = [];
after(() => cleanup.reverse().forEach((f) => f()));

const reg = (...args) => execFileSync('reg.exe', args, { stdio: 'pipe' });
const HKLM = 'HKLM\\Software\\Classes';
function register(bits) {
  for (const view of [32, 64]) {
    try { reg('delete', `${HKLM}\\CLSID\\${CLSID}`, '/f', `/reg:${view}`); } catch { /* まだ無い */ }
  }
  try { reg('delete', `${HKLM}\\JVDTLab.JVLink`, '/f'); } catch { /* まだ無い */ }
  if (bits.length) reg('add', `${HKLM}\\JVDTLab.JVLink\\CLSID`, '/ve', '/d', CLSID, '/f');
  for (const view of bits) {
    const key = `${HKLM}\\CLSID\\${CLSID}\\InprocServer32`;
    reg('add', key, '/ve', '/d', join(built, String(view), 'fakejv.dll'), '/f', `/reg:${view}`);
    reg('add', key, '/v', 'ThreadingModel', '/d', 'Apartment', '/f', `/reg:${view}`);
  }
}

/** フォルダーごとコピーする。Windows の fs.cpSync は日本語のフォルダー名を化けさせるので使わない。 */
function copy(from, to) {
  mkdirSync(to, { recursive: true });
  for (const x of readdirSync(from, { withFileTypes: true })) (x.isDirectory() ? copy : copyFileSync)(join(from, x.name), join(to, x.name));
}

let port = 18800;
/** 日本語と空白の入ったフォルダーに置いた start.bat を起動する。again は、そのフォルダーの start.bat をもう一度開く。 */
async function start(bits, files, options_ = ['-NoUpdate']) {
  register(bits);
  const base = mkdtempSync(join(tmpdir(), 'keiba-'));
  const app = join(base, 'ダウンロード 期待値 (1)');
  for (const name of ['public', 'windows']) copy(join(APP, name), join(app, name));
  copyFileSync(join(APP, 'start.bat'), join(app, 'start.bat'));
  const jv = join(base, 'jv');
  for (const view of ['32', '64']) mkdirSync(join(jv, view), { recursive: true });
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(jv, name)), { recursive: true });
    writeFileSync(join(jv, name), body);
  }
  cleanup.push(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }));
  return open(app, jv, ++port, options_);
}
async function open(app, jv, mine, options_) {
  const child = spawn('cmd.exe', ['/d', '/s', '/c', `""${join(app, 'start.bat')}" -NoBrowser -Port ${mine} ${options_.join(' ')}"`], {
    env: { ...process.env, FAKE_JV: jv, LOCALAPPDATA: join(jv, 'local') }, windowsVerbatimArguments: true,
  });
  let output = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { output += new TextDecoder('shift_jis').decode(d); });
  const stop = () => { try { execFileSync('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'pipe' }); } catch { /* 終わっている */ } };
  cleanup.push(stop);
  const get = async (path, init) => {
    const response = await fetch(`http://127.0.0.1:${mine}${path}`, init);
    return { status: response.status, body: Buffer.from(await response.arrayBuffer()) };
  };
  for (let i = 0; !output.includes('起動しました'); i++) {
    if (i > 150 || child.exitCode !== null) throw new Error(`起動しない\n${output}`);
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.match(output, new RegExp(`http://127\\.0\\.0\\.1:${mine}\\s`), '番号が変わると、ブラウザの中の成績の記録が見えなくなる');
  assert.equal((await get('/api/status')).status, 200);
  return { app, get, jv, stop, child, output: () => output, port: mine, again: () => open(app, jv, mine, options_) };
}
const errorOf = ({ body }) => JSON.parse(body.toString('utf8'));
const logOf = (app, bits = 32) => { try { return readFileSync(join(app.jv, `${bits}/log.txt`), 'utf8'); } catch { return ''; } };
async function bytesOf(app, path) {
  const { status, body } = await app.get(path);
  assert.equal(status, 200, `${body.toString('utf8').slice(0, 400)}\n${logOf(app)}`);
  return body;
}

test('32bit の JV-Link: 出馬表とオッズが 1 バイトも変わらず届き、次は新しいオッズになる', options, async () => {
  const day = dayRecords(RACE, { name: 'ホープフルＳ', grade: 'A', names: NAMES });
  const first = oddsRecords(RACE, market.odds);
  const app = await start([32], { '32/0B15_20261226.bin': day, '32/0B30_202612260611.bin': first });
  assert.match(app.output(), /期待値ボードを起動しました/, '日本語が文字化けしない');
  assert.equal((await app.get('/')).status, 200);
  const card = await bytesOf(app, '/api/day?date=20261226');
  assert.ok(card.equals(day), '出馬表');
  assert.equal(parseDay(card)[0].horses[16].name, 'チテストホース');
  const odds = await bytesOf(app, '/api/odds?race=202612260611');
  assert.ok(odds.equals(first), 'オッズ');
  assert.equal(Object.keys(parseOdds(odds, RACE).odds.trifecta).length, 17 * 16 * 15);
  writeFileSync(join(app.jv, '32/0B30_202612260611.bin'), oddsRecords(RACE, market.odds, { time: '12260930' }));
  await new Promise((r) => setTimeout(r, 10_500));
  assert.equal(parseOdds((await app.get('/api/odds?race=202612260611')).body, RACE).times.win.clock, '09:30', '古いオッズを使い回さない');
  const none = await app.get('/api/odds?race=202612260612');
  assert.deepEqual([none.status, errorOf(none).code], [404, '-1']);
  await app.get('/api/setup', { method: 'POST' });
  for (let i = 0; i < 100 && !/setup/.test(logOf(app)); i++) await new Promise((r) => setTimeout(r, 200));
  assert.match(logOf(app), /delete 0B30202612260611\.rtd[\s\S]*setup/);
  assert.doesNotMatch(logOf(app), /JVRead/);
  app.stop();
});

test('32bit に利用キーが無くても、64bit の JV-Link が使えればそちらで取る', options, async () => {
  const bytes = oddsRecords(RACE, market.odds);
  const app = await start([32, 64], { '32/code.txt': '-303', '64/0B30_202612260611.bin': bytes });
  assert.ok((await bytesOf(app, '/api/odds?race=202612260611')).equals(bytes));
  app.stop();
});

test('JVGets で落ちるパソコンでは JVRead に替える。どんな形の文字で返ってきても、馬名が化けない', options, async () => {
  const day = dayRecords(RACE, { name: 'ホープフルＳ', grade: 'A', names: NAMES });
  const bytes = oddsRecords(RACE, market.odds);
  const dates = ['20261224', '20261225', '20261226'];
  const app = await start([32], { '32/crash.txt': 'JVGets', '32/0B30_202612260611.bin': bytes, ...Object.fromEntries(dates.map((d) => [`32/0B15_${d}.bin`, day])) });
  assert.ok((await bytesOf(app, `/api/day?date=${dates[0]}`)).equals(day), '文字に直したもの');
  // JVRead の文字の場所は、型の宣言が [out] だけなので、Windows が空(-1)にしてから渡すことがある
  assert.match(logOf(app), /^JVGets 2011 110000\s+JVRead -?\d+ 110000/, '受け取る場所と長さが渡っていること');
  writeFileSync(join(app.jv, '32/form.txt'), '1');
  assert.ok((await bytesOf(app, `/api/day?date=${dates[1]}`)).equals(day), '1 バイトを 1 文字');
  writeFileSync(join(app.jv, '32/form.txt'), '2');
  assert.ok((await bytesOf(app, `/api/day?date=${dates[2]}`)).equals(day), '2 バイトを 1 文字');
  assert.ok((await bytesOf(app, '/api/odds?race=202612260611')).equals(bytes), '2 バイトを 1 文字(オッズ)');
  app.stop();
});

test('過去の成績と時系列オッズ: 要る種別だけを読み、壊れたファイルは取り直し、2 度目からは取りに行かない', options, async () => {
  const past = { ...RACE, date: '20261220' };
  const folder = '32/RACE_20261221000000-20261224000000';
  const final = (only) => oddsRecords(past, market.odds, { kind: '5', time: '00000000', only: [only] });
  const day = dayRecords(past, { names: NAMES });
  const parts = { HR: payoutRecord(past, { win: { 2: 3 }, place: { 2: 1.5 } }), O1: final('O1'), O2: final('O2'), O3: final('O3'), O4: final('O4'), O5: final('O5'), RA: day.subarray(0, 1272), SE: day.subarray(1272) };
  const nameOf = (type) => `${type}SW2026122020261221140000.jvd`;
  const files = Object.fromEntries(Object.entries({ ...parts, O6: final('O6'), WF: Buffer.from(`WF2${'0'.repeat(60)}\r\n`.repeat(3)) }).map(([type, bytes]) => [`${folder}/${nameOf(type)}`, bytes]));
  const broken = `${folder}/${nameOf('O3')}`;
  const app = await start([32], { ...files, [broken]: 'BROKEN', [`${broken}.good`]: parts.O3, '32/0B41_202612200611.bin': trendRecords(past, [['1530', market.odds], ['1542', market.odds]]) });

  const week = await bytesOf(app, '/api/past?from=20261221&to=20261224');
  assert.ok(week.equals(Buffer.concat(Object.values(parts))), '3連単などは入れず、ほかは 1 バイトも変わらない');
  const [race] = readWeek(week);
  assert.deepEqual([race.payouts.paid.win, race.horses[16].name], [{ 2: 3 }, 'チテストホース']);
  assert.match(logOf(app), /JVOpen RACE 20261221000000-20261224000000 1\s/);
  assert.deepEqual([...new Set(logOf(app).match(/delete .*/g))], [`delete ${nameOf('O3')}`], 'JV-Link が残すファイルは、壊れたもの以外は消さない');
  assert.equal((await bytesOf(app, '/api/trend?race=202612200611')).length, 2 * 962);
  const none = await app.get('/api/past?from=20261214&to=20261217');
  assert.deepEqual([none.status, errorOf(none).code], [404, '-1']);

  // iPhone(このパソコン以外)からは、取り始めることも、結果を書き換えることもできない。見るだけ
  const post = (from, body, headers = {}, what = 'study') => fetch(`${from}/api/${what}`, { method: 'POST', body, headers }).then((r) => r.status);
  const kept = (from) => Promise.all(['study', 'form'].map(async (what) => (await fetch(`${from}/api/${what}`)).json()));
  const here = `http://127.0.0.1:${app.port}`;
  const [lan] = JSON.parse((await app.get('/api/status')).body).lan;
  assert.deepEqual(await kept(here), [{}, {}]);
  assert.deepEqual([await post(here, '{"note":"結果"}'), await post(here, '{"note":"成績の表"}', {}, 'form')], [200, 200]);
  assert.deepEqual([await post(here, '{}', { origin: 'http://evil.example' }), await post(lan, '{}'), await post(lan, '{}', {}, 'form')], [403, 403, 403]);
  assert.deepEqual(await kept(lan), [{ note: '結果' }, { note: '成績の表' }]);
  for (const path of ['past?from=20261221&to=20261224', 'trend?race=202612200611']) assert.equal((await fetch(`${lan}/api/${path}`)).status, 403);

  app.stop(); // 閉じて開き直しても、取った分と結果は残っている
  const opens = logOf(app).match(/JVOpen/g).length;
  const again = await app.again();
  assert.ok((await bytesOf(again, '/api/past?from=20261221&to=20261224')).equals(week));
  rmSync(join(app.jv, '32/0B41_202612200611.bin'));
  assert.equal((await bytesOf(again, '/api/trend?race=202612200611')).length, 2 * 962);
  assert.equal(logOf(again).match(/JVOpen/g).length, opens);
  assert.deepEqual(await kept(`http://127.0.0.1:${again.port}`), [{ note: '結果' }, { note: '成績の表' }]);
  again.stop();
});

test('外から: Tailscale のアドレスでも名前でも開け、小さく送る。操作はパソコンからだけで、Windows の許可も付けられる', options, async () => {
  const ps = (script) => execFileSync('powershell.exe', ['-NoProfile', '-Command', `$ErrorActionPreference = 'Stop'; ${script}`], { stdio: 'pipe' }).toString().trim();
  const card = ps('(Get-NetRoute -DestinationPrefix 0.0.0.0/0 | Select-Object -First 1).InterfaceAlias'); // いつもの接続の名前を変え、アドレスを足して、Tailscale に見立てる
  const shell = `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
  const rule = 'keiba-ev (Tailscale)';
  const restore = () => ps(`Remove-NetFirewallRule -DisplayName 'keiba test', '${rule}' -ErrorAction SilentlyContinue; netsh.exe interface ipv4 delete address name=Tailscale addr=100.101.102.103; Rename-NetAdapter -Name Tailscale -NewName '${card}'`);
  cleanup.push(restore);
  ps(`Rename-NetAdapter -Name '${card}' -NewName Tailscale; netsh.exe interface ipv4 set interface interface=Tailscale dhcpstaticipcoexistence=enabled; netsh.exe interface ipv4 add address name=Tailscale address=100.101.102.103 mask=255.255.255.255 skipassource=true`);
  ps(`[void](New-NetFirewallRule -DisplayName 'keiba test' -Direction Inbound -Action Block -Program '${shell}')`); // はじめの確認で「キャンセル」を選んだパソコン

  const app = await start([], {});
  const away = `http://100.101.102.103:${app.port}`;
  const status = JSON.parse((await app.get('/api/status')).body);
  assert.deepEqual([status.local, status.away, status.lan], [true, [away], []]);
  assert.match(app.output(), new RegExp(`家でも外でも\\)\\s+${away}\\s`));

  assert.equal((await (await fetch(`${away}/api/status`)).json()).local, false);
  for (const path of ['app.js', 'icon.png']) {
    const [near, far] = await Promise.all([`http://127.0.0.1:${app.port}`, away].map((x) => fetch(`${x}/${path}`)));
    assert.deepEqual([near, far].map((x) => x.headers.get('content-encoding')), [null, path === 'app.js' ? 'gzip' : null]);
    assert.ok(Buffer.from(await far.arrayBuffer()).equals(Buffer.from(await near.arrayBuffer())), path);
  }

  const ask = (host, path = '/api/status', method = 'GET') => new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port: app.port, path, method, headers: { host }, agent: false }, (r) => {
      let body = '';
      r.on('data', (d) => { body += d; }).on('end', () => resolve([r.statusCode, JSON.parse(body).local]));
    }).on('error', reject).end();
  });
  for (const name of ['my-pc', 'my-pc.tail1a2b.ts.net']) assert.deepEqual(await ask(`${name}:${app.port}`), [200, false], '中継を通っても、パソコンの中からとは見なさない');
  assert.equal((await ask(`my-pc:${app.port}`, '/api/quit', 'POST'))[0], 403);
  for (const name of ['evil.example', 'ts.net.evil.example', 'evil-ts.net']) assert.equal((await ask(name))[0], 403, name);
  const https = Date.now(); // ブラウザが先に https:// を試しても、待たせない
  await new Promise((resolve) => { connect(app.port, '127.0.0.1').on('error', resolve).on('close', resolve).write(Buffer.from('16030100050100000100', 'hex')); });
  assert.ok(Date.now() - https < 2000);

  assert.equal((await fetch(`${away}/api/allow`, { method: 'POST' })).status, 403);
  for (let i = 0; i < 2; i++) assert.equal((await app.get('/api/allow', { method: 'POST' })).status, 200);
  const rules = ps(`Get-NetFirewallRule -DisplayName 'keiba test', '${rule}' | ForEach-Object { @($_.DisplayName, $_.Enabled, $_.Action, ($_ | Get-NetFirewallPortFilter).LocalPort, ($_ | Get-NetFirewallAddressFilter).RemoteAddress, ($_ | Get-NetFirewallInterfaceFilter).InterfaceAlias, ($_ | Get-NetFirewallApplicationFilter).Program) -join '|' }`).split(/\r?\n/).sort();
  assert.equal(rules.length, 2, rules.join('\n'));
  assert.match(rules[0], /^keiba test\|False\|Block\|/);
  assert.match(rules[1], new RegExp(`^keiba-ev \\(Tailscale\\)\\|True\\|Allow\\|${app.port}\\|100\\.64\\.0\\.0/(10|255\\.192\\.0\\.0)\\|Tailscale\\|.*powershell\\.exe$`, 'i'));
  app.stop();
  restore();
  cleanup.splice(cleanup.indexOf(restore), 1); // あとのテストは、いつもの接続で
});

test('JV-Link が使えない理由を日本語で伝える', options, async () => {
  const none = await start([], {});
  const missing = errorOf(await none.get('/api/odds?race=202612260611'));
  assert.equal(missing.code, 'missing');
  assert.match(missing.error, /JV-Link が入っていません/);
  none.stop();
  const app = await start([64], { '64/code.txt': '-303' });
  const key = errorOf(await app.get('/api/odds?race=202612260611'));
  assert.deepEqual([key.code, key.setup], ['-303', true]);
  writeFileSync(join(app.jv, '64/code.txt'), '-413');
  await new Promise((r) => setTimeout(r, 5500)); // 失敗は 5 秒だけ覚えている
  assert.match(errorOf(await app.get('/api/odds?race=202612260611')).error, /通信に失敗しました.*IPv6.*\(JVRTOpen -413\)/);
  app.stop();
});

test('JV-Link の常駐サービスが落ちていたら、利用キーのせいにしない', options, async () => {
  const sc = (...args) => execFileSync('sc.exe', args, { stdio: 'pipe' });
  sc('create', 'JVLinkAgent', 'binPath=', '"C:\\Program Files\\none\\JVLinkAgent.exe" -k', 'start=', 'auto');
  cleanup.push(() => sc('delete', 'JVLinkAgent'));
  const app = await start([32], { '32/code.txt': '-303' });
  const { code, setup, error } = errorOf(await app.get('/api/odds?race=202612260611'));
  assert.deepEqual([code, setup], ['agent', false]);
  assert.match(error, /常駐サービス\(JVLinkAgent\)が止まっています/);
  app.stop();
});

/** いまのコードに手を加えた版を、GitHub が配るのと同じ形の ZIP にする。 */
function versionOf(change) {
  const dir = mkdtempSync(join(tmpdir(), 'keiba-src-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }));
  const app = join(dir, 'keiba-ev');
  for (const name of ['public', 'windows', 'test']) copy(join(APP, name), join(app, name));
  for (const name of ['start.bat', 'README.md', '.gitattributes']) copyFileSync(join(APP, name), join(app, name));
  change(app);
  const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'core.autocrlf=false', ...args], { stdio: 'pipe', maxBuffer: 1e8 });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'test');
  const commit = git('rev-parse', 'HEAD').toString().trim();
  return { commit, zip: git('archive', '--format=zip', `--prefix=gishi-sheet-${commit}/`, 'HEAD') };
}

test('start.bat を開くたびに、配られている版へ入れ替わる', options, async () => {
  const site = { release: '', zips: {} };
  const server = createServer((request, response) => {
    const [, first] = request.url.split('/');
    const body = first === 'zip' ? site.zips[request.url.slice(5)] : first === 'claude' ? site.release : null;
    response.writeHead(body ? 200 : 404, { 'content-type': first === 'zip' ? 'application/zip' : 'text/plain; charset=utf-8' });
    response.end(body ?? '404: Not Found');
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  cleanup.push(() => server.close());
  const publish = (number, { commit, zip }) => {
    site.release = `${number} ${commit}\n`;
    if (zip) site.zips[commit] = zip;
  };
  const from = `http://127.0.0.1:${server.address().port}`;
  const versionOn = async (app) => JSON.parse((await app.get('/api/status')).body).version;

  publish(9, versionOf((app) => writeFileSync(join(app, 'public/lib/old.js'), '// 9')));
  const first = await start([], {}, ['-Release', `${from}/{0}/release.txt`, '-Archive', `${from}/zip/{0}`]);
  assert.match(first.output(), /版9に入れ替えました/);
  assert.equal(await versionOn(first), '9');
  assert.equal((await first.get('/lib/old.js')).status, 200);
  writeFileSync(join(first.app, 'windows/memo.txt'), 'mine');

  publish(10, versionOf((app) => {
    writeFileSync(join(app, 'public/lib/new.js'), '// 10');
    writeFileSync(join(app, 'start.bat'), `${readFileSync(join(APP, 'start.bat'), 'latin1')}echo SHOULD-NOT-RUN\r\nrem 10\r\n`);
  }));
  const second = await first.again(); // 前の版を開いたまま
  assert.equal(first.child.exitCode, 0, `前の版は終わっている\n${first.output()}`);
  assert.doesNotMatch(first.output(), /SHOULD-NOT-RUN/, '動いている間に start.bat が変わっても、続きを読まない');
  assert.equal(await versionOn(second), '10');
  assert.deepEqual([(await second.get('/lib/old.js')).status, (await second.get('/lib/new.js')).status], [404, 200]);
  assert.match(readFileSync(join(second.app, 'start.bat'), 'latin1'), /rem 10\r\n$/);
  assert.equal(readFileSync(join(second.app, 'windows/memo.txt'), 'utf8'), 'mine', '自分で入れていないファイルには触らない');
  assert.equal((await second.get('/api/quit', { method: 'POST', headers: { origin: 'http://evil.example' } })).status, 403);
  second.stop(); // ウィンドウを閉じて、すぐ開き直す

  publish(11, { commit: 'f'.repeat(40) }); // 中身を受け取れない版
  const third = await second.again();
  assert.match(third.output(), /新しい版への入れ替えはできませんでした。いまの版で起動します。/);
  assert.equal(await versionOn(third), '10');
  third.stop();

  publish(8, { commit: 'e'.repeat(40) }); // 古い版には戻さない
  const fourth = await second.again();
  assert.doesNotMatch(fourth.output(), /新しい版/);
  fourth.stop();
});

test('本物の予想サイトを Windows から読める', { ...options, skip: options.skip || (process.env.LIVE_SITE ? false : 'LIVE_SITE のときだけ') }, async () => {
  const app = await start([], {});
  const { status, body } = await app.get(`/api/page?url=${encodeURIComponent('https://aikeiba-blog.com/')}`);
  assert.equal(status, 200, body.toString('utf8').slice(0, 300));
  assert.match(body.toString('utf8'), /予想/);
  app.stop();
});
