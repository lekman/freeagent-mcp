import type { IFreeAgentClient } from "../client/index.ts";
import type { FinanceConfig } from "../config/index.ts";
import type { Timeslip } from "../timesheets/index.ts";
import type { FxSource } from "./fx.ts";
import type {
  ActivityDocument,
  ActivityTransaction,
  AdminActivity,
  AdminPackData,
  Balances,
  EquityAvailable,
  ForecastRow,
  Liability,
  MonthForecast,
  Source,
} from "./types.ts";

import { Money } from "../money/index.ts";
import { Paging } from "../paging/index.ts";
import { Rules } from "../timesheets/index.ts";
import { FxRates } from "./fx.ts";

const PER_PAGE = 100;
const DAY_MS = 86_400_000;
/** How far back bank transactions are read to find ones explained today. */
const LOOKBACK_DAYS = 30;
/** Days of bank activity shown, the report date included. */
const ACTIVITY_DAYS = 3;

/** A bank account as `GET /v2/bank_accounts` returns it. Numbers are never read. */
export interface RawBankAccount {
  /** Balance in the account currency. */
  current_balance?: string;
  /** Account currency. */
  currency?: string;
  /** Whether the account is marked personal. */
  is_personal?: boolean;
  /** Display name. */
  name?: string;
  /** When the feed last updated it. */
  updated_at?: string;
  /** Resource URI. */
  url: string;
}

/** A bank transaction explanation, as far as the admin pack reads it. */
export interface RawExplanation {
  /** Account the explanation belongs to. */
  bank_account?: string;
  /** Category URI, ending in the nominal code. */
  category?: string;
  /** The other account of a transfer. */
  linked_transfer_account?: string;
  /** Bill settled, when one is. */
  paid_bill?: string;
  /** Invoice settled, when one is. */
  paid_invoice?: string;
  /** Explanation type, e.g. `Invoice Receipt`, `Transfer to Another Account`. */
  type?: string;
  /** Last change. */
  updated_at?: string;
}

/** A bank transaction with its explanations. */
export interface RawBankTransaction {
  /** Signed amount. */
  amount?: string;
  /** Explanations attached to the transaction. */
  bank_transaction_explanations?: RawExplanation[];
  /** When FreeAgent first saw it. */
  created_at?: string;
  /** Transaction date. */
  dated_on?: string;
  /** Bank description. */
  description?: string;
  /** Amount not yet explained. */
  unexplained_amount?: string;
  /** Resource URI. */
  url?: string;
}

/** A project, as far as the forecast reads it. */
export interface RawProject {
  /** `hour` or `day`. */
  billing_period?: string;
  /** Project currency. */
  currency?: string;
  /** Hours in a billing day, for a daily rate. */
  hours_per_day?: string;
  /** Project name. */
  name?: string;
  /** Rate per billing period, in the project currency. */
  normal_billing_rate?: string;
  /** Resource URI. */
  url: string;
}

/** An invoice, expense or bill, as far as the activity section reads it. */
export interface RawDocument {
  /** Contact display name. */
  contact_name?: string;
  /** Creation time. */
  created_at?: string;
  /** Currency. */
  currency?: string;
  /** Document date. */
  dated_on?: string;
  /** Free text, on expenses. */
  description?: string;
  /** Amount still due. */
  due_value?: string;
  /** Due date. */
  due_on?: string;
  /** Value of an expense. */
  gross_value?: string;
  /** Date settled in full. */
  paid_on?: string;
  /** Reference. */
  reference?: string;
  /** Status. */
  status?: string;
  /** Total value. */
  total_value?: string;
  /** Resource URI. */
  url?: string;
}

/** One balance-sheet account. Debit positive, credit negative. */
export interface RawSheetAccount {
  /** Account name. */
  name?: string;
  /** Nominal code. */
  nominal_code?: string;
  /** Debit balance; a liability is negative. */
  total_debit_value?: number | string;
}

/** The parts of `GET /v2/accounting/balance_sheet` the pack reads. */
export interface RawBalanceSheet {
  /** Current assets. */
  current_assets?: { accounts?: RawSheetAccount[] };
  /** Current liabilities. */
  current_liabilities?: { accounts?: RawSheetAccount[] };
}

/** Injected clock and FX source. */
export interface AdminPackDeps {
  /** Rate table for the company currency. */
  fx: FxSource;
  /** Clock. */
  now: () => Date;
}

/**
 * The evening admin pack: what moved today, the month's billing forecast,
 * the equity that could be released, and every bank balance.
 *
 * It only reads. Every figure carries the request it came from and the time
 * it was read, so a reader can check the report against FreeAgent. Account
 * numbers, sort codes, IBANs and tokens are never read into it.
 */
export class AdminPack {
  private readonly client: IFreeAgentClient;
  private readonly config: FinanceConfig;
  private readonly deps: AdminPackDeps;
  private readonly sources: Source[] = [];

  constructor(
    client: IFreeAgentClient,
    config: FinanceConfig,
    deps: AdminPackDeps,
  ) {
    this.client = client;
    this.config = config;
    this.deps = deps;
  }

  /** `date` moved by `days`, YYYY-MM-DD. */
  static addDays(date: string, days: number): string {
    return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS)
      .toISOString()
      .slice(0, 10);
  }

  /**
   * What an explanation was for, in the words of the admin report. A
   * transfer between accounts of different currencies is a conversion, and
   * so is a realised exchange gain or loss (nominal 390).
   */
  static explanationKind(
    explanation: RawExplanation,
    currencyOf: Map<string, string>,
    categoryNames: Map<string, string>,
  ): string {
    const code = (explanation.category ?? "").split("/").pop() ?? "";
    const type = explanation.type ?? "";
    if (code === "908" || /dividend/i.test(type)) return "dividend";
    if (explanation.paid_invoice || type === "Invoice Receipt")
      return "invoice receipt";
    if (explanation.paid_bill || type === "Bill Payment") return "bill payment";
    if (explanation.linked_transfer_account || type.startsWith("Transfer")) {
      const own = currencyOf.get(explanation.bank_account ?? "");
      const other = currencyOf.get(explanation.linked_transfer_account ?? "");
      return own && other && own !== other ? "conversion" : "transfer";
    }
    if (code === "390") return "conversion";
    if (code === "363") return "fees";
    if (code.startsWith("905")) return "expense payment";
    return (
      categoryNames.get(explanation.category ?? "") ??
      (type ? type.toLowerCase() : "unexplained")
    );
  }

  /**
   * A project's rate per hour. A daily rate is divided by the project's
   * hours per day; without that figure the rate is null, not a guess.
   */
  static hourlyRate(project: RawProject | undefined): number | null {
    const rate = Number(project?.normal_billing_rate);
    if (!project || !Number.isFinite(rate)) return null;
    if (project.billing_period === "day") {
      const perDay = Number(project.hours_per_day);
      return perDay > 0 ? rate / perDay : null;
    }
    return rate;
  }

  /**
   * Corporation tax (nominal 820) and what the company owes its directors
   * (expense accounts 905-x, loan accounts 907-x). A liability is a credit,
   * so a negative debit balance. The 820 balance is netted, so a refund due
   * reads as a negative liability. A director account in debit owes nothing
   * and is left out rather than netted against another director's credit.
   * A relevant row without a balance throws rather than reading as zero.
   */
  static liabilities(sheet: RawBalanceSheet): {
    corporationTax: number;
    directors: Liability[];
  } {
    const accounts = [
      ...(sheet.current_assets?.accounts ?? []),
      ...(sheet.current_liabilities?.accounts ?? []),
    ];
    let corporationTax = 0;
    const directors: Liability[] = [];
    for (const account of accounts) {
      const code = account.nominal_code ?? "";
      const relevant = code === "820" || /^90[57](-|$)/.test(code);
      if (!relevant) continue;
      const owed = -Money.parse(account.total_debit_value);
      if (code === "820") corporationTax += owed;
      else if (owed > 0)
        directors.push({
          name: account.name ?? code,
          nominalCode: code,
          owed: Money.round(owed),
        });
    }
    return { corporationTax: Money.round(corporationTax), directors };
  }

  /** The last day of the month `date` falls in. */
  static monthEnd(date: string): string {
    const [y, m] = date.split("-").map(Number) as [number, number];
    return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  }

  /**
   * The next corporation tax payment. The 820 liability holds this year's
   * estimate plus any earlier year still unpaid. When it exceeds the
   * estimate, the earlier year's tax comes first: the difference, due after
   * the last closed period. Otherwise it is this year's estimate, due after
   * this period.
   */
  static nextTax(
    liability: number,
    estimate: number,
    period: { ends_on: string; starts_on: string },
    periods: { ends_on: string; starts_on: string }[],
  ): { amount: number; basis: "earlier year" | "this year"; due: string } {
    const earlier = Money.round(liability - estimate);
    if (earlier > 0) {
      const closed = periods
        .map((p) => p.ends_on)
        .filter((end) => end < period.starts_on)
        .sort();
      const lastClosed =
        closed.at(-1) ?? AdminPack.addDays(period.starts_on, -1);
      return {
        amount: earlier,
        basis: "earlier year",
        due: AdminPack.taxDue(lastClosed),
      };
    }
    return {
      amount: Money.round(estimate),
      basis: "this year",
      due: AdminPack.taxDue(period.ends_on),
    };
  }

  /** Bank text with IBANs, sort codes and long digit runs masked. */
  static redact(text: string): string {
    return text
      .replace(
        /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g,
        "[masked]",
      )
      .replace(/\b\d{2}-\d{2}-\d{2}\b/g, "[masked]")
      .replace(/\d[\d ]{4,}\d/g, (run) =>
        run.replace(/\s/g, "").length >= 6 ? "[masked]" : run,
      );
  }

  /**
   * When corporation tax for a period ending `periodEnd` is due: nine months
   * and one day after the end. A year ending 31 August 2026 pays on
   * 1 June 2027.
   */
  static taxDue(periodEnd: string): string {
    // Nine months after the end, held to the last day of a shorter month,
    // then one day more: a period ending 30 May pays on 1 March.
    const [y, m, d] = periodEnd.split("-").map(Number) as [
      number,
      number,
      number,
    ];
    const last = new Date(Date.UTC(y, m - 1 + 10, 0)).getUTCDate();
    const nine = new Date(Date.UTC(y, m - 1 + 9, Math.min(d, last)))
      .toISOString()
      .slice(0, 10);
    return AdminPack.addDays(nine, 1);
  }

  /** An activity row for an invoice, expense or bill. */
  private static document(d: RawDocument, action: string): ActivityDocument {
    return {
      action,
      amount: Number(d.total_value ?? d.gross_value ?? 0),
      currency: d.currency ?? "",
      label: [d.reference, d.contact_name, d.description]
        .filter(Boolean)
        .join(" · "),
      ...(d.status ? { status: d.status } : {}),
    };
  }

  /** Read everything and assemble the pack for one day. */
  async build(date: string): Promise<AdminPackData> {
    const company = (
      await this.get<{
        company?: {
          annual_accounting_periods?: { ends_on: string; starts_on: string }[];
          currency?: string;
        };
      }>(["b", "c", "d"], "/v2/company")
    ).company;
    const currency = company?.currency ?? "GBP";
    const table = await this.deps.fx(currency);
    this.sources.push({
      path: table.url,
      readAt: this.stamp(),
      sections: ["b", "c", "d"],
    });
    const fx = new FxRates(currency, table);
    const unconverted = new Set<string>();
    const convert = (value: number, ccy: string): number | null => {
      const out = fx.convert(value, ccy);
      if (out === null) unconverted.add(ccy);
      return out;
    };

    const accounts = await this.list<RawBankAccount>(
      ["a", "c", "d"],
      "/v2/bank_accounts",
      "bank_accounts",
      {},
    );

    const balances = this.balances(accounts, convert);
    const activity = await this.activity(date, accounts);
    const forecast = await this.forecast(date, convert);
    const equity = await this.equity(
      date,
      company?.annual_accounting_periods ?? [],
      balances,
      convert,
    );

    return {
      activity,
      balances,
      companyCurrency: currency,
      date,
      equity,
      forecast,
      fx: { date: table.date, url: table.url },
      generatedAt: this.stamp(),
      sources: this.sources,
      unconverted: [...unconverted].sort(),
    };
  }

  /** Section (a). */
  private async activity(
    date: string,
    accounts: RawBankAccount[],
  ): Promise<AdminActivity> {
    const windowFrom = AdminPack.addDays(date, 1 - ACTIVITY_DAYS);
    const currencyOf = new Map(
      accounts.map((a) => [a.url, a.currency ?? ""] as [string, string]),
    );
    const categories = await this.get<
      Record<string, { description?: string; url?: string }[]>
    >(["a"], "/v2/categories");
    const categoryNames = new Map<string, string>();
    for (const group of Object.values(categories))
      for (const c of group)
        if (c.url && c.description) categoryNames.set(c.url, c.description);

    const transactions: ActivityTransaction[] = [];
    for (const account of accounts) {
      const rows = await this.list<RawBankTransaction>(
        ["a"],
        "/v2/bank_transactions",
        "bank_transactions",
        {
          bank_account: account.url,
          from_date: AdminPack.addDays(date, -LOOKBACK_DAYS),
          to_date: date,
        },
      );
      for (const tx of rows) {
        const explanations = tx.bank_transaction_explanations ?? [];
        const inWindow = (tx.dated_on ?? "") >= windowFrom;
        const today =
          (tx.created_at ?? "").startsWith(date) ||
          explanations.some((e) => (e.updated_at ?? "").startsWith(date));
        if (!inWindow && !today) continue;
        const kinds = [
          ...new Set(
            explanations.map((e) =>
              AdminPack.explanationKind(
                { bank_account: account.url, ...e },
                currencyOf,
                categoryNames,
              ),
            ),
          ),
        ];
        transactions.push({
          account: account.name ?? "bank account",
          amount: Number(tx.amount ?? 0),
          currency: account.currency ?? "",
          datedOn: tx.dated_on ?? "",
          description: AdminPack.redact(tx.description ?? "").replace(
            /[/\s]+$/,
            "",
          ),
          kinds: kinds.length ? kinds : ["unexplained"],
          unexplained: Number(tx.unexplained_amount ?? 0),
        });
      }
    }
    transactions.sort((a, b) => b.datedOn.localeCompare(a.datedOn));

    const since = `${date}T00:00:00Z`;
    const createdToday = (d: RawDocument) =>
      d.dated_on === date || (d.created_at ?? "").startsWith(date);

    const invoices: ActivityDocument[] = [];
    for (const inv of await this.list<RawDocument>(
      ["a"],
      "/v2/invoices",
      "invoices",
      { updated_since: since, view: "all" },
    )) {
      const actions = [
        ...(createdToday(inv) ? ["issued"] : []),
        ...(inv.paid_on === date ? ["paid"] : []),
      ];
      if (actions.length)
        invoices.push(AdminPack.document(inv, actions.join(", ")));
    }

    const expenses = (
      await this.list<RawDocument>(["a"], "/v2/expenses", "expenses", {
        updated_since: since,
      })
    )
      .filter(createdToday)
      .map((e) => AdminPack.document(e, "created"));

    const bills: ActivityDocument[] = [];
    for (const bill of await this.list<RawDocument>(
      ["a"],
      "/v2/bills",
      "bills",
      { updated_since: since },
    )) {
      const actions = [
        ...(createdToday(bill) ? ["created"] : []),
        ...(bill.paid_on === date ? ["paid"] : []),
      ];
      if (actions.length)
        bills.push(AdminPack.document(bill, actions.join(", ")));
    }

    return {
      bills,
      conversions: transactions.filter((t) => t.kinds.includes("conversion")),
      expenses,
      invoices,
      transactions,
      windowFrom,
    };
  }

  /** Section (d). */
  private balances(
    accounts: RawBankAccount[],
    convert: (value: number, ccy: string) => number | null,
  ): Balances {
    const rows = accounts.map((a) => {
      const balance = Number(a.current_balance ?? 0);
      const currency = a.currency ?? "";
      return {
        balance,
        companyValue: convert(balance, currency),
        currency,
        isPersonal: a.is_personal === true,
        name: a.name ?? "bank account",
        updatedAt: a.updated_at ?? "",
      };
    });
    const totalCompany = Money.round(
      rows
        .filter((r) => !r.isPersonal)
        .reduce((n, r) => n + (r.companyValue ?? 0), 0),
    );
    return { rows, totalCompany };
  }

  /**
   * Section (c), by the operator's rule of 2026-12-03.
   *
   * The release is the legal limit: retained profit carried forward for the
   * accounting year. The check is the cash left after the next corporation
   * tax payment: cash today, less what is owed to directors, less the
   * release, plus open invoices due on or before the tax date, less the tax.
   * Only a negative result is flagged.
   */
  private async equity(
    date: string,
    periods: { ends_on: string; starts_on: string }[],
    balances: Balances,
    convert: (value: number, ccy: string) => number | null,
  ): Promise<EquityAvailable> {
    const period = periods.find(
      (p) => p.starts_on <= date && date <= p.ends_on,
    );
    if (!period)
      throw new Error(
        `no accounting year in /v2/company covers ${date}; the legal limit cannot be read`,
      );
    const pl = (
      await this.get<{
        profit_and_loss_summary?: {
          less?: { title?: string; total?: string }[];
          retained_profit_carried_forward?: string;
        };
      }>(["c"], "/v2/accounting/profit_and_loss/summary", {
        from_date: period.starts_on,
        to_date: date,
      })
    ).profit_and_loss_summary;
    const legalLimit = Money.parse(pl?.retained_profit_carried_forward);
    const estimateRow = (pl?.less ?? []).find((l) =>
      /^corp/i.test(l.title ?? ""),
    );
    const corporationTaxEstimate = estimateRow
      ? Money.parse(estimateRow.total)
      : 0;

    const sheet =
      (
        await this.get<{ balance_sheet?: RawBalanceSheet }>(
          ["c"],
          "/v2/accounting/balance_sheet",
          { as_at_date: date },
        )
      ).balance_sheet ?? {};
    const { corporationTax, directors } = AdminPack.liabilities(sheet);
    const next = AdminPack.nextTax(
      corporationTax,
      corporationTaxEstimate,
      period,
      periods,
    );

    const open = await this.list<RawDocument>(
      ["c"],
      "/v2/invoices",
      "invoices",
      { view: "open_or_overdue" },
    );
    open.sort((a, b) => (a.due_on ?? "").localeCompare(b.due_on ?? ""));
    const schedule = open.map((inv) => {
      const dueValue = Number(inv.due_value ?? 0);
      const currency = inv.currency ?? "";
      const dueOn = inv.due_on ?? "";
      return {
        beforeTax: dueOn !== "" && dueOn <= next.due,
        companyValue: convert(dueValue, currency),
        currency,
        dueOn,
        dueValue,
        reference: inv.reference ?? "",
      };
    });
    const incomingBeforeTax = Money.round(
      schedule
        .filter((s) => s.beforeTax)
        .reduce((n, s) => n + (s.companyValue ?? 0), 0),
    );

    const release = Money.round(Math.max(0, legalLimit));
    const owed = directors.reduce((n, d) => n + d.owed, 0);
    const cash = balances.totalCompany;
    const cashAfterTax = Money.round(
      cash - owed - release + incomingBeforeTax - next.amount,
    );
    // A company balance no rate could convert leaves the cash figure
    // incomplete. A positive one only understates it; a negative one could
    // hide a shortfall, so the check is then unknown rather than passed.
    const hiddenDebit = balances.rows.some(
      (r) => !r.isPersonal && r.companyValue === null && r.balance < 0,
    );
    return {
      accountingYear: { endsOn: period.ends_on, startsOn: period.starts_on },
      cash,
      cashAfterTax,
      checkPassed: hiddenDebit ? null : cashAfterTax >= 0,
      corporationTaxEstimate: Money.round(corporationTaxEstimate),
      corporationTaxLiability: corporationTax,
      directors,
      incomingBeforeTax,
      legalLimit,
      nextTaxAmount: next.amount,
      nextTaxBasis: next.basis,
      nextTaxDue: next.due,
      release,
      schedule,
    };
  }

  /** Section (b). */
  private async forecast(
    date: string,
    convert: (value: number, ccy: string) => number | null,
  ): Promise<MonthForecast> {
    const monthStart = `${date.slice(0, 8)}01`;
    const monthEnd = AdminPack.monthEnd(date);
    const slips = await this.list<Timeslip & { url?: string }>(
      ["b"],
      "/v2/timeslips",
      "timeslips",
      { from_date: monthStart, to_date: date },
    );
    const projects = new Map(
      (
        await this.list<RawProject>(["b"], "/v2/projects", "projects", {
          view: "all",
        })
      ).map((p) => [p.url, p] as [string, RawProject]),
    );

    const hoursByProject = new Map<string, number>();
    for (const s of slips) {
      const key = s.project ?? "";
      hoursByProject.set(
        key,
        (hoursByProject.get(key) ?? 0) + Number(s.hours ?? 0),
      );
    }
    const estimateByProject = new Map<string, number>();
    const labelByProject = new Map<string, string>();
    for (const [label, mapping] of Object.entries(this.config.clients)) {
      labelByProject.set(mapping.project, label);
      const rule = Rules.ruleFor(this.config, label);
      if (!rule || rule.adHoc) continue;
      estimateByProject.set(
        mapping.project,
        Rules.expectedTotal(
          this.config,
          rule,
          AdminPack.addDays(date, 1),
          monthEnd,
        ),
      );
    }

    const keys = [
      ...new Set([...hoursByProject.keys(), ...estimateByProject.keys()]),
    ];
    const rows: ForecastRow[] = keys.map((key) => {
      const project = projects.get(key);
      const rate = AdminPack.hourlyRate(project);
      const recordedHours = Money.round(hoursByProject.get(key) ?? 0);
      const estimateHours = estimateByProject.get(key) ?? 0;
      // Hours with no readable rate have no value, which is not a value of 0.
      const priced = (hours: number) =>
        rate === null ? null : Money.round(hours * rate);
      const recordedValue = priced(recordedHours);
      const estimateValue = priced(estimateHours);
      const total =
        recordedValue === null || estimateValue === null
          ? null
          : Money.round(recordedValue + estimateValue);
      const currency = project?.currency ?? "";
      return {
        client: labelByProject.get(key) ?? project?.name ?? key,
        currency,
        estimateHours,
        estimateValue,
        hourlyRate: rate,
        recordedHours,
        recordedValue,
        total,
        totalCompany: total === null ? null : convert(total, currency),
      };
    });
    rows.sort((a, b) => a.client.localeCompare(b.client));

    const totalsByCurrency: Record<string, number> = {};
    for (const r of rows)
      if (r.total !== null)
        totalsByCurrency[r.currency] = Money.round(
          (totalsByCurrency[r.currency] ?? 0) + r.total,
        );
    return {
      monthEnd,
      monthStart,
      rows,
      totalCompany: Money.round(
        rows.reduce((n, r) => n + (r.totalCompany ?? 0), 0),
      ),
      totalsByCurrency,
      unpriced: rows
        .filter(
          (r) => r.hourlyRate === null && r.recordedHours + r.estimateHours > 0,
        )
        .map((r) => r.client),
    };
  }

  /** One authenticated GET, recorded as a source. */
  private async get<T>(
    sections: string[],
    path: string,
    query?: Record<string, string | number | undefined>,
  ): Promise<T> {
    const body = await this.client.request<T>({ path, query });
    const label = `GET ${path}`;
    const seen = this.sources.find((s) => s.path === label);
    if (seen)
      seen.sections = [...new Set([...seen.sections, ...sections])].sort();
    else this.sources.push({ path: label, readAt: this.stamp(), sections });
    return body;
  }

  /** A paged GET, every page followed. */
  private async list<T extends { url?: string }>(
    sections: string[],
    path: string,
    key: string,
    query: Record<string, string>,
  ): Promise<T[]> {
    return Paging.collect<T>(
      async (page) =>
        (
          await this.get<Record<string, T[] | undefined>>(sections, path, {
            ...query,
            page,
            per_page: PER_PAGE,
          })
        )[key] ?? [],
      PER_PAGE,
    );
  }

  /** The clock as ISO 8601 UTC, to the second. */
  private stamp(): string {
    return `${this.deps.now().toISOString().slice(0, 19)}Z`;
  }
}
