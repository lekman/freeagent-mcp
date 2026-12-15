import type {
  ClientMapping,
  ClientRule,
  FinanceConfig,
  HolidayEntry,
} from "./types.ts";

const DEFAULT_WORKING_DAYS = [1, 2, 3, 4, 5];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
/** The longest holiday range accepted; a longer one is most likely a typo. */
const MAX_RANGE_DAYS = 366;

/**
 * Validation for the operator config.
 *
 * It resolves which project and task a timeslip lands on, so a malformed or
 * partial file must stop here rather than surface as hours booked against the
 * wrong contract. There is no fallback project and no fuzzy client matching:
 * an unknown label is an error, not a guess.
 */
export class Config {
  /**
   * The mapping for a client label, or a throw naming what is configured.
   * Matching is exact and case-insensitive — close enough to be usable, not
   * close enough to silently pick a neighbour.
   */
  static clientMapping(config: FinanceConfig, label: string): ClientMapping {
    const wanted = label.trim().toLowerCase();
    for (const [name, mapping] of Object.entries(config.clients)) {
      if (name.trim().toLowerCase() === wanted) return mapping;
    }
    throw new Error(
      `no configuration for client "${label}" — configured: ${Object.keys(config.clients).join(", ") || "(none)"}. Add it to finance.json; there is no default project`,
    );
  }

  /**
   * Whether a value is a real calendar date written YYYY-MM-DD. The pattern
   * alone accepts 2026-02-31, which no day would ever match.
   */
  static isDate(value: unknown): value is string {
    if (typeof value !== "string" || !DATE.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00Z`);
    return (
      !Number.isNaN(parsed.getTime()) &&
      parsed.toISOString().slice(0, 10) === value
    );
  }

  /** Validate a parsed config, filling only what has a safe default. */
  static parse(raw: unknown): FinanceConfig {
    if (typeof raw !== "object" || raw === null) {
      throw new Error("finance.json is not an object");
    }
    const candidate = raw as Partial<FinanceConfig>;
    if (typeof candidate.user !== "string" || candidate.user === "") {
      throw new Error("finance.json: `user` must be a FreeAgent user URI");
    }
    // Array.isArray matters: `typeof [] === "object"`, so an array would
    // otherwise pass validation and then iterate to nothing, leaving every
    // client unmapped with no error raised.
    if (
      typeof candidate.clients !== "object" ||
      candidate.clients === null ||
      Array.isArray(candidate.clients)
    ) {
      throw new Error(
        "finance.json: `clients` must be an object of label -> {project, task}",
      );
    }
    const incomplete = Object.entries(candidate.clients).find(([, mapping]) => {
      const m = mapping as Partial<ClientMapping>;
      return typeof m?.project !== "string" || typeof m?.task !== "string";
    });
    if (incomplete) {
      throw new Error(
        `finance.json: client "${incomplete[0]}" needs both project and task URIs — the API requires task and has no default`,
      );
    }
    const clients = candidate.clients as Record<string, ClientMapping>;
    const rules = Config.parseRules(candidate.rules, clients);
    return {
      clients,
      holidays: Config.parseHolidays(candidate.holidays, "finance.json"),
      ...(rules ? { rules } : {}),
      user: candidate.user,
      workingDays:
        Array.isArray(candidate.workingDays) && candidate.workingDays.length > 0
          ? candidate.workingDays
          : DEFAULT_WORKING_DAYS,
    };
  }

  /**
   * A holiday list as finance.json writes it, as sorted unique dates. Each
   * entry is a date or a `{from, until}` range with both days included. A
   * list that cannot be read exactly stops the config, because a skipped
   * holiday books hours on a day off. Absent means no holidays.
   */
  static parseHolidays(raw: unknown, where: string): string[] {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw))
      throw new Error(`${where}: \`holidays\` must be a list`);
    const dates = new Set<string>();
    for (const entry of raw as HolidayEntry[]) {
      if (Config.isDate(entry)) {
        dates.add(entry);
        continue;
      }
      const range = entry as { from?: unknown; until?: unknown };
      if (
        typeof entry !== "object" ||
        entry === null ||
        !Config.isDate(range.from) ||
        !Config.isDate(range.until)
      )
        throw new Error(
          `${where}: holiday ${JSON.stringify(entry)} must be YYYY-MM-DD or {"from": "YYYY-MM-DD", "until": "YYYY-MM-DD"}`,
        );
      const from = Date.parse(`${range.from}T00:00:00Z`);
      const until = Date.parse(`${range.until}T00:00:00Z`);
      if (until < from)
        throw new Error(
          `${where}: holiday range ${range.from} to ${range.until} ends before it starts`,
        );
      if ((until - from) / DAY_MS >= MAX_RANGE_DAYS)
        throw new Error(
          `${where}: holiday range ${range.from} to ${range.until} is longer than ${MAX_RANGE_DAYS} days`,
        );
      for (let t = from; t <= until; t += DAY_MS)
        dates.add(new Date(t).toISOString().slice(0, 10));
    }
    return [...dates].sort();
  }

  /**
   * Validate the standing rules. They write billable hours without a grid
   * gate, so a rule that cannot be read exactly stops the whole config
   * rather than being skipped: a skipped rule reads as "no hours" and a
   * half-read one as the wrong hours.
   */
  static parseRules(
    raw: unknown,
    clients: Record<string, ClientMapping>,
  ): Record<string, ClientRule> | undefined {
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error(
        "finance.json: `rules` must be an object of label -> rule",
      );
    }
    const labels = new Set(
      Object.keys(clients).map((l) => l.trim().toLowerCase()),
    );
    const seen = new Set<string>();
    const parsed: Record<string, ClientRule> = {};
    for (const [label, value] of Object.entries(raw)) {
      const where = `finance.json: rule "${label}"`;
      if (typeof value !== "object" || value === null || Array.isArray(value))
        throw new Error(`${where} must be an object`);
      const rule = value as ClientRule;
      const key = label.trim().toLowerCase();
      if (!labels.has(key))
        throw new Error(`${where} names no client in \`clients\``);
      // Labels match in any case, so two rules differing only in case would
      // leave which one applies to the order of the keys.
      if (seen.has(key))
        throw new Error(
          `${where} repeats another rule's label in another case`,
        );
      seen.add(key);
      if (rule.adHoc !== undefined && typeof rule.adHoc !== "boolean")
        throw new Error(`${where}: \`adHoc\` must be true or false`);
      if (
        !rule.adHoc &&
        !(typeof rule.hoursPerDay === "number" && rule.hoursPerDay > 0)
      )
        throw new Error(
          `${where}: \`hoursPerDay\` must be a positive number unless \`adHoc\` is true`,
        );
      for (const key of ["from", "until"] as const) {
        const date = rule[key];
        if (date !== undefined && date !== null && !Config.isDate(date))
          throw new Error(`${where}: \`${key}\` must be YYYY-MM-DD or null`);
      }
      if (rule.overrides !== undefined) {
        if (typeof rule.overrides !== "object" || rule.overrides === null)
          throw new Error(`${where}: \`overrides\` must be an object`);
        for (const [date, hours] of Object.entries(rule.overrides)) {
          if (!Config.isDate(date) || typeof hours !== "number" || hours < 0)
            throw new Error(
              `${where}: override "${date}" must map YYYY-MM-DD to hours of 0 or more`,
            );
        }
      }
      for (const key of ["tasksClient", "defaultComment"] as const) {
        if (rule[key] !== undefined && typeof rule[key] !== "string")
          throw new Error(`${where}: \`${key}\` must be a string`);
      }
      parsed[label] =
        rule.holidays === undefined
          ? rule
          : { ...rule, holidays: Config.parseHolidays(rule.holidays, where) };
    }
    return parsed;
  }
}
