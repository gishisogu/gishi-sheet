import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeEntities, decodeHtml, parseHtml, select, selectAll, tableGrid, textOf } from '../public/lib/html.js';

test('閉じタグの省略・コメント・script を含む HTML を読める', () => {
  const doc = parseHtml(`<!DOCTYPE html><title>A &amp; B</title><!-- <table><tr><td>x</td></tr></table> -->
    <script>if (a < b) document.write("<table>")</script>
    <ul><li>1<li>2<ul><li>2-1</ul><li>3</ul><p>段落<div>外</div>`);
  assert.equal(textOf(select(doc, 'title')), 'A & B');
  assert.equal(selectAll(doc, 'table').length, 0);
  assert.equal(select(doc, 'ul').children.filter((c) => c.tag === 'li').length, 3);
  assert.equal(select(doc, 'div').parent.tag, '#root');
});

test('セルの閉じタグが無い表、入れ子の表、結合セルを読める', () => {
  const doc = parseHtml(`<table id="a"><tr><th rowspan=2>枠<th>馬番<th colspan="2">率
    <tr><td>1<td>12.3%<td><table><tr><td>内側</td></tr></table></table>`);
  assert.deepEqual(tableGrid(select(doc, '#a')), [['枠', '馬番', '率', '率'], ['枠', '1', '12.3%', '内側']]);
});

test('セレクターはタグ・クラス・ID・属性・子孫に対応', () => {
  const doc = parseHtml('<div id="odds_list"><table class="basic tan3"><tr><td class="odds_tan"><b>3.0</b></td></tr></table></div><p class="tan3">x</p>');
  assert.equal(textOf(select(doc, '#odds_list table.tan3 td.odds_tan')), '3.0');
  assert.equal(selectAll(doc, '.tan3').length, 2);
  assert.equal(select(doc, 'p[class]').tag, 'p');
  assert.equal(select(doc, '.none'), null);
});

test('文字参照と属性の引用符', () => {
  assert.equal(decodeEntities('&#39340;&#x756A;&nbsp;&lt;1&gt; &unknown;'), '馬番 <1> &unknown;');
  assert.equal(textOf(parseHtml('<svg><path d="M0 0"/><path d="M1 1"/></svg>後ろ')), '後ろ');
  const a = select(parseHtml(`<a href='x?a=1&amp;b=2' onclick="return f('<b>');">次</a>`), 'a');
  assert.equal(a.attrs.href, 'x?a=1&b=2');
  assert.equal(a.attrs.onclick, "return f('<b>');");
  assert.equal(textOf(a), '次');
});

test('文字コードを見分けて読む', () => {
  const sjis = new Uint8Array([0x3c, 0x62, 0x3e, 0x94, 0x6e]); // <b>馬
  assert.equal(decodeHtml(sjis, 'Shift_JIS'), '<b>馬');
  assert.equal(decodeHtml(sjis, null, 'shift_jis'), '<b>馬');
  const meta = new Uint8Array([...new TextEncoder().encode('<meta http-equiv="Content-Type" content="text/html; charset=Shift_JIS">'), 0x94, 0x6e]);
  assert.match(decodeHtml(meta, '', 'utf-8'), /馬$/, 'ページ内の指定');
  assert.equal(decodeHtml(new TextEncoder().encode('馬'), 'unknown-charset'), '馬');
});
