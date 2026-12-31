import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, test } from "bun:test";

import type { ApiRequest, IFreeAgentClient } from "../src/client";
import type { HoursDraftRequest } from "../src/invoices";
import type { Timeslip } from "../src/timesheets";

import { HoursBilling, InvoiceDrafts } from "../src/invoices";
import { registerInvoiceTools } from "../src/mcp";
import { ApiMock } from "./mocks/api.mock";

const API = "https://api.freeagent.com/v2";
const PROJECT = `${API}/projects/1`;
const INVOICE = `${API}/invoices/9`;
const TASK = `${API}/tasks/1`;
const GOOD_TASK = {
  billing_period: "hour",
  billing_rate: "100.0",
  is_billable: true,
};
const EXPECTED = { hours: 16, month: "2026-11", project: PROJECT, rate: 100 };
const REQUEST: HoursDraftRequest = {
  ...EXPECTED,
  bankAccount: `${API}/bank_accounts/1`,
  contact: `${API}/contacts/1`,
  currency: "SEK",
  datedOn: "2026-11-30",
  paymentTermsInDays: 30,
  reference: "ACME-202611",
};

const slip = (id: number, extra: Partial<Timeslip> = {}): Timeslip => ({
  comment: "Delivery work",
  dated_on: `2026-11-0${id}`,
  hours: "8.0",
  project: PROJECT,
  task: TASK,
  url: `${API}/timeslips/${id}`,
  ...extra,
});
const SLIPS = [slip(2), slip(3)];
const LINKED = SLIPS.map((s) => ({ ...s, billed_on_invoice: INVOICE }));
const GOOD = {
  invoice_items: [{ item_type: "Hours", price: "100.0", quantity: "16.0" }],
  net_value: "1600.0",
  status: "Draft",
};

/** ApiMock for reads; records the one write the drafts may make. */
class DraftApi implements IFreeAgentClient {
  currency = "SEK";
  invoices: object[] = [];
  readonly posts: ApiRequest[] = [];
  readonly reads: ApiMock;
  single: object = {};
  task: object = GOOD_TASK;

  constructor(
    invoice: unknown = GOOD,
    after: Timeslip[] = LINKED,
    before: Timeslip[] = SLIPS,
    private readonly created: unknown = { invoice: { url: INVOICE } },
  ) {
    this.reads = new ApiMock({
      "/v2/bank_accounts/1": () => ({
        bank_account: { currency: this.currency },
      }),
      "/v2/invoices": () => ({ invoices: this.invoices }),
      // One invoice read on its own: the list leaves out comments.
      "/v2/invoices/1": () => ({ invoice: this.single }),
      "/v2/invoices/9": () => ({ invoice }),
      "/v2/tasks/1": () => ({ task: this.task }),
      // Filters as the API does, so a wrong read-back query finds no slips.
      "/v2/timeslips": (query) => ({
        timeslips: (query.view === "unbilled" ? before : after).filter(
          (s) =>
            (!query.project || s.project === query.project) &&
            (!query.from_date || s.dated_on! >= String(query.from_date)) &&
            (!query.to_date || s.dated_on! <= String(query.to_date)),
        ),
      }),
    });
  }

  async request<T>(request: ApiRequest): Promise<T> {
    if (request.method !== "POST") return this.reads.request<T>(request);
    this.posts.push(request);
    return this.created as T;
  }
}

const problems = (slips: Timeslip[]) =>
  HoursBilling.check(slips, EXPECTED).problems.join("\n");

describe("HoursBilling.check", () => {
  test("accepts exactly the month, reading string hours", () => {
    const check = HoursBilling.check(SLIPS, EXPECTED);
    expect(check.ok).toBe(true);
    expect(check.totalHours).toBe(16);
    expect(check.expectedNet).toBe(1600);
  });

  test("sums decimal hours without float drift", () => {
    const slips = [slip(2, { hours: "0.1" }), slip(3, { hours: "0.2" })];
    expect(HoursBilling.check(slips, { ...EXPECTED, hours: 0.3 }).ok).toBe(
      true,
    );
  });

  test("negative: names an older slip", () => {
    const old = slip(4, { dated_on: "2026-10-30" });
    expect(problems([...SLIPS, old])).toContain(
      `slip 2026-10-30, 8.0 h, ${old.url}: unbilled slip from before`,
    );
  });

  test("negative: names a slip after the month", () => {
    expect(problems([...SLIPS, slip(4, { dated_on: "2026-12-01" })])).toContain(
      "from after 2026-11",
    );
  });

  test("negative: a missing slip and an extra slip show both totals", () => {
    expect(problems([slip(2)])).toContain(
      "total 8 h, the timesheet total is 16 h, difference -8 h",
    );
    expect(problems([...SLIPS, slip(4)])).toContain("difference 8 h");
  });

  test("negative: an empty description, date or hours is a problem", () => {
    expect(problems([slip(2), slip(3, { comment: "  " })])).toContain(
      "no description",
    );
    const bare = problems([{ project: PROJECT }]);
    expect(bare).toContain("(no URL)");
    expect(bare).toContain("no date");
    expect(bare).toContain("no readable hours");
  });
});

describe("InvoiceDrafts", () => {
  test("plan ignores other projects and billed slips", async () => {
    const all = [
      ...SLIPS,
      slip(4, { project: `${API}/projects/2` }),
      slip(5, { billed_on_invoice: `${API}/invoices/1` }),
    ];
    // A server that ignores its filters.
    const api = new DraftApi();
    const reads = new ApiMock({
      "/v2/invoices": () => ({ invoices: [] }),
      "/v2/tasks/1": () => ({ task: GOOD_TASK }),
      "/v2/timeslips": () => ({ timeslips: all }),
    });
    Object.assign(api, { reads });
    const check = await new InvoiceDrafts(api).plan(EXPECTED);
    expect(check.ok).toBe(true);
    expect(check.slips).toHaveLength(2);
    expect(api.reads.requests[0]?.query).toMatchObject({
      project: PROJECT,
      view: "unbilled",
    });
  });

  test("negative: a failed check makes no POST", async () => {
    const api = new DraftApi(GOOD, LINKED, [slip(2)]);
    const result = await new InvoiceDrafts(api).createDraft(REQUEST);
    expect(result.created).toBe(false);
    expect(api.posts).toHaveLength(0);
  });

  test("posts the timeslips, never a typed line or expenses", async () => {
    const api = new DraftApi();
    const result = await new InvoiceDrafts(api).createDraft(REQUEST);
    expect(result.created && result.readBack.problems).toEqual([]);
    expect(api.posts).toHaveLength(1);
    expect(api.posts[0]?.path).toBe("/v2/invoices");
    expect(api.posts[0]?.payload).toEqual({
      invoice: {
        always_show_bic_and_iban: true,
        bank_account: REQUEST.bankAccount,
        comments: "Period: 2026/11",
        contact: REQUEST.contact,
        currency: "SEK",
        dated_on: "2026-11-30",
        include_timeslips: "billed_grouped_by_single_timeslip",
        payment_terms_in_days: 30,
        project: PROJECT,
        reference: "ACME-202611",
        send_new_invoice_emails: false,
      },
    });
  });

  test("leaves BIC and IBAN to the account default outside SEK", async () => {
    const api = Object.assign(new DraftApi(), { currency: "GBP" });
    await new InvoiceDrafts(api).createDraft({ ...REQUEST, currency: "GBP" });
    expect(JSON.stringify(api.posts[0]?.payload)).not.toContain("iban");
  });

  const flagged = async (invoice: unknown, after?: Timeslip[]) => {
    const api = new DraftApi(invoice, after);
    const result = await new InvoiceDrafts(api).createDraft(REQUEST);
    return result.created ? result.readBack.problems.join("\n") : "";
  };

  test("negative: read-back flags wrong hours", async () => {
    const items = [{ item_type: "Hours", price: "100.0", quantity: "8.0" }];
    expect(await flagged({ ...GOOD, invoice_items: items })).toContain(
      "total 8 h, expected 16 h",
    );
  });

  test("negative: read-back flags a wrong rate and net value", async () => {
    const items = [{ item_type: "Hours", price: "90.0", quantity: "16.0" }];
    const text = await flagged({
      ...GOOD,
      invoice_items: items,
      net_value: "1440.0",
    });
    expect(text).toContain("priced 90, not 100");
    expect(text).toContain("net value is 1440.0, expected 1600");
  });

  test("negative: read-back flags a status other than Draft", async () => {
    expect(await flagged({ ...GOOD, status: "Open" })).toContain(
      "status is Open, not Draft",
    );
    expect(await flagged({})).toContain("status is missing");
  });

  test("negative: read-back names a slip that is not linked", async () => {
    expect(await flagged(GOOD, [LINKED[0]!, SLIPS[1]!])).toContain(
      `${SLIPS[1]?.url}: the slip is not marked as billed`,
    );
  });

  test("negative: a failed read-back keeps the invoice URL", async () => {
    const api = new DraftApi(GOOD, LINKED, SLIPS, {
      invoice: { url: `${API}/invoices/10` },
    });
    const result = await new InvoiceDrafts(api).createDraft(REQUEST);
    expect(result.created && result.invoice).toBe(`${API}/invoices/10`);
    expect(result.created && result.readBack.problems[0]).toContain(
      "could not be read back",
    );
  });

  test("negative: a POST without an invoice URL throws", async () => {
    const api = new DraftApi(GOOD, LINKED, SLIPS, {});
    await expect(new InvoiceDrafts(api).createDraft(REQUEST)).rejects.toThrow(
      "no invoice URL",
    );
  });
});

describe("InvoiceDrafts refusals", () => {
  const refused = async (
    api: DraftApi,
    extra: Partial<HoursDraftRequest> = {},
  ) => {
    const result = await new InvoiceDrafts(api).createDraft({
      ...REQUEST,
      ...extra,
    });
    expect(result.created).toBe(false);
    expect(result.check.ok).toBe(false);
    expect(api.posts).toHaveLength(0);
    return result.check.problems.join("\n");
  };
  const withTask = (task: object) =>
    Object.assign(new DraftApi(), { task: { ...GOOD_TASK, ...task } });
  const withInvoice = (invoice: object) =>
    Object.assign(new DraftApi(), {
      invoices: [{ project: PROJECT, url: `${API}/invoices/1`, ...invoice }],
    });

  test("negative: a task with another rate", async () => {
    expect(await refused(withTask({ billing_rate: "90.0" }))).toContain(
      `task ${TASK}: billing rate is 90.0, not 100`,
    );
  });

  test("negative: a task billed per day", async () => {
    expect(await refused(withTask({ billing_period: "day" }))).toContain(
      "billing period is day, not hour",
    );
  });

  test("negative: a task that is not billable", async () => {
    expect(await refused(withTask({ is_billable: false }))).toContain(
      "not billable",
    );
  });

  test("negative: a slip without a task", async () => {
    const slips = [slip(2), slip(3, { task: undefined })];
    const api = new DraftApi(GOOD, LINKED, slips);
    expect(await refused(api)).toContain("the slip has no task");
  });

  test("negative: an invoice with the same reference, also in plan", async () => {
    const api = withInvoice({ reference: REQUEST.reference });
    expect(await refused(api)).toContain("already has this reference");
    const plan = await new InvoiceDrafts(api).plan(REQUEST);
    expect(plan.ok).toBe(false);
  });

  test("negative: an invoice for the month, also in plan", async () => {
    const api = withInvoice({ comments: "Period: 2026/11" });
    expect(await refused(api)).toContain("already says Period: 2026/11");
    const plan = await new InvoiceDrafts(api).plan(EXPECTED);
    expect(plan.ok).toBe(false);
  });

  test("negative: reads comments the invoice list leaves out", async () => {
    const api = withInvoice({ reference: "ACME-OTHER" });
    api.single = { comments: "Period: 2026/11" };
    expect(await refused(api)).toContain("already says Period: 2026/11");
  });

  test("negative: reads an invoice the list gives no project for", async () => {
    const api = Object.assign(new DraftApi(), {
      invoices: [{ reference: "ACME-OTHER", url: `${API}/invoices/1` }],
    });
    api.single = { comments: "Period: 2026/11", project: PROJECT };
    expect(await refused(api)).toContain("already says Period: 2026/11");
  });

  test("an expenses invoice for the month does not stop the hours draft", async () => {
    const api = withInvoice({
      comments: "Period: 2026/11",
      reference: "ACME-202611-EXP",
    });
    const result = await new InvoiceDrafts(api).createDraft(REQUEST);
    expect(result.created).toBe(true);
  });

  test("negative: finds an invoice on a later page", async () => {
    const other = { project: `${API}/projects/2` };
    const api = new DraftApi();
    const request = api.request.bind(api);
    api.request = async <T>(r: ApiRequest): Promise<T> => {
      if (r.path !== "/v2/invoices" || r.method === "POST") return request(r);
      expect(r.query?.view).toBe("all");
      const invoices =
        r.query?.page === 1
          ? Array.from({ length: 100 }, () => other)
          : [{ project: PROJECT, reference: REQUEST.reference }];
      return { invoices } as T;
    };
    expect(await refused(api)).toContain("already has this reference");
  });

  test("ignores another project's invoice", async () => {
    const api = withInvoice({
      comments: "Period: 2026/11",
      project: `${API}/projects/2`,
      reference: REQUEST.reference,
    });
    const result = await new InvoiceDrafts(api).createDraft(REQUEST);
    expect(result.created).toBe(true);
  });

  test("negative: datedOn before the month", async () => {
    expect(await refused(new DraftApi(), { datedOn: "2026-10-31" })).toContain(
      "before the month 2026-11",
    );
  });

  test("allows a datedOn after the month", async () => {
    const result = await new InvoiceDrafts(new DraftApi()).createDraft({
      ...REQUEST,
      datedOn: "2027-01-04",
    });
    expect(result.created).toBe(true);
  });

  test("negative: a datedOn that is not a date", async () => {
    for (const datedOn of ["2026-11-31", "2026-13-01", "30 November"]) {
      expect(await refused(new DraftApi(), { datedOn })).toContain(
        "not a valid YYYY-MM-DD date",
      );
    }
  });

  test("negative: a bank account in another currency", async () => {
    const api = Object.assign(new DraftApi(), { currency: "GBP" });
    expect(await refused(api)).toContain("currency is GBP, not SEK");
  });
});

describe("MCP invoice tools", () => {
  async function connect(api: IFreeAgentClient) {
    const server = new McpServer({ name: "freeagent", version: "test" });
    registerInvoiceTools(server, { drafts: () => new InvoiceDrafts(api) });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "test" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (name: string, args: object) => {
      const r = await client.callTool({
        arguments: args as Record<string, unknown>,
        name,
      });
      const content = r.content as { text: string }[];
      return {
        body: JSON.parse(content[0]?.text ?? "null"),
        isError: r.isError,
      };
    };
    return { call, client };
  }

  test("registers both, with only plan read-only", async () => {
    const { client } = await connect(new DraftApi());
    const { tools } = await client.listTools();
    expect(
      tools.map((t) => [t.name, t.annotations?.readOnlyHint]).sort(),
    ).toEqual([
      ["invoices_create_draft", false],
      ["invoices_plan", true],
    ]);
  });

  test("plan reports without writing; create returns the read-back", async () => {
    const api = new DraftApi();
    const { call } = await connect(api);
    const plan = await call("invoices_plan", EXPECTED);
    expect(plan.body.ok).toBe(true);
    expect(api.posts).toHaveLength(0);
    const made = await call("invoices_create_draft", REQUEST);
    expect(made.isError).toBeFalsy();
    expect(made.body.readBack.hours).toBe(16);
  });

  test("negative: create refuses a failed check and writes nothing", async () => {
    const api = new DraftApi(GOOD, LINKED, []);
    const { call } = await connect(api);
    const r = await call("invoices_create_draft", REQUEST);
    expect(r.isError).toBe(true);
    expect(r.body.created).toBe(false);
    expect(api.posts).toHaveLength(0);
  });

  test("negative: a read-back problem is a tool error", async () => {
    const { call } = await connect(new DraftApi({ ...GOOD, status: "Open" }));
    const r = await call("invoices_create_draft", REQUEST);
    expect(r.isError).toBe(true);
  });
});
