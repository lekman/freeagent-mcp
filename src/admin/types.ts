/** Where a figure came from and when it was read. */
export interface Source {
  /** Request path, e.g. `GET /v2/bank_accounts`, or the FX URL. */
  path: string;
  /** Read time, ISO 8601 UTC. */
  readAt: string;
  /** Report sections the read feeds: `a`, `b`, `c` or `d`. */
  sections: string[];
}

/** One bank transaction in the admin activity section. */
export interface ActivityTransaction {
  /** Bank account display name. */
  account: string;
  /** Signed amount in the account's currency. */
  amount: number;
  /** Account currency. */
  currency: string;
  /** Transaction date. */
  datedOn: string;
  /** Bank description, with account numbers and IBANs masked. */
  description: string;
  /** Explanation kinds: dividend, transfer, conversion, invoice receipt, fees, … */
  kinds: string[];
  /** Amount not yet explained. */
  unexplained: number;
}

/** An invoice, expense or bill created, issued or paid on the day. */
export interface ActivityDocument {
  /** What happened: issued, paid, created. */
  action: string;
  /** Signed value in its currency, as FreeAgent holds it. */
  amount: number;
  /** Currency. */
  currency: string;
  /** Reference, contact or description. */
  label: string;
  /** Status as FreeAgent reports it, when it has one. */
  status?: string;
}

/** Section (a). */
export interface AdminActivity {
  /** Bills created or paid on the day. */
  bills: ActivityDocument[];
  /** Transactions whose explanation is a currency conversion. */
  conversions: ActivityTransaction[];
  /** Expenses created on the day. */
  expenses: ActivityDocument[];
  /** Invoices issued or paid on the day. */
  invoices: ActivityDocument[];
  /** Transactions dated in the last three days, or created or explained on the day. */
  transactions: ActivityTransaction[];
  /** First day of the three-day window. */
  windowFrom: string;
}

/** One client or project in the month forecast. */
export interface ForecastRow {
  /** Client label from finance.json, or the project name. */
  client: string;
  /** Project currency. */
  currency: string;
  /** Hours the rules expect on the remaining days of the month. */
  estimateHours: number;
  /** Estimate in the project currency, or null when the rate is unknown. */
  estimateValue: number | null;
  /** Hourly rate in the project currency, or null when it cannot be read. */
  hourlyRate: number | null;
  /** Hours recorded from the first of the month to the report date. */
  recordedHours: number;
  /** Recorded hours at the rate, or null when the rate is unknown. */
  recordedValue: number | null;
  /** Recorded plus estimate, or null when the rate is unknown. */
  total: number | null;
  /** Total in the company currency, or null when no rate converts it. */
  totalCompany: number | null;
}

/** Section (b). */
export interface MonthForecast {
  /** Last day of the month. */
  monthEnd: string;
  /** First day of the month. */
  monthStart: string;
  /** One row per client or project. */
  rows: ForecastRow[];
  /** Sum of `totalCompany`. */
  totalCompany: number;
  /** Totals per project currency, unconverted. */
  totalsByCurrency: Record<string, number>;
  /** Clients with hours but no readable rate, left out of every total. */
  unpriced: string[];
}

/** A balance-sheet account that reduces the cash test. */
export interface Liability {
  /** Account name as the balance sheet gives it. */
  name: string;
  /** Nominal code, e.g. 820, 905-1, 907-1. */
  nominalCode: string;
  /** Amount owed, positive, in the company currency. */
  owed: number;
}

/** One open invoice in the cash schedule. */
export interface ScheduledReceipt {
  /** Whether it falls due on or before the next corporation tax payment. */
  beforeTax: boolean;
  /** Due value in the company currency, or null when no rate converts it. */
  companyValue: number | null;
  /** Invoice currency. */
  currency: string;
  /** Due date. */
  dueOn: string;
  /** Amount still due, in the invoice currency. */
  dueValue: number;
  /** Invoice reference. */
  reference: string;
}

/**
 * Section (c), by the operator's rule of 2026-12-03: the release is the
 * legal limit, checked against the cash left after the next corporation tax
 * payment.
 */
export interface EquityAvailable {
  /** Accounting year the legal limit is measured in. */
  accountingYear: { endsOn: string; startsOn: string };
  /** Cash across company bank accounts, company currency (from section d). */
  cash: number;
  /**
   * Cash, less owed to directors, less the release, plus open invoices due
   * by the tax date, less the next tax payment.
   */
  cashAfterTax: number;
  /**
   * True when `cashAfterTax` is 0 or more, false when it is negative, null
   * when a negative company balance could not be converted.
   */
  checkPassed: boolean | null;
  /** This year's corporation tax estimate from the P&L summary. */
  corporationTaxEstimate: number;
  /** Corporation tax liability on the balance sheet, nominal 820. */
  corporationTaxLiability: number;
  /** Director expense and loan accounts in credit, nominal 905-x and 907-x. */
  directors: Liability[];
  /** Open invoices due on or before `nextTaxDue`, company currency. */
  incomingBeforeTax: number;
  /** Retained profit carried forward for the accounting year. */
  legalLimit: number;
  /** The next corporation tax payment. */
  nextTaxAmount: number;
  /** Whether the next payment is an earlier year's unpaid tax or this year's estimate. */
  nextTaxBasis: "earlier year" | "this year";
  /** When the next payment is due: nine months and one day after its period ends. */
  nextTaxDue: string;
  /** The release: the legal limit, never below zero. */
  release: number;
  /** Open invoices by due date. */
  schedule: ScheduledReceipt[];
}

/** One bank account in section (d). */
export interface BalanceRow {
  /** Balance in the account currency. */
  balance: number;
  /** Balance in the company currency, or null when no rate converts it. */
  companyValue: number | null;
  /** Account currency. */
  currency: string;
  /** Whether the account is marked personal; excluded from the total. */
  isPersonal: boolean;
  /** Display name. */
  name: string;
  /** When the feed last updated the account. */
  updatedAt: string;
}

/** Section (d). */
export interface Balances {
  /** One row per bank account. */
  rows: BalanceRow[];
  /** Company accounts converted to the company currency, summed. */
  totalCompany: number;
}

/** The whole admin pack, before rendering. */
export interface AdminPackData {
  /** Section (a). */
  activity: AdminActivity;
  /** Section (d). */
  balances: Balances;
  /** The company's own currency. */
  companyCurrency: string;
  /** The report date. */
  date: string;
  /** Section (c). */
  equity: EquityAvailable;
  /** Section (b). */
  forecast: MonthForecast;
  /** The FX table used, with its own date. */
  fx: { date: string; url: string };
  /** When the pack was built, ISO 8601 UTC. */
  generatedAt: string;
  /** Every read, with its time. */
  sources: Source[];
  /** Currencies no FX rate converted; their figures are left out of totals. */
  unconverted: string[];
}
