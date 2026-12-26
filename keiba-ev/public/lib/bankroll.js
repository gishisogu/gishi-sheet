// 複利の賭け方。1 点の金額を「いまの資金の何 %」で決めるので、増えれば賭け金も増え、減れば自動で小さくなる。
//
// 割合は、過去の★(760点)を開催日ごとに引き直して 1 年分(250点)を 4,000 回試し、増え方と途中の落ち込みの釣り合いで選んだ。
// 複勝に 3% を超えて賭けると、増え方はほとんど変わらないのに、途中の落ち込みだけが大きくなる。
// 3連単は回収率では馬単に並ぶが、足しても増え方はほとんど変わらず、振れ幅が大きくなる。買うかどうかは選んでもらう。

export const PACES = {
  careful: { label: '控えめ', place: 0.01, exacta: 0, trifecta: 0 },
  normal: { label: '標準', place: 0.02, exacta: 0.005, trifecta: 0 },
  triple: { label: '標準+3連単', place: 0.02, exacta: 0.005, trifecta: 0.005 },
  bold: { label: '攻め', place: 0.03, exacta: 0.01, trifecta: 0 },
};

export const hundreds = (yen) => Math.max(0, Math.floor(yen / 100) * 100);

/** ★ 1 頭に賭ける額(円)。複勝は最低 100 円。馬単と3連単は、割合の額が足りなければ買わない。 */
export function stakesFor(funds, pace) {
  const { place, exacta, trifecta } = PACES[pace];
  return { place: Math.max(100, hundreds(funds * place)), exacta: hundreds(funds * exacta), trifecta: hundreds(funds * trifecta) };
}

/** 買い目 1 行に入っている組。num は 1着、others は 2着、thirds は 3着の馬(複勝は num だけ)。 */
export function combosOf({ num, others, thirds }) {
  if (!others) return [[num]];
  return others.flatMap((second) => (thirds ? thirds.filter((x) => x !== second).map((third) => [num, second, third]) : [[num, second]]));
}
export const pointsOf = (slip) => combosOf(slip).length;
export const costOf = (slips) => slips.reduce((n, x) => n + x.stake * pointsOf(x), 0);

/** 記録 1 件での資金の増減。結果が出るまでは、賭けた分だけ減ったものとする。 */
export const gainOf = ({ slips, result }) => (result ? result.slips.reduce((n, x) => n + x.back + x.refund, 0) : 0) - costOf(slips);

/** いまの資金。書き込んだ額(funds)に、そのあと(fundsAt から)に決めた★の損得を足す。except は、数えないレース。 */
export function fundsNow({ funds, fundsAt }, lives, except = null) {
  return Math.max(0, Object.entries(lives).reduce((n, [id, x]) => (id !== except && x.at >= fundsAt ? n + gainOf(x) : n), funds));
}
