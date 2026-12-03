import { describe, expect, test } from "bun:test";

import type { FinanceConfig } from "../src/config";

import { AdminPack, AdminReport, FxRates } from "../src/admin";
import { ApiMock } from "./mocks/api.mock";

const BASE = "https://api.freeagent.com/v2";
const A1 = `${BASE}/bank_accounts/1`;
const A2 = `${BASE}/bank_accounts/2`;
const A3 = `${BASE}/bank_accounts/3`;
const A4 = `${BASE}/bank_accounts/4`;
const ACME = `${BASE}/projects/1`;
const OTHER = `${BASE}/projects/2`;
const DATE = "2026-12-03";

// Placeholder figures, chosen so every total is easy to check by hand.
const CONFIG: FinanceConfig = {
  clients: { Acme: { project: ACME, task: `${BASE}/tasks/1` } },
  holidays: ["2026-12-25"],
  rules: { Acme: { hoursPerDay: 4, overrides: { "2026-12-24": 0 } } },
  user: `${BASE}/users/1`,
  workingDays: [1, 2, 3, 4, 5],
};

const FX = {
  date: "2026-12-02",
  rates: { eur: 1.25, sek: 10 },
  url: "https://fx.test/gbp.json",
};

const routes = (overrides: Record<string, unknown> = {}) => ({
  "/v2/accounting/balance_sheet": () => ({
    balance_sheet: {
      current_assets: {
        accounts: [
          { name: "Bank", nominal_code: "750-1", total_debit_value: 1000 },
          {
            name: "Expense Account: B",
            nominal_code: "905-2",
            total_debit_value: 50,
          },
        ],
      },
      current_liabilities: {
        accounts: [
          {
            name: "Corporation Tax",
            nominal_code: "820",
            total_debit_value: -300,
          },
          {
            name: "Expense Account: A",
            nominal_code: "905-1",
            total_debit_value: -100,
          },
          {
            name: "Director Loan Account: A",
            nominal_code: "907-1",
            total_debit_value: "-200",
          },
        ],
      },
    },
  }),
  "/v2/accounting/profit_and_loss/summary": () => ({
    profit_and_loss_summary: { retained_profit_carried_forward: "5000.00" },
  }),
  "/v2/bank_accounts": () => ({
    bank_accounts: [
      {
        currency: "GBP",
        current_balance: "1000.00",
        name: "Current",
        updated_at: "2026-12-03T05:00:00Z",
        url: A1,
      },
      {
        currency: "SEK",
        current_balance: "20000.00",
        name: "Foreign SEK",
        updated_at: "2026-12-03T05:01:00Z",
        url: A2,
      },
      {
        currency: "GBP",
        current_balance: "50.00",
        is_personal: true,
        name: "Personal",
        updated_at: "2026-12-01T00:00:00Z",
        url: A3,
      },
      {
        currency: "USD",
        current_balance: "100.00",
        name: "Dollar",
        updated_at: "2026-12-02T00:00:00Z",
        url: A4,
      },
    ],
  }),
  "/v2/bank_transactions": (q: Record<string, unknown>) => {
    const byAccount: Record<string, unknown[]> = {
      [A1]: [
        {
          amount: "-500.00",
          bank_transaction_explanations: [
            { category: `${BASE}/categories/908`, type: "Money Paid to User" },
          ],
          created_at: "2026-12-02T06:00:00Z",
          dated_on: "2026-12-02",
          description: "DIVIDEND///",
          unexplained_amount: "0.0",
        },
        {
          amount: "-20.00",
          bank_transaction_explanations: [
            {
              category: `${BASE}/categories/363`,
              updated_at: "2026-12-03T09:00:00Z",
            },
          ],
          created_at: "2026-11-20T06:00:00Z",
          dated_on: "2026-11-20",
          description: "FEE",
          unexplained_amount: "0.0",
        },
        {
          amount: "-5.00",
          created_at: "2026-11-15T06:00:00Z",
          dated_on: "2026-11-15",
          description: "OLD",
        },
      ],
      [A2]: [
        {
          amount: "10000.00",
          bank_transaction_explanations: [
            {
              linked_transfer_account: A1,
              type: "Transfer from Another Account",
            },
            { paid_invoice: `${BASE}/invoices/1`, type: "Invoice Receipt" },
          ],
          created_at: "2026-12-03T06:00:00Z",
          dated_on: "2026-12-03",
          description: "FROM GB33BUKB20201555555555 REF 12345678",
          unexplained_amount: "0.0",
        },
        { amount: "1.00", dated_on: "2026-12-03", description: "NEW" },
      ],
    };
    expect(q["from_date"]).toBe("2026-11-03");
    expect(q["to_date"]).toBe(DATE);
    return { bank_transactions: byAccount[String(q["bank_account"])] ?? [] };
  },
  "/v2/bills": () => ({
    bills: [
      {
        contact_name: "Globex",
        created_at: "2026-12-03T08:00:00Z",
        currency: "GBP",
        paid_on: DATE,
        reference: "B-1",
        status: "Paid",
        total_value: "120.00",
      },
      {
        contact_name: "Globex",
        created_at: "2026-11-03T08:00:00Z",
        currency: "GBP",
        dated_on: "2026-11-03",
        reference: "B-0",
        total_value: "1.00",
      },
    ],
  }),
  "/v2/categories": () => ({
    admin_expenses_categories: [
      { description: "Accommodation and Meals", url: `${BASE}/categories/285` },
    ],
    general_categories: [{ nominal_code: "x" }],
  }),
  "/v2/company": () => ({
    company: {
      annual_accounting_periods: [
        { ends_on: "2026-08-31", starts_on: "2025-09-01" },
        { ends_on: "2027-08-31", starts_on: "2026-09-01" },
      ],
      currency: "GBP",
    },
  }),
  "/v2/expenses": () => ({
    expenses: [
      {
        created_at: "2026-12-03T10:00:00Z",
        currency: "GBP",
        description: "Train",
        gross_value: "-30.00",
      },
      {
        created_at: "2026-11-30T10:00:00Z",
        currency: "GBP",
        dated_on: "2026-11-30",
        description: "Old",
        gross_value: "-1.00",
      },
    ],
  }),
  "/v2/invoices": (q: Record<string, unknown>) =>
    q["view"] === "open_or_overdue"
      ? {
          invoices: [
            {
              currency: "SEK",
              due_on: "2026-12-20",
              due_value: "10000.00",
              reference: "ACME-202611",
            },
            {
              currency: "GBP",
              due_on: "2026-12-10",
              due_value: "500.00",
              reference: "GLOBEX-202611",
            },
          ],
        }
      : {
          invoices: [
            {
              contact_name: "Acme",
              currency: "SEK",
              dated_on: DATE,
              reference: "ACME-202612",
              status: "Draft",
              total_value: "1000.00",
            },
            {
              contact_name: "Globex",
              currency: "GBP",
              paid_on: DATE,
              reference: "GLOBEX-202610",
              status: "Paid",
              total_value: "200.00",
            },
            {
              contact_name: "Globex",
              currency: "GBP",
              dated_on: "2026-11-01",
              reference: "OTHER",
              total_value: "1.00",
            },
          ],
        },
  "/v2/projects": () => ({
    projects: [
      {
        billing_period: "hour",
        currency: "GBP",
        name: "Acme project",
        normal_billing_rate: "100.0",
        url: ACME,
      },
      {
        billing_period: "day",
        currency: "SEK",
        hours_per_day: "8.0",
        name: "Other project",
        normal_billing_rate: "8000.0",
        url: OTHER,
      },
    ],
  }),
  "/v2/timeslips": () => ({
    timeslips: [
      { dated_on: "2026-12-01", hours: "4.0", project: ACME },
      { dated_on: "2026-12-02", hours: "4.0", project: ACME },
      { dated_on: "2026-12-03", hours: "6.0", project: ACME },
      { dated_on: "2026-12-02", hours: "2.0", project: OTHER },
    ],
  }),
  ...overrides,
});

const build = async (overrides: Record<string, unknown> = {}) => {
  const api = new ApiMock(routes(overrides) as never);
  const fxCalls: string[] = [];
  const pack = new AdminPack(api, CONFIG, {
    fx: async (base) => {
      fxCalls.push(base);
      return FX;
    },
    now: () => new Date("2026-12-03T19:00:00.123Z"),
  });
  return { api, data: await pack.build(DATE), fxCalls };
};

describe("AdminPack calculations", () => {
  test("(d) balances convert to the company currency; personal and unrated accounts stay out of the total", async () => {
    const { data, fxCalls } = await build();
    expect(fxCalls).toEqual(["GBP"]);
    expect(data.balances.rows.map((r) => [r.name, r.companyValue])).toEqual([
      ["Current", 1000],
      ["Foreign SEK", 2000],
      ["Personal", 50],
      ["Dollar", null],
    ]);
    expect(data.balances.totalCompany).toBe(3000);
    expect(data.unconverted).toEqual(["USD"]);
  });

  test("(c) releasable is the lower of retained profit and the cash test", async () => {
    const { data } = await build();
    const e = data.equity;
    expect(e.accountingYear).toEqual({
      endsOn: "2027-08-31",
      startsOn: "2026-09-01",
    });
    expect(e.legalLimit).toBe(5000);
    expect(e.corporationTax).toBe(300);
    // 905-2 is in debit: that director owes the company, so it is left out.
    expect(e.directors).toEqual([
      { name: "Expense Account: A", nominalCode: "905-1", owed: 100 },
      { name: "Director Loan Account: A", nominalCode: "907-1", owed: 200 },
    ]);
    expect(e.cash).toBe(3000);
    expect(e.cashTest).toBe(2400);
    expect(e.releasable).toBe(2400);
    expect(
      e.schedule.map((s) => [s.dueOn, s.companyValue, s.cashAfter]),
    ).toEqual([
      ["2026-12-10", 500, 2900],
      ["2026-12-20", 1000, 3900],
    ]);
  });

  test("(c) the legal limit caps the release when cash is ample", async () => {
    const { data } = await build({
      "/v2/accounting/profit_and_loss/summary": () => ({
        profit_and_loss_summary: { retained_profit_carried_forward: "1000.00" },
      }),
    });
    expect(data.equity.releasable).toBe(1000);
  });

  test("(c) a negative cash test releases nothing", async () => {
    const { data } = await build({
      "/v2/accounting/balance_sheet": () => ({
        balance_sheet: {
          current_liabilities: {
            accounts: [{ nominal_code: "820", total_debit_value: -9000 }],
          },
        },
      }),
    });
    expect(data.equity.cashTest).toBe(-6000);
    expect(data.equity.releasable).toBe(0);
  });

  test("negative: no accounting year covering the date stops the pack", async () => {
    expect(
      build({ "/v2/company": () => ({ company: { currency: "GBP" } }) }),
    ).rejects.toThrow("no accounting year");
  });

  test("negative: a missing retained profit is refused, not read as zero", async () => {
    expect(
      build({
        "/v2/accounting/profit_and_loss/summary": () => ({}),
      }),
    ).rejects.toThrow("missing monetary value");
  });

  test("(b) recorded hours at each project's hourly rate, plus the rules' estimate", async () => {
    const { data } = await build();
    const f = data.forecast;
    expect([f.monthStart, f.monthEnd]).toEqual(["2026-12-01", "2026-12-31"]);
    // 4 Dec to 31 Dec: 19 working days, less the 24th (override 0) and
    // the 25th (holiday), at 4h.
    expect(f.rows).toEqual([
      {
        client: "Acme",
        currency: "GBP",
        estimateHours: 72,
        estimateValue: 7200,
        hourlyRate: 100,
        recordedHours: 14,
        recordedValue: 1400,
        total: 8600,
        totalCompany: 8600,
      },
      {
        client: "Other project",
        currency: "SEK",
        estimateHours: 0,
        estimateValue: 0,
        hourlyRate: 1000,
        recordedHours: 2,
        recordedValue: 2000,
        total: 2000,
        totalCompany: 200,
      },
    ]);
    expect(f.totalsByCurrency).toEqual({ GBP: 8600, SEK: 2000 });
    expect(f.totalCompany).toBe(8800);
  });

  test("(a) activity: the last three days, plus what was created or explained today", async () => {
    const { data } = await build();
    const a = data.activity;
    expect(a.windowFrom).toBe("2026-12-01");
    expect(a.transactions.map((t) => [t.datedOn, t.kinds])).toEqual([
      ["2026-12-03", ["conversion", "invoice receipt"]],
      ["2026-12-03", ["unexplained"]],
      ["2026-12-02", ["dividend"]],
      ["2026-11-20", ["fees"]],
    ]);
    expect(a.conversions).toHaveLength(1);
    expect(a.transactions[2]?.description).toBe("DIVIDEND");
    expect(a.transactions[0]?.description).toBe("FROM [masked] REF [masked]");
    expect(a.invoices).toEqual([
      {
        action: "issued",
        amount: 1000,
        currency: "SEK",
        label: "ACME-202612 · Acme",
        status: "Draft",
      },
      {
        action: "paid",
        amount: 200,
        currency: "GBP",
        label: "GLOBEX-202610 · Globex",
        status: "Paid",
      },
    ]);
    expect(a.expenses).toEqual([
      { action: "created", amount: -30, currency: "GBP", label: "Train" },
    ]);
    expect(a.bills).toEqual([
      {
        action: "created, paid",
        amount: 120,
        currency: "GBP",
        label: "B-1 · Globex",
        status: "Paid",
      },
    ]);
  });

  test("it only reads, and records every read with its time", async () => {
    const { api, data } = await build();
    expect(api.requests.every((r) => (r.method ?? "GET") === "GET")).toBe(true);
    expect(data.generatedAt).toBe("2026-12-03T19:00:00Z");
    expect(data.sources.map((s) => s.path)).toContain(
      "https://fx.test/gbp.json",
    );
    const invoices = data.sources.find((s) => s.path === "GET /v2/invoices");
    expect(invoices?.sections).toEqual(["a", "c"]);
    expect(invoices?.readAt).toBe("2026-12-03T19:00:00Z");
  });
});

describe("AdminPack helpers", () => {
  const currencyOf = new Map([
    [A1, "GBP"],
    [A2, "SEK"],
    [A3, "GBP"],
  ]);
  const names = new Map([
    [`${BASE}/categories/285`, "Accommodation and Meals"],
  ]);
  const kind = (e: Record<string, string>) =>
    AdminPack.explanationKind(e, currencyOf, names);

  test("explanation kinds", () => {
    expect(kind({ type: "Dividend" })).toBe("dividend");
    expect(kind({ type: "Invoice Receipt" })).toBe("invoice receipt");
    expect(kind({ paid_bill: "b" })).toBe("bill payment");
    expect(kind({ type: "Bill Payment" })).toBe("bill payment");
    expect(kind({ bank_account: A1, linked_transfer_account: A3 })).toBe(
      "transfer",
    );
    expect(kind({ bank_account: A1, linked_transfer_account: A2 })).toBe(
      "conversion",
    );
    expect(kind({ type: "Transfer to Another Account" })).toBe("transfer");
    expect(kind({ category: `${BASE}/categories/390` })).toBe("conversion");
    expect(kind({ category: `${BASE}/categories/363` })).toBe("fees");
    expect(kind({ category: `${BASE}/categories/905` })).toBe(
      "expense payment",
    );
    expect(kind({ category: `${BASE}/categories/285` })).toBe(
      "Accommodation and Meals",
    );
    expect(kind({ category: `${BASE}/categories/999`, type: "Payment" })).toBe(
      "payment",
    );
    expect(kind({})).toBe("unexplained");
  });

  test("hourly rates: per hour, per day over hours per day, else null", () => {
    expect(AdminPack.hourlyRate({ normal_billing_rate: "90", url: "p" })).toBe(
      90,
    );
    expect(
      AdminPack.hourlyRate({
        billing_period: "day",
        hours_per_day: "7.5",
        normal_billing_rate: "750",
        url: "p",
      }),
    ).toBe(100);
    expect(
      AdminPack.hourlyRate({
        billing_period: "day",
        normal_billing_rate: "750",
        url: "p",
      }),
    ).toBeNull();
    expect(AdminPack.hourlyRate({ url: "p" })).toBeNull();
    expect(AdminPack.hourlyRate(undefined)).toBeNull();
  });

  test("liabilities read an empty sheet as nothing owed", () => {
    expect(AdminPack.liabilities({})).toEqual({
      corporationTax: 0,
      directors: [],
    });
    expect(
      AdminPack.liabilities({
        current_assets: {
          accounts: [
            { nominal_code: "820", total_debit_value: 40 },
            { nominal_code: "907", total_debit_value: -5 },
          ],
        },
      }),
    ).toEqual({
      corporationTax: 0,
      directors: [{ name: "907", nominalCode: "907", owed: 5 }],
    });
  });

  test("dates and masking", () => {
    expect(AdminPack.monthEnd("2026-02-10")).toBe("2026-02-28");
    expect(AdminPack.addDays("2026-12-01", -2)).toBe("2026-11-29");
    expect(AdminPack.redact("SORT 20-20-15 ACC 1234 5678 ID 12345")).toBe(
      "SORT [masked] ACC [masked] ID 12345",
    );
  });

  test("FX converts by dividing by the base's rate, and refuses an unknown currency", () => {
    const fx = new FxRates("gbp", FX);
    expect(fx.convert(100, "GBP")).toBe(100);
    expect(fx.convert(1000, "sek")).toBe(100);
    expect(fx.convert(1, "XXX")).toBeNull();
  });
});

describe("AdminReport", () => {
  test("renders every section with sources, and never an IBAN or account number", async () => {
    const { data } = await build();
    const md = AdminReport.render(data);
    for (const heading of [
      "# Admin pack, 2026-12-03",
      "## (a) Admin activity",
      "## (b) Month forecast, 2026-12-01 to 2026-12-31",
      "## (c) Equity available",
      "## (d) Bank balances",
    ])
      expect(md).toContain(heading);
    expect(md).toContain(
      "| **Releasable, the lower of the legal limit and the cash test** | **2,400.00** |",
    );
    expect(md).toContain("| Less Corporation Tax (nominal 820) | -300.00 |");
    expect(md).toContain(
      "| Personal (personal, not in total) | GBP | 50.00 | 50.00 |",
    );
    expect(md).toContain("| Dollar | USD | 100.00 | n/a |");
    expect(md).toContain("Total in GBP: **8,800.00**");
    expect(md).toContain("No FX rate for USD");
    expect(md).toMatch(
      /Sources: GET \/v2\/company \(read 2026-12-03T19:00:00Z\)/,
    );
    expect(md).not.toContain("GB33BUKB");
    expect(md).not.toContain("12345678");
  });

  test("empty sections say None", async () => {
    const { data } = await build({
      "/v2/bank_accounts": () => ({}),
      "/v2/bills": () => ({}),
      "/v2/expenses": () => ({}),
      "/v2/invoices": () => ({}),
      "/v2/timeslips": () => ({}),
    });
    const md = AdminReport.render({
      ...data,
      forecast: { ...data.forecast, rows: [], totalsByCurrency: {} },
    });
    expect(md).toContain("None.");
    expect(md).toContain("| None | | | | | | | | |");
    expect(md).toContain("Total by project currency: none.");
    expect(md).not.toContain("No FX rate");
  });

  test("money formats with separators and n/a for null", () => {
    expect(AdminReport.money(1234.5)).toBe("1,234.50");
    expect(AdminReport.money(null)).toBe("n/a");
  });
});
