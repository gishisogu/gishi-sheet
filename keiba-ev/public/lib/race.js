// レースの識別。{ date: '20261226', track: 6, number: 11 } の 3 つで 1 レースに決まる。

export const TRACKS = ['札幌', '函館', '福島', '新潟', '東京', '中山', '中京', '京都', '阪神', '小倉'];

const pad = (n) => String(n).padStart(2, '0');
const valid = (r) => (r.track >= 1 && r.track <= 10 && r.number >= 1 && r.number <= 12 ? r : null);

/** 12 桁(年月日 + 競馬場 + レース番号)。JV-Link の速報系データの要求キーと同じ形。 */
export const raceId = (r) => `${r.date}${pad(r.track)}${pad(r.number)}`;
export function parseRaceId(id) {
  const m = /^(20\d{2}[01]\d[0-3]\d)(\d{2})(\d{2})$/.exec(id ?? '');
  return m && valid({ date: m[1], track: +m[2], number: +m[3] });
}

/** 予想サイトや netkeiba の URL にある 12 桁(年 + 競馬場 + 回 + 日 + レース番号)。日付は入っていない。 */
export function parseShortId(id) {
  const m = /^(20\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(id ?? '');
  return m && valid({ year: m[1], track: +m[2], meeting: +m[3], day: +m[4], number: +m[5] });
}

export const raceLabel = (r) => `${TRACKS[r.track - 1]}${r.number}R`;
export const sameRace = (a, b) => Boolean(a && b) && raceId(a) === raceId(b);
