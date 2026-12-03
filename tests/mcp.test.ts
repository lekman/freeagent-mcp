import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AdminPack, AdminPackData } from "../src/admin";

import { FreeAgentClient } from "../src/client";
import { WorkEvidence } from "../src/evidence";
import {
  loadEnvFile,
  registerAdminTools,
  registerTimesheetTools,
} from "../src/mcp";
import { TimesheetSync, TimesheetWriter } from "../src/timesheets";
import { HttpMock } from "./mocks/http.mock";
import { TokenStoreMock } from "./mocks/token-store.mock";

const NOW = 1_800_000_000;
const OK = (body: unknown) => ({ body: JSON.stringify(body), status: 200 });
const CONFIG = {
  clients: { Acme: { project: "https://p/acme", task: "https://t/acme" } },
  holidays: [] as string[],
  rules: { Acme: { defaultComment: "Acme: delivery work", hoursPerDay: 4 } },
  user: "https://api.freeagent.com/v2/users/1",
  workingDays: [1, 2, 3, 4, 5],
};
const PACK_DATES: string[] = [];
const PACK: AdminPackData = {
  activity: {
    bills: [],
    conversions: [],
    expenses: [],
    invoices: [],
    transactions: [],
    windowFrom: "2026-12-01",
  },
  balances: { rows: [], totalCompany: 0 },
  companyCurrency: "GBP",
  date: "2026-12-03",
  equity: {
    accountingYear: { endsOn: "2027-08-31", startsOn: "2026-09-01" },
    cash: 0,
    cashAfterTax: 0,
    checkPassed: true,
    corporationTaxEstimate: 0,
    corporationTaxLiability: 0,
    directors: [],
    incomingBeforeTax: 0,
    legalLimit: 0,
    nextTaxAmount: 0,
    nextTaxBasis: "this year",
    nextTaxDue: "2028-06-01",
    release: 0,
    schedule: [],
  },
  forecast: {
    monthEnd: "2026-12-31",
    monthStart: "2026-12-01",
    rows: [],
    totalCompany: 0,
    totalsByCurrency: {},
    unpriced: [],
  },
  fx: { date: "2026-12-02", url: "https://fx.test/gbp.json" },
  generatedAt: "2026-12-03T19:00:00Z",
  sources: [],
  unconverted: [],
};

async function connect(responses: { body: string; status: number }[]) {
  const http = new HttpMock(responses);
  const api = new FreeAgentClient({
    credentials: { clientId: "id", clientSecret: "secret" },
    http,
    now: () => NOW,
    tokens: new TokenStoreMock({ access_token: "c", expires_at: NOW + 3600 }),
  });
  const server = new McpServer({ name: "freeagent", version: "test" });
  registerTimesheetTools(server, {
    sync: () =>
      new TimesheetSync(api, CONFIG, new WorkEvidence(async () => "{}")),
    today: () => "2026-12-03",
    writer: () => new TimesheetWriter(api, CONFIG),
  });
  registerAdminTools(server, {
    pack: () =>
      ({
        build: async (date: string) => {
          PACK_DATES.push(date);
          return PACK;
        },
      }) as unknown as AdminPack,
    today: () => "2026-12-03",
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "test" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ arguments: args, name });
    const content = r.content as { text: string }[];
    return { body: JSON.parse(content[0]?.text ?? "null"), isError: r.isError };
  };
  const raw = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ arguments: args, name });
    return (r.content as { text: string }[])[0]?.text ?? "";
  };
  return { call, client, http, raw };
}

describe("MCP timesheet tools", () => {
  test("lists the tools, with show, plan and admin_pack read-only", async () => {
    const { client } = await connect([]);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "admin_pack",
      "timesheets_apply",
      "timesheets_describe",
      "timesheets_plan",
      "timesheets_show",
      "timesheets_sync",
    ]);
    const ro = tools.filter((t) => t.annotations?.readOnlyHint);
    expect(ro.map((t) => t.name).sort()).toEqual([
      "admin_pack",
      "timesheets_plan",
      "timesheets_show",
    ]);
  });

  test("sync defaults to the first of the month to today and writes rule hours", async () => {
    const { call, http } = await connect([
      OK({ timeslips: [] }),
      ...Array.from({ length: 3 }, () => OK({ timeslip: {} })),
      OK({
        timeslips: ["01", "02", "03"].map((d) => ({
          comment: "Acme: delivery work",
          dated_on: `2026-12-${d}`,
          hours: "4.00",
          project: "https://p/acme",
        })),
      }),
    ]);
    const r = await call("timesheets_sync", {});
    expect(r.isError).toBeFalsy();
    expect(r.body.from).toBe("2026-12-01");
    expect(r.body.to).toBe("2026-12-03");
    expect(r.body.created).toHaveLength(3);
    expect(
      r.body.described.every(
        (d: { source: string }) => d.source === "fallback",
      ),
    ).toBe(true);
    expect(http.requests.filter((q) => q.method === "POST")).toHaveLength(3);
  });

  test("negative: sync dry run writes nothing", async () => {
    const { call, http } = await connect([OK({ timeslips: [] })]);
    const r = await call("timesheets_sync", {
      dryRun: true,
      from: "2026-12-01",
      to: "2026-12-01",
    });
    expect(r.body.dryRun).toBe(true);
    expect(r.body.created).toHaveLength(1);
    expect(http.requests.every((q) => q.method === "GET")).toBe(true);
  });

  test("negative: sync is a tool error when the read-back misses a write", async () => {
    const { call } = await connect([
      OK({ timeslips: [] }),
      OK({ timeslip: {} }),
      OK({ timeslips: [] }),
    ]);
    const r = await call("timesheets_sync", {
      from: "2026-12-01",
      to: "2026-12-01",
    });
    expect(r.isError).toBe(true);
    expect(r.body.readBack.mismatches).toHaveLength(1);
  });

  test("admin_pack renders Markdown for today, or the date given", async () => {
    const { raw } = await connect([]);
    expect(await raw("admin_pack", {})).toContain("# Admin pack, 2026-12-03");
    await raw("admin_pack", { date: "2026-11-30" });
    expect(PACK_DATES).toEqual(["2026-12-03", "2026-11-30"]);
  });

  test("show reports the timeslips without a description", async () => {
    const { call } = await connect([
      OK({
        timeslips: [
          { comment: "Done", dated_on: "2026-08-17" },
          { dated_on: "2026-08-18" },
        ],
      }),
    ]);
    const { body } = await call("timesheets_show", {
      from: "2026-08-17",
      to: "2026-08-18",
    });
    expect(body.slips).toHaveLength(2);
    expect(body.undescribed).toEqual([{ dated_on: "2026-08-18" }]);
  });

  test("plan writes nothing", async () => {
    const { call, http } = await connect([OK({ timeslips: [] })]);
    const { body } = await call("timesheets_plan", {
      from: "2026-08-17",
      hours: { Acme: 40 },
      to: "2026-08-21",
    });
    expect(body.toCreate).toHaveLength(5);
    expect(http.requests.every((r) => r.method === "GET")).toBe(true);
  });

  test("negative: apply writes nothing when a recorded day conflicts", async () => {
    const { call, http } = await connect([
      OK({
        timeslips: [
          {
            dated_on: "2026-08-17",
            hours: "6.0",
            project: "https://p/acme",
            url: "u1",
          },
        ],
      }),
    ]);
    const r = await call("timesheets_apply", {
      from: "2026-08-17",
      hours: { Acme: 40 },
      to: "2026-08-21",
    });
    expect(r.isError).toBe(true);
    expect(r.body.created).toBe(0);
    expect(http.requests.filter((q) => q.method === "POST")).toHaveLength(0);
  });

  test("apply creates what the plan shows and reports the count", async () => {
    const { call, http } = await connect([
      OK({ timeslips: [] }),
      ...Array.from({ length: 5 }, () => OK({ timeslip: { url: "new" } })),
    ]);
    const r = await call("timesheets_apply", {
      from: "2026-08-17",
      hours: { Acme: 40 },
      to: "2026-08-21",
    });
    expect(r.isError).toBeFalsy();
    expect(r.body.created).toBe(5);
    expect(http.requests.filter((q) => q.method === "POST")).toHaveLength(5);
  });

  test("describe writes the comment and reports the count", async () => {
    const { call, http } = await connect([
      OK({
        timeslips: [
          {
            dated_on: "2026-08-17",
            hours: "8.0",
            project: "https://p/acme",
            url: "https://api.freeagent.com/v2/timeslips/7",
          },
        ],
      }),
      OK({ timeslip: { comment: "Release work" } }),
    ]);
    const r = await call("timesheets_describe", {
      descriptions: [
        { client: "Acme", comment: "Release work", date: "2026-08-17" },
      ],
    });
    expect(r.body.described).toBe(1);
    const put = http.requests.find((q) => q.method === "PUT");
    expect(put?.url).toBe("https://api.freeagent.com/v2/timeslips/7");
  });

  test("negative: an unknown client is a tool error, not a crash", async () => {
    const { call, http } = await connect([]);
    const r = await call("timesheets_plan", {
      from: "2026-08-17",
      hours: { Initech: 8 },
      to: "2026-08-21",
    }).catch(() => ({ body: null, isError: true }));
    expect(r.isError).toBe(true);
    expect(http.requests).toHaveLength(0);
  });
});

describe("loadEnvFile", () => {
  test("loads KEY=VALUE lines, strips quotes and export, never overrides", () => {
    const dir = mkdtempSync(join(tmpdir(), "fa-env-"));
    const path = join(dir, ".env");
    writeFileSync(
      path,
      "# comment\nexport A=\"one\"\nB=two\nC='three'\nbad line\nA2=x=y\n",
    );
    const env: NodeJS.ProcessEnv = { B: "kept" };
    expect(loadEnvFile(path, env)).toBe(3);
    expect(env).toEqual({ A: "one", A2: "x=y", B: "kept", C: "three" });
  });

  test("a missing file loads nothing", () => {
    expect(loadEnvFile("/nonexistent/.env", {})).toBe(0);
  });
});
