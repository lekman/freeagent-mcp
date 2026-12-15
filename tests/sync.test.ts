import { describe, expect, test } from "bun:test";

import type { FinanceConfig } from "../src/config";
import type { WorkReport } from "../src/evidence";

import { FreeAgentClient } from "../src/client";
import { Config } from "../src/config";
import { WorkEvidence } from "../src/evidence";
import { Rules, TimesheetSync } from "../src/timesheets";
import { HttpMock } from "./mocks/http.mock";
import { TokenStoreMock } from "./mocks/token-store.mock";

const NOW = 1_800_000_000;
const OK = (body: unknown) => ({ body: JSON.stringify(body), status: 200 });
const ACME = "https://p/acme";
const GLOBEX = "https://p/globex";
const SLIP = (n: number) => `https://api.freeagent.com/v2/timeslips/${n}`;

// December 2026: the 1st is a Tuesday, the 5th a Saturday.
const CONFIG: FinanceConfig = {
  clients: {
    Acme: { project: ACME, task: "https://t/acme" },
    Globex: { project: GLOBEX, task: "https://t/globex" },
  },
  holidays: ["2026-12-04"],
  rules: {
    Acme: {
      defaultComment: "Acme: delivery work",
      from: "2026-12-01",
      hoursPerDay: 4,
      overrides: { "2026-12-03": 6, "2026-12-05": 2 },
      tasksClient: "acme",
      until: null,
    },
    Globex: { adHoc: true, defaultComment: "Globex: support" },
  },
  user: "https://api.freeagent.com/v2/users/1",
  workingDays: [1, 2, 3, 4, 5],
};

const report = (titles: string[]): string =>
  JSON.stringify({
    clients: [
      {
        id: "acme",
        tasks: titles.map((title, i) => ({
          pullRequests: [`acme-org/app#${i + 10}`],
          title,
          tracker: i === 0 ? { key: "PROJ-1" } : null,
        })),
      },
    ],
  } satisfies WorkReport);

/** Evidence runner answering per date; unknown dates have no tasks. */
const runner =
  (byDate: Record<string, string[]>, calls: string[][] = []) =>
  async (args: string[]) => {
    calls.push(args);
    return report(byDate[args[2] ?? ""] ?? []);
  };

const build = (
  responses: { body: string; status: number }[],
  config: FinanceConfig = CONFIG,
  evidence = new WorkEvidence(runner({})),
) => {
  const http = new HttpMock(responses);
  const client = new FreeAgentClient({
    credentials: { clientId: "id", clientSecret: "secret" },
    http,
    now: () => NOW,
    tokens: new TokenStoreMock({ access_token: "c", expires_at: NOW + 3600 }),
  });
  return { http, sync: new TimesheetSync(client, config, evidence) };
};

const writes = (http: HttpMock) =>
  http.requests
    .filter((r) => r.method !== "GET")
    .map((r) => ({
      body: JSON.parse(r.body ?? "{}"),
      method: r.method,
      url: r.url,
    }));

describe("Config rules", () => {
  const base = { clients: CONFIG.clients, user: "u" };

  test("a valid rules object is kept; none means no rules key", () => {
    expect(Config.parse({ ...base, rules: CONFIG.rules }).rules).toEqual(
      CONFIG.rules ?? {},
    );
    expect("rules" in Config.parse(base)).toBe(false);
    expect("rules" in Config.parse({ ...base, rules: null })).toBe(false);
  });

  test.each([
    [[], "must be an object of label"],
    [{ Acme: 4 }, "must be an object"],
    [{ Initech: { hoursPerDay: 4 } }, "names no client"],
    [{ Acme: { adHoc: "yes" } }, "`adHoc` must be true or false"],
    [{ Acme: {} }, "`hoursPerDay` must be a positive number"],
    [{ Acme: { hoursPerDay: 0 } }, "`hoursPerDay` must be a positive number"],
    [{ Acme: { from: "1 Dec", hoursPerDay: 4 } }, "`from` must be YYYY-MM-DD"],
    [{ Acme: { hoursPerDay: 4, until: 5 } }, "`until` must be YYYY-MM-DD"],
    [{ Acme: { hoursPerDay: 4, overrides: 3 } }, "`overrides` must be"],
    [{ Acme: { hoursPerDay: 4, overrides: { "2026-12-03": -1 } } }, "override"],
    [{ Acme: { hoursPerDay: 4, overrides: { tomorrow: 2 } } }, "override"],
    [{ Acme: { hoursPerDay: 4, tasksClient: 7 } }, "`tasksClient` must be"],
    [{ Acme: { adHoc: true, defaultComment: [] } }, "`defaultComment` must"],
    [{ Acme: { from: "2026-02-31", hoursPerDay: 4 } }, "`from` must be"],
    [{ Acme: { hoursPerDay: 4, overrides: { "2026-13-01": 2 } } }, "override"],
    [
      { Acme: { hoursPerDay: 4 }, acme: { hoursPerDay: 6 } },
      "repeats another rule's label",
    ],
  ])("negative: rules %j is rejected", (rules, message) => {
    expect(() => Config.parse({ ...base, rules })).toThrow(message);
  });
});

describe("Rules", () => {
  const acme = CONFIG.rules?.["Acme"] ?? {};
  const at = (date: string) => Rules.expected(CONFIG, acme, date);

  test("a working day carries the rule's hours", () => {
    expect(at("2026-12-01")).toEqual({ hours: 4, source: "rule" });
  });

  test("an override wins on a working day and on a weekend", () => {
    expect(at("2026-12-03")).toEqual({ hours: 6, source: "override" });
    expect(at("2026-12-05")).toEqual({ hours: 2, source: "override" });
  });

  test("a holiday and a weekend expect no hours", () => {
    expect(at("2026-12-04")).toEqual({ hours: 0, source: "rule" });
    expect(at("2026-12-06")).toEqual({ hours: 0, source: "rule" });
  });

  test("a rule's own holiday expects no hours, and only for that rule", () => {
    const off = { ...acme, holidays: ["2026-12-07"] };
    expect(Rules.expected(CONFIG, off, "2026-12-07")).toEqual({
      hours: 0,
      source: "rule",
    });
    expect(at("2026-12-07")).toEqual({ hours: 4, source: "rule" });
    // 1, 2 at 4h; 3 at 6h; 4 holiday; 5 at 2h; 6 Sunday; 7 the rule's holiday.
    expect(Rules.expectedTotal(CONFIG, off, "2026-12-01", "2026-12-07")).toBe(
      16,
    );
  });

  test("an override still wins on a rule's own holiday", () => {
    const off = {
      ...acme,
      holidays: ["2026-12-07"],
      overrides: { "2026-12-07": 1 },
    };
    expect(Rules.expected(CONFIG, off, "2026-12-07")).toEqual({
      hours: 1,
      source: "override",
    });
  });

  test("outside from and until the rule says nothing", () => {
    expect(at("2026-11-30")).toBeNull();
    const bounded = { ...acme, until: "2026-12-02" };
    expect(Rules.expected(CONFIG, bounded, "2026-12-07")).toBeNull();
    expect(Rules.expected(CONFIG, bounded, "2026-12-02")?.hours).toBe(4);
  });

  test("an override applies outside the bounds too", () => {
    const bounded = { ...acme, overrides: { "2026-11-30": 3 } };
    expect(Rules.expected(CONFIG, bounded, "2026-11-30")?.hours).toBe(3);
  });

  test("an ad hoc rule never expects hours", () => {
    expect(Rules.expected(CONFIG, { adHoc: true }, "2026-12-01")).toBeNull();
  });

  test("expectedTotal sums a range and is zero for an empty one", () => {
    // 1, 2 at 4h; 3 at 6h; 4 holiday; 5 at 2h; 6 Sunday; 7 at 4h.
    expect(Rules.expectedTotal(CONFIG, acme, "2026-12-01", "2026-12-07")).toBe(
      20,
    );
    expect(Rules.expectedTotal(CONFIG, acme, "2026-12-08", "2026-12-07")).toBe(
      0,
    );
  });

  test("ruleFor matches labels in any case, and finds nothing for others", () => {
    expect(Rules.ruleFor(CONFIG, " acme ")).toBe(acme);
    expect(Rules.ruleFor(CONFIG, "Initech")).toBeUndefined();
    expect(
      Rules.ruleFor({ ...CONFIG, rules: undefined }, "Acme"),
    ).toBeUndefined();
  });
});

describe("WorkEvidence", () => {
  test("condenses titles with ticket keys and short PR refs", () => {
    const line = WorkEvidence.condense(
      JSON.parse(report(["Release 1.0", "Fix login"])),
      "acme",
    );
    expect(line).toBe("Release 1.0 (PROJ-1, app#10); Fix login (app#11)");
    // The same task listed twice is one item.
    const twice: WorkReport = {
      clients: [
        { id: "acme", tasks: [{ title: "Fix login" }, { title: "Fix login" }] },
      ],
    };
    expect(WorkEvidence.condense(twice, "acme")).toBe("Fix login");
  });

  test("ignores other clients and blank titles, and returns null for nothing", () => {
    const r: WorkReport = {
      clients: [
        { id: "globex", tasks: [{ title: "Other" }] },
        { id: "acme", tasks: [{ title: " " }, { title: "Plain" }] },
      ],
    };
    expect(WorkEvidence.condense(r, "acme")).toBe("Plain");
    expect(WorkEvidence.condense({}, "acme")).toBeNull();
    expect(
      WorkEvidence.condense({ clients: [{ id: "acme" }] }, "acme"),
    ).toBeNull();
  });

  test("drops whole items past the limit and counts them", () => {
    const titles = Array.from(
      { length: 12 },
      (_, i) => `Task number ${i} done`,
    );
    const line =
      WorkEvidence.condense(JSON.parse(report(titles)), "acme") ?? "";
    expect(line.length).toBeLessThanOrEqual(250);
    expect(line).toMatch(/; \+\d+ more$/);
    expect(line).toStartWith("Task number 0 done (PROJ-1, app#10)");
  });

  test("cuts a single item longer than the limit", () => {
    const long = "x".repeat(300);
    const one = WorkEvidence.condense(
      { clients: [{ id: "a", tasks: [{ title: long }] }] },
      "a",
      50,
    );
    expect(one).toBe(`${"x".repeat(49)}…`);
    const two = WorkEvidence.condense(
      { clients: [{ id: "a", tasks: [{ title: long }, { title: "b" }] }] },
      "a",
      50,
    );
    expect(two).toBe(`${"x".repeat(40)}…; +1 more`);
  });

  test("forDay asks the tasks CLI for one client and day", async () => {
    const calls: string[][] = [];
    const evidence = new WorkEvidence(
      runner({ "2026-12-01": ["Ship"] }, calls),
    );
    expect(await evidence.forDay("acme", "2026-12-01")).toEqual({
      comment: "Ship (PROJ-1, app#10)",
    });
    expect(calls[0]).toEqual([
      "report",
      "--from",
      "2026-12-01",
      "--to",
      "2026-12-01",
      "--client",
      "acme",
      "--format",
      "json",
    ]);
  });

  test("negative: a missing CLI or bad output is an error, not a throw", async () => {
    const missing = new WorkEvidence(async () => {
      throw new Error("spawn tasks ENOENT");
    });
    expect(await missing.forDay("acme", "2026-12-01")).toEqual({
      comment: null,
      error: "tasks report for acme 2026-12-01: spawn tasks ENOENT",
    });
    const garbled = await new WorkEvidence(async () => "not json").forDay(
      "acme",
      "2026-12-01",
    );
    expect(garbled.comment).toBeNull();
    expect(garbled.error).toContain("tasks report for acme");
  });
});

describe("TimesheetSync", () => {
  test("creates the missing rule hours with descriptions, skipping the holiday and Sunday", async () => {
    const calls: string[][] = [];
    const evidence = new WorkEvidence(
      runner({ "2026-12-01": ["Release 1.0"] }, calls),
    );
    const { http, sync } = build(
      [
        OK({ timeslips: [] }),
        ...Array.from({ length: 5 }, () => OK({ timeslip: {} })),
        OK({
          timeslips: [
            ["2026-12-01", "4.00"],
            ["2026-12-02", "4.00"],
            ["2026-12-03", "6.00"],
            ["2026-12-05", "2.00"],
            ["2026-12-07", "4.00"],
          ].map(([dated_on, hours]) => ({
            comment: "x",
            dated_on,
            hours,
            project: ACME,
          })),
        }),
      ],
      CONFIG,
      evidence,
    );
    const r = await sync.run({ from: "2026-12-01", to: "2026-12-07" });

    expect(r.created.map((c) => [c.date, c.hours])).toEqual([
      ["2026-12-01", 4],
      ["2026-12-02", 4],
      ["2026-12-03", 6],
      ["2026-12-05", 2],
      ["2026-12-07", 4],
    ]);
    const posts = writes(http).filter((w) => w.method === "POST");
    expect(posts[0]?.body).toEqual({
      timeslip: {
        comment: "Release 1.0 (PROJ-1, app#10)",
        dated_on: "2026-12-01",
        hours: "4.00",
        project: ACME,
        task: "https://t/acme",
        user: "https://api.freeagent.com/v2/users/1",
      },
    });
    expect(posts[1]?.body.timeslip.comment).toBe("Acme: delivery work");
    expect(r.described.map((d) => d.source)).toEqual([
      "evidence",
      "fallback",
      "fallback",
      "fallback",
      "fallback",
    ]);
    expect(r.adHoc).toEqual(["Globex"]);
    expect(r.conflicts).toEqual([]);
    expect(r.readBack).toEqual({ mismatches: [], slips: 5 });
    expect(r.undescribed).toEqual([]);
    // One evidence lookup per created day, none for the holiday or Sunday.
    expect(calls.map((c) => c[2])).toEqual([
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
      "2026-12-05",
      "2026-12-07",
    ]);
  });

  test("an override changes recorded hours; only the hours are sent", async () => {
    const recorded = {
      comment: "Kept",
      dated_on: "2026-12-03",
      hours: "4.00",
      project: ACME,
      url: SLIP(7),
    };
    const { http, sync } = build([
      OK({ timeslips: [recorded] }),
      OK({ timeslip: {} }),
      OK({ timeslips: [{ ...recorded, hours: "6.00" }] }),
    ]);
    const r = await sync.run({ from: "2026-12-03", to: "2026-12-03" });
    expect(r.updated).toEqual([
      {
        client: "Acme",
        date: "2026-12-03",
        hours: 6,
        previousHours: 4,
        url: SLIP(7),
      },
    ]);
    expect(writes(http)).toEqual([
      {
        body: { timeslip: { hours: "6.00" } },
        method: "PUT",
        url: SLIP(7),
      },
    ]);
    expect(r.readBack?.mismatches).toEqual([]);
  });

  test("negative: a day that differs from the plain rule is a conflict and never written", async () => {
    const recorded = {
      comment: "Short day",
      dated_on: "2026-12-02",
      hours: "3.00",
      project: ACME,
      url: SLIP(8),
    };
    const { http, sync } = build([
      OK({ timeslips: [recorded] }),
      OK({ timeslips: [recorded] }),
    ]);
    const r = await sync.run({ from: "2026-12-02", to: "2026-12-02" });
    expect(r.conflicts).toEqual([
      {
        client: "Acme",
        date: "2026-12-02",
        expectedHours: 4,
        reason:
          "recorded hours differ from the standing rule; left alone for the operator",
        recordedHours: 3,
        source: "rule",
      },
    ]);
    expect(writes(http)).toEqual([]);
  });

  test("negative: an override of 0 never deletes, and two slips are never guessed between", async () => {
    const config: FinanceConfig = {
      ...CONFIG,
      rules: {
        Acme: {
          hoursPerDay: 4,
          overrides: { "2026-12-01": 0, "2026-12-02": 5 },
        },
      },
    };
    const slips = [
      { dated_on: "2026-12-01", hours: "4.00", project: ACME, url: SLIP(1) },
      { dated_on: "2026-12-02", hours: "2.00", project: ACME, url: SLIP(2) },
      { dated_on: "2026-12-02", hours: "2.00", project: ACME, url: SLIP(3) },
    ].map((s) => ({ ...s, comment: "Done" }));
    const { http, sync } = build(
      [OK({ timeslips: slips }), OK({ timeslips: slips })],
      config,
    );
    const r = await sync.run({ from: "2026-12-01", to: "2026-12-02" });
    expect(r.conflicts.map((c) => c.reason)).toEqual([
      "the override says no slip, and recorded slips are never deleted",
      "2 slips recorded on the day; the override was not applied to any of them",
    ]);
    expect(writes(http)).toEqual([]);
  });

  test("a matching day is left alone, and an override of 0 with no slip creates nothing", async () => {
    const config: FinanceConfig = {
      ...CONFIG,
      rules: { Acme: { hoursPerDay: 4, overrides: { "2026-12-02": 0 } } },
    };
    const slip = {
      comment: "Done",
      dated_on: "2026-12-01",
      hours: "4.0",
      project: ACME,
      url: SLIP(1),
    };
    const { http, sync } = build(
      [OK({ timeslips: [slip] }), OK({ timeslips: [slip] })],
      config,
    );
    const r = await sync.run({ from: "2026-12-01", to: "2026-12-02" });
    expect(r.created).toEqual([]);
    expect(r.conflicts).toEqual([]);
    expect(writes(http)).toEqual([]);
  });

  test("ad hoc clients get no hours, but their bare slips are described from the fallback", async () => {
    const adhoc = {
      dated_on: "2026-12-02",
      hours: "1.5",
      project: GLOBEX,
      url: SLIP(9),
    };
    const config: FinanceConfig = {
      ...CONFIG,
      rules: { Globex: { adHoc: true, defaultComment: "Globex: support" } },
    };
    const { http, sync } = build(
      [
        OK({ timeslips: [adhoc] }),
        OK({ timeslip: {} }),
        OK({ timeslips: [{ ...adhoc, comment: "Globex: support" }] }),
      ],
      config,
    );
    const r = await sync.run({ from: "2026-12-01", to: "2026-12-03" });
    expect(r.adHoc).toEqual(["Globex"]);
    expect(r.created).toEqual([]);
    expect(r.described).toEqual([
      {
        client: "Globex",
        comment: "Globex: support",
        date: "2026-12-02",
        source: "fallback",
        url: SLIP(9),
      },
    ]);
    expect(writes(http)).toEqual([
      {
        body: { timeslip: { comment: "Globex: support" } },
        method: "PUT",
        url: SLIP(9),
      },
    ]);
  });

  test("negative: an existing comment is never replaced", async () => {
    const slip = {
      comment: "Written by hand",
      dated_on: "2026-12-01",
      hours: "4.00",
      project: ACME,
      url: SLIP(1),
    };
    const { http, sync } = build([
      OK({ timeslips: [slip] }),
      OK({ timeslips: [slip] }),
    ]);
    const r = await sync.run({ from: "2026-12-01", to: "2026-12-01" });
    expect(r.described).toEqual([]);
    expect(writes(http)).toEqual([]);
  });

  test("dry run returns the same report and writes nothing", async () => {
    const bare = {
      dated_on: "2026-12-02",
      hours: "4.00",
      project: ACME,
      url: SLIP(2),
    };
    const other = {
      dated_on: "2026-12-02",
      hours: "1.00",
      project: "https://p/unmapped",
      url: SLIP(5),
    };
    const config: FinanceConfig = {
      ...CONFIG,
      rules: { Acme: { hoursPerDay: 4, tasksClient: "acme" } },
    };
    const { http, sync } = build(
      [OK({ timeslips: [bare, other] })],
      config,
      new WorkEvidence(runner({ "2026-12-02": ["Review"] })),
    );
    const r = await sync.run({
      dryRun: true,
      from: "2026-12-01",
      to: "2026-12-02",
    });
    expect(r.dryRun).toBe(true);
    expect(r.created).toEqual([
      { client: "Acme", date: "2026-12-01", hours: 4 },
    ]);
    expect(r.described).toEqual([
      {
        client: "Acme",
        comment: "Review (PROJ-1, app#10)",
        date: "2026-12-02",
        source: "evidence",
        url: SLIP(2),
      },
    ]);
    // No evidence on the 1st and no defaultComment; the unmapped project
    // has no rule at all.
    expect(r.undescribed).toEqual([
      { date: "2026-12-02", project: "https://p/unmapped", url: SLIP(5) },
      { client: "Acme", date: "2026-12-01", project: ACME },
    ]);
    expect(r.readBack).toBeUndefined();
    expect(http.requests.every((q) => q.method === "GET")).toBe(true);
    expect(http.requests).toHaveLength(1);
  });

  test("negative: a failed evidence lookup falls back and is reported", async () => {
    const evidence = new WorkEvidence(async () => {
      throw new Error("spawn tasks ENOENT");
    });
    const config: FinanceConfig = {
      ...CONFIG,
      rules: {
        Acme: {
          defaultComment: "Acme: delivery work",
          hoursPerDay: 4,
          tasksClient: "acme",
        },
      },
    };
    const { sync } = build([OK({ timeslips: [] })], config, evidence);
    const r = await sync.run({
      dryRun: true,
      from: "2026-12-01",
      to: "2026-12-01",
    });
    expect(r.described[0]?.source).toBe("fallback");
    expect(r.created[0]?.comment).toBe("Acme: delivery work");
    expect(r.evidenceErrors).toEqual([
      "tasks report for acme 2026-12-01: spawn tasks ENOENT",
    ]);
  });

  test("negative: the read-back reports writes it cannot find", async () => {
    const before = {
      comment: "c",
      dated_on: "2026-12-03",
      hours: "4.00",
      project: ACME,
      url: SLIP(7),
    };
    const { sync } = build([
      OK({ timeslips: [before] }),
      OK({ timeslip: {} }),
      OK({ timeslip: {} }),
      OK({ timeslips: [{ ...before, comment: undefined }] }),
    ]);
    const r = await sync.run({ from: "2026-12-02", to: "2026-12-03" });
    expect(r.readBack?.mismatches).toEqual([
      "Acme 2026-12-02: created 4h not found",
      "Acme 2026-12-03: 6h not read back",
    ]);
    expect(r.undescribed).toEqual([
      { client: "Acme", date: "2026-12-03", project: ACME, url: SLIP(7) },
    ]);
  });

  test("negative: an update the read-back cannot find at all is a mismatch", async () => {
    const before = {
      comment: "c",
      dated_on: "2026-12-03",
      hours: "4.00",
      project: ACME,
      url: SLIP(7),
    };
    const { sync } = build([
      OK({ timeslips: [before] }),
      OK({ timeslip: {} }),
      OK({ timeslips: [] }),
    ]);
    const r = await sync.run({ from: "2026-12-03", to: "2026-12-03" });
    expect(r.readBack?.mismatches).toEqual([
      "Acme 2026-12-03: 6h not read back",
    ]);
  });

  test("negative: another user's slip is neither counted nor described", async () => {
    const theirs = {
      dated_on: "2026-12-01",
      hours: "3.00",
      project: ACME,
      url: SLIP(4),
      user: "https://api.freeagent.com/v2/users/2",
    };
    const config: FinanceConfig = {
      ...CONFIG,
      rules: {
        Acme: { defaultComment: "Acme: delivery work", hoursPerDay: 4 },
      },
    };
    const { sync } = build([OK({ timeslips: [theirs] })], config);
    const r = await sync.run({
      dryRun: true,
      from: "2026-12-01",
      to: "2026-12-01",
    });
    expect(r.conflicts).toEqual([]);
    expect(r.created).toEqual([
      {
        client: "Acme",
        comment: "Acme: delivery work",
        date: "2026-12-01",
        hours: 4,
      },
    ]);
    expect(r.described.map((d) => d.url)).toEqual([undefined]);
  });

  test("negative: a reversed range is refused before any call", async () => {
    const { http, sync } = build([]);
    expect(sync.run({ from: "2026-12-03", to: "2026-12-01" })).rejects.toThrow(
      "is after",
    );
    expect(http.requests).toHaveLength(0);
  });

  test("defaultRange and localDate", () => {
    expect(TimesheetSync.defaultRange("2026-12-03")).toEqual({
      from: "2026-12-01",
      to: "2026-12-03",
    });
    expect(TimesheetSync.localDate(new Date(2026, 11, 3, 23, 59))).toBe(
      "2026-12-03",
    );
  });
});
