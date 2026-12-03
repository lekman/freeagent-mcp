/** One task in `tasks report --format json`. Only the fields used here. */
export interface WorkItem {
  /** Pull requests as `owner/repo#number`. */
  pullRequests?: string[];
  /** Short description of the task. */
  title?: string;
  /** Ticket in an external tracker, when there is one. */
  tracker?: { key?: string } | null;
}

/** The parts of `tasks report --format json` this module reads. */
export interface WorkReport {
  /** One entry per client, each with the tasks active in the window. */
  clients?: { id?: string; tasks?: WorkItem[] }[];
}

/** Runs the `tasks` CLI with the given arguments and returns its stdout. */
export type TasksRunner = (args: string[]) => Promise<string>;

/** What the evidence source found for one client and day. */
export interface WorkEvidenceResult {
  /** One line describing the day's work, or null when there is none. */
  comment: string | null;
  /** Why the source could not be read, when it could not. */
  error?: string;
}

/** Longest description written to a timeslip comment. */
export const DESCRIPTION_LIMIT = 250;

/**
 * Timeslip descriptions from the task database.
 *
 * A description is evidence of what was billed, so it is built from the
 * record of work rather than written from memory. The `tasks` CLI is
 * optional: when it is missing or fails, the result says so and the caller
 * falls back to the rule's default comment, marked as a fallback.
 */
export class WorkEvidence {
  private readonly runner: TasksRunner;

  constructor(runner: TasksRunner) {
    this.runner = runner;
  }

  /**
   * One line for a client's day: each task's title with its ticket key and
   * pull requests, separated by semicolons, at most `limit` characters.
   * Items that do not fit are counted as "+N more" and never cut mid-word,
   * except a single item longer than the limit on its own.
   */
  static condense(
    report: WorkReport,
    client: string,
    limit: number = DESCRIPTION_LIMIT,
  ): string | null {
    const parts: string[] = [];
    for (const entry of report.clients ?? []) {
      if (entry.id !== client) continue;
      for (const task of entry.tasks ?? []) {
        const title = (task.title ?? "").trim();
        if (!title) continue;
        const refs = [
          ...(task.tracker?.key ? [task.tracker.key] : []),
          ...(task.pullRequests ?? []).map((pr) => pr.split("/").pop() ?? pr),
        ];
        const part = refs.length ? `${title} (${refs.join(", ")})` : title;
        if (!parts.includes(part)) parts.push(part);
      }
    }
    if (parts.length === 0) return null;
    for (let k = parts.length; k >= 1; k -= 1) {
      const more = k < parts.length ? `; +${parts.length - k} more` : "";
      const text = `${parts.slice(0, k).join("; ")}${more}`;
      if (text.length <= limit) return text;
    }
    const more = parts.length > 1 ? `; +${parts.length - 1} more` : "";
    return `${(parts[0] as string).slice(0, limit - more.length - 1)}…${more}`;
  }

  /** The day's work for one `tasks` client, condensed to one line. */
  async forDay(client: string, date: string): Promise<WorkEvidenceResult> {
    let report: WorkReport;
    try {
      const out = await this.runner([
        "report",
        "--from",
        date,
        "--to",
        date,
        "--client",
        client,
        "--format",
        "json",
      ]);
      report = JSON.parse(out) as WorkReport;
    } catch (error) {
      return {
        comment: null,
        error: `tasks report for ${client} ${date}: ${(error as Error).message}`,
      };
    }
    return { comment: WorkEvidence.condense(report, client) };
  }
}
