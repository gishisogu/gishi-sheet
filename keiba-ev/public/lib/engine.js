// 期待値の計算。画面にもテストにも依存しない純粋な計算だけを置く。
//
// 流れ:
//   予想(勝率・連対率・複勝率) → 1着,2着,3着の同時確率 → 各馬券の的中率 → 的中率 × オッズ = 期待値
//
// 全券種の的中率を 1 つの同時確率から出すので、券種どうしで矛盾しない。

export const TYPES = {
  win:      { label: '単勝',   rate: 0.8,   size: 1, ordered: false },
  place:    { label: '複勝',   rate: 0.8,   size: 1, ordered: false, range: true },
  bracket:  { label: '枠連',   rate: 0.775, size: 2, ordered: false },
  quinella: { label: '馬連',   rate: 0.775, size: 2, ordered: false },
  wide:     { label: 'ワイド', rate: 0.775, size: 2, ordered: false, range: true },
  exacta:   { label: '馬単',   rate: 0.75,  size: 2, ordered: true },
  trio:     { label: '3連複',  rate: 0.75,  size: 3, ordered: false },
  trifecta: { label: '3連単',  rate: 0.725, size: 3, ordered: true },
};
export const TYPE_KEYS = Object.keys(TYPES);

// 1着の強さを p とするとき、2着争いでは p^lambda、3着争いでは p^tau を強さに使う。
// 1.0 / 1.0 は Harville 式で、人気馬の 2着・3着を過大評価することが知られている。
// 日本のデータに最も合うとされる Stern モデル(形状 4)を近似すると 0.88 / 0.82 になる。
export const STERN4 = { lambda: 0.88, tau: 0.82 };

const EPS = 1e-9;
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const normalize = (xs) => {
  const total = sum(xs);
  return total > 0 ? xs.map((x) => x / total) : xs.map(() => 0);
};

/** 合計が total になるように、ロジットを一律にずらす(各値は 0〜1 のまま)。 */
export function shiftToTotal(probs, total) {
  const live = probs.filter((p) => p > 0).length;
  if (live <= total) return probs.map((p) => (p > 0 ? 1 - EPS : 0));
  const logit = probs.map((p) => {
    if (p <= 0) return -Infinity;
    const q = Math.min(p, 1 - 1e-6);
    return Math.log(q / (1 - q));
  });
  const at = (c) => logit.map((l) => (l === -Infinity ? 0 : 1 / (1 + Math.exp(-l - c))));
  let lo = -40;
  let hi = 40;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (sum(at(mid)) < total) lo = mid;
    else hi = mid;
  }
  return at((lo + hi) / 2);
}

/** 2着になる確率。p = 1着の確率、a = 2着争いの強さ。 */
function secondProbs(p, a) {
  const total = sum(a);
  return a.map((aj, j) => {
    let w = 0;
    for (let i = 0; i < p.length; i++) {
      if (i !== j && p[i] > 0) w += p[i] / Math.max(total - a[i], 1e-300);
    }
    return aj * w;
  });
}

/** 3着になる確率。b = 3着争いの強さ。 */
function thirdProbs(p, a, b) {
  const n = p.length;
  const A = sum(a);
  const B = sum(b);
  const out = new Array(n).fill(0);
  let all = 0;
  const excluded = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    if (!p[i]) continue;
    for (let j = 0; j < n; j++) {
      if (j === i || !a[j]) continue;
      const w = (p[i] * a[j]) / Math.max(A - a[i], 1e-300) / Math.max(B - b[i] - b[j], 1e-300);
      all += w;
      excluded[i] += w;
      excluded[j] += w;
    }
  }
  for (let k = 0; k < n; k++) out[k] = b[k] * (all - excluded[k]);
  return out;
}

/** 目標の確率に合うまで強さを掛け算で調整する(Plackett-Luce の MM 法)。 */
function fitStrength(target, predict, start, damping = 1) {
  let x = start.map((v, i) => (target[i] > 0 ? Math.max(v, 1e-12) : 0));
  for (let iter = 0; iter < 2000; iter++) {
    const got = predict(x);
    let worst = 0;
    x = x.map((v, i) => {
      if (!v) return 0;
      worst = Math.max(worst, Math.abs(got[i] - target[i]));
      return v * Math.pow(target[i] / Math.max(got[i], 1e-300), damping);
    });
    x = normalize(x);
    if (worst < 1e-9) break;
  }
  return x;
}

const power = (xs, e) => xs.map((x) => (x > 0 ? Math.pow(x, e) : 0));

/**
 * 予想の確率から着順モデル(1着・2着・3着それぞれの強さ)を作る。
 * win / top2 / top3 は馬ごとの確率の配列。無いものは null。
 */
export function stageStrengths({ win, top2, top3 }, { lambda, tau } = STERN4) {
  if (!win && !top2 && !top3) throw new Error('勝率・連対率・複勝率のどれも無いので計算できません');
  const notes = [];
  const w = win && normalize(win.map((x) => Math.max(0, x)));
  const t2 = top2 && shiftToTotal(top2, 2);
  const t3 = top3 && shiftToTotal(top3, 3);

  // 勝率 > 連対率 のような矛盾があれば、わずかな確率だけ残して続ける。
  const difference = (hi, lo, total, label) => {
    let broken = 0;
    const d = hi.map((h, i) => {
      if (h <= 0) return 0;
      if (h - lo[i] < 1e-4) {
        if (h - lo[i] < -0.005) broken++;
        return 1e-4;
      }
      return h - lo[i];
    });
    if (broken) notes.push(`${label}の数字が逆転している馬が${broken}頭います`);
    const scale = total / sum(d);
    return d.map((x) => x * scale);
  };

  if (w && t2) {
    const p = w;
    const a = fitStrength(difference(t2, p, 1, '勝率と連対率'), (x) => secondProbs(p, x), power(p, lambda));
    const b = t3
      ? fitStrength(difference(t3, t2, 1, '連対率と複勝率'), (x) => thirdProbs(p, a, x), power(a, tau / lambda))
      : normalize(power(a, tau / lambda));
    return { p, a, b, notes };
  }
  if (w && t3) {
    const p = w;
    const stages = (c) => [power(c, lambda), power(c, tau)];
    const c = fitStrength(difference(t3, p, 2, '勝率と複勝率'), (x) => {
      const [a, b] = stages(x);
      const s = secondProbs(p, a);
      const t = thirdProbs(p, a, b);
      return s.map((v, i) => v + t[i]);
    }, p, 0.8);
    const [a, b] = stages(c);
    return { p, a: normalize(a), b: normalize(b), notes };
  }
  if (w) return { p: w, a: normalize(power(w, lambda)), b: normalize(power(w, tau)), notes };

  // 勝率が無いときは、連対率か複勝率に合う「地力」を求めて勝率も推定する。
  const target = t3 ?? t2;
  const c = fitStrength(target, (x) => {
    const a = power(x, lambda);
    const s = secondProbs(x, a);
    if (!t3) return x.map((v, i) => v + s[i]);
    const t = thirdProbs(x, a, power(x, tau));
    return x.map((v, i) => v + s[i] + t[i]);
  }, normalize(target), 0.8);
  if (t2 && t3) return stageStrengths({ win: c, top2, top3 }, { lambda, tau });
  return { p: c, a: normalize(power(c, lambda)), b: normalize(power(c, tau)), notes };
}

/** 1着 i・2着 j・3着 k の同時確率。添字は i*n*n + j*n + k。 */
export function jointFromStages({ p, a, b }) {
  const n = p.length;
  const A = sum(a);
  const B = sum(b);
  const joint = new Float64Array(n * n * n);
  for (let i = 0; i < n; i++) {
    if (!p[i]) continue;
    for (let j = 0; j < n; j++) {
      if (j === i || !a[j]) continue;
      const pij = (p[i] * a[j]) / Math.max(A - a[i], 1e-300);
      const rest = Math.max(B - b[i] - b[j], 1e-300);
      for (let k = 0; k < n; k++) {
        if (k !== i && k !== j) joint[(i * n + j) * n + k] = (pij * b[k]) / rest;
      }
    }
  }
  return joint;
}

/** 予想と市場を幾何平均で混ぜる。weight=0 は予想そのまま、1 は市場そのまま。 */
export function blendJoint(model, market, weight) {
  if (!weight || !market) return model;
  const out = new Float64Array(model.length);
  let total = 0;
  for (let x = 0; x < model.length; x++) {
    if (model[x] > 0 && market[x] > 0) {
      out[x] = Math.pow(model[x], 1 - weight) * Math.pow(market[x], weight);
      total += out[x];
    }
  }
  for (let x = 0; x < out.length; x++) out[x] /= total;
  return out;
}

/** 同時確率を、券種ごとの的中率を引ける形にまとめる。 */
export function summarize(joint, n) {
  const first = new Array(n).fill(0);
  const second = new Array(n).fill(0);
  const third = new Array(n).fill(0);
  const exacta = new Float64Array(n * n);
  const both = new Float64Array(n * n); // 2頭とも3着以内
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      for (let k = 0; k < n; k++) {
        const x = joint[(i * n + j) * n + k];
        if (!x) continue;
        first[i] += x;
        second[j] += x;
        third[k] += x;
        exacta[i * n + j] += x;
        both[i * n + j] += x;
        both[j * n + i] += x;
        both[i * n + k] += x;
        both[k * n + i] += x;
        both[j * n + k] += x;
        both[k * n + j] += x;
      }
    }
  }
  const top2 = first.map((x, i) => x + second[i]);
  const top3 = top2.map((x, i) => x + third[i]);
  const trio = (i, j, k) => {
    const at = (x, y, z) => joint[(x * n + y) * n + z];
    return at(i, j, k) + at(i, k, j) + at(j, i, k) + at(j, k, i) + at(k, i, j) + at(k, j, i);
  };
  return { n, joint, first, second, third, top2, top3, exacta, both, trio };
}

/** 単勝オッズが示す市場の勝率(控除率を除いて合計 1 にしたもの)。 */
export function marketWin(winOdds, numbers) {
  return normalize(numbers.map((num) => {
    const o = winOdds?.[num];
    return o > 0 ? 1 / o : 0;
  }));
}

function minimize(fn, lo, hi) {
  const g = (Math.sqrt(5) - 1) / 2;
  let a = lo;
  let b = hi;
  let c = b - g * (b - a);
  let d = a + g * (b - a);
  let fc = fn(c);
  let fd = fn(d);
  for (let i = 0; i < 40; i++) {
    if (fc < fd) { b = d; d = c; fd = fc; c = b - g * (b - a); fc = fn(c); }
    else { a = c; c = d; fc = fd; d = a + g * (b - a); fd = fn(d); }
  }
  return (a + b) / 2;
}

/**
 * 3連単オッズから、この レースの市場が 2着・3着をどう見ているか(lambda, tau)を推定する。
 * 着順のつながり方を市場にそろえると、期待値の差が「予想と市場の見立ての差」だけから出る。
 */
export function fitDiscount(trifectaOdds, numbers) {
  const n = numbers.length;
  const first = new Array(n).fill(0);
  const second = new Array(n).fill(0);
  const third = new Array(n).fill(0);
  let seen = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      for (let k = 0; k < n; k++) {
        if (i === j || j === k || i === k) continue;
        const o = trifectaOdds?.[`${numbers[i]}-${numbers[j]}-${numbers[k]}`];
        if (!(o > 0)) continue;
        seen++;
        first[i] += 1 / o;
        second[j] += 1 / o;
        third[k] += 1 / o;
      }
    }
  }
  if (n < 5 || seen < n * (n - 1) * (n - 2) * 0.95) return null;
  const p = normalize(first);
  const s = normalize(second);
  const t = normalize(third);
  if (p.some((x) => x <= 0)) return null;
  const gap = (want, got) => sum(want.map((x, i) => (x > 0 ? x * Math.log(x / Math.max(got[i], 1e-300)) : 0)));
  const lambda = minimize((l) => gap(s, secondProbs(p, power(p, l))), 0.4, 1.4);
  const a = power(p, lambda);
  const tau = minimize((u) => gap(t, thirdProbs(p, a, power(p, u))), 0.3, 1.4);
  return { lambda, tau };
}

/** JRA の枠番の割り当て(9頭以上は外の枠から 2頭、17頭以上は外の枠から 3頭)。 */
export function frameOf(num, count) {
  if (count <= 8) return num;
  const sizes = new Array(8).fill(1);
  for (let extra = count - 8, f = 7; extra > 0; extra--, f = f === 0 ? 7 : f - 1) sizes[f]++;
  let last = 0;
  for (let f = 0; f < 8; f++) {
    last += sizes[f];
    if (num <= last) return f + 1;
  }
  return 8;
}

/** 複勝の払い戻し対象。7頭以下は 2着まで。 */
export const placeCount = (listed) => (listed >= 8 ? 3 : 2);

// 複勝・ワイドの払戻は「一緒に来た馬」の人気で変わる。JRA の計算式
//   倍率 = R × (W + (1 − 当たり票の合計) / 当たりの数) / W   (W は自分の票の割合)
// は「他の当たり票の合計」について一次式なので、表示される下限〜上限の間を
// 当たり票の期待値で内分すれば、的中したときの平均的な倍率になる。
export const shareWeight = (low, high, rate, winners) =>
  1 / Math.max((winners * ((low + high) / 2)) / rate - (winners - 1), 0.05);

function interpolate(low, high, expected, least, most) {
  if (!(most > least)) return low;
  const t = Math.min(1, Math.max(0, (expected - least) / (most - least)));
  return high - (high - low) * t;
}

function placePayouts(odds, numbers, prob, winners) {
  const n = numbers.length;
  const w = normalize(numbers.map((num) => {
    const o = odds?.[num];
    return o ? shareWeight(o[0], o[1], TYPES.place.rate, winners) : 0;
  }));
  const together = winners === 3
    ? (i, j) => prob.both[i * n + j]
    : (i, j) => prob.exacta[i * n + j] + prob.exacta[j * n + i];
  const placed = winners === 3 ? prob.top3 : prob.top2;
  return numbers.map((num, i) => {
    const o = odds?.[num];
    if (!o) return null;
    const others = w.filter((_, j) => j !== i).sort((x, y) => x - y);
    const least = sum(others.slice(0, winners - 1));
    const most = sum(others.slice(-(winners - 1)));
    if (!placed[i]) return o[0];
    let expected = 0;
    for (let j = 0; j < n; j++) if (j !== i) expected += (w[j] * together(i, j)) / placed[i];
    return interpolate(o[0], o[1], expected, least, most);
  });
}

function widePayouts(odds, numbers, prob) {
  const n = numbers.length;
  const v = new Float64Array(n * n);
  let total = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const o = odds?.[`${numbers[i]}-${numbers[j]}`];
      if (!o) continue;
      const x = shareWeight(o[0], o[1], TYPES.wide.rate, 3);
      v[i * n + j] = x;
      v[j * n + i] = x;
      total += x;
    }
  }
  return (i, j) => {
    const o = odds?.[`${numbers[i]}-${numbers[j]}`];
    if (!o) return null;
    const hit = prob.both[i * n + j];
    if (!hit || !total) return o[0];
    let least = Infinity;
    let most = 0;
    let expected = 0;
    for (let k = 0; k < n; k++) {
      if (k === i || k === j) continue;
      const others = v[i * n + k] + v[j * n + k];
      least = Math.min(least, others);
      most = Math.max(most, others);
      expected += (others * prob.trio(i, j, k)) / hit;
    }
    return interpolate(o[0], o[1], expected, least, most);
  };
}

/** ケリー基準で賭けたときの資金の成長率。当たりやすさと期待値の両方が高いほど大きい。 */
export function growthRate(prob, odds) {
  const edge = prob * odds - 1;
  if (!(edge > 0) || odds <= 1) return 0;
  const f = edge / (odds - 1);
  return prob * Math.log(1 + f * (odds - 1)) + (1 - prob) * Math.log(1 - Math.min(f, 1 - EPS));
}

/**
 * 全券種・全組み合わせの期待値を計算する。
 *
 * horses: [{ num, frame, win, top2, top3, scratched }]  予想(0〜1)。無い値は null
 * odds:   { win: {"1": 7.7}, place: {"1": [2.0, 3.0]}, trifecta: {"1-2-3": 355.7}, ... }
 * options:
 *   discount     { lambda, tau } 固定するとき。省略時は 3連単オッズから推定
 *   marketWeight 市場の見立てを混ぜる割合(0〜1)
 *   rangeOdds    'expected' | 'low'  複勝・ワイドの倍率の扱い
 *   types        計算する券種(省略時は全券種)
 */
export function evaluate(horses, odds, options = {}) {
  const { types = TYPE_KEYS } = options;
  const listed = horses.length;
  const live = horses.filter((h) => !h.scratched);
  const numbers = live.map((h) => h.num);
  const n = numbers.length;
  if (n < 3) throw new Error('出走馬が3頭未満なので計算できません');
  const column = (key) => {
    const values = live.map((h) => h[key]);
    if (values.every((v) => v == null)) return null;
    return values.map((v) => (v == null ? 0 : v));
  };
  const input = { win: column('win'), top2: column('top2'), top3: column('top3') };
  const fitted = options.discount ? null : fitDiscount(odds.trifecta, numbers);
  const discount = options.discount ?? fitted ?? STERN4;
  const stages = stageStrengths(input, discount);
  const market = marketWin(odds.win, numbers);
  const hasMarket = market.some((x) => x > 0);
  let joint = jointFromStages(stages);
  if (options.marketWeight > 0 && hasMarket) {
    const marketJoint = jointFromStages(stageStrengths({ win: market }, discount));
    joint = blendJoint(joint, marketJoint, options.marketWeight);
  }
  const prob = summarize(joint, n);
  const winners = placeCount(listed);
  const frames = live.map((h) => h.frame ?? frameOf(h.num, listed));
  const useLow = options.rangeOdds === 'low';

  const bets = [];
  const counts = Object.fromEntries(TYPE_KEYS.map((k) => [k, 0]));
  const add = (type, nums, p, value, low, high) => {
    counts[type]++;
    if (!(value > 0)) return;
    bets.push({
      type,
      key: nums.join('-'),
      nums,
      prob: p,
      odds: value,
      low,
      high,
      ev: p * value,
      fair: p > 0 ? 1 / p : Infinity,
      growth: growthRate(p, value),
    });
  };

  const placed = placePayouts(odds.place, numbers, prob, winners);
  const wide = widePayouts(odds.wide, numbers, prob);
  // 発売の有無は券種ごとに 1 回だけ調べる(3連単は 4,896 通りあるのでループ内で数えない)
  const onSale = Object.fromEntries(TYPE_KEYS.map((type) => [type, types.includes(type) && Object.keys(odds[type] ?? {}).length > 0]));

  for (let i = 0; i < n; i++) {
    if (onSale.win) add('win', [numbers[i]], prob.first[i], odds.win[numbers[i]]);
    if (onSale.place) {
      const o = odds.place[numbers[i]];
      add('place', [numbers[i]], winners === 3 ? prob.top3[i] : prob.top2[i], o && (useLow ? o[0] : placed[i]), o?.[0], o?.[1]);
    }
  }
  if (onSale.bracket) {
    const byFrame = new Map();
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const [a, b] = [frames[i], frames[j]].sort((x, y) => x - y);
        const key = `${a}-${b}`;
        byFrame.set(key, (byFrame.get(key) ?? 0) + prob.exacta[i * n + j] + prob.exacta[j * n + i]);
      }
    }
    for (const [key, p] of byFrame) add('bracket', key.split('-').map(Number), p, odds.bracket[key]);
  }
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const pair = [numbers[i], numbers[j]];
      const key = pair.join('-');
      if (onSale.exacta) add('exacta', pair, prob.exacta[i * n + j], odds.exacta[key]);
      if (i < j) {
        if (onSale.quinella) add('quinella', pair, prob.exacta[i * n + j] + prob.exacta[j * n + i], odds.quinella[key]);
        if (onSale.wide) {
          const o = odds.wide[key];
          add('wide', pair, prob.both[i * n + j], o && (useLow ? o[0] : wide(i, j)), o?.[0], o?.[1]);
        }
      }
      for (let k = 0; k < n; k++) {
        if (k === i || k === j) continue;
        const three = [numbers[i], numbers[j], numbers[k]];
        if (onSale.trifecta) add('trifecta', three, joint[(i * n + j) * n + k], odds.trifecta[three.join('-')]);
        if (i < j && j < k && onSale.trio) add('trio', three, prob.trio(i, j, k), odds.trio[three.join('-')]);
      }
    }
  }

  return {
    bets,
    counts,
    total: sum(Object.values(counts)),
    discount: { ...discount, source: options.discount ? 'fixed' : fitted ? 'market' : 'stern4' },
    placeCount: winners,
    notes: stages.notes,
    horses: live.map((h, i) => ({
      num: h.num,
      win: prob.first[i],
      top2: prob.top2[i],
      top3: prob.top3[i],
      market: hasMarket ? market[i] : null,
    })),
  };
}
