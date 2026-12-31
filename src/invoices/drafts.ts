import type { IFreeAgentClient } from "../client/index.ts";
import type { Timeslip } from "../timesheets/index.ts";
import type {
  DraftReadBack,
  DraftResult,
  HoursCheck,
  HoursDraftRequest,
  HoursExpectation,
} from "./types.ts";

import { Money } from "../money/index.ts";
import { Paging } from "../paging/index.ts";

const PER_PAGE = 100;

/** One line of an invoice as read back. */
interface InvoiceLine {
  item_type?: string;
  price?: string;
  quantity?: string;
}

/** An invoice read with its lines. */
interface InvoiceWithItems {
  invoice_items?: InvoiceLine[];
  net_value?: string;
  status?: string;
}

/** The task attributes that decide the price of a slip. */
interface Task {
  billing_period?: string;
  billing_rate?: string;
  is_billable?: boolean;
}

/** An entry of the invoice list, as far as the duplicate check reads it. */
interface ExistingInvoice {
  comments?: string;
  project?: string;
  reference?: string;
  url?: string;
}

/** The reference suffix of an expenses invoice, which shares the Period line. */
const EXPENSES_SUFFIX = "-EXP";

/** The Period text in an hours invoice's comments. */
const period = (month: string) => `Period: ${month.replace("-", "/")}`;

/** Hours and money in hundredths, so sums carry no float drift. */
const hundredths = (value: number) => Math.round(value * 100);

/** Reasoning about an hours invoice, all of it pure. */
export class HoursBilling {
  /**
   * Check that a project's unbilled timeslips are exactly the month to bill.
   * FreeAgent bills every unbilled slip it is asked to include, so a slip from
   * another month would reach the client on this invoice.
   */
  static check(slips: Timeslip[], expected: HoursExpectation): HoursCheck {
    const problems: string[] = [];
    let total = 0;
    for (const slip of slips) {
      const name = HoursBilling.label(slip);
      const month = (slip.dated_on ?? "").slice(0, 7);
      if (month === "") problems.push(`${name}: the slip has no date`);
      else if (month < expected.month)
        problems.push(
          `${name}: unbilled slip from before ${expected.month}. Stop`,
        );
      else if (month > expected.month)
        problems.push(
          `${name}: unbilled slip from after ${expected.month}. Stop`,
        );
      if (!slip.task) problems.push(`${name}: the slip has no task`);
      if (!(slip.comment ?? "").trim())
        problems.push(`${name}: the slip has no description`);
      const hours = Number(slip.hours || Number.NaN);
      if (Number.isFinite(hours)) total += hundredths(hours);
      else problems.push(`${name}: the slip has no readable hours`);
    }
    const difference = total - hundredths(expected.hours);
    if (difference !== 0)
      problems.push(
        `unbilled slips total ${total / 100} h, the timesheet total is ${expected.hours} h, difference ${difference / 100} h`,
      );
    return {
      expectedNet: Money.round(expected.hours * expected.rate),
      ok: problems.length === 0,
      problems,
      slips: slips.map((slip) => ({
        comment: slip.comment ?? "",
        dated_on: slip.dated_on ?? "",
        hours: slip.hours ?? "",
        url: slip.url ?? "",
      })),
      totalHours: total / 100,
    };
  }

  /** Why an invoice may not carry this date for this month. */
  static checkDate(datedOn: string, month: string): string[] {
    const date = new Date(`${datedOn}T00:00:00Z`);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(datedOn) ||
      Number.isNaN(date.getTime()) ||
      date.toISOString().slice(0, 10) !== datedOn
    )
      return [`datedOn ${datedOn} is not a valid YYYY-MM-DD date`];
    if (datedOn.slice(0, 7) < month)
      return [`datedOn ${datedOn} is before the month ${month}`];
    return [];
  }

  /** Why the project's invoices already cover this month or reference. */
  static checkExisting(
    invoices: ExistingInvoice[],
    expected: HoursExpectation,
  ): string[] {
    const problems: string[] = [];
    for (const invoice of invoices) {
      if (invoice.project !== expected.project) continue;
      const name = `invoice ${invoice.reference ?? "(no reference)"}, ${invoice.url ?? "(no URL)"}`;
      if (expected.reference && invoice.reference === expected.reference)
        problems.push(`${name}: already has this reference. Stop`);
      else if (
        !(invoice.reference ?? "").endsWith(EXPENSES_SUFFIX) &&
        invoice.comments?.includes(period(expected.month))
      )
        problems.push(`${name}: already says ${period(expected.month)}. Stop`);
    }
    return problems;
  }

  /**
   * Why a task would not price its hours at the expected rate. FreeAgent
   * takes the price from the task, so this is checked before a draft exists.
   */
  static checkTask(url: string, task: Task, rate: number): string[] {
    const problems: string[] = [];
    if (
      hundredths(Number(task.billing_rate || Number.NaN)) !== hundredths(rate)
    )
      problems.push(
        `task ${url}: billing rate is ${task.billing_rate ?? "missing"}, not ${rate}`,
      );
    if (task.billing_period !== "hour")
      problems.push(
        `task ${url}: billing period is ${task.billing_period ?? "missing"}, not hour`,
      );
    if (task.is_billable === false)
      problems.push(`task ${url}: the task is not billable`);
    return problems;
  }

  /** Compare a created invoice and its slips with what was planned. */
  static verify(
    invoiceUrl: string,
    invoice: InvoiceWithItems,
    check: HoursCheck,
    current: Timeslip[],
    expected: HoursExpectation,
  ): DraftReadBack {
    const problems: string[] = [];
    if (invoice.status !== "Draft")
      problems.push(`status is ${invoice.status ?? "missing"}, not Draft`);

    const lines = (invoice.invoice_items ?? []).filter(
      (line) => line.item_type === "Hours",
    );
    const hours =
      lines.reduce(
        (sum, line) => sum + hundredths(Number(line.quantity ?? 0)),
        0,
      ) / 100;
    if (hundredths(hours) !== hundredths(expected.hours))
      problems.push(
        `the Hours lines total ${hours} h, expected ${expected.hours} h`,
      );

    const rates = lines.map((line) => Number(line.price ?? Number.NaN));
    for (const rate of rates) {
      if (hundredths(rate) !== hundredths(expected.rate))
        problems.push(`an Hours line is priced ${rate}, not ${expected.rate}`);
    }

    const netValue = Number(invoice.net_value ?? Number.NaN);
    if (hundredths(netValue) !== hundredths(check.expectedNet))
      problems.push(
        `net value is ${invoice.net_value ?? "missing"}, expected ${check.expectedNet}`,
      );

    const billedOn = new Map(
      current.map((slip) => [slip.url, slip.billed_on_invoice]),
    );
    for (const slip of check.slips) {
      if (billedOn.get(slip.url) !== invoiceUrl)
        problems.push(
          `${HoursBilling.label(slip)}: the slip is not marked as billed on this invoice`,
        );
    }
    return {
      hours,
      netValue,
      problems,
      rates,
      status: invoice.status,
    };
  }

  /** How a slip is named in a problem. */
  private static label(slip: Timeslip): string {
    return `slip ${slip.dated_on ?? "(no date)"}, ${slip.hours ?? "?"} h, ${slip.url ?? "(no URL)"}`;
  }
}

/**
 * Creates draft hours invoices from timeslips, so FreeAgent marks the time as
 * billed. It never sends an invoice and never changes a status.
 */
export class InvoiceDrafts {
  private readonly client: IFreeAgentClient;

  constructor(client: IFreeAgentClient) {
    this.client = client;
  }

  /**
   * Create the draft and read it back. Plans again first, so a slip or an
   * invoice recorded after the approved plan stops the write. The draft exists once the POST
   * returns, so a failed read-back is reported as a problem with its URL and
   * never thrown, which would invite a second draft.
   */
  async createDraft(request: HoursDraftRequest): Promise<DraftResult> {
    const planned = await this.plan(request);
    const problems = [
      ...planned.problems,
      ...HoursBilling.checkDate(request.datedOn, request.month),
      ...(await this.checkBankAccount(request)),
    ];
    const check = { ...planned, ok: problems.length === 0, problems };
    if (!check.ok) return { check, created: false };

    const body = await this.client.request<{ invoice?: { url?: string } }>({
      method: "POST",
      path: "/v2/invoices",
      payload: {
        invoice: {
          ...(request.currency === "SEK"
            ? { always_show_bic_and_iban: true }
            : {}),
          bank_account: request.bankAccount,
          comments: period(request.month),
          contact: request.contact,
          currency: request.currency,
          dated_on: request.datedOn,
          include_timeslips: "billed_grouped_by_single_timeslip",
          payment_terms_in_days: request.paymentTermsInDays,
          project: request.project,
          reference: request.reference,
          send_new_invoice_emails: false,
        },
      },
    });
    const url = body.invoice?.url;
    if (!url)
      throw new Error(
        "FreeAgent returned no invoice URL. Look for the draft before trying again",
      );

    let readBack: DraftReadBack;
    try {
      readBack = await this.readBack(url, check, request);
    } catch (error) {
      readBack = {
        problems: [
          `the draft was created but could not be read back: ${String(error)}`,
        ],
        rates: [],
      };
    }
    return { check, created: true, invoice: url, readBack };
  }

  /**
   * Check the project's unbilled timeslips, their tasks and the project's
   * invoices. Writes nothing.
   */
  async plan(expected: HoursExpectation): Promise<HoursCheck> {
    const slips = await this.timeslips({
      project: expected.project,
      view: "unbilled",
    });
    // The server's filters are not trusted alone: another project's slip, or a
    // billed one, must never count towards this invoice.
    const unbilled = slips.filter(
      (slip) => slip.project === expected.project && !slip.billed_on_invoice,
    );
    const check = HoursBilling.check(unbilled, expected);
    const problems = [
      ...check.problems,
      ...(await this.checkTasks(unbilled, expected.rate)),
      ...HoursBilling.checkExisting(
        await this.invoices(expected.project),
        expected,
      ),
    ];
    return { ...check, ok: problems.length === 0, problems };
  }

  private async checkBankAccount(
    request: HoursDraftRequest,
  ): Promise<string[]> {
    const { bank_account: account } = await this.client.request<{
      bank_account?: { currency?: string };
    }>({ path: new URL(request.bankAccount).pathname });
    if (account?.currency === request.currency) return [];
    return [
      `bank account ${request.bankAccount}: currency is ${account?.currency ?? "missing"}, not ${request.currency}`,
    ];
  }

  private async checkTasks(slips: Timeslip[], rate: number): Promise<string[]> {
    const problems: string[] = [];
    const urls = new Set(slips.flatMap((slip) => slip.task ?? []));
    for (const url of urls) {
      const { task } = await this.client.request<{ task?: Task }>({
        path: new URL(url).pathname,
      });
      problems.push(...HoursBilling.checkTask(url, task ?? {}, rate));
    }
    return problems;
  }

  /**
   * The invoices that could belong to the project. FreeAgent's invoice list
   * leaves out `comments` (observed), so each candidate without them is read
   * on its own. One without a `project` is read too, rather than skipped,
   * because a guard that skips what it cannot see passes in silence.
   */
  private async invoices(project: string): Promise<ExistingInvoice[]> {
    const listed = await Paging.collect<ExistingInvoice>(
      async (page) =>
        (
          await this.client.request<{ invoices?: ExistingInvoice[] }>({
            path: "/v2/invoices",
            query: { page, per_page: PER_PAGE, view: "all" },
          })
        ).invoices ?? [],
      PER_PAGE,
    );
    const candidates: ExistingInvoice[] = [];
    for (const item of listed) {
      if (item.project !== undefined && item.project !== project) continue;
      if (item.project !== undefined && item.comments !== undefined) {
        candidates.push(item);
        continue;
      }
      if (!item.url) {
        candidates.push(item);
        continue;
      }
      const { invoice } = await this.client.request<{
        invoice?: ExistingInvoice;
      }>({ path: new URL(item.url).pathname });
      candidates.push({ ...item, ...invoice });
    }
    return candidates;
  }

  private async readBack(
    url: string,
    check: HoursCheck,
    expected: HoursExpectation,
  ): Promise<DraftReadBack> {
    const { invoice } = await this.client.request<{
      invoice?: InvoiceWithItems;
    }>({
      path: new URL(url).pathname,
      query: { nested_invoice_items: "true" },
    });
    const dates = check.slips.map((slip) => slip.dated_on).sort();
    const current = await this.timeslips({
      from_date: dates[0],
      to_date: dates.at(-1),
    });
    return HoursBilling.verify(url, invoice ?? {}, check, current, expected);
  }

  private async timeslips(
    query: Record<string, string | undefined>,
  ): Promise<Timeslip[]> {
    return Paging.collect<Timeslip>(
      async (page) =>
        (
          await this.client.request<{ timeslips?: Timeslip[] }>({
            path: "/v2/timeslips",
            query: { ...query, page, per_page: PER_PAGE },
          })
        ).timeslips ?? [],
      PER_PAGE,
    );
  }
}
