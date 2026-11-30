# Write tools

The connector writes only to close the triage loop: the model finds problems with `triage_inbox`,
proposes fixes in chat, the user approves each call in their MCP client, and the fixes land in YNAB. It
stays in the "review and clean up" lane, not manual data entry.

## Scope

Supported: setting a category's monthly `budgeted` (`assign_to_categories`); editing existing
transactions, including categorize, approve, memo, flag, `cleared`, payee, and splits
(`update_transactions`); creating, changing, and removing category goals (`set_category_goals`); creating, renaming, and
moving categories between groups (`create_categories`, `update_categories`); locking cleared transactions as reconciled (`reconcile_account`); and
payee cleanup, renaming payees (`rename_payees`) and consolidating duplicates (`merge_payees`).
`list_payees` and `review_payees` are the read companions for canonicalizing payees.

Excluded: creating manual transactions, deletes (payees included), scheduled transaction edits other
than a merge re-pointing their payee, and hiding categories, which the API can't do (see
[YNAB API](./ynab-api.md)). Adding any of these is a scope decision for the maintainer,
not an implementation detail. Mistakes are fixed by another write, never by deleting.

## Shape

- **Batched per resource.** One `update_transactions` call and one `assign_to_categories` call cover
  a typical triage pass. Per-operation tools would mean a click-through per transaction in the client's
  approval UI.
- **Absolute results, relative requests allowed.** `assign_to_categories` takes a new total
  (`set_budgeted_milliunits`), a signed change (`add_milliunits`), or `fund_goal`, but always reports
  the absolute before and after, so the chat still shows "was $400, now $450". A set or a goal
  funding lands on the same state when retried; an add does not, so the tool is not marked
  idempotent. Relative moves exist because "fund every target except X" and "move $50 from A to B"
  otherwise cost a read and arithmetic in the model. `fund_underfunded` refuses the call when an
  `except` name matches nothing, since guessing would spend money the user meant to protect. There
  is no balance validation: drawing from Ready to Assign or overspending on purpose is legitimate.
  `dry_run` returns the same report without writing.
- **Existing transactions only.** `date`, top-level `amount`, and `account_id` are excluded from
  `update_transactions` to keep the model out of data correction. `subtransactions` splits a
  plain transaction in place, so it keeps its id, `import_id`, and bank match. YNAB's API refuses
  to change an existing split's parts or its parent's `category_id`; the user edits those in YNAB.
  Delete-and-recreate would lose the import match and is out of scope. Because one rejected row
  can fail the whole bulk PATCH, the tool GETs each transaction it is asked to split and returns a
  per-item error for one that is already a split, or whose parts don't sum exactly to its amount.
  It skips the GET for `category_id`, since a GET per categorize would double the calls on the
  common path; YNAB drops a split parent's category with a 200, so the tool reports that from
  the response instead.
- **Payees.** `payee_id` wins over `payee_name`. A `payee_name` YNAB cannot match silently creates a
  new payee, which is why `list_payees` exists.
- **Best-effort batches.** YNAB has no bulk endpoint for month categories, so
  `assign_to_categories` loops. Every item is tried, each gets its own result, and nothing rolls
  back. The model reads the per-item results and recovers.
- **Return shape.** Text for the model to quote, plus `structuredContent` with YNAB's post-write
  state, so the model needn't re-fetch. `assign_to_categories` and `update_transactions` end with a
  re-read of the month: Ready to Assign, and for `update_transactions` the balances of the
  categories the transactions now use. Object-rooted writes declare `outputSchema` like read tools.
- **Names.** `assign_to_categories` and `update_transactions` accept category names where they
  take a category id, resolved by
  [`resolve.ts`](../../src/resolve.ts). A write needs exactly one match, so an ambiguous name is a
  per-item error listing the candidates; a filter on a read takes every match instead.
- **Annotations.** Writes are `destructiveHint: true` (they overwrite prior values) and
  `idempotentHint: true`, except `assign_to_categories`, whose `add_milliunits` repeats.
- **No connector-side safety layer** beyond the write gate, with two exceptions. The client's per-call
  approval is the human in the loop, and it works because the arguments show the change. A client
  that auto-approves tool calls removes it. `merge_payees` and `set_category_goals` are the exceptions,
  previewing unless called with `apply: true`, so the approval of the apply call follows a preview
  the user has seen. A merge's arguments are two payee ids that can stand for hundreds of
  transactions. A goal change's arguments don't show the goal it replaces, and the API can't
  rebuild most goals it removes (see [Goals](#goals)).

## Payee merges

YNAB's API has no merge, combine, or delete for payees (v1.88: payees are `GET`, `POST`, and a
name-only `PATCH`), so `merge_payees` re-points transactions with a bulk PATCH and scheduled
transactions with one PUT each, and leaves the source payees in place. It cannot move YNAB's renaming rules, so later imports can still land on a source payee. The user
deletes sources in the web app's Manage Payees, which bulk-deletes unused payees and, for a used
one, asks which payee its transactions move to. What the API can't edit stays on the source and is
reported: parts of an existing split, and split scheduled transactions (see
[YNAB API](./ynab-api.md)). A re-run moves whatever is left, so a partial merge is fixed by
running it again.

`rename_payees` refuses a name another live payee already has: two payees with one name can't be
told apart, and the user meant a merge.

## Goals

YNAB's category `PATCH` can only create "Plan Your Spending" goals repeating monthly, weekly, or
yearly. It can change the amount or date of any goal and remove any goal, but it can't create
savings-balance (TB, TBD) goals, every-N-months cadences, or a due day. So a removal, or a
`goal_frequency` that replaces a goal, may be impossible to undo from chat; that is why
`set_category_goals` previews and shows the current goal first.

## Categories

`create_categories` and `update_categories` don't preview: their arguments show the whole change, and
a rename or move is undone by another call. A created category can't be deleted through the API, so
a mistaken one is renamed or the user deletes it in YNAB. Both refuse a name another live category
already has, hidden ones included, because YNAB accepts duplicates and the model then can't tell
them apart when categorizing. A goal on a new category goes through `goalBody`, the same rules
`set_category_goals` applies to a category without a goal. Hiding is left out because the API can't
do it; the tool descriptions send the user to YNAB for it.

## Write access

YNAB has no separate write scope; omitting `scope` from the authorize URL grants read and write.
New grants carry `canWrite: true` in their props. Grants from before write support have no field,
which reads as `false`. `tools.write` in [`tool.ts`](../../src/tool.ts) checks it before any handler
or YNAB call runs and returns `scopeDeniedError()`, telling the user to disconnect and reconnect the
connector. Never pass YNAB's raw 403 through. Re-authorization is lazy: reads keep working, and
users reconnect only when they first try a write.

## Reconciliation

`reconcile_account` sets `cleared: "reconciled"` on cleared transactions, so it adds no new kind of
mutation. It writes nothing unless every active transaction is approved and categorized, and the
supplied statement balance equals the account's `cleared_balance`. Otherwise it reports what is
wrong. It never creates YNAB's balance-adjustment transaction, since that needs manual-transaction
creation; the user adjusts in YNAB and re-runs.

YNAB's API does not expose a linked account's bank-reported balance, only `balance`,
`cleared_balance`, `uncleared_balance`, and the `direct_import_*` / `last_reconciled_at` health
fields. The caller must supply the statement balance.

## Testing

Unit tests mock `YnabClient` and cover request bodies, response interpretation, per-item errors,
and the write gate. There is no live test; try write changes by hand against a test plan.
