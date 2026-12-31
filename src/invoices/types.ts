import type { BankTransactionExplanation } from "../banking/index.ts";
import type { EvidenceState } from "../evidence/index.ts";

/**
 * List filters the API accepts. Verified against dev.freeagent.com rather
 * than inferred — an unsupported view is ignored server-side and silently
 * returns everything, which reads as "nothing is overdue".
 */
export type InvoiceView =
  | "all"
  | "draft"
  | "open"
  | "open_or_overdue"
  | "overdue"
  | "paid"
  | "recent_open_or_overdue"
  | "scheduled_to_email";

/** Statuses an invoice can carry. */
export type InvoiceStatus =
  | "Draft"
  | "Open"
  | "Overdue"
  | "Overpaid"
  | "Paid"
  | "Part written-off"
  | "Refunded"
  | "Scheduled To Email"
  | "Written-off"
  | "Zero Value";

/** An invoice as returned by `GET /v2/invoices`. */
export interface Invoice {
  /** Contact URI. */
  contact?: string;
  /** Display name of the invoiced contact. */
  contact_name?: string;
  /** Invoice currency. */
  currency?: string;
  /** Invoice date, YYYY-MM-DD. */
  dated_on?: string;
  /** Payment due date, YYYY-MM-DD. */
  due_on?: string;
  /** Outstanding balance. */
  due_value?: string;
  /**
   * Native currency per unit of this document's currency, booked at its
   * date. Absent when the document is already in native currency.
   */
  exchange_rate?: string;
  /** Status with the due date as a relative phrase. */
  long_status?: string;
  /** Date the invoice was fully paid, per FreeAgent. */
  paid_on?: string;
  /** Amount received to date. */
  paid_value?: string;
  /** Invoice reference. */
  reference?: string;
  /** Current status. */
  status?: InvoiceStatus;
  /** Gross total. */
  total_value?: string;
  /** Resource URI. */
  url: string;
}

/** An invoice with its payment evidence resolved. */
export interface InvoiceEvidence {
  /** Bank transaction URIs backing the payment. */
  bankTransactions: string[];
  /** Explanations that name this invoice. */
  explanations: BankTransactionExplanation[];
  /** The invoice itself. */
  invoice: Invoice;
  /** Plain-language reason for the state, safe to put in a report. */
  reason: string;
  /** Verdict. */
  state: EvidenceState;
}

/** What the month's hours invoice has to match. */
export interface HoursExpectation {
  /** The month's timesheet total, already checked against every timesheet system. */
  hours: number;
  /** Month to bill, YYYY-MM. */
  month: string;
  /** Project URI. */
  project: string;
  /** Agreed price per hour. */
  rate: number;
  /** Reference of the planned invoice, to find one that already has it. */
  reference?: string;
}

/** One unbilled timeslip, as shown in a plan. */
export interface PlannedHoursSlip {
  comment: string;
  dated_on: string;
  hours: string;
  url: string;
}

/** The result of checking a project's unbilled timeslips. Writes nothing. */
export interface HoursCheck {
  /** Price times expected hours. */
  expectedNet: number;
  /** True when there are no problems. */
  ok: boolean;
  /** Each one says why no invoice may be created, and names the slip. */
  problems: string[];
  /** Every unbilled slip found for the project. */
  slips: PlannedHoursSlip[];
  /** Sum of the slips' hours. */
  totalHours: number;
}

/** A draft hours invoice to create. */
export interface HoursDraftRequest extends HoursExpectation {
  /** Bank account URI shown on the invoice. */
  bankAccount: string;
  /** Contact URI. */
  contact: string;
  currency: string;
  /** Invoice date, YYYY-MM-DD. */
  datedOn: string;
  paymentTermsInDays: number;
  reference: string;
}

/** What FreeAgent holds after the draft was created. */
export interface DraftReadBack {
  /** Sum of the quantities on the Hours lines. */
  hours?: number;
  netValue?: number;
  /** Anything that differs from the plan. Empty when the draft is as planned. */
  problems: string[];
  /** Price on each Hours line. */
  rates: number[];
  status?: string;
}

/** The outcome of creating a draft. */
export type DraftResult =
  | { check: HoursCheck; created: false }
  | {
      check: HoursCheck;
      created: true;
      /** URI of the new invoice. */
      invoice: string;
      readBack: DraftReadBack;
    };
