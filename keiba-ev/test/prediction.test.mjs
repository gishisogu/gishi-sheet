import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findPosts, readDate, readPrediction } from '../public/lib/prediction.js';
import { SITE, blogPage, topPage } from './blog.mjs';

const names = ['アルファ', 'ベータワン', 'ガンマー', 'デルタフォース', 'イプシロン', 'ゼータ'];
const win = [30, 25, 20, 12, 8, 5];
const top2 = [52, 47, 42, 28, 19, 12];
const top3 = [70, 66, 60, 45, 34, 25];
const near = (got, want) => got.forEach((x, i) => assert.ok(Math.abs(x - want[i]) < 1e-9, `${x} ≠ ${want[i]}`));
const only = (found) => {
  assert.equal(found.races.length, 1);
  return found.races[0];
};
const expectAll = (found, fields = ['win', 'top2', 'top3']) => {
  const p = only(found);
  assert.deepEqual(p.horses.map((h) => h.num), [1, 2, 3, 4, 5, 6]);
  const want = { win, top2, top3 };
  for (const f of ['win', 'top2', 'top3']) {
    if (fields.includes(f)) near(p.horses.map((h) => h[f]), want[f].map((x) => x / 100));
    else assert.ok(p.horses.every((h) => h[f] === null), f);
  }
};

test('全レースの予想が並んだページを、見出しの「中山 1R」ごとに読む', () => {
  const race = (number, shift) => ({ number, horses: names.map((name, i) => ({ num: i + 1, name: name + 'ー'.repeat(shift), win: win[(i + shift) % 6] / 100, top3: top3[(i + shift) % 6] / 100 })) });
  const url = `${SITE}202606050712-2/`;
  const found = readPrediction(blogPage({ day: '12月26日', track: '中山', races: [race(1, 0), race(2, 1), race(11, 2)] }), { url });
  assert.equal(found.title, '【2026 AI予想】12月26日 中山 全レース 競馬予想');
  assert.deepEqual(found.races.map((r) => r.race), [1, 2, 11].map((number) => ({ date: '20261226', track: 6, number })), '投稿日の 25 日や、URL の 12R にはしない');
  found.races.forEach((r, shift) => {
    near(r.horses.map((x) => x.win), names.map((_, i) => win[(i + shift) % 6] / 100));
    near(r.horses.map((x) => x.top3), names.map((_, i) => top3[(i + shift) % 6] / 100));
    assert.deepEqual(r.horses.map((x) => [x.num, x.name, x.top2]), names.map((n, i) => [i + 1, n + 'ー'.repeat(shift), null]));
    assert.deepEqual(r.columns, { win: '勝馬率', top3: '三着内率' });
    assert.deepEqual(r.warnings, []);
  });
});

test('ページを丸ごと文字でコピーしても、レースごとに分けて読む', () => {
  const lines = (number) => [`中山 ${number}R`, '\t馬名\t騎手\t三着内率\t勝馬率\t基準単勝オッズ', '馬番\t\t\t\t\t', ...names.map((n, i) => `${i + 1}\t${n}\t試験 太郎\t${top3[i] / 100}\t${win[i] / 100}\t${i + 2}.6`)];
  const found = readPrediction(['2026年12月25日', '【2026 AI予想】12月26日 中山 全レース 競馬予想', ...lines(1), ...lines(11)].join('\n'));
  assert.deepEqual(found.races.map((r) => r.race), [1, 11].map((number) => ({ date: '20261226', track: 6, number })));
  for (const r of found.races) near(r.horses.map((x) => x.win), win.map((x) => x / 100));
});

test('トップページから、開催日と競馬場の分かる予想の記事を新しい順に集める', () => {
  const post = (id, day, track) => ({ url: `${SITE}${id}-2/`, title: `【2026 AI予想】${day} ${track} 全レース 競馬予想` });
  const posts = [post('202606050612', '12月20日', '中山'), post('202609050712', '12月26日', '阪神'), post('202606050712', '12月26日', '中山')];
  assert.deepEqual(findPosts(topPage(posts), SITE).map((p) => [p.date, p.track, p.url]),
    [['20261226', 9, posts[1].url], ['20261226', 6, posts[2].url], ['20261220', 6, posts[0].url]]);
  assert.deepEqual(findPosts('<p>メンテナンス中</p>', SITE), []);
});

test('HTML の表: 複勝率を勝率と取り違えず、オッズや期待値の列は使わない', () => {
  const rows = names.map((n, i) => `<tr><td>${Math.ceil((i + 1) / 2)}</td><td><b>${i + 1}</b></td><td>◎</td><td>${n}<br>牡2</td>
    <td>${3.1 + i}</td><td>${win[i]}.0%</td><td>${top2[i]}％</td><td>${top3[i]}%</td><td>1.${i}5</td></tr>`).join('');
  const p = readPrediction(`<html><head><title>x</title></head><body><h1>2026年12月26日 中山12R 予想</h1>
    <table><tr><td>広告</td></tr></table>
    <table><thead><tr><th>枠番</th><th>馬番</th><th>印</th><th>馬名</th><th>単勝オッズ</th><th>AI勝率</th><th>連対率</th><th>複勝率</th><th>単勝期待値</th></tr></thead>
    <tbody>${rows}</tbody></table></body></html>`, { url: 'https://example.com/202606050712-2/' });
  expectAll(p);
  const r = only(p);
  assert.deepEqual(r.horses[1], { num: 2, name: 'ベータワン', mark: '◎', win: 0.25, top2: 0.47, top3: 0.66 });
  assert.deepEqual(r.columns, { win: 'AI勝率', top2: '連対率', top3: '複勝率' });
  assert.deepEqual(r.race, { track: 6, number: 12, date: '20261226' });
  assert.deepEqual(r.warnings, []);
});

test('勝率と 3着内率が別々の表でも、馬番で合わせる(行の順番は違ってよい)', () => {
  const t = (head, values, order) => `<table><tr><th>馬番</th><th>馬名</th><th>${head}</th></tr>${order.map((i) => `<tr><td>${i + 1}</td><td>${names[i]}</td><td>${values[i] / 100}</td></tr>`).join('')}</table>`;
  const p = readPrediction(t('勝率', win, [2, 0, 1, 5, 4, 3]) + t('3着内率', top3, [0, 1, 2, 3, 4, 5]));
  expectAll(p, ['win', 'top3']);
});

test('貼り付け: 表をコピーした文字列(タブ区切り、セルごとの改行、空白区切り)', () => {
  const tab = ['馬番\t馬名\t勝率\t連対率\t複勝率', ...names.map((n, i) => `${i + 1}\t${n}\t${win[i]}%\t${top2[i]}%\t${top3[i]}%`)].join('\n');
  expectAll(readPrediction(tab));
  const cells = ['馬番', '馬名', '勝率', '連対率', '複勝率', ...names.flatMap((n, i) => [i + 1, n, `${win[i]}%`, `${top2[i]}%`, `${top3[i]}%`])].join('\n');
  expectAll(readPrediction(cells));
  const loose = names.map((n, i) => `${'①②③④⑤⑥'[i]} ${n}　５５.０　${win[i]}％ ${top2[i]}％ ${top3[i]}％`).join('\n');
  expectAll(readPrediction(loose));
});

test('貼り付け: 見出しが無くても、合計から勝率・複勝率を見分ける', () => {
  const p = readPrediction(names.map((n, i) => `${i + 1} ${n} ${top3[i]}% ${win[i]}%`).join('\n'));
  expectAll(p, ['win', 'top3']);
  assert.match(only(p).columns.win, /合計から判定/);
});

test('CSV を読める', () => {
  expectAll(readPrediction(['馬番,馬名,勝率,複勝率', ...names.map((n, i) => `${i + 1},${n},${win[i]},${top3[i]}`)].join('\n')), ['win', 'top3']);
});

test('確率の無いページは、作り話をせず「見つからない」を返す', () => {
  for (const s of ['', '<p>今日は寒い</p>', '<table><tr><th>馬番</th><th>オッズ</th></tr><tr><td>1</td><td>3.2</td></tr></table>', '1 アルファ\n2 ベータワン\n3 ガンマー']) {
    assert.deepEqual(readPrediction(s).races, [], s);
  }
});

test('合計が大きくずれた列は注意を出す', () => {
  const p = readPrediction(['馬番,馬名,勝率', ...names.map((n, i) => `${i + 1},${n},${win[i] * 1.5}`)].join('\n'));
  assert.match(only(p).warnings.join(), /勝率の合計が 150%/);
});

test('レースの特定: 見出し、題名、URL の順に頼る', () => {
  const table = `<table><tr><th>馬番</th><th>馬名</th><th>勝率</th></tr>${names.map((n, i) => `<tr><td>${i + 1}</td><td>${n}</td><td>${win[i]}%</td></tr>`).join('')}</table>`;
  const url = `${SITE}202606050712-2/`;
  const race = (html, where = url) => only(readPrediction(html, { url: where })).race;
  assert.deepEqual(race(`<title>12月26日の予想</title>${table}`), { date: '20261226', track: 6, number: 12 }, 'URL の 12 桁');
  assert.deepEqual(race(`<title>12月26日 中山11R 予想</title><p>前走は阪神9Rで3着</p>${table}`).number, 9, '表の直前の文が題名より近い');
  assert.deepEqual(race(`<h2>中山<span>１１</span>Ｒ</h2><p>前走は阪神9Rで3着</p>${table}`), { date: null, track: 6, number: 11 }, '見出しがあれば文より優先');
  assert.deepEqual(race(table, ''), { date: null, track: null, number: null });
});

test('開催日: 競馬場と並んだ日付を、投稿日より優先する', () => {
  const url = `${SITE}202606050712-2/`;
  assert.equal(readDate('【2026 AI予想】12月26日 中山 全レース 競馬予想'), '20261226');
  assert.equal(readDate('', '投稿 2026年12月25日\n【2026 AI予想】12月26日 中山 全レース'), '20261226');
  assert.equal(readDate('【中山１１Ｒ】ホープフルS 2026/12/26'), '20261226');
  assert.equal(readDate('12/27 有馬記念 中山11R', '', url), '20261227', '年は URL から補う');
  assert.equal(readDate('AI予想', '中山11R 12月26日(土)', url), '20261226');
  assert.equal(readDate('予想', '勝率 3.5 12.6 オッズ 1.2', url), null, '数字の並びを日付とみなさない');
  assert.equal(readDate('12月26日 中山'), null, '年が分からなければ決めない');
});
