---
name: invoices
description: |
  Creates the month's sales invoices in FreeAgent as drafts, one per client for
  hours and a separate one for rebillable expenses, but only after the hours
  match in every timesheet system the client is reported in. Opens every draft
  in the browser for review, then offers to send them all in one go.
  Triggers: "create my invoices", "draft the invoices", "invoice the month",
  "bill November", "FreeAgent invoices", "send the invoices".
---

# FreeAgent Invoices

An **invoice** is money a client owes the company. This skill turns a month of
timeslips into draft invoices, and nothing else: it does not log hours (that is
`/freeagent:timesheets`) and it does not record supplier invoices (that is
`/freeagent:bills`).

The order is fixed: gate check, plan, drafts, browser, send. Each step that
writes waits for an explicit yes.

## Prerequisites

- `~/.config/freeagent/.env` and the token cache, as for the other skills. If a
  call fails on auth, stop and direct the user to `/freeagent:bootstrap`.
- `~/.config/freeagent/rules.md`, section **Invoices: clients**. It holds one
  row per client: reference prefix, contact, line description, hourly rate,
  payment terms, currency, the bank account per currency, and the **mirrors**,
  the other timesheet systems the client's hours are also reported in. A client
  without a row is an error, never a guess. Offer to add the row from the
  client's last hours invoice, and write it only after a yes.

**The MCP server has no invoice tools yet.** Reads and writes go through the
Python helper, as for bills:

```python
import sys; sys.path.insert(0, "<skill-dir>/../expenses/scripts")
import freeagent
freeagent.api("POST", "/v2/invoices", {"invoice": {...}})
```

## Step 1: Settle the month

Resolve the request to one calendar month and state it back:

> Invoicing November 2026 (1–30 Nov), dated 30 Nov 2026. Correct?

The invoice date is the last day of the month unless the user names another.

## Step 2: Gate check, timesheets must match

**No invoice is created unless the hours match in FreeAgent and in every
mirror.** This is a gate, not a warning.

1. Read the month from FreeAgent with `timesheets_show`. Total per client, and
   per client and day. A timeslip without a description fails the gate: run
   `/freeagent:timesheets` first.
2. For each client, read the same month from each mirror named in `rules.md`,
   with the tools `rules.md` names. Compare per client and per day, not only the
   totals. Two errors on different days can cancel out in a monthly total.
3. Show one table: days down, client and system across, with totals. Mark every
   day that differs.

If any day differs, stop. Report the differences and offer to fix the mirror
from FreeAgent, or FreeAgent from the user's correction, through the skill that
owns that system. Each of those is its own write with its own approval. Run the
gate again from the start once they are fixed. Do not create a partial set of
invoices for the clients that happen to match.

When `rules.md` says a mirror month must also be closed or approved before
invoicing, that is part of the gate.

## Step 3: Check for existing invoices

List invoices for the month (`GET /v2/invoices?view=all&sort=-created_at`) and
look for:

- the planned references,
- any invoice whose `comments` already say `Period: <YYYY>/<MM>` for the same
  project.

An existing invoice stops that client's plan. Report it, and do not create a
second one.

## Step 4: Plan the drafts and show them

### Hours invoice, one per client

| Field                      | Value                                                        |
| -------------------------- | ------------------------------------------------------------ |
| `reference`                | `<PREFIX>-<YYYYMM>`, for example `ACME-202611`               |
| `contact`                  | From `rules.md`                                              |
| `project`                  | The client's project URI from `finance.json`                 |
| `dated_on`                 | The date from Step 1                                         |
| `payment_terms_in_days`    | From `rules.md`. Clients differ, so never assume 30          |
| `currency`                 | From `rules.md`                                              |
| `comments`                 | `Period: <YYYY>/<MM>`, for example `Period: 2026/11`. Always |
| `bank_account`             | The account `rules.md` names for the currency                |
| `always_show_bic_and_iban` | `true` for an invoice in Swedish kronor (SEK)                |
| `send_new_invoice_emails`  | `false`                                                      |
| `invoice_items`            | One `Hours` line: the month's FreeAgent total × the rate     |

**An invoice in SEK always uses the SEK bank account from `rules.md` and always
shows BIC and IBAN.** A Swedish client pays from a Swedish bank, and an invoice
without the IBAN cannot be paid by international transfer.

The line's quantity is the FreeAgent total from Step 2, which the gate has just
proved equal to every mirror. Never take it from the user's message or from a
mirror alone.

Leave `sales_tax_status` and `sales_tax_rate` off the item unless `rules.md`
says otherwise. FreeAgent sets the status from the company's tax settings, and
it refuses some explicit rates.

### Expenses invoice, separate

Rebillable expenses never go on the hours invoice. For each client, find the
month's unbilled rebillable expenses: expenses on the client's project with a
`rebill_type` and no `rebilled_on_invoice_item`. When there are any, plan a
second invoice:

- `reference` `<PREFIX>-<YYYYMM>-EXP`, for example `ACME-202603-EXP`
- the same contact, project, terms, currency, bank account, BIC and IBAN
  setting, and `Period:` comment as the hours invoice
- `include_expenses: "billed_grouped_by_expense"` and no manual items.
  FreeAgent adds one line per unbilled expense and marks each expense as
  rebilled.

List the expenses in the plan with their rebill price, so the total can be
checked before the draft exists.

### The gate

Show every planned invoice: reference, client, quantity × rate, net value,
terms, due date, bank account, BIC and IBAN. Get an explicit yes. The request
"create my invoices" is not the approval.

## Step 5: Create the drafts

`POST /v2/invoices` for each planned invoice. A new invoice is a draft and no
email goes out. Then read each one back with `GET /v2/invoices/:id` and compare
it with the plan: reference, status `Draft`, net value, terms, due date, bank
account, `always_show_bic_and_iban`. A mismatch is reported, not patched in
silence.

## Step 6: Open every draft in the browser

Open each invoice's dashboard page in the user's browser, using the URL pattern
from `rules.md`. Prefer the browser `rules.md` names, else the default:

```bash
open -a "<browser>" "<invoice-url>"   # or: open "<invoice-url>"
```

List the links in the reply as well, because the user may be on another device.

## Step 7: Offer to send them all

The user reviews each draft and either sends it themselves or asks you to.
Offer once, with AskUserQuestion, to send every reviewed draft in one go. Name
each invoice, its recipient address (the contact's email) and its total. A
sent invoice reaches the client and cannot be unsent, so this approval is its
own gate.

After a yes, for each invoice:

```text
POST /v2/invoices/:id/send_email
{"invoice": {"email": {"to": "<contact email>", "use_template": true}}}
```

`use_template` sends with the account's email template. When the user already
sent an invoice outside FreeAgent, mark it sent without an email instead:
`PUT /v2/invoices/:id/transitions/mark_as_sent`.

## Step 8: Verify by reading back

Read every invoice again and report its status (`Open` once sent), total and
due date from FreeAgent, not from the calls' return values.

## Invariants (do not weaken)

- **No invoice before the gate passes.** The hours match per day in FreeAgent
  and every mirror, or nothing is created.
- **References are `<PREFIX>-<YYYYMM>`, expenses `<PREFIX>-<YYYYMM>-EXP`.**
- **Every invoice says `Period: <YYYY>/<MM>`.**
- **Expenses go on their own invoice**, never on the hours invoice.
- **SEK means the SEK bank account and BIC and IBAN shown.**
- **Drafts first, then the browser, then sending.** Sending is a separate yes.
- **Never create a second invoice for a month** that already has one.
