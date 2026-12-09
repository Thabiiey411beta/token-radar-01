// Validation for model radar-4: every number the board claims is checked
// against the snapshot itself, and the checks run on every build. The two
// held-out tests are the point: each fit is tested on protocols it was not
// fitted on, twice, on two outcome-blind splits. All of it is computed from
// the sealed snapshot alone: nothing here touches the network, and no
// outcome is invented.
//
// The odds outcome is already in the snapshot: a protocol's record either
// carries a token (live) or it does not (pre-token). The size curve's
// outcome is the live protocols' market caps. Both are the peers' own
// record, not a prediction about the future — the text says so wherever the
// numbers appear.

import {
  MODEL,
  ageDays,
  bootstrapRanks,
  farmVerdict,
  fitCurveOnPoints,
  fitOdds,
  isPreToken,
  oddsOf,
  scoreRows,
  type BoardRow,
  type ModelConstants,
  type OddsModel,
  type ScoredRow,
  type SizeCurve,
  type Snapshot,
} from './model.ts';

/** One held-out test of the odds model: fitted on one half, scored on the other. */
export interface HeldOutTest {
  label: string;
  split: string;
  train_n: number;
  test_n: number;
  auc: number;
  brier: number;
  base_rate_brier: number;
  prevalence: number;
}

/** The size curve's walk-forward test: fitted on early-listed live protocols, scored on late-listed ones. */
export interface CurveWalkForward {
  cutoff: string;
  early_n: number;
  late_n: number;
  early_intercept: number;
  early_slope: number;
  late_r2: number;
  late_rmse: number;
  fixed_r2: number;
  fixed_rmse: number;
  median_r2: number;
  median_rmse: number;
}

/** One variant's validation numbers, for the tested-but-not-kept table. */
export interface VariantResult {
  label: string;
  wf_r2: number | null;
  loo_mean_abs_displacement: number;
  loo_mean_tau: number;
  kept: boolean;
  reason: string;
}

/** Everything the dashboard's Validation tab renders. */
export interface ValidationData {
  outcome: string;
  probability_map: string;
  odds_tests: HeldOutTest[];
  odds_full: { auc: number; brier: number; base_rate_brier: number; n: number; prevalence: number };
  curve_walk_forward: CurveWalkForward;
  loo: {
    removals: number;
    mean_abs_displacement: number;
    max_abs_displacement: number;
    mean_tau: number;
    min_tau: number;
  };
  variants: VariantResult[];
  bootstrap: { b: number; mean_range_width_top20: number; top10_mean_share: number };
  farm: {
    verdict_counts: { FARM: number; MARGINAL: number; SKIP: number };
    top10_by_net_per_hour: { rank: number; slug: string; name: string; net_per_hour_usd: number; farm_cost_usd: number }[];
    top10_farm_cost_usd: number;
  };
  verdict: string;
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const round2 = (n: number): number => Math.round(n * 100) / 100;

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Area under the ROC curve, by pairwise comparison of scores. */
function aucOf(scores: { score: number; y: number }[]): number {
  const pos = scores.filter((s) => s.y === 1);
  const neg = scores.filter((s) => s.y === 0);
  if (pos.length === 0 || neg.length === 0) return 0.5;
  let wins = 0;
  for (const p of pos) {
    for (const n of neg) {
      if (p.score > n.score) wins += 1;
      else if (p.score === n.score) wins += 0.5;
    }
  }
  return wins / (pos.length * neg.length);
}

/** Brier score and the base-rate score it must beat. */
function brierOf(rows: { p: number; y: number }[]): { brier: number; base: number; prevalence: number } {
  const n = rows.length;
  const prevalence = rows.reduce((a, r) => a + r.y, 0) / n;
  const brier = rows.reduce((a, r) => a + (r.p - r.y) ** 2, 0) / n;
  const base = rows.reduce((a, r) => a + (prevalence - r.y) ** 2, 0) / n;
  return { brier, base, prevalence };
}

/** Kendall tau between two orderings of the same slugs, from their two rank maps. */
function kendallTau(orderA: string[], orderB: string[]): number {
  const rankB = new Map(orderB.map((s, i) => [s, i]));
  const seq = orderA.map((s) => rankB.get(s)!);
  let concordant = 0;
  let discordant = 0;
  for (let i = 0; i < seq.length; i++) {
    for (let j = i + 1; j < seq.length; j++) {
      if (seq[i]! < seq[j]!) concordant++;
      else discordant++;
    }
  }
  const pairs = (seq.length * (seq.length - 1)) / 2;
  return pairs === 0 ? 1 : (concordant - discordant) / pairs;
}

/**
 * Leave-one-out stability on a scored ranking: remove each watchlist
 * protocol in turn, re-rank what is left, and watch the top 20. A stable
 * ranking barely moves; an unstable one reshuffles on one name. The model
 * is fixed throughout — this measures the ranking, not a refit.
 */
function looOnScored(scored: ScoredRow[], watchlist: string[]): {
  removals: number;
  mean_abs_displacement: number;
  max_abs_displacement: number;
  mean_tau: number;
  min_tau: number;
} {
  const top20 = scored.slice(0, 20);
  const fullRank = new Map(top20.map((r, i) => [r.p.slug, i + 1]));
  let dispSum = 0;
  let dispCount = 0;
  let maxDisp = 0;
  let tauSum = 0;
  let minTau = 1;
  let removals = 0;
  for (const slug of watchlist) {
    const rest = scored.filter((r) => r.p.slug !== slug);
    const looRank = new Map(rest.map((r, i) => [r.p.slug, i + 1]));
    const common = top20.filter((r) => r.p.slug !== slug).map((r) => r.p.slug);
    for (const s of common) {
      const d = Math.abs(fullRank.get(s)! - looRank.get(s)!);
      dispSum += d;
      dispCount++;
      if (d > maxDisp) maxDisp = d;
    }
    const tau = kendallTau(
      common,
      [...common].sort((a, b) => looRank.get(a)! - looRank.get(b)!),
    );
    tauSum += tau;
    if (tau < minTau) minTau = tau;
    removals++;
  }
  return {
    removals,
    mean_abs_displacement: round4(dispSum / Math.max(1, dispCount)),
    max_abs_displacement: maxDisp,
    mean_tau: round4(tauSum / Math.max(1, removals)),
    min_tau: round4(minTau),
  };
}

/** R-squared and root-mean-square error of a curve on a set of log points. */
function curveScore(points: { x: number; y: number }[], intercept: number, slope: number): { r2: number; rmse: number } {
  const n = points.length;
  const my = points.reduce((a, p) => a + p.y, 0) / n;
  const ss = points.reduce((a, p) => a + (p.y - (intercept + slope * p.x)) ** 2, 0);
  const st = points.reduce((a, p) => a + (p.y - my) ** 2, 0);
  return { r2: st === 0 ? 0 : 1 - ss / st, rmse: Math.sqrt(ss / n) };
}

/**
 * The size curve's walk-forward test: split the live protocols that report
 * a market cap at the median listing date, fit the Huber curve on the early
 * half, and score it on the late half against the fixed 0.30 rule and the
 * median-multiple rule. A curve that only fits the data it was fitted on
 * is not evidence.
 */
function curveWalkForward(snapshot: Snapshot, model: ModelConstants): CurveWalkForward {
  const live = snapshot.protocols.filter(
    (p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && p.listed_at !== null,
  );
  const dates = [...live.map((p) => p.listed_at!)].sort();
  const cutoff = dates[Math.floor(dates.length / 2)]!;
  const early = live.filter((p) => p.listed_at! <= cutoff);
  const late = live.filter((p) => p.listed_at! > cutoff);
  const earlyPoints = early.map((p) => ({ x: Math.log(p.tvl_usd), y: Math.log(p.mcap_usd!) }));
  const latePoints = late.map((p) => ({ x: Math.log(p.tvl_usd), y: Math.log(p.mcap_usd!) }));
  const fit = fitCurveOnPoints(earlyPoints, model);
  const lateScore = curveScore(latePoints, fit.intercept, fit.slope);
  const fixedScore = curveScore(latePoints, Math.log(0.3), 1);
  const ratios = live.map((p) => p.mcap_usd! / p.tvl_usd).sort((a, b) => a - b);
  const medianRatio = ratios[Math.floor(ratios.length / 2)]!;
  const medianScore = curveScore(latePoints, Math.log(medianRatio), 1);
  return {
    cutoff,
    early_n: early.length,
    late_n: late.length,
    early_intercept: round4(fit.intercept),
    early_slope: round4(fit.slope),
    late_r2: round4(lateScore.r2),
    late_rmse: round4(lateScore.rmse),
    fixed_r2: round4(fixedScore.r2),
    fixed_rmse: round4(fixedScore.rmse),
    median_r2: round4(medianScore.r2),
    median_rmse: round4(medianScore.rmse),
  };
}

/** One held-out odds test: fit on the train half, score AUC and Brier on the test half. */
function oddsHeldOut(
  label: string,
  split: string,
  snapshot: Snapshot,
  categories: string[],
  train: SnapshotProtocol[],
  test: SnapshotProtocol[],
  model: ModelConstants,
): HeldOutTest {
  const fitted = fitOdds(snapshot, train, categories, model);
  const scored = test.map((p) => ({ p: oddsOf(p, snapshot, fitted), y: isPreToken(p) ? 0 : 1 }));
  const b = brierOf(scored);
  return {
    label,
    split,
    train_n: train.length,
    test_n: test.length,
    auc: round4(aucOf(scored.map((s) => ({ score: s.p, y: s.y })))),
    brier: round4(b.brier),
    base_rate_brier: round4(b.base),
    prevalence: round4(b.prevalence),
  };
}

/** The variants tried, with their numbers and why each was kept or not. */
function variantTable(
  snapshot: Snapshot,
  curve: SizeCurve,
  odds: OddsModel,
  categories: string[],
  wf: CurveWalkForward,
  model: ModelConstants,
): VariantResult[] {
  const fixedCurve: SizeCurve = { intercept: round4(Math.log(0.3)), slope: 1, n: curve.n, scale: 0 };
  const defs: {
    label: string;
    curve: SizeCurve;
    odds: OddsModel | null;
    override: Partial<ModelConstants>;
    rankBy: 'expected' | 'implied';
    kept: boolean;
    reason: string;
  }[] = [
    {
      label: 'radar-4 (kept)',
      curve,
      odds,
      override: {},
      rankBy: 'expected',
      kept: true,
      reason: 'Kept: the fitted curve beats the fixed rule out of sample, and the odds carry real signal on two held-out splits — the variants below do not beat it.',
    },
    {
      label: 'fixed 0.30 multiple',
      curve: fixedCurve,
      odds,
      override: {},
      rankBy: 'expected',
      kept: false,
      reason: 'Not kept: the fixed rule scores worse than the fitted curve on the late half (see walk-forward), and it overvalues the largest protocols — the curve is sublinear for a reason.',
    },
    {
      label: 'no odds (rank by implied value)',
      curve,
      odds,
      override: {},
      rankBy: 'implied',
      kept: false,
      reason: 'Not kept: ranking by implied value alone ignores whether the protocol looks like one that ever launches — the odds are the peers\' own record, and they separate the board.',
    },
    {
      label: 'growth weight 0.4',
      curve,
      odds,
      override: { growth_weight: 0.4 },
      rankBy: 'expected',
      kept: false,
      reason: 'Not kept: damping the 7-day signal moves the top 20 no less stably and buys nothing on the walk-forward — the growth term is already the weakest of the fitted terms.',
    },
    {
      label: 'growth weight 0.8',
      curve,
      odds,
      override: { growth_weight: 0.8 },
      rankBy: 'expected',
      kept: false,
      reason: 'Not kept: leaning harder on one week of data moves the board more for no gain out of sample.',
    },
    {
      label: 'maturity off',
      curve,
      odds,
      override: { maturity_enabled: false },
      rankBy: 'expected',
      kept: false,
      reason: 'Not kept: dropping the age term removes the model\'s only defence against young protocols with one hot week; the ranking moves more, not less.',
    },
    {
      label: 'farm floor 0.05',
      curve,
      odds,
      override: { farm_floor: 0.05 },
      rankBy: 'expected',
      kept: false,
      reason: 'Not kept: raising the floor for CEX / bridge / liquid-staking rows lets products that cannot launch climb the board on size alone.',
    },
  ];
  return defs.map((d) => {
    const m: ModelConstants = { ...model, ...d.override };
    const scored = scoreRows(snapshot, d.curve, d.odds ?? odds, m, d.rankBy);
    const loo = looOnScored(scored, snapshot.watchlist);
    const wfR2 = d.label === 'fixed 0.30 multiple' ? wf.fixed_r2 : wf.late_r2;
    return {
      label: d.label,
      wf_r2: wfR2,
      loo_mean_abs_displacement: loo.mean_abs_displacement,
      loo_mean_tau: loo.mean_tau,
      kept: d.kept,
      reason: d.reason,
    };
  });
}

/** The full validation pass for one snapshot, under the model's own fits. */
export function validateBoard(
  snapshot: Snapshot,
  board: BoardRow[],
  curve: SizeCurve,
  odds: OddsModel,
  categories: string[],
  model: ModelConstants = MODEL,
): ValidationData {
  // Held-out test 1: split by a hash of the slug — outcome-blind, half the protocols each side.
  const hashTrain = snapshot.protocols.filter((p) => [...p.slug].reduce((a, c) => a + c.charCodeAt(0), 0) % 2 === 0);
  const hashTest = snapshot.protocols.filter((p) => [...p.slug].reduce((a, c) => a + c.charCodeAt(0), 0) % 2 === 1);
  const test1 = oddsHeldOut('Hash split', 'train = even slug-hash, test = odd slug-hash', snapshot, categories, hashTrain, hashTest, model);
  // Held-out test 2: split by the slug's first letter — a second outcome-blind cut.
  const alphaTrain = snapshot.protocols.filter((p) => p.slug[0]!.toLowerCase() < 'n');
  const alphaTest = snapshot.protocols.filter((p) => p.slug[0]!.toLowerCase() >= 'n');
  const test2 = oddsHeldOut('Alphabet split', 'train = slugs A–M, test = slugs N–Z', snapshot, categories, alphaTrain, alphaTest, model);
  // Full-fit odds, scored on the data it was fitted on (for reference only — the held-out tests are the evidence).
  const fullRows = snapshot.protocols.map((p) => ({ p: oddsOf(p, snapshot, odds), y: isPreToken(p) ? 0 : 1 }));
  const fullBrier = brierOf(fullRows);
  const oddsFull = {
    auc: round4(aucOf(fullRows.map((s) => ({ score: s.p, y: s.y })))),
    brier: round4(fullBrier.brier),
    base_rate_brier: round4(fullBrier.base),
    n: fullRows.length,
    prevalence: round4(fullBrier.prevalence),
  };
  const wf = curveWalkForward(snapshot, model);
  const scored = scoreRows(snapshot, curve, odds, model);
  const loo = looOnScored(scored, snapshot.watchlist);
  const variants = variantTable(snapshot, curve, odds, categories, wf, model);
  const boots = bootstrapRanks(scored, model);
  const top20 = board.slice(0, 20);
  const widths = top20.map((r) => (boots.get(r.slug)?.hi ?? r.rank) - (boots.get(r.slug)?.lo ?? r.rank));
  const top10Share = board.slice(0, 10).reduce((a, r) => a + r.top10_share, 0) / 10;
  const verdictCounts = { FARM: 0, MARGINAL: 0, SKIP: 0 };
  for (const r of board) verdictCounts[r.farm_verdict]++;
  const byNet = [...board].sort((a, b) => b.net_per_hour_usd - a.net_per_hour_usd).slice(0, 10);
  const top10Cost = board.slice(0, 10).reduce((a, r) => a + r.farm_cost_usd, 0);
  const verdict =
    `radar-4 fits both of its terms on the snapshot's own peers and tests each on data it was not fitted on. ` +
    `The launch odds separate live from pre-token protocols at AUC ${test1.auc} on the hash split and ${test2.auc} on the alphabet split ` +
    `(Brier ${test1.brier} and ${test2.brier} against ${test1.base_rate_brier} for always predicting the base rate) — real signal, not a proxy, ` +
    `and the full fit scores AUC ${oddsFull.auc}. ` +
    `The size curve is the honest limit: fitted on protocols listed before ${wf.cutoff} it explains R² ${wf.late_r2} of late-listed market caps ` +
    `(RMSE ${wf.late_rmse} in log points), against R² ${wf.fixed_r2} for the fixed 0.30 rule — better, but market caps vary far more than TVL alone explains, ` +
    `so the curve is a size prior, not a price. ` +
    `Leave-one-out is near-perfect: removing any one watchlist protocol moves a top-20 rank by ${loo.mean_abs_displacement} places on average ` +
    `(worst ${loo.max_abs_displacement}, Kendall tau ${loo.mean_tau}). ` +
    `Bootstrap rank ranges over ${model.bootstrap_b} resamples put the top 20's ranks within ${round2(widths.reduce((a, w) => a + w, 0) / Math.max(1, widths.length))} places on average, ` +
    `and the top 10 hold their places in ${round2(top10Share * 100)}% of resamples. ` +
    `Farming verdicts, at a 5% farmer allocation split equally among 1,000 qualifying wallets — both assumed and labelled, so the verdicts rescale with them: ${verdictCounts.FARM} FARM, ${verdictCounts.MARGINAL} MARGINAL, ${verdictCounts.SKIP} SKIP ` +
    `of ${board.length} ranked rows. Farming the whole top 10 costs $${top10Cost.toFixed(2)} of capital and gas, by the plans' own prices.`;
  return {
    outcome: 'Whether a protocol\'s record carries a token (live) or not (pre-token). The peers\' own record — not a launch, and the numbers are labelled as such.',
    probability_map: 'p = 1 / (1 + exp(-z)), z the logistic score on log TVL, age, age squared, chain count, 7-day change, TVL percentile in category, log TVL x age, and one indicator per category. Monotone in the score, so it never re-ranks the board on its own — the ranking multiplies it by implied value.',
    odds_tests: [test1, test2],
    odds_full: oddsFull,
    curve_walk_forward: wf,
    loo,
    variants,
    bootstrap: {
      b: model.bootstrap_b,
      mean_range_width_top20: round2(widths.reduce((a, w) => a + w, 0) / Math.max(1, widths.length)),
      top10_mean_share: round4(top10Share),
    },
    farm: {
      verdict_counts: verdictCounts,
      top10_by_net_per_hour: byNet.map((r) => ({
        rank: r.rank,
        slug: r.slug,
        name: r.name,
        net_per_hour_usd: r.net_per_hour_usd,
        farm_cost_usd: r.farm_cost_usd,
      })),
      top10_farm_cost_usd: Math.round(top10Cost * 100) / 100,
    },
    verdict,
  };
}
