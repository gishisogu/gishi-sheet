// 数字の見せ方。

export const comma = (n) => Math.round(n).toLocaleString('ja-JP');

/** オッズ。1 万倍以上は小数を省く。 */
export function formatOdds(o) {
  if (!(o > 0)) return '–';
  if (o >= 999999.9) return '99万超';
  return o >= 10000 ? comma(Math.floor(o)) : o.toLocaleString('ja-JP', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}
export const formatRange = (low, high) => `${formatOdds(low)}–${formatOdds(high)}`;

/** 確率。小さいほど桁を増やし、0 に見えないようにする。 */
export function formatProb(p) {
  if (!(p > 0)) return '0%';
  const x = p * 100;
  if (x >= 1) return `${x.toFixed(1)}%`;
  if (x >= 0.1) return `${x.toFixed(2)}%`;
  if (x >= 0.001) return `${x.toFixed(3)}%`;
  return '0.001%未満';
}
export const formatOnce = (p) => (p > 0 ? `約${comma(1 / p)}回に1回` : '当たらない見込み');

/** 期待値。100% で賭けた額と同じだけ戻る計算。 */
export const formatEv = (ev) => `${comma(Math.floor(ev * 100 + 1e-9))}%`;

export function formatDuration(ms) {
  const min = Math.floor(ms / 60000);
  if (min < 1) return '1分以内';
  if (min < 60) return `${min}分`;
  const h = Math.floor(min / 60);
  return h < 48 ? `${h}時間${min % 60 ? `${min % 60}分` : ''}` : `${Math.floor(h / 24)}日`;
}
