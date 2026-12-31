import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { z } from "zod";

import type { AdminPack } from "../admin/index.ts";
import type { InvoiceDrafts } from "../invoices/index.ts";
import type { TimesheetPlan } from "../timesheets/index.ts";

import { AdminReport } from "../admin/index.ts";
import { TimesheetSync, TimesheetWriter } from "../timesheets/index.ts";

/** How the tools reach FreeAgent. A factory, so a missing credential is a tool error, not a crash at start. */
export interface TimesheetToolDeps {
  /** The standing-rules sync. */
  sync: () => TimesheetSync;
  /** Today's local date, YYYY-MM-DD. */
  today: () => string;
  /** The timesheet reader and writer. */
  writer: () => TimesheetWriter;
}

/** How the invoice tools reach FreeAgent. */
export interface InvoiceToolDeps {
  /** The draft hours invoice planner and writer. */
  drafts: () => InvoiceDrafts;
}

/** How the admin tools reach FreeAgent. */
export interface AdminToolDeps {
  /** The admin pack builder. */
  pack: () => AdminPack;
  /** Today's local date, YYYY-MM-DD. */
  today: () => string;
}

const DATE = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .describe("YYYY-MM-DD");
const HOURS = z
  .record(z.string(), z.number().positive())
  .describe('Total hours per configured client label, e.g. {"Acme": 40}');

const URI = z.url();
const HOURS_PLAN = {
  hours: z
    .number()
    .positive()
    .describe(
      "The month's timesheet total, checked against every timesheet system",
    ),
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .describe("Month to bill, YYYY-MM"),
  project: URI.describe("Project URI"),
  rate: z.number().positive().describe("Agreed price per hour"),
};

const text = (value: unknown) => ({
  content: [{ text: JSON.stringify(value, null, 2), type: "text" as const }],
});

async function planAll(
  writer: TimesheetWriter,
  from: string,
  to: string,
  hours: Record<string, number>,
): Promise<{ merged: TimesheetPlan; plans: TimesheetPlan[] }> {
  const plans: TimesheetPlan[] = [];
  for (const [client, total] of Object.entries(hours)) {
    plans.push(await writer.plan(client, from, to, total));
  }
  return { merged: TimesheetWriter.merge(plans), plans };
}

/**
 * The timesheet tools: the same four operations as the `freeagent timesheets`
 * CLI, with the same rules. `plan` and `show` never write; `apply` re-plans and
 * refuses on any conflict; `describe` changes only the comment.
 */
export function registerTimesheetTools(
  server: McpServer,
  deps: TimesheetToolDeps,
): void {
  server.registerTool(
    "timesheets_show",
    {
      annotations: { readOnlyHint: true },
      description:
        "List the timeslips recorded between two dates, with each day's description, and the timeslips that have no description yet.",
      inputSchema: { from: DATE, to: DATE },
    },
    async ({ from, to }) => {
      const slips = await deps.writer().list(from, to);
      return text({
        slips,
        undescribed: TimesheetWriter.undescribed(slips),
      });
    },
  );

  server.registerTool(
    "timesheets_plan",
    {
      annotations: { readOnlyHint: true },
      description:
        "Plan timeslips without writing: spread each client's total over the working days in the range, and report what would be created, what is already present, conflicts, and skipped days. Show this grid to the user before calling timesheets_apply.",
      inputSchema: { from: DATE, hours: HOURS, to: DATE },
    },
    async ({ from, hours, to }) =>
      text((await planAll(deps.writer(), from, to, hours)).merged),
  );

  server.registerTool(
    "timesheets_apply",
    {
      annotations: { destructiveHint: false, readOnlyHint: false },
      description:
        "Create the planned timeslips. Call only after the user approved the grid from timesheets_plan. Re-plans first, writes only what is missing, and writes nothing when any recorded day conflicts.",
      inputSchema: { from: DATE, hours: HOURS, to: DATE },
    },
    async ({ from, hours, to }) => {
      const writer = deps.writer();
      const { merged, plans } = await planAll(writer, from, to, hours);
      if (merged.conflicts.length > 0) {
        return {
          ...text({ conflicts: merged.conflicts, created: 0 }),
          isError: true,
        };
      }
      let created = 0;
      for (const plan of plans) created += (await writer.apply(plan)).length;
      return text({ created });
    },
  );

  server.registerTool(
    "timesheets_describe",
    {
      annotations: { destructiveHint: false, readOnlyHint: false },
      description:
        "Write each day's description as the comment on its timeslip. Only the comment changes. A description that matches no timeslip, or more than one, stops the call before anything is written.",
      inputSchema: {
        descriptions: z
          .array(
            z.object({
              client: z.string().min(1),
              comment: z.string().min(1),
              date: DATE,
            }),
          )
          .min(1),
      },
    },
    async ({ descriptions }) => {
      const updated = await deps.writer().describe(descriptions);
      return text({ described: updated.length });
    },
  );

  server.registerTool(
    "timesheets_sync",
    {
      annotations: {
        destructiveHint: false,
        idempotentHint: true,
        readOnlyHint: false,
      },
      description:
        "Write the hours the standing rules in finance.json cover, with no grid gate (operator decision of 2026-12-03). Creates missing slips, sets recorded hours that differ from a named-day override, and reports a recorded day that differs from the plain rule as a conflict without changing it. Describes slips that have no comment from the task database, or with the rule's defaultComment as a marked fallback. Never deletes a slip and never replaces a comment. Reads back after writing. Default range: the first of the month to today. dryRun returns the same report and writes nothing.",
      inputSchema: {
        dryRun: z.boolean().optional(),
        from: DATE.optional(),
        to: DATE.optional(),
      },
    },
    async ({ dryRun, from, to }) => {
      const range = TimesheetSync.defaultRange(to ?? deps.today());
      const report = await deps
        .sync()
        .run({ dryRun, from: from ?? range.from, to: range.to });
      const failed = (report.readBack?.mismatches.length ?? 0) > 0;
      return { ...text(report), ...(failed ? { isError: true } : {}) };
    },
  );
}

/**
 * The invoice tools. `invoices_plan` never writes; `invoices_create_draft`
 * plans again, creates a draft from the timeslips and reads it back. Neither
 * sends an invoice.
 */
export function registerInvoiceTools(
  server: McpServer,
  deps: InvoiceToolDeps,
): void {
  server.registerTool(
    "invoices_plan",
    {
      annotations: { readOnlyHint: true },
      description:
        "Read-only. Check that a project's unbilled timeslips are exactly the month to bill and equal the timesheet total, that each task bills the agreed rate per hour, and that the project has no invoice for the month or with the reference. Returns the slips, the totals and every problem, each naming the slip. Show this to the user before calling invoices_create_draft.",
      inputSchema: { ...HOURS_PLAN, reference: z.string().min(1).optional() },
    },
    async (input) => text(await deps.drafts().plan(input)),
  );

  server.registerTool(
    "invoices_create_draft",
    {
      annotations: { destructiveHint: false, readOnlyHint: false },
      description:
        "Create one draft hours invoice from the project's unbilled timeslips. Call only after the user approved the plan from invoices_plan. Plans again and writes nothing when the check fails, when datedOn is before the month or when the bank account is in another currency. Reads back status, hours, rate, net value and the slips' billing link, and reports every difference. Never sends the invoice.",
      inputSchema: {
        ...HOURS_PLAN,
        bankAccount: URI.describe("Bank account URI"),
        contact: URI.describe("Contact URI"),
        currency: z.string().regex(/^[A-Z]{3}$/),
        datedOn: DATE,
        paymentTermsInDays: z.number().int().nonnegative(),
        reference: z.string().min(1),
      },
    },
    async (input) => {
      const result = await deps.drafts().createDraft(input);
      const failed = !result.created || result.readBack.problems.length > 0;
      return { ...text(result), ...(failed ? { isError: true } : {}) };
    },
  );
}

/**
 * The admin tools. `admin_pack` only reads: it returns the evening admin
 * report as Markdown.
 */
export function registerAdminTools(
  server: McpServer,
  deps: AdminToolDeps,
): void {
  server.registerTool(
    "admin_pack",
    {
      annotations: { readOnlyHint: true },
      description:
        "Read-only. The admin pack for one day as Markdown: (a) bank, invoice, expense and bill activity; (b) the month's billing forecast from recorded hours and the standing rules; (c) equity available: the release is the legal limit (retained profit carried forward), checked against the cash left after the next corporation tax payment (legalLimit, nextTaxDue, nextTaxAmount, cashAfterTax), with open invoices by due date; (d) every bank balance converted to the company currency. Every section names its sources and read times. Default date: today.",
      inputSchema: { date: DATE.optional() },
    },
    async ({ date }) => {
      const data = await deps.pack().build(date ?? deps.today());
      return {
        content: [{ text: AdminReport.render(data), type: "text" as const }],
      };
    },
  );
}
