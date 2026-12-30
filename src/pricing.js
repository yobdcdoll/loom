/**
 * Optional configurable price table -> cost estimate for run meta.json.
 *
 * Configuration (checked in this order):
 *   1. explicit `priceTable` object passed to estimateCost()/runTask()
 *   2. env BATON_PRICE_TABLE : JSON string, or a path to a JSON file with the same shape
 *   3. env BATON_PRICE_INPUT_PER_MILLION + BATON_PRICE_OUTPUT_PER_MILLION
 *      (+ optional BATON_PRICE_CURRENCY, default USD) as a flat default price
 *
 * Table shapes accepted:
 *   { "currency": "USD", "inputPerMillion": 1.5, "outputPerMillion": 7.5 }
 *   { "currency": "USD",
 *     "default":   { "currency": "USD", "inputPerMillion": 1.5, "outputPerMillion": 7.5 },
 *     "models":    { "<model>": { "currency": "USD", "inputPerMillion": 0.5, "outputPerMillion": 2 } },
 *     "providers": { "anthropic": { "currency": "USD", "inputPerMillion": 3, "outputPerMillion": 15 } } }
 * Lookup: models[model] -> providers[provider] -> default -> top-level flat fields.
 *
 * With a matching price:
 *   estimatedCost = { currency, inputPerMillion, outputPerMillion, amount, tokens }
 *   amount = round6(inputTokens / 1e6 * inputPerMillion + outputTokens / 1e6 * outputPerMillion)
 * Without a price (default, built-in table is empty):
 *   estimatedCost = { currency: null, inputPerMillion: null, outputPerMillion: null,
 *                     amount: null, reason: "no price table", tokens }
 */

import fs from 'node:fs';

export const NO_PRICE_REASON = 'no price table';

function normalizeEntry(entry, fallbackCurrency = 'USD') {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const inputPerMillion = Number(entry.inputPerMillion);
  const outputPerMillion = Number(entry.outputPerMillion);
  if (!Number.isFinite(inputPerMillion) || inputPerMillion < 0) return null;
  if (!Number.isFinite(outputPerMillion) || outputPerMillion < 0) return null;
  const currency =
    typeof entry.currency === 'string' && entry.currency.trim() !== ''
      ? entry.currency.trim().toUpperCase()
      : fallbackCurrency;
  return { currency, inputPerMillion, outputPerMillion };
}

function normalizeTable(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const table = { models: {}, providers: {}, default: null };
  const top = normalizeEntry(raw);
  if (top) table.default = top;
  if (raw.default) {
    const d = normalizeEntry(raw.default);
    if (d) table.default = d;
  }
  if (raw.models && typeof raw.models === 'object' && !Array.isArray(raw.models)) {
    for (const [k, v] of Object.entries(raw.models)) {
      const e = normalizeEntry(v, table.default?.currency ?? 'USD');
      if (e) table.models[k] = e;
    }
  }
  if (raw.providers && typeof raw.providers === 'object' && !Array.isArray(raw.providers)) {
    for (const [k, v] of Object.entries(raw.providers)) {
      const e = normalizeEntry(v, table.default?.currency ?? 'USD');
      if (e) table.providers[k] = e;
    }
  }
  if (!table.default && Object.keys(table.models).length === 0 && Object.keys(table.providers).length === 0) return null;
  return table;
}

export function loadPriceTable({ env = process.env, priceTable = undefined } = {}) {
  if (priceTable !== undefined && priceTable !== null) {
    return normalizeTable(priceTable);
  }
  const raw = typeof env.BATON_PRICE_TABLE === 'string' ? env.BATON_PRICE_TABLE.trim() : '';
  if (raw !== '') {
    let parsed = null;
    if (raw.startsWith('{')) {
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = null;
      }
    } else {
      try {
        if (fs.existsSync(raw)) parsed = JSON.parse(fs.readFileSync(raw, 'utf8'));
      } catch {
        parsed = null;
      }
    }
    const table = normalizeTable(parsed);
    if (table) return table;
  }
  const inRaw = env.BATON_PRICE_INPUT_PER_MILLION;
  const outRaw = env.BATON_PRICE_OUTPUT_PER_MILLION;
  if (typeof inRaw === 'string' && inRaw.trim() !== '' && typeof outRaw === 'string' && outRaw.trim() !== '') {
    const entry = normalizeEntry({
      currency: env.BATON_PRICE_CURRENCY,
      inputPerMillion: Number(inRaw),
      outputPerMillion: Number(outRaw),
    });
    if (entry) return { models: {}, providers: {}, default: entry };
  }
  return null;
}

function lookupPrice(table, provider, model) {
  if (!table) return null;
  if (model && table.models[model]) return table.models[model];
  if (provider && table.providers[provider]) return table.providers[provider];
  return table.default ?? null;
}

function round6(n) {
  return Math.round(n * 1e6) / 1e6;
}

/**
 * @returns {{currency:string|null,inputPerMillion:number|null,outputPerMillion:number|null,amount:number|null,reason?:string,tokens:{inputTokens:number,outputTokens:number,totalTokens:number}}}
 */
export function estimateCost({
  provider = null,
  model = null,
  inputTokens = 0,
  outputTokens = 0,
  env = process.env,
  priceTable = undefined,
} = {}) {
  const inTok = Number.isFinite(inputTokens) && inputTokens > 0 ? Math.round(inputTokens) : 0;
  const outTok = Number.isFinite(outputTokens) && outputTokens > 0 ? Math.round(outputTokens) : 0;
  const tokens = { inputTokens: inTok, outputTokens: outTok, totalTokens: inTok + outTok };
  const table = loadPriceTable({ env, priceTable });
  const entry = lookupPrice(table, provider, model);
  if (!entry) {
    return {
      currency: null,
      inputPerMillion: null,
      outputPerMillion: null,
      amount: null,
      reason: NO_PRICE_REASON,
      tokens,
    };
  }
  const amount = round6((inTok / 1_000_000) * entry.inputPerMillion + (outTok / 1_000_000) * entry.outputPerMillion);
  return {
    currency: entry.currency,
    inputPerMillion: entry.inputPerMillion,
    outputPerMillion: entry.outputPerMillion,
    amount,
    tokens,
  };
}
