/** One billable engagement: label to the URIs a timeslip needs. */
export interface ClientMapping {
  /** FreeAgent project URI. */
  project: string;
  /** FreeAgent task URI. Required by the API; there is no default. */
  task: string;
}

/**
 * A standing rule for one client: the hours the operator has agreed in
 * advance, so `timesheets sync` can write them without a grid gate.
 */
export interface ClientRule {
  /**
   * True for clients billed only when work happens. Sync never generates
   * hours for them; it only describes slips already recorded.
   */
  adHoc?: boolean;
  /** Comment used when no evidence exists for a day. */
  defaultComment?: string;
  /** First day the rule covers, YYYY-MM-DD. Absent means no lower bound. */
  from?: string;
  /** Hours on each working day the rule covers. Required unless `adHoc`. */
  hoursPerDay?: number;
  /**
   * Hours for a named day, replacing the rule's hours. 0 means no slip.
   * An override applies on any day, including weekends, holidays and days
   * outside `from`/`until`.
   */
  overrides?: Record<string, number>;
  /** Client id in the `tasks` CLI, the evidence source for descriptions. */
  tasksClient?: string;
  /** Last day the rule covers, inclusive. Null or absent means open. */
  until?: string | null;
}

/** Operator configuration, read from outside the repo. */
export interface FinanceConfig {
  /** Client label (as typed by the operator) to its URIs. */
  clients: Record<string, ClientMapping>;
  /** Dates that are never worked, YYYY-MM-DD. */
  holidays: string[];
  /** Standing rules per client label. Empty when none are configured. */
  rules?: Record<string, ClientRule>;
  /** The FreeAgent user timeslips are written against. */
  user: string;
  /** Weekdays worked, 1 = Monday … 7 = Sunday. */
  workingDays: number[];
}
