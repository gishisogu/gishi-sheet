// 複利の賭け方。1 点の金額を「いまの資金の何 %」で決めるので、増えれば賭け金も増え、減れば自動で小さくなる。
//
// 割合は、過去の★(760点)を開催日ごとに引き直して 1 年分(250点)を 4,000 回試し、増え方と途中の落ち込みの釣り合いで選んだ。
// 複勝に 3% を超えて賭けると、増え方はほとんど変わらないのに、途中の落ち込みだけが大きくなる。

export const PACES = {
  careful: { label: '控えめ', place: 0.01, exacta: 0 },
  normal: { label: '標準', place: 0.02, exacta: 0.005 },
  bold: { label: '攻め', place: 0.03, exacta: 0.01 },
};

const hundreds = (yen) => Math.floor(yen / 100) * 100;

/** ★ 1 頭に賭ける額(円)。複勝は最低 100 円。馬単は、割合の額が 100 円に届かなければ買わない。 */
export const stakesFor = (funds, pace) => ({ place: Math.max(100, hundreds(funds * PACES[pace].place)), exacta: Math.max(0, hundreds(funds * PACES[pace].exacta)) });

export const pointsOf = (slip) => slip.others?.length ?? 1;
export const costOf = (slips) => slips.reduce((n, x) => n + x.stake * pointsOf(x), 0);

/** 記録 1 件での資金の増減。結果が出るまでは、賭けた分だけ減ったものとする。 */
export const gainOf = ({ slips, result }) => (result ? result.slips.reduce((n, x) => n + x.back + x.refund, 0) : 0) - costOf(slips);

/** いまの資金。書き込んだ額(funds)に、そのあと(fundsAt から)に決めた★の損得を足す。except は、数えないレース。 */
export function fundsNow({ funds, fundsAt }, lives, except = null) {
  return Math.max(0, Object.entries(lives).reduce((n, [id, x]) => (id !== except && x.at >= fundsAt ? n + gainOf(x) : n), funds));
}
