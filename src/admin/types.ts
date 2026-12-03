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
  /** Estimate in the project currency. */
  estimateValue: number;
  /** Hourly rate in the project currency, or null when it cannot be read. */
  hourlyRate: number | null;
  /** Hours recorded from the first of the month to the report date. */
  recordedHours: number;
  /** Recorded hours at the rate, in the project currency. */
  recordedValue: number;
  /** Recorded plus estimate, in the project currency. */
  total: number;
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
  /** Running cash test after this invoice is paid, company currency. */
  cashAfter: number;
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

/** Section (c). */
export interface EquityAvailable {
  /** Accounting year the legal limit is measured in. */
  accountingYear: { endsOn: string; startsOn: string };
  /** Cash across company bank accounts, company currency (from section d). */
  cash: number;
  /** Cash less corporation tax and amounts owed to directors. */
  cashTest: number;
  /** Corporation tax liability, nominal 820. */
  corporationTax: number;
  /** Director expense and loan accounts in credit, nominal 905-x and 907-x. */
  directors: Liability[];
  /** Retained profit carried forward for the accounting year: the legal limit. */
  legalLimit: number;
  /** The lower of the legal limit and the cash test, never below zero. */
  releasable: number;
  /** Open invoices by due date, and the cash test after each is paid. */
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
