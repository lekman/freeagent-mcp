import type { IFreeAgentClient } from "../client/index.ts";
import type { FinanceConfig } from "../config/index.ts";
import type { WorkEvidence } from "../evidence/index.ts";
import type { Timeslip } from "./types.ts";

import { Config } from "../config/index.ts";
import { Rules } from "./rules.ts";
import { Timesheets } from "./timesheets.ts";
import { TimesheetWriter } from "./writer.ts";

/** Hours within half a hundredth are the same hours. */
const SAME = 0.005;

/** A slip sync creates. */
export interface SyncCreate {
  /** Client label from finance.json. */
  client: string;
  /** Comment written with the slip, when one could be built. */
  comment?: string;
  /** Date, YYYY-MM-DD. */
  date: string;
  /** Hours written. */
  hours: number;
}

/** A recorded slip whose hours sync changes to match an override. */
export interface SyncUpdate {
  /** Client label. */
  client: string;
  /** Date, YYYY-MM-DD. */
  date: string;
  /** Hours the override sets. */
  hours: number;
  /** Hours recorded before the change. */
  previousHours: number;
  /** The timeslip's URI. */
  url: string;
}

/** A recorded day that disagrees with a rule and is left alone. */
export interface SyncConflict {
  /** Client label. */
  client: string;
  /** Date, YYYY-MM-DD. */
  date: string;
  /** Hours the rule or override expects. */
  expectedHours: number;
  /** Why it was left alone. */
  reason: string;
  /** Hours recorded, summed across the day's slips for the client. */
  recordedHours: number;
  /** Whether the expectation came from the rule or a named-day override. */
  source: "override" | "rule";
}

/** A description sync writes, or would write. */
export interface SyncDescription {
  /** Client label, when the slip's project maps to one. */
  client?: string;
  /** The description. */
  comment: string;
  /** Date, YYYY-MM-DD. */
  date: string;
  /** `evidence` from the task database, `fallback` from `defaultComment`. */
  source: "evidence" | "fallback";
  /** The timeslip's URI; absent for a slip that is created with it. */
  url?: string;
}

/** A slip that still has no description. */
export interface SyncUndescribed {
  /** Client label, when the slip's project maps to one. */
  client?: string;
  /** Date, YYYY-MM-DD. */
  date: string;
  /** Project URI. */
  project?: string;
  /** The timeslip's URI. */
  url?: string;
}

/** What a sync did, or would do on a dry run. */
export interface SyncReport {
  /** Rule labels marked `adHoc`, for which no hours are generated. */
  adHoc: string[];
  /** Recorded days that differ from the plain rule. Never written. */
  conflicts: SyncConflict[];
  /** Slips created. */
  created: SyncCreate[];
  /** Descriptions written, from evidence or the fallback. */
  described: SyncDescription[];
  /** True when nothing was written. */
  dryRun: boolean;
  /** Evidence lookups that failed; their days fell back or stayed bare. */
  evidenceErrors: string[];
  /** First day of the range. */
  from: string;
  /** What the read-back found; absent on a dry run. */
  readBack?: { mismatches: string[]; slips: number };
  /** Last day of the range. */
  to: string;
  /** Slips that still have no description. */
  undescribed: SyncUndescribed[];
  /** Slips whose hours were set to an override. */
  updated: SyncUpdate[];
}

/** Range and mode for one sync. */
export interface SyncOptions {
  /** Return the report without writing anything. */
  dryRun?: boolean;
  /** First day, YYYY-MM-DD. */
  from: string;
  /** Last day, YYYY-MM-DD. */
  to: string;
}

/**
 * Writes the hours the standing rules cover, with no grid gate, by the
 * operator's decision of 2026-12-03.
 *
 * It is narrower than `apply` on purpose. It creates a slip only where none
 * is recorded, changes recorded hours only to match a named-day override,
 * never deletes, and never overwrites a recorded day that differs from the
 * plain rule: that day is reported as a conflict for the operator. It never
 * replaces a comment that is already there.
 */
export class TimesheetSync {
  private readonly client: IFreeAgentClient;
  private readonly config: FinanceConfig;
  private readonly evidence: WorkEvidence;
  private readonly writer: TimesheetWriter;

  constructor(
    client: IFreeAgentClient,
    config: FinanceConfig,
    evidence: WorkEvidence,
  ) {
    this.client = client;
    this.config = config;
    this.evidence = evidence;
    this.writer = new TimesheetWriter(client, config);
  }

  /** The default range: the first of the month of `today`, to `today`. */
  static defaultRange(today: string): { from: string; to: string } {
    return { from: `${today.slice(0, 8)}01`, to: today };
  }

  /** A local date as YYYY-MM-DD, the day the operator is living in. */
  static localDate(now: Date): string {
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  }

  /** A slip reduced to what the report shows. */
  private static bare(slip: Timeslip, client?: string): SyncUndescribed {
    return {
      ...(client ? { client } : {}),
      date: slip.dated_on ?? "",
      project: slip.project,
      url: slip.url,
    };
  }

  /** Plain-language reason a recorded day was left alone. */
  private static conflictReason(
    source: "override" | "rule",
    hours: number,
    slips: number,
  ): string {
    if (source === "rule")
      return "recorded hours differ from the standing rule; left alone for the operator";
    if (hours === 0)
      return "the override says no slip, and recorded slips are never deleted";
    return `${slips} slips recorded on the day; the override was not applied to any of them`;
  }

  /** Run the sync. With `dryRun`, the same report and no writes. */
  async run(options: SyncOptions): Promise<SyncReport> {
    const { from, to } = options;
    const dryRun = options.dryRun === true;
    if (from > to) throw new Error(`--from ${from} is after --to ${to}`);
    const report: SyncReport = {
      adHoc: [],
      conflicts: [],
      created: [],
      described: [],
      dryRun,
      evidenceErrors: [],
      from,
      to,
      undescribed: [],
      updated: [],
    };
    const existing = await this.mine(from, to);
    const creates: (SyncCreate & { project: string; task: string })[] = [];
    const describer = this.describer(report);

    for (const [label, rule] of Object.entries(this.config.rules ?? {})) {
      if (rule.adHoc) {
        report.adHoc.push(label);
        continue;
      }
      const { project, task } = Config.clientMapping(this.config, label);
      for (const date of Timesheets.dateRange(from, to)) {
        const expected = Rules.expected(this.config, rule, date);
        if (!expected) continue;
        const slips = existing.filter(
          (s) => s.project === project && s.dated_on === date,
        );
        const recorded = slips.reduce((n, s) => n + Number(s.hours ?? 0), 0);
        if (slips.length === 0) {
          if (expected.hours > 0)
            creates.push({
              client: label,
              date,
              hours: expected.hours,
              project,
              task,
            });
          continue;
        }
        if (Math.abs(recorded - expected.hours) < SAME) continue;
        const only = slips.length === 1 ? slips[0] : undefined;
        if (expected.source === "override" && expected.hours > 0 && only?.url) {
          report.updated.push({
            client: label,
            date,
            hours: expected.hours,
            previousHours: recorded,
            url: only.url,
          });
          continue;
        }
        report.conflicts.push({
          client: label,
          date,
          expectedHours: expected.hours,
          reason: TimesheetSync.conflictReason(
            expected.source,
            expected.hours,
            slips.length,
          ),
          recordedHours: recorded,
          source: expected.source,
        });
      }
    }

    for (const create of creates) {
      const found = await describer(create.client, create.date);
      if (found) {
        create.comment = found.comment;
        report.described.push({
          client: create.client,
          comment: found.comment,
          date: create.date,
          source: found.source,
        });
      }
      report.created.push({
        client: create.client,
        ...(create.comment ? { comment: create.comment } : {}),
        date: create.date,
        hours: create.hours,
      });
    }

    const toDescribe: { comment: string; url: string }[] = [];
    for (const slip of TimesheetWriter.undescribed(existing)) {
      const date = slip.dated_on ?? "";
      const client = this.labelFor(slip.project);
      const found = client ? await describer(client, date) : null;
      if (found && slip.url) {
        report.described.push({
          client,
          comment: found.comment,
          date,
          source: found.source,
          url: slip.url,
        });
        toDescribe.push({ comment: found.comment, url: slip.url });
      } else if (dryRun) {
        report.undescribed.push(TimesheetSync.bare(slip, client));
      }
    }
    for (const c of creates)
      if (!c.comment && dryRun)
        report.undescribed.push({
          client: c.client,
          date: c.date,
          project: c.project,
        });

    if (dryRun) return report;

    for (const c of creates) {
      await this.client.request({
        method: "POST",
        path: "/v2/timeslips",
        payload: {
          timeslip: {
            ...(c.comment ? { comment: c.comment } : {}),
            dated_on: c.date,
            hours: c.hours.toFixed(2),
            project: c.project,
            task: c.task,
            user: this.config.user,
          },
        },
      });
    }
    for (const u of report.updated) {
      await this.client.request({
        method: "PUT",
        path: new URL(u.url).pathname,
        payload: { timeslip: { hours: u.hours.toFixed(2) } },
      });
    }
    for (const d of toDescribe) {
      await this.client.request({
        method: "PUT",
        path: new URL(d.url).pathname,
        payload: { timeslip: { comment: d.comment } },
      });
    }

    const after = await this.mine(from, to);
    report.readBack = {
      mismatches: this.mismatches(after, creates, report.updated),
      slips: after.length,
    };
    report.undescribed = TimesheetWriter.undescribed(after).map((s) =>
      TimesheetSync.bare(s, this.labelFor(s.project)),
    );
    return report;
  }

  /**
   * A cached description lookup: evidence from the task database first, the
   * rule's default comment second, nothing third.
   */
  private describer(
    report: SyncReport,
  ): (
    label: string,
    date: string,
  ) => Promise<{ comment: string; source: "evidence" | "fallback" } | null> {
    const cache = new Map<
      string,
      { comment: string; source: "evidence" | "fallback" } | null
    >();
    return async (label, date) => {
      const key = `${label}\u0000${date}`;
      if (cache.has(key)) return cache.get(key) ?? null;
      const rule = Rules.ruleFor(this.config, label);
      let found: { comment: string; source: "evidence" | "fallback" } | null =
        null;
      if (rule?.tasksClient) {
        const result = await this.evidence.forDay(rule.tasksClient, date);
        if (result.error) report.evidenceErrors.push(result.error);
        if (result.comment)
          found = { comment: result.comment, source: "evidence" };
      }
      if (!found && rule?.defaultComment?.trim())
        found = { comment: rule.defaultComment.trim(), source: "fallback" };
      cache.set(key, found);
      return found;
    };
  }

  /** The client label whose project a slip is on. */
  private labelFor(project: string | undefined): string | undefined {
    for (const [label, mapping] of Object.entries(this.config.clients)) {
      if (mapping.project === project) return label;
    }
    return undefined;
  }

  /**
   * The configured user's slips in a range. Another user's slip on the same
   * project and day is not this user's hours, so it is neither counted,
   * overridden nor described.
   */
  private async mine(from: string, to: string): Promise<Timeslip[]> {
    return (await this.writer.list(from, to)).filter(
      (s) => !s.user || s.user === this.config.user,
    );
  }

  /** What the read-back does not show of what was written. */
  private mismatches(
    after: Timeslip[],
    creates: (SyncCreate & { project: string })[],
    updates: SyncUpdate[],
  ): string[] {
    const out: string[] = [];
    for (const c of creates) {
      const hit = after.some(
        (s) =>
          s.project === c.project &&
          s.dated_on === c.date &&
          Math.abs(Number(s.hours ?? 0) - c.hours) < SAME,
      );
      if (!hit)
        out.push(`${c.client} ${c.date}: created ${c.hours}h not found`);
    }
    for (const u of updates) {
      const slip = after.find((s) => s.url === u.url);
      if (!slip || Math.abs(Number(slip.hours ?? 0) - u.hours) >= SAME)
        out.push(`${u.client} ${u.date}: ${u.hours}h not read back`);
    }
    return out;
  }
}
