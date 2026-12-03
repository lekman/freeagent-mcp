import type {
  ActivityDocument,
  ActivityTransaction,
  AdminPackData,
} from "./types.ts";

/**
 * Renders the admin pack as Markdown.
 *
 * Every section ends with the reads it used and their times, so each figure
 * can be traced to a request. Nothing here reads the network.
 */
export class AdminReport {
  /** A number to two decimals with thousands separators, or `n/a`. */
  static money(value: number | null): string {
    if (value === null) return "n/a";
    return value.toLocaleString("en-GB", {
      maximumFractionDigits: 2,
      minimumFractionDigits: 2,
    });
  }

  /** The whole report. */
  static render(data: AdminPackData): string {
    const ccy = data.companyCurrency;
    const out: string[] = [
      `# Admin pack, ${data.date}`,
      "",
      `Generated ${data.generatedAt}. Company currency ${ccy}. Converted figures use the market rate table at ${data.fx.url}, dated ${data.fx.date}, not the rate the ledger booked. Account numbers, sort codes and IBANs are not shown.`,
      "",
      ...AdminReport.activity(data),
      ...AdminReport.forecast(data),
      ...AdminReport.equity(data),
      ...AdminReport.balances(data),
    ];
    if (data.unconverted.length)
      out.push(
        `No FX rate for ${data.unconverted.join(", ")}: those figures are left out of every ${ccy} total.`,
        "",
      );
    return `${out.join("\n").trimEnd()}\n`;
  }

  /** Section (a). */
  private static activity(data: AdminPackData): string[] {
    const a = data.activity;
    return [
      "## (a) Admin activity",
      "",
      `Bank transactions dated ${a.windowFrom} to ${data.date}, or created or explained on ${data.date}:`,
      "",
      ...AdminReport.transactions(a.transactions),
      "Currency conversions:",
      "",
      ...AdminReport.transactions(a.conversions),
      "Invoices issued or paid on the day:",
      "",
      ...AdminReport.documents(a.invoices),
      "Expenses created on the day:",
      "",
      ...AdminReport.documents(a.expenses),
      "Bills created or paid on the day:",
      "",
      ...AdminReport.documents(a.bills),
      AdminReport.sources(data, "a"),
      "",
    ];
  }

  /** Section (d). */
  private static balances(data: AdminPackData): string[] {
    const ccy = data.companyCurrency;
    const rows = data.balances.rows.map(
      (r) =>
        `| ${AdminReport.cell(r.name)}${r.isPersonal ? " (personal, not in total)" : ""} | ${r.currency} | ${AdminReport.money(r.balance)} | ${AdminReport.money(r.companyValue)} | ${r.updatedAt} |`,
    );
    return [
      "## (d) Bank balances",
      "",
      `| Account | Currency | Balance | ${ccy} | Feed updated |`,
      "| --- | --- | ---: | ---: | --- |",
      ...rows,
      `| **Total, company accounts** | | | **${AdminReport.money(data.balances.totalCompany)}** | |`,
      "",
      AdminReport.sources(data, "d"),
      "",
    ];
  }

  /** A table cell, with pipes and line breaks made safe. */
  private static cell(text: string): string {
    return text.replace(/\|/g, "/").replace(/\s+/g, " ").trim();
  }

  /** Invoices, expenses or bills as a table. */
  private static documents(rows: ActivityDocument[]): string[] {
    if (!rows.length) return ["None.", ""];
    return [
      "| Action | Item | Amount | Currency | Status |",
      "| --- | --- | ---: | --- | --- |",
      ...rows.map(
        (d) =>
          `| ${d.action} | ${AdminReport.cell(d.label)} | ${AdminReport.money(d.amount)} | ${d.currency} | ${d.status ?? ""} |`,
      ),
      "",
    ];
  }

  /** Section (c). */
  private static equity(data: AdminPackData): string[] {
    const e = data.equity;
    const ccy = data.companyCurrency;
    const m = AdminReport.money;
    const schedule = e.schedule.length
      ? [
          `| Due | Reference | Due value | ${ccy} | Cash test after |`,
          "| --- | --- | ---: | ---: | ---: |",
          ...e.schedule.map(
            (s) =>
              `| ${s.dueOn} | ${AdminReport.cell(s.reference)} | ${m(s.dueValue)} ${s.currency} | ${m(s.companyValue)} | ${m(s.cashAfter)} |`,
          ),
          "",
        ]
      : ["None.", ""];
    return [
      "## (c) Equity available",
      "",
      `| Figure | ${ccy} |`,
      "| --- | ---: |",
      `| Legal limit: retained profit carried forward, accounting year ${e.accountingYear.startsOn} to ${e.accountingYear.endsOn} | ${m(e.legalLimit)} |`,
      `| Cash across company bank accounts (section d) | ${m(e.cash)} |`,
      `| Less Corporation Tax (nominal 820) | ${m(-e.corporationTax)} |`,
      ...e.directors.map(
        (d) =>
          `| Less owed to director: ${AdminReport.cell(d.name)} (nominal ${d.nominalCode}) | ${m(-d.owed)} |`,
      ),
      `| Cash test | ${m(e.cashTest)} |`,
      `| **Releasable, the lower of the legal limit and the cash test** | **${m(e.releasable)}** |`,
      "",
      "Open invoices by due date, and the cash test once each is paid:",
      "",
      ...schedule,
      AdminReport.sources(data, "c"),
      "",
    ];
  }

  /** Section (b). */
  private static forecast(data: AdminPackData): string[] {
    const f = data.forecast;
    const ccy = data.companyCurrency;
    const m = AdminReport.money;
    const rows = f.rows.map(
      (r) =>
        `| ${AdminReport.cell(r.client)} | ${r.currency} | ${m(r.hourlyRate)} | ${r.recordedHours} | ${m(r.recordedValue)} | ${r.estimateHours} | ${m(r.estimateValue)} | ${m(r.total)} | ${m(r.totalCompany)} |`,
    );
    const byCurrency = Object.entries(f.totalsByCurrency)
      .map(([c, v]) => `${m(v)} ${c}`)
      .join(", ");
    return [
      `## (b) Month forecast, ${f.monthStart} to ${f.monthEnd}`,
      "",
      `Recorded hours are the timeslips from ${f.monthStart} to ${data.date}. The estimate is what the standing rules expect from the day after to ${f.monthEnd}, with overrides, bounds and holidays applied.`,
      "",
      `| Client | Currency | Rate per hour | Recorded h | Recorded | Estimate h | Estimate | Total | Total ${ccy} |`,
      "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
      ...(rows.length ? rows : ["| None | | | | | | | | |"]),
      "",
      `Total by project currency: ${byCurrency || "none"}. Total in ${ccy}: **${m(f.totalCompany)}**.`,
      "",
      AdminReport.sources(data, "b"),
      "",
    ];
  }

  /** The reads a section used, with times. */
  private static sources(data: AdminPackData, section: string): string {
    const used = data.sources
      .filter((s) => s.sections.includes(section))
      .map((s) => `${s.path} (read ${s.readAt})`);
    return `Sources: ${used.join("; ")}.`;
  }

  /** Bank transactions as a table. */
  private static transactions(rows: ActivityTransaction[]): string[] {
    if (!rows.length) return ["None.", ""];
    return [
      "| Date | Account | Amount | Explained as | Unexplained | Description |",
      "| --- | --- | ---: | --- | ---: | --- |",
      ...rows.map(
        (t) =>
          `| ${t.datedOn} | ${AdminReport.cell(t.account)} | ${AdminReport.money(t.amount)} ${t.currency} | ${t.kinds.join(", ")} | ${AdminReport.money(t.unexplained)} | ${AdminReport.cell(t.description)} |`,
      ),
      "",
    ];
  }
}
