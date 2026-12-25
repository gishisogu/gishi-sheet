import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readPrediction, readRace } from '../public/lib/prediction.js';

const names = ['アルファ', 'ベータワン', 'ガンマー', 'デルタフォース', 'イプシロン', 'ゼータ'];
const win = [30, 25, 20, 12, 8, 5];
const top2 = [52, 47, 42, 28, 19, 12];
const top3 = [70, 66, 60, 45, 34, 25];
const near = (got, want) => got.forEach((x, i) => assert.ok(Math.abs(x - want[i]) < 1e-9, `${x} ≠ ${want[i]}`));
const expectAll = (p, fields = ['win', 'top2', 'top3']) => {
  assert.deepEqual(p.horses.map((h) => h.num), [1, 2, 3, 4, 5, 6]);
  const want = { win, top2, top3 };
  for (const f of ['win', 'top2', 'top3']) {
    if (fields.includes(f)) near(p.horses.map((h) => h[f]), want[f].map((x) => x / 100));
    else assert.ok(p.horses.every((h) => h[f] === null), f);
  }
};

test('HTML の表: 複勝率を勝率と取り違えず、オッズや期待値の列は使わない', () => {
  const rows = names.map((n, i) => `<tr><td>${Math.ceil((i + 1) / 2)}</td><td><b>${i + 1}</b></td><td>◎</td><td>${n}<br>牡2</td>
    <td>${3.1 + i}</td><td>${win[i]}.0%</td><td>${top2[i]}％</td><td>${top3[i]}%</td><td>1.${i}5</td></tr>`).join('');
  const p = readPrediction(`<html><head><title>x</title></head><body><h1>2026年12月26日 中山12R 予想</h1>
    <table><tr><td>広告</td></tr></table>
    <table><thead><tr><th>枠番</th><th>馬番</th><th>印</th><th>馬名</th><th>単勝オッズ</th><th>AI勝率</th><th>連対率</th><th>複勝率</th><th>単勝期待値</th></tr></thead>
    <tbody>${rows}</tbody></table></body></html>`, { url: 'https://example.com/202606050712-2/' });
  expectAll(p);
  assert.deepEqual(p.horses[1], { num: 2, name: 'ベータワン', mark: '◎', win: 0.25, top2: 0.47, top3: 0.66 });
  assert.deepEqual(p.columns, { win: 'AI勝率', top2: '連対率', top3: '複勝率' });
  assert.deepEqual(p.race, { shortId: '202606050712', track: 6, number: 12, date: '20261226' });
  assert.deepEqual(p.warnings, []);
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
  assert.match(p.columns.win, /合計から判定/);
});

test('CSV を読める', () => {
  expectAll(readPrediction(['馬番,馬名,勝率,複勝率', ...names.map((n, i) => `${i + 1},${n},${win[i]},${top3[i]}`)].join('\n')), ['win', 'top3']);
});

test('確率の無いページは、作り話をせず「見つからない」を返す', () => {
  for (const s of ['', '<p>今日は寒い</p>', '<table><tr><th>馬番</th><th>オッズ</th></tr><tr><td>1</td><td>3.2</td></tr></table>', '1 アルファ\n2 ベータワン\n3 ガンマー']) {
    const p = readPrediction(s);
    assert.deepEqual(p.horses, [], s);
    assert.deepEqual(p.columns, {});
  }
});

test('合計が大きくずれた列は注意を出す', () => {
  const p = readPrediction(['馬番,馬名,勝率', ...names.map((n, i) => `${i + 1},${n},${win[i] * 1.5}`)].join('\n'));
  assert.match(p.warnings.join(), /勝率の合計が 150%/);
});

test('レースの特定: URL の 12 桁か、文章の日付・競馬場・R', () => {
  assert.equal(readRace('', 'https://aikeiba-blog.com/202606050712-2/').shortId, '202606050712');
  assert.equal(readRace('', 'https://example.com/2026/12/26/').shortId, null);
  assert.deepEqual(readRace('【中山１１Ｒ】ホープフルS 2026/12/26'), { shortId: null, track: 6, number: 11, date: '20261226' });
});
