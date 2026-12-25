// テスト用の予想ページ。本物と同じ骨組み(見出し「中山 1R」、2 行に分かれた表の見出し、3着内率の高い順)で、馬と数字は架空。
export const SITE = 'https://aikeiba-blog.com/';

/** races は [{ number, horses: [{ num, name, win, top3 }] }] */
export const blogPage = ({ day, track, races }) => `<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8" />
<title>【2026 AI予想】${day} ${track} 全レース 競馬予想  |  テストのAI競馬予想</title></head><body>
<div class="post_date_circle"><span class="day">25</span></div><time datetime="2026-12-25">2026年12月25日</time>
<h1 class="post_title">【2026 AI予想】${day} ${track} 全レース 競馬予想</h1><article>
${races.map(({ number, horses }) => `<h2>${track} ${number}R</h2><figure><img src="x.png" alt=""/></figure>
<table border="1" class="dataframe"><thead>
<tr style="text-align: right;"><th></th><th>馬名</th><th>騎手</th><th>三着内率</th><th>勝馬率</th><th>基準単勝オッズ</th><th>基準複勝下限オッズ</th></tr>
<tr><th>馬番</th><th></th><th></th><th></th><th></th><th></th><th></th></tr></thead><tbody>
${[...horses].sort((a, b) => b.top3 - a.top3).map((x) => `<tr><th>${x.num}</th><td>${x.name}</td><td>試験 太郎</td><td>${x.top3.toFixed(6)}</td><td>${x.win.toFixed(6)}</td><td>${(0.735 / x.win).toFixed(1)}</td><td>${(0.5 / x.top3).toFixed(1)}</td></tr>`).join('\n')}
</tbody></table>`).join('\n')}
</article><aside><a href="${SITE}202605010101-2/">【2026 AI予想】1月5日 東京 全レース 競馬予想</a></aside></body></html>`;

/** トップページ。posts は [{ url, title }] */
export const topPage = (posts) => `<!DOCTYPE html><html lang="ja"><head><title>テストのAI競馬予想</title></head><body>
<article><h2><a href="${SITE}about/">このブログの運用について</a></h2></article>
${posts.map(({ url, title }) => `<article><a href="${url}"><img src="x.png" alt="${title}"/></a><h2><a href="${url}" title="${title}">${title}</a></h2>
<a href="${url}" class="more_read">続きを読む</a></article>`).join('\n')}</body></html>`;
