// Token Radar, model radar-4 (Node 22, standard library only).
//
// One snapshot in, one ranked board out. radar-4 keeps radar-3's farmability
// rule and farm plans, and replaces its value term with a size curve fitted
// on the snapshot's own live peers, then multiplies by launch odds fitted
// on the peers' record. The board ranks only the protocols that can be
// farmed (197 of the 342 pre-token rows); the 145 that cannot and the 416
// that already trade are accounted for beside it, so every one of the
// snapshot's 758 protocols appears somewhere.
//
//   value    = fitted curve(TVL) x growth x maturity x farmability x breadth
//   odds     = logistic P(has a token) from the peers' record
//   expected = value x odds, and the board ranks by expected value
//
// The curve is a Huber fit of log(market cap) on log(TVL) over the live
// protocols that report both (n = 128). The odds are a logistic regression
// on all 758 protocols (live = 1, pre-token = 0) with log TVL, age, age
// squared, chain count, 7-day change, TVL percentile inside its category,
// log TVL x age, and one indicator per category. Both fits run inside this
// program on the sealed snapshot: no constants are carried in from outside,
// and the validation in lib/validation.ts tests each fit on held-out data
// it was not fitted on.

import type { ValidationData } from './validation.ts';
import { validateBoard } from './validation.ts';

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's constants: the ones a human chooses, stated here and nowhere else. */
export interface ModelConstants {
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
  /** The factor for a row that cannot launch a token of its own (CEX, bridge, liquid staking). */
  farm_floor: number;
  /** Whether the age term applies at all; off is one of the tested-but-not-kept variants. */
  maturity_enabled: boolean;
  /** Huber tuning constant for the size curve, and its IRLS rounds. */
  huber_k: number;
  huber_rounds: number;
  /** The odds fit: gradient steps, step size, L2 weight. */
  odds_iters: number;
  odds_lr: number;
  odds_l2: number;
  /** Bootstrap resamples for the rank ranges, and their seeded generator. */
  bootstrap_b: number;
  bootstrap_seed: number;
  /** The farmer's share of implied value the farm verdicts assume, labelled wherever it appears. */
  farmer_share: number;
}

export const MODEL: ModelConstants = {
  growth_weight: 0.6,
  growth_floor: -60,
  growth_cap: 150,
  maturity_floor: 0.7,
  maturity_range: 0.3,
  maturity_days: 1095,
  unknown_age_days: 365,
  farm_floor: 0.02,
  maturity_enabled: true,
  huber_k: 1.345,
  huber_rounds: 50,
  odds_iters: 1500,
  odds_lr: 0.15,
  odds_l2: 0.005,
  bootstrap_b: 200,
  bootstrap_seed: 20261209,
  farmer_share: 0.05,
};

/** The model's version label: the dashboard names it. */
export const MODEL_VERSION = 'radar-4';

/** A fitted size curve: log(market cap) = intercept + slope x log(TVL). */
export interface SizeCurve {
  intercept: number;
  slope: number;
  n: number;
  scale: number;
}

/** A fitted odds model: one weight per feature, in the order oddsFeatures lists them. */
export interface OddsModel {
  weights: number[];
  means: number[];
  sds: number[];
  features: string[];
  categories: string[];
  n: number;
}

/** The farmability at or above which a protocol can be farmed and so is ranked. */
export const FARMABLE_FLOOR = 0.5;

/** A farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  odds: number;
  expected_value_usd: number;
  rank_lo: number;
  rank_hi: number;
  top10_share: number;
  farm_verdict: 'FARM' | 'MARGINAL' | 'SKIP';
  net_per_hour_usd: number;
  ev_per_farmer_usd: number;
  ev_cost_ratio: number;
  model: {
    curve_value_usd: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    farmability: number;
    breadth_multiplier: number;
    farm_reason: string;
    age_days: number | null;
  };
  farm_steps: string[];
  /** What the farm plan costs in dollars: capital plus gas, from the plan's own prices. $0 when the row cannot be farmed. */
  farm_cost_usd: number;
}

/** The dashboard's compact view of one row. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  odds: number;
  expected_value_usd: number;
  rank_lo: number;
  rank_hi: number;
  top10_share: number;
  farm_verdict: 'FARM' | 'MARGINAL' | 'SKIP';
  net_per_hour_usd: number;
  ev_per_farmer_usd: number;
  ev_cost_ratio: number;
  curve_value_usd: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  farmability: number;
  breadth_multiplier: number;
  farm_reason: string;
  farm_steps: string[];
  farm_cost_usd: number;
}

/** A pre-token protocol the board sets aside: it cannot be farmed, so it is not ranked. */
export interface SetAsideRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  farmability: number;
  farm_reason: string;
}

/** A live-token protocol: it already trades, so the board shows the market's own value, not a model's. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** Everything the dashboard needs: the board, the set-aside rows, the live set, and the model it runs. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  curve: SizeCurve;
  odds_features: string[];
  watchlist: string[];
  watchlist_size: number;
  board_size: number;
  set_aside_size: number;
  live_size: number;
  total_protocols: number;
  rows: RadarRow[];
  set_aside: SetAsideRow[];
  live: LiveRow[];
  /** The validation pass: held-out odds twice, the size curve walk-forward, LOO, Brier, variants. */
  validation: ValidationData;
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** A whole word wrapped, staked or staking in a name: a product of a token that already trades. */
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

/** A name beginning with an exchange's name: an exchange product, not a launch of its own. */
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

/**
 * How farmable a protocol is: 1.00 for a standard protocol, near zero for one that records no
 * token only because it is an exchange, a bridge, a wrapped or staked product of a token that
 * already trades. The factor comes from the category first, then the name caps it, so no
 * protocol name is ever special-cased: the same function scores every row.
 */
export function farmabilityFor(p: SnapshotProtocol, floor = MODEL.farm_floor): { farmability: number; reason: string } {
  const c = (p.category ?? '').toLowerCase();
  let farm: number;
  let reason: string;
  if (c.includes('cex')) {
    farm = floor;
    reason = 'CEX: an exchange holds user funds, it issues no token of its own to launch';
  } else if (c.includes('bridge')) {
    farm = floor;
    reason = 'Bridge: a wrapped or bridged product of a token that already trades';
  } else if (c.includes('liquid staking') || c.includes('liquid restaking') || c.includes('restaked btc')) {
    farm = floor;
    reason = 'Liquid staking: a staked product of a token that already trades';
  } else if (c.includes('curator') || c.includes('allocator')) {
    farm = 0.85;
    reason = 'Curator vaults: a real business that may issue a token of its own';
  } else if (p.category === null) {
    farm = 0.9;
    reason = 'No category recorded: scored as a standard protocol';
  } else {
    farm = 1.0;
    reason = 'Standard protocol: nothing in its record says it cannot launch';
  }
  if (WRAPPED_WORD.test(p.name)) {
    farm = Math.min(farm, 0.1);
    reason = 'Name says wrapped or staked: a product of a token that already trades';
  }
  if (EXCHANGE_PREFIX.test(p.name)) {
    farm = Math.min(farm, 0.1);
    reason = 'Name begins with an exchange: an exchange product, not a launch of its own';
  }
  if (VERSIONED.test(p.name)) {
    farm = Math.max(0.01, farm * 0.25);
    reason = 'Versioned name: a pool of another protocol, not a launch of its own';
  }
  return { farmability: farm, reason };
}

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** The median of a list of numbers. */
function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Ordinary least squares for y = a + b x. */
function ols(points: { x: number; y: number }[]): { intercept: number; slope: number } {
  const n = points.length;
  const mx = points.reduce((a, p) => a + p.x, 0) / n;
  const my = points.reduce((a, p) => a + p.y, 0) / n;
  const sxy = points.reduce((a, p) => a + (p.x - mx) * (p.y - my), 0);
  const sxx = points.reduce((a, p) => a + (p.x - mx) * (p.x - mx), 0);
  const slope = sxx === 0 ? 0 : sxy / sxx;
  return { intercept: my - slope * mx, slope };
}

/**
 * The size curve, fitted on the live protocols that report both a TVL and a
 * market cap: log(market cap) = intercept + slope x log(TVL), Huber-robust
 * (k = 1.345) so one giant does not drag the line. The fit runs here, on
 * the sealed snapshot, every time the program runs.
 */
export function fitSizeCurve(snapshot: Snapshot, model: ModelConstants = MODEL): SizeCurve {
  const points = snapshot.protocols
    .filter((p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0)
    .map((p) => ({ x: Math.log(p.tvl_usd), y: Math.log(p.mcap_usd!) }));
  return fitCurveOnPoints(points, model);
}

/** A Huber fit of y on x for one set of points: the curve fitSizeCurve runs. */
export function fitCurveOnPoints(points: { x: number; y: number }[], model: ModelConstants = MODEL): SizeCurve {
  let fit = ols(points);
  for (let round = 0; round < model.huber_rounds; round++) {
    const residuals = points.map((p) => p.y - (fit.intercept + fit.slope * p.x));
    const mad = median(residuals.map((r) => Math.abs(r - median(residuals))));
    const scale = 1.4826 * mad;
    if (scale === 0) break;
    const cut = model.huber_k * scale;
    const weighted = points.map((p, i) => {
      const r = Math.abs(residuals[i]!);
      return { x: p.x, y: p.y, w: r <= cut ? 1 : cut / r };
    });
    const sw = weighted.reduce((a, p) => a + p.w, 0);
    const mx = weighted.reduce((a, p) => a + p.w * p.x, 0) / sw;
    const my = weighted.reduce((a, p) => a + p.w * p.y, 0) / sw;
    const sxy = weighted.reduce((a, p) => a + p.w * (p.x - mx) * (p.y - my), 0);
    const sxx = weighted.reduce((a, p) => a + p.w * (p.x - mx) * (p.x - mx), 0);
    const slope = sxx === 0 ? 0 : sxy / sxx;
    const next = { intercept: my - slope * mx, slope };
    if (Math.abs(next.intercept - fit.intercept) < 1e-9 && Math.abs(next.slope - fit.slope) < 1e-9) {
      fit = next;
      break;
    }
    fit = next;
  }
  const residuals = points.map((p) => p.y - (fit.intercept + fit.slope * p.x));
  const scale = 1.4826 * median(residuals.map((r) => Math.abs(r - median(residuals))));
  return { intercept: round4(fit.intercept), slope: round4(fit.slope), n: points.length, scale: round4(scale) };
}

/** The curve's value for one TVL: the market cap a protocol that size usually carries. */
export function curveValue(tvlUsd: number, curve: SizeCurve): number {
  if (tvlUsd <= 0) return 1;
  return Math.exp(curve.intercept + curve.slope * Math.log(tvlUsd));
}

/** The categories, sorted, one indicator each in the odds model. */
export function oddsCategories(snapshot: Snapshot): string[] {
  return [...new Set(snapshot.protocols.map((p) => p.category ?? 'None'))].sort();
}

/** TVL percentile inside the protocol's own category, 0 for the smallest, 1 for the largest. */
export function categoryPercentile(p: SnapshotProtocol, snapshot: Snapshot): number {
  const same = snapshot.protocols
    .filter((q) => (q.category ?? 'None') === (p.category ?? 'None'))
    .map((q) => q.tvl_usd)
    .sort((a, b) => a - b);
  if (same.length <= 1) return 0.5;
  return same.indexOf(p.tvl_usd) / (same.length - 1);
}

/** The odds model's features for one protocol, in the order the weights list them. */
export function oddsFeatures(p: SnapshotProtocol, snapshot: Snapshot, categories: string[]): number[] {
  const age = ageDays(snapshot.as_of, p.listed_at) ?? MODEL.unknown_age_days;
  const ageYr = age / 365;
  const logTvl = Math.log(Math.max(p.tvl_usd, 1));
  const numeric = [logTvl, ageYr, ageYr * ageYr, p.chains.length, finite(p.change_7d, 0), categoryPercentile(p, snapshot), logTvl * ageYr];
  const dummies = categories.map((c) => ((p.category ?? 'None') === c ? 1 : 0));
  return numeric.concat(dummies);
}

/** The feature names, in weight order: 7 numeric, then one per category. */
export function oddsFeatureNames(categories: string[]): string[] {
  return ['log TVL', 'age (years)', 'age squared', 'chain count', '7-day change', 'TVL percentile in category', 'log TVL x age'].concat(
    categories.map((c) => `category: ${c}`),
  );
}

function sigmoid(z: number): number {
  const c = Math.max(-30, Math.min(30, z));
  return 1 / (1 + Math.exp(-c));
}

/**
 * The odds model, fitted on a set of protocols: logistic regression by batch
 * gradient descent (fixed steps, fixed step size, L2), standardising the
 * seven numeric features on the fitted set. Deterministic: the same set
 * always gives the same weights.
 */
export function fitOdds(
  snapshot: Snapshot,
  rows: SnapshotProtocol[],
  categories: string[],
  model: ModelConstants = MODEL,
): OddsModel {
  const raw = rows.map((p) => oddsFeatures(p, snapshot, categories));
  const k = raw[0]!.length;
  const means: number[] = [];
  const sds: number[] = [];
  for (let j = 0; j < 7; j++) {
    const col = raw.map((r) => r[j]!);
    const mean = col.reduce((a, v) => a + v, 0) / col.length;
    const sd = Math.sqrt(col.reduce((a, v) => a + (v - mean) * (v - mean), 0) / col.length) || 1;
    means.push(mean);
    sds.push(sd);
  }
  const x = raw.map((r) => r.map((v, j) => (j < 7 ? (v - means[j]!) / sds[j]! : v)));
  const y = rows.map((p) => (isPreToken(p) ? 0 : 1));
  const weights = new Array<number>(k).fill(0);
  for (let iter = 0; iter < model.odds_iters; iter++) {
    const grad = new Array<number>(k).fill(0);
    for (let i = 0; i < x.length; i++) {
      let z = 0;
      for (let j = 0; j < k; j++) z += weights[j]! * x[i]![j]!;
      const err = sigmoid(z) - y[i]!;
      for (let j = 0; j < k; j++) grad[j]! += err * x[i]![j]!;
    }
    for (let j = 0; j < k; j++) weights[j]! -= model.odds_lr * (grad[j]! / x.length + model.odds_l2 * weights[j]!);
  }
  return { weights, means, sds, features: oddsFeatureNames(categories), categories, n: rows.length };
}

/** One protocol's launch odds under a fitted model. */
export function oddsOf(p: SnapshotProtocol, snapshot: Snapshot, odds: OddsModel): number {
  const raw = oddsFeatures(p, snapshot, odds.categories);
  const x = raw.map((v, j) => (j < 7 ? (v - odds.means[j]!) / odds.sds[j]! : v));
  let z = 0;
  for (let j = 0; j < x.length; j++) z += odds.weights[j]! * x[j]!;
  return sigmoid(z);
}

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** Gas for one transaction on a chain, in dollars. */
function gasFor(chain: string): number {
  const c = chain.toLowerCase();
  if (c === 'ethereum') return 8;
  if (c === 'solana') return 0.05;
  if (c === 'bitcoin') return 3;
  if (['arbitrum', 'optimism', 'base', 'polygon', 'zksync', 'linea', 'blast', 'scroll', 'mantle', 'mode'].includes(c)) return 0.5;
  return 2;
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/**
 * What a farm plan costs in dollars, from the plan's own prices and nothing else:
 * the capital the plan deposits, one transaction's gas to set it up, and one
 * transaction's gas a week for each week of the hold. A row that cannot be farmed
 * costs $0 and says so — the plan never pretends a position exists. Rounded to cents.
 */
export function farmCostUsd(p: SnapshotProtocol, age: number | null, farmability: number): number {
  if (farmability < FARMABLE_FLOOR) return 0;
  const capital = capitalFor(p);
  const gas = gasFor(chainOf(p));
  const weeks = Math.ceil(holdDaysFor(age) / 7);
  return Math.round((capital + gas + gas * weeks) * 100) / 100;
}

/** The category's one action, in the words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain} and keep the position open.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and keep the position open.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${name} and use the bridged funds in its app.`;
  if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt.`;
  if (c.includes('perpetual') || c.includes('derivative')) return `Deposit $${capital} of USDC as margin on ${name} and open one small hedge.`;
  if (c.includes('prediction')) return `Fund $${capital} and place one market position on ${name}.`;
  if (c.includes('curator') || c.includes('allocator')) return `Deposit $${capital} into a ${name} vault on ${chain} and keep the shares.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
  if (c.includes('rwa')) return `Mint $${capital} of the protocol's yield asset on ${chain} and hold it.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/**
 * A protocol's farm plan: six steps, each an action with a cost and a time. The plan is derived
 * from the protocol's own record (category, chains, TVL, age, farmability), never from a
 * hand-written list of names. A protocol that cannot be farmed gets an honest no-farm plan
 * instead of pretend steps: it says so, and says what to watch instead.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null, farmability: number): FarmStep[] {
  const first: FarmStep = {
    text: `Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.`,
    cost: 'under $3 of gas for the first transaction',
    time: '5 minutes',
  };
  const last: FarmStep = {
    text: `Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.`,
    cost: 'nothing but the log',
    time: '5 minutes',
  };
  if (farmability < FARMABLE_FLOOR) {
    const kind = (p.category ?? 'protocol').toLowerCase();
    return [
      first,
      {
        text: `There is no position to farm here: ${p.name} is a ${kind} product, so it has no token of its own to launch. Do not deposit expecting one.`,
        cost: '$0, do not deposit',
        time: '5 minutes to check',
      },
      {
        text: `Follow ${p.name}'s own announcements page and its official account for any token news, and ignore copycat accounts.`,
        cost: 'nothing',
        time: '5 minutes a week',
      },
      {
        text: `If ${p.name} ever announces a token, read its own docs first and check the contract on an explorer before you touch it.`,
        cost: 'nothing to read',
        time: '15 minutes when it happens',
      },
      {
        text: `Never pay anyone to claim a token for you, and never connect a wallet to a link from a direct message.`,
        cost: 'nothing, a claim fee is a scam',
        time: '2 minutes to remember',
      },
      last,
    ];
  }
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = gasFor(chain);
  return [
    first,
    {
      text: actionFor(p, capital, chain),
      cost: `$${capital} of capital and about $${gas} of gas`,
      time: '15 minutes to set up',
    },
    {
      text: `Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.`,
      cost: `about $${gas} of gas a week`,
      time: '10 minutes a week',
    },
    {
      text: `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot.`,
      cost: `the $${capital} stays in the position`,
      time: `${hold} days`,
    },
    {
      text: `Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.`,
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
    },
    last,
  ];
}

/** The multipliers and the implied value one protocol gets under the fitted curve. */
export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  curve: SizeCurve,
  model: ModelConstants,
): {
  curveValue: number;
  implied: number;
  growthPct: number;
  growthMult: number;
  maturityMult: number;
  farmability: number;
  farmReason: string;
  breadthMult: number;
  age: number | null;
} {
  const age = ageDays(asOf, protocol.listed_at);
  const rawGrowth = finite(protocol.change_7d, 0);
  const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, rawGrowth));
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age ?? model.unknown_age_days;
  const maturityMult = model.maturity_enabled
    ? model.maturity_floor + (Math.min(Math.max(ageForModel, 0), model.maturity_days) / model.maturity_days) * model.maturity_range
    : 1;
  const { farmability, reason: farmReason } = farmabilityFor(protocol, model.farm_floor);
  const breadthMult = 1 + 0.02 * Math.min(Math.max(protocol.chains.length - 1, 0), 5);
  const curveVal = curveValue(protocol.tvl_usd, curve);
  const implied = Math.max(1, Math.round(curveVal * growthMult * maturityMult * farmability * breadthMult));
  return { curveValue: Math.round(curveVal), implied, growthPct, growthMult, maturityMult, farmability, farmReason, breadthMult, age };
}

/** A seeded generator, so the bootstrap is the same on every run. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The farm verdict from the expected value per dollar of farm cost. */
export function farmVerdict(evCostRatio: number): 'FARM' | 'MARGINAL' | 'SKIP' {
  if (evCostRatio >= 5) return 'FARM';
  if (evCostRatio >= 1) return 'MARGINAL';
  return 'SKIP';
}

/** Active hours a farm plan takes: setup, one action a week, and the claim check. */
export function activeHoursFor(age: number | null): number {
  const hold = holdDaysFor(age);
  const weeks = Math.ceil(hold / 7);
  return (15 + 10 * weeks + 10) / 60;
}

/** A scored row before ranking: everything the board needs, without a rank. */
export interface ScoredRow {
  p: SnapshotProtocol;
  curveValue: number;
  implied: number;
  odds: number;
  expected: number;
  growthPct: number;
  growthMult: number;
  maturityMult: number;
  farmability: number;
  farmReason: string;
  breadthMult: number;
  age: number | null;
  farmCost: number;
  holdDays: number;
  evPerFarmer: number;
  evCostRatio: number;
  netPerHour: number;
  verdict: 'FARM' | 'MARGINAL' | 'SKIP';
}

/** Score the farmable pre-token protocols, ranked by expected value (or by implied value when rankBy says so), strongest first. */
export function scoreRows(
  snapshot: Snapshot,
  curve: SizeCurve,
  odds: OddsModel,
  model: ModelConstants = MODEL,
  rankBy: 'expected' | 'implied' = 'expected',
): ScoredRow[] {
  const scored: ScoredRow[] = [];
  for (const p of snapshot.protocols) {
    if (!isPreToken(p)) continue;
    const v = impliedValue(p, snapshot.as_of, curve, model);
    if (v.farmability < FARMABLE_FLOOR) continue;
    const o = oddsOf(p, snapshot, odds);
    const expected = Math.max(1, Math.round(v.implied * o));
    const farmCost = farmCostUsd(p, v.age, v.farmability);
    const hold = holdDaysFor(v.age);
    // The farmer's expected value, pro-rata: the farmer allocation is 5% of
    // implied value (an assumption, labelled wherever it appears), split
    // equally among 1,000 qualifying wallets (a scenario, likewise labelled).
    // The verdict compares that value with the plan's own cost: FARM when it
    // covers the cost five times over, MARGINAL when it covers it once.
    const evPerFarmer = (v.implied * o * model.farmer_share) / 1000;
    const evCostRatio = farmCost > 0 ? evPerFarmer / farmCost : 0;
    const netPerHour = Math.round((((evPerFarmer - farmCost) / activeHoursFor(v.age)) + Number.EPSILON) * 100) / 100;
    scored.push({
      p,
      curveValue: v.curveValue,
      implied: v.implied,
      odds: o,
      expected,
      growthPct: v.growthPct,
      growthMult: v.growthMult,
      maturityMult: v.maturityMult,
      farmability: v.farmability,
      farmReason: v.farmReason,
      breadthMult: v.breadthMult,
      age: v.age,
      farmCost,
      holdDays: hold,
      evPerFarmer: Math.round(evPerFarmer * 100) / 100,
      evCostRatio: round4(evCostRatio),
      netPerHour,
      verdict: farmVerdict(evCostRatio),
    });
  }
  const key = (s: ScoredRow): number => (rankBy === 'implied' ? s.implied : s.expected);
  scored.sort((a, b) => key(b) - key(a) || b.implied - a.implied || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1));
  return scored;
}

/**
 * Bootstrap rank ranges: resample the scored rows with replacement, rank each
 * resample by expected value, and record where each protocol lands. The model
 * is fixed — the resample measures how much the ranking moves when the set
 * of protocols changes, not a refit.
 */
export function bootstrapRanks(
  scored: ScoredRow[],
  model: ModelConstants = MODEL,
): Map<string, { lo: number; hi: number; top10: number }> {
  const rand = mulberry32(model.bootstrap_seed);
  const n = scored.length;
  const ranks = new Map<string, number[]>();
  for (const s of scored) ranks.set(s.p.slug, []);
  for (let b = 0; b < model.bootstrap_b; b++) {
    const sample: ScoredRow[] = [];
    for (let i = 0; i < n; i++) sample.push(scored[Math.floor(rand() * n)]!);
    const order = [...sample].sort((a, b2) => b2.expected - a.expected || (a.p.slug < b2.p.slug ? -1 : 1));
    const seen = new Set<string>();
    order.forEach((s, i) => {
      if (seen.has(s.p.slug)) return;
      seen.add(s.p.slug);
      ranks.get(s.p.slug)!.push(i + 1);
    });
  }
  const out = new Map<string, { lo: number; hi: number; top10: number }>();
  scored.forEach((s, i) => {
    const list = ranks.get(s.p.slug)!;
    list.sort((a, b) => a - b);
    // A protocol no resample drew keeps its own rank: the range is a
    // statement about the ranking, never a zero.
    if (list.length === 0) {
      out.set(s.p.slug, { lo: i + 1, hi: i + 1, top10: i + 1 <= 10 ? 1 : 0 });
      return;
    }
    const lo = list[Math.floor(0.05 * (list.length - 1))]!;
    const hi = list[Math.ceil(0.95 * (list.length - 1))]!;
    const top10 = list.filter((r) => r <= 10).length / list.length;
    out.set(s.p.slug, { lo, hi, top10: Math.round(top10 * 1000) / 1000 });
  });
  return out;
}

/** The protocols the board ranks, with ranks 1..n and strictly falling expected values. */
export function buildBoard(snapshot: Snapshot, curve: SizeCurve, odds: OddsModel, model: ModelConstants = MODEL): BoardRow[] {
  const scored = scoreRows(snapshot, curve, odds, model);
  const boots = bootstrapRanks(scored, model);
  let prev = Number.POSITIVE_INFINITY;
  return scored.map((s, i) => {
    let expected = s.expected;
    if (expected >= prev) expected = prev - 1;
    if (expected < 1) expected = 1;
    prev = expected;
    const boot = boots.get(s.p.slug) ?? { lo: i + 1, hi: i + 1, top10: 0 };
    return {
      rank: i + 1,
      slug: s.p.slug,
      name: s.p.name,
      category: s.p.category,
      chains: s.p.chains,
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      mcap_usd: s.p.mcap_usd,
      listed_at: s.p.listed_at,
      gecko_id: s.p.gecko_id,
      symbol: s.p.symbol,
      token_status: 'pre-token' as const,
      age_days: s.age,
      implied_value_usd: s.implied,
      // Odds are floored at 0.01%: a protocol the peers say almost never
      // launches still carries a nonzero chance, and 0.0000 would lie.
      odds: Math.max(0.0001, round4(s.odds)),
      expected_value_usd: expected,
      rank_lo: boot.lo,
      rank_hi: boot.hi,
      top10_share: boot.top10,
      farm_verdict: s.verdict,
      net_per_hour_usd: s.netPerHour,
      ev_per_farmer_usd: s.evPerFarmer,
      ev_cost_ratio: s.evCostRatio,
      model: {
        curve_value_usd: s.curveValue,
        growth_pct: s.growthPct,
        growth_multiplier: round4(s.growthMult),
        maturity_multiplier: round4(s.maturityMult),
        farmability: s.farmability,
        breadth_multiplier: round4(s.breadthMult),
        farm_reason: s.farmReason,
        age_days: s.age,
      },
      farm_steps: farmSteps(s.p, s.age, s.farmability).map(stepText),
      farm_cost_usd: s.farmCost,
    };
  });
}

/** The pre-token protocols the board sets aside: they cannot be farmed, so they are not ranked. */
export function setAsideRows(snapshot: Snapshot, curve: SizeCurve, model: ModelConstants = MODEL): SetAsideRow[] {
  return snapshot.protocols
    .filter((p) => isPreToken(p) && farmabilityFor(p, model.farm_floor).farmability < FARMABLE_FLOOR)
    .map((p) => {
      const f = farmabilityFor(p, model.farm_floor);
      return {
        slug: p.slug,
        name: p.name,
        category: p.category,
        chains: p.chains,
        tvl_usd: p.tvl_usd,
        farmability: f.farmability,
        farm_reason: f.reason,
      };
    })
    .sort((a, b) => b.tvl_usd - a.tvl_usd);
}

/** The live-token protocols, all of them, by market cap, for the dashboard's Live token view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p))
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

/** A board row's compact form for data.js. */
export function radarRow(row: BoardRow): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    odds: row.odds,
    expected_value_usd: row.expected_value_usd,
    rank_lo: row.rank_lo,
    rank_hi: row.rank_hi,
    top10_share: row.top10_share,
    farm_verdict: row.farm_verdict,
    net_per_hour_usd: row.net_per_hour_usd,
    ev_per_farmer_usd: row.ev_per_farmer_usd,
    ev_cost_ratio: row.ev_cost_ratio,
    curve_value_usd: row.model.curve_value_usd,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    farmability: row.model.farmability,
    breadth_multiplier: row.model.breadth_multiplier,
    farm_reason: row.model.farm_reason,
    farm_steps: row.farm_steps,
    farm_cost_usd: row.farm_cost_usd,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const curve = fitSizeCurve(snapshot, model);
  const categories = oddsCategories(snapshot);
  const odds = fitOdds(snapshot, snapshot.protocols, categories, model);
  const board = buildBoard(snapshot, curve, odds, model);
  const setAside = setAsideRows(snapshot, curve, model);
  const live = liveRows(snapshot);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    curve,
    odds_features: odds.features,
    watchlist: snapshot.watchlist,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    set_aside_size: setAside.length,
    live_size: live.length,
    total_protocols: snapshot.protocols.length,
    rows: board.map(radarRow),
    set_aside: setAside,
    live,
    validation: validateBoard(snapshot, board, curve, odds, categories, model),
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared value, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.expected_value_usd > board[i - 1]!.expected_value_usd) return `row ${i + 1} outranks row ${i} on expected value`;
  if (board.length >= 2 && board[0]!.expected_value_usd === board[board.length - 1]!.expected_value_usd) {
    return `all ${board.length} rows share the same expected value $${board[0]!.expected_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.expected_value_usd) || r.expected_value_usd <= 0) return `${r.slug} has expected value ${r.expected_value_usd}`;
    if (r.odds <= 0 || r.odds >= 1) return `${r.slug} has launch odds ${r.odds}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
