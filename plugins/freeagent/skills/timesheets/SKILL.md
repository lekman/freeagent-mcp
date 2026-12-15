---
name: timesheets
description: |
  Records billable hours in FreeAgent as timeslips, and reports what is already logged.
  Hours the standing rules in finance.json cover are written by timesheets_sync with no
  grid gate. Any other hours are spread across working days, reconciled against what
  FreeAgent already holds, and written only after showing the grid and getting a yes.
  Triggers: "log my time", "log 40 hours for X this week", "timesheets", "have I done
  my timesheets", "book hours", "fill in my time", "sync my timesheets".
---

# FreeAgent Timesheets

Turns "40 hours each for Acme and Globex this week" into timeslips, and answers
"are my timesheets done?" without a script.

The judgement — which week, which clients, how many hours — is Claude's. The API
work is the plugin's `freeagent` MCP server, which is deterministic and refuses
rather than guesses. Its tools are `timesheets_show`, `timesheets_plan`,
`timesheets_apply`, `timesheets_describe` and `timesheets_sync`.

**Hours the standing rules cover are written without a grid** (see Standing
rules, below). The operator decided this on 2026-12-03. **Every other hour is
written only after the grid is shown and approved.**

## Standing rules

`~/.config/freeagent/finance.json` can hold a `rules` object, one entry per
client label (the schema is in the README). A rule is the operator's advance
approval for routine hours, such as "4 hours a day for Acme from 1 December".

**When the request is covered by `rules`, call `timesheets_sync` and do not
show a grid.** This includes a handoff from another session, such as
Commander, that asks for the timesheets to be done or brought up to date.
A request is covered when every client and day it names has a rule that is
not `adHoc`, or when it names no hours at all ("do my timesheets", "sync my
time").

1. Call `timesheets_sync` with no arguments for the first of the month to
   today, or with `from` and `to` for another range. It returns a report.
2. Report the result in a few lines: slips created and their hours, hours
   changed by an override, conflicts, descriptions written (from evidence, or
   the fallback `defaultComment`), and slips still without a description.
3. **Conflicts are the operator's.** A recorded day that differs from the
   plain rule is left alone. List each one with the recorded and expected
   hours and ask what to do. Do not fix it with `timesheets_apply`.
4. A `readBack.mismatches` entry means a write did not show up when read back.
   Say so first, and do not report the month as done.
5. Descriptions marked `fallback` came from `defaultComment` because the task
   database had nothing for the day. Name those days, so the operator can add
   detail with `timesheets_describe`.

What `timesheets_sync` does, so the report can be read correctly:

- It creates a slip on a day the rule covers when none is recorded.
- It changes recorded hours only to match a named-day `override`, which is
  the operator's explicit instruction for that date. An override of 0 never
  deletes a slip; a recorded slip on that day is a conflict.
- It never deletes a slip and never replaces a comment.
- It describes every slip in the range that has no comment, from
  `tasks report` for the rule's `tasksClient`, falling back to
  `defaultComment`.
- `adHoc` clients get no generated hours. Their slips are still described.
- `dryRun: true` returns the same report and writes nothing. Use it when the
  operator asks what a sync would do.

**The gate stays for everything else.** Hours for a client with no rule, an
`adHoc` client, a day outside a rule's `from`/`until`, or hours that differ
from the rule ("log 6 hours for Acme today" when the rule says 4) go through
Steps 1 to 6 below, with the grid shown and approved. To make such a change
standing, the operator adds an override to `finance.json`; this skill does not
edit that file.

## Prerequisites

- Config at `~/.config/freeagent/finance.json` mapping each client label to its
  FreeAgent **project and task URIs**, plus the claimant `user` URI. `POST /v2/timeslips`
  requires `task` and there is no default — an unmapped client is an error, never a
  guess. If the file is missing, the tool says so and names the path; do not invent one.
- Credentials at `~/.config/freeagent/.env`, as for the expenses skill. The MCP
  server reads that file itself. If a call fails on auth, stop and direct the
  user to `/freeagent:bootstrap`.
- The plugin starts the server with `npx -y @lekman/freeagent@latest mcp`. If
  the `timesheets_*` tools are missing, the server did not start: say so, and
  do not fall back to writing timeslips any other way.

---

## Step 1: Settle the dates before anything else

**Never infer the week silently.** "This week" is ambiguous, and on a Sunday it is
genuinely undecidable — the week that is ending and the week that is starting are both
defensible readings. Getting it wrong either double-logs a finished week or books hours
against the wrong one, and both end up on an invoice.

Resolve to an explicit **Monday–Friday range**, state it back, and only continue once
the user has seen it:

> Logging Mon 17 – Fri 21 August 2026. Correct?

Skip the confirmation only when the user named explicit dates themselves.

## Step 2: Show what is already recorded

Call `timesheets_show` with `{"from": "2026-08-17", "to": "2026-08-21"}`.

This answers "are my timesheets done?" on its own. If the week is already complete,
say so and stop — there is nothing to add, and proposing a write would invite an
approval that does nothing.

## Step 3: Plan, and show the grid

Call `timesheets_plan` with
`{"from": "2026-08-17", "to": "2026-08-21", "hours": {"Acme": 40, "Globex": 40}}`.

It writes nothing. Present its output as a table — days down, clients across —
along with the four lists it returns:

| Field            | Means                                                     |
| ---------------- | --------------------------------------------------------- |
| `toCreate`       | New timeslips that would be written                       |
| `alreadyPresent` | Days that match what is recorded; skipped, not duplicated |
| `conflicts`      | A recorded day whose hours differ from the plan           |
| `skipped`        | Non-working days: weekends, and holidays from config      |

**Conflicts stop the run.** A recorded day that disagrees with the plan is reported and
left alone — never overwritten. Someone corrected that day deliberately, or the request
is wrong; either way it is not a decision to make silently. Show the conflict, ask, and
let the user fix it in FreeAgent or restate the request.

## Step 3b: Describe each day

**Every timeslip needs a short description of what was done that day.** A
timesheet is not finished without one. These descriptions are what
reporting systems downstream (an agency portal, a consultancy's time
system) copy, so they are written here first and nowhere else.

Build them from evidence, not from memory:

- Merged and opened pull requests by day (`gh search prs --author @me --created D..D`).
- The task database log for the client, if one exists.
- Other agent sessions working for that client: ask each for one line per
  day with the PRs or tickets behind it.
- Meeting titles from the calendar or the meeting recorder.

One sentence per client per day, under about 250 characters: ticket keys
and PR numbers, semicolons between items, no names of people outside the
team. When a day has little evidence, say so in the grid instead of
padding the description, and let the user decide.

Keep them as a list, one entry per client and day, for `timesheets_describe`:

```json
[
  {
    "date": "2026-08-17",
    "client": "Acme",
    "comment": "Release 1.0.0 to production; KPI page fixes (#345)"
  }
]
```

## Step 4: The gate

Show the grid, the totals and each day's description. Get an explicit yes. Do not treat "log 40 hours for this
week" as the approval — that is the _request_; the approval is the user seeing the dates
and the numbers that request turned into.

## Step 5: Apply

Call `timesheets_apply` with the same `from`, `to` and `hours` the user approved.

It re-plans before writing, so it writes only what is still missing. Calling it
twice is safe: the second call reports `created: 0`. It returns an error with the
conflicts, and writes nothing, rather than writing the non-conflicting part, which
would leave the week half-corrected.

Then write the descriptions. Only the comment changes; a description
that matches no timeslip, or more than one, stops the run before anything
is written:

Call `timesheets_describe` with `{"descriptions": [...]}`, the list from Step 3b.

The same tool backfills descriptions on timeslips logged earlier.

## Step 6: Verify by reading back

Call `timesheets_show` again for the range. Its `undescribed` list holds every
timeslip without a description. Do not report the week as done, and do not
mirror it to another system, until that list is empty.

Confirm the count and the totals from FreeAgent, not from the create call's output.
Report what is now recorded, not what was requested.

---

## How hours are spread

Evenly across working days, with any remainder on the earliest days, to two decimals:
40 over 5 days is 8.00 each; 37.5 over 5 is 7.50 each; 40 over 3 is 13.34, 13.33, 13.33.
**The parts always sum to the whole** — these hours are billed, so a rounding leak is a
billing error.

Working days and holidays come from config. `workingDays` lists ISO weekdays, 1 to 7.
`holidays`, and the client rule's own `holidays`, list dates or `{"from", "until"}`
ranges; only these two lists take ranges. A client holiday that the rule gives an
override stays a working day. A holiday inside
the window is skipped and its hours land on the remaining days, so 40h over a four-day
week is 10h a day, not 8h and a missing Friday.

## Weekend and holiday work

The tools spread hours only over `workingDays`, and take no override — a
weekend-only range fails with `no working days between D and D`. To log a
Saturday or a holiday, widen `workingDays` in `~/.config/freeagent/finance.json`
for the one run and restore it **in the same shell command**, so it is never
left widened across a wait. An MCP call cannot share a command with the restore,
so this one case uses the same package's CLI:

```bash
cfg=~/.config/freeagent/finance.json; cp "$cfg" "$cfg.bak"
python3 -c "import json,sys;d=json.load(open('$cfg'));d['workingDays']=[1,2,3,4,5,6];json.dump(d,open('$cfg','w'),indent=2)"
set -a; source ~/.config/freeagent/.env; set +a
npx -y @lekman/freeagent@latest timesheets apply --from 2026-08-22 --to 2026-08-22 --hours "Acme=2"
cp "$cfg.bak" "$cfg" && rm "$cfg.bak"
```

Leaving `workingDays` widened turns every later "log 40 hours this week" into a
six-day spread — a billing error that looks correct. Weekdays are ISO: Monday 1,
Saturday 6, Sunday 7. Ask which date the hours should carry before doing this:
weekend work is a real choice between the day it happened and the next working
day.

## Uneven weeks

The tools take one total per client per range. For a week that is not uniform — three
days on one client, two on another — call them per sub-range:

- `timesheets_apply` with `{"from": "2026-08-17", "to": "2026-08-19", "hours": {"Acme": 24}}`
- `timesheets_apply` with `{"from": "2026-08-20", "to": "2026-08-21", "hours": {"Globex": 16}}`

Do not try to express it as one call; a total spread over a range it does not belong to
is a wrong timesheet that looks right.

## Invariants (do not weaken)

- **Never write without showing the grid first, except for hours the standing
  rules cover.** By the operator's decision of 2026-12-03, `timesheets_sync`
  writes the hours that `rules` in `finance.json` cover with no grid gate.
  Every other hour needs the grid and an explicit yes. The request is not the
  approval. Widen the rules only on the operator's instruction.
- **Never overwrite a recorded day**, except to set the hours a named-day
  override in `rules` gives for that date. A day that differs from the plain
  rule is a conflict, reported and left alone. Never delete a slip, and never
  replace a comment.
- **Never guess a client.** An unmapped label halts before any network call. There is
  no fallback project and no fuzzy matching.
- **Never infer the week in silence.** State the resolved dates and confirm.
  A standing-rules sync is exempt: its range is the first of the month to
  today unless the request names one, and the report states it.
- **Verify by reading back**, not from the write call's return value.
- **Never finish without descriptions.** Every timeslip carries a
  description of the day's work before the week is reported as done.
