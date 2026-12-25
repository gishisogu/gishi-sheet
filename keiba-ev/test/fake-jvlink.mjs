#!/usr/bin/env node
// パソコンの無い所でサーバーだけを確かめるときに、JV-Link を呼ぶプロセス(jvlink.ps1)の代わりをする。
// FAKE_JV に、要求ごとの返事を書いた JSON ファイルを渡す。値が配列なら、呼ばれるたびに次へ進む。
import { appendFileSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const { answers, log } = JSON.parse(readFileSync(process.env.FAKE_JV, 'utf8'));
const seen = () => readFileSync(log, 'utf8').split('\n');
for await (const request of createInterface({ input: process.stdin })) {
  const line = request.replace(/ JV(Gets|Read)$/, '');
  const times = seen().filter((x) => x === line).length;
  appendFileSync(log, `${line}\n`);
  const answer = [answers[line] ?? 'ERR JVRTOpen -1'].flat();
  const now = answer[Math.min(times, answer.length - 1)];
  if (now === 'HANG') continue;
  if (now === 'EXIT') {
    console.error('fake: crashed');
    process.exit(3);
  }
  console.log(now);
}
