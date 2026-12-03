import { Money } from "../money/index.ts";

/** A rate table: units of each currency per one unit of the base. */
export interface FxTable {
  /** The date the table was published for, YYYY-MM-DD. */
  date: string;
  /** Lower-case currency code to units per one unit of the base. */
  rates: Record<string, number>;
  /** Where the table was read from. */
  url: string;
}

/** Fetches the rate table for a base currency. Injected so tests make no calls. */
export type FxSource = (base: string) => Promise<FxTable>;

/** The public currency API the admin pack reads. */
export const FX_URL =
  "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies";

/**
 * Converts to the company currency on a published market rate.
 *
 * The ledger's own `exchange_rate` is the rate a document was booked at, and
 * this is not that: it is the day's market rate, used only for a management
 * report that says which table and date it used. A currency the table does
 * not carry converts to null, never to a guess.
 */
export class FxRates {
  private readonly base: string;
  private readonly table: FxTable;

  constructor(base: string, table: FxTable) {
    this.base = base.toUpperCase();
    this.table = table;
  }

  /** The value in the base currency, or null when the table has no rate. */
  convert(value: number, currency: string): number | null {
    const code = currency.toUpperCase();
    if (code === this.base) return Money.round(value);
    const rate = this.table.rates[code.toLowerCase()];
    if (typeof rate !== "number" || !(rate > 0)) return null;
    return Money.round(value / rate);
  }
}
