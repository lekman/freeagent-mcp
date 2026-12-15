import type { ClientRule, FinanceConfig } from "../config/index.ts";

import { Timesheets } from "./timesheets.ts";

/** The hours a standing rule expects on one day, and where they came from. */
export interface ExpectedHours {
  /** Hours expected. 0 means the rule expects no slip that day. */
  hours: number;
  /** `override` when the operator named the day, `rule` otherwise. */
  source: "override" | "rule";
}

/**
 * Standing rules, all of it pure.
 *
 * A rule is the operator's advance instruction for routine hours, so it is
 * evaluated here against fixed inputs where every case can be tested: the
 * bounds, the working days, the holidays (global and the rule's own) and the
 * named-day overrides.
 */
export class Rules {
  /**
   * What a rule expects on a day, or null when the rule says nothing about
   * it. An override wins on any day, inside or outside the rule's bounds and
   * on weekends and holidays, because it is the operator's explicit word for
   * that date. An ad hoc rule never expects anything.
   */
  static expected(
    config: FinanceConfig,
    rule: ClientRule,
    date: string,
  ): ExpectedHours | null {
    if (rule.adHoc) return null;
    const override = rule.overrides?.[date];
    if (override !== undefined) return { hours: override, source: "override" };
    if (rule.from && date < rule.from) return null;
    if (rule.until && date > rule.until) return null;
    if (config.holidays.includes(date) || rule.holidays?.includes(date))
      return { hours: 0, source: "rule" };
    if (!config.workingDays.includes(Timesheets.isoWeekday(date)))
      return { hours: 0, source: "rule" };
    return { hours: rule.hoursPerDay ?? 0, source: "rule" };
  }

  /**
   * Hours a rule expects over a range, summed. Used for estimates of days
   * not yet worked; it reads no recorded slips.
   */
  static expectedTotal(
    config: FinanceConfig,
    rule: ClientRule,
    from: string,
    to: string,
  ): number {
    if (from > to) return 0;
    let total = 0;
    for (const date of Timesheets.dateRange(from, to))
      total += Rules.expected(config, rule, date)?.hours ?? 0;
    return Math.round(total * 100) / 100;
  }

  /** The rule for a client label, matched like client labels: exact, any case. */
  static ruleFor(config: FinanceConfig, label: string): ClientRule | undefined {
    const wanted = label.trim().toLowerCase();
    for (const [name, rule] of Object.entries(config.rules ?? {})) {
      if (name.trim().toLowerCase() === wanted) return rule;
    }
    return undefined;
  }
}
