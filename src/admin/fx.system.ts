import type { FxSource } from "./fx.ts";

import { FX_URL } from "./fx.ts";

/**
 * Reads the day's rates for a base currency from the public currency API.
 * The response is `{ "date": "YYYY-MM-DD", "<base>": { "<ccy>": rate } }`,
 * rate being units of that currency per one unit of the base.
 */
export const fetchFxRates: FxSource = async (base) => {
  const code = base.toLowerCase();
  const url = `${FX_URL}/${code}.json`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`GET ${url} -> ${response.status}`);
  const body = (await response.json()) as Record<string, unknown>;
  return {
    date: String(body["date"] ?? ""),
    rates: (body[code] ?? {}) as Record<string, number>,
    url,
  };
};
