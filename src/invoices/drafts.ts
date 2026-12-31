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
      const name = HoursBilling.name(slip);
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
          `${HoursBilling.name(slip)}: the slip is not marked as billed on this invoice`,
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
  private static name(slip: Timeslip): string {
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
   * Create the draft and read it back. Plans again first, so a slip recorded
   * after the approved plan stops the write. The draft exists once the POST
   * returns, so a failed read-back is reported as a problem with its URL and
   * never thrown, which would invite a second draft.
   */
  async createDraft(request: HoursDraftRequest): Promise<DraftResult> {
    const check = await this.plan(request);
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
          comments: `Period: ${request.month.replace("-", "/")}`,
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

  /** Check the project's unbilled timeslips. Writes nothing. */
  async plan(expected: HoursExpectation): Promise<HoursCheck> {
    const slips = await this.timeslips({
      project: expected.project,
      view: "unbilled",
    });
    // The server's filters are not trusted alone: another project's slip, or a
    // billed one, must never count towards this invoice.
    return HoursBilling.check(
      slips.filter(
        (slip) => slip.project === expected.project && !slip.billed_on_invoice,
      ),
      expected,
    );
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
