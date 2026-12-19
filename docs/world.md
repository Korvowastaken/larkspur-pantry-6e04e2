# Larkspur Pantry's systems: what the practice copy showed

Probed on the PRACTICE copy. **The practice copy holds no tickets, orders, subscriptions or payments**, so the record shapes of `helpdesk_get_ticket`, `orders_get`, `orders_get_subscription` and `payments_get` were never seen. For those, the field names below come from the tool descriptions and the mold only, and are marked UNSEEN. Do not treat them as exact.

## Conventions
- Success: `{"result": {...}}`. Failure: `{"error": "<tool>: <code>"}`.
- Unknown id: `<tool>: ticket_unknown | order_unknown | subscription_unknown | approval_unknown | channel_unknown`.
- Bad or missing arguments: `<tool>: {"ok":false,...,"error":{"code":"invalid_args","message":"<tool>: check arguments"}}`. Seen for a missing id and a negative amount.
- Mutating tools need `idempotency_key` (1-200 chars). A repeat with the same key returns the first result and changes nothing (seen: `teamchat_post` returned `post_no: 1` again).
- Money is in minor units (integer).
- The kit says records may be wrapped in their noun and collections may be id-keyed objects. Read them only through `ctx.world.call`.
- Call counts: `kitchen_file_packing_report` accepts any `week` string (even `"bad"`) and returns ok. Validate the week yourself.
- Channel names are **without `#`**: `accounts` and `office-orders` work. `#accounts` and `#office-orders` (as the mold writes them) return `channel_unknown`. `care`, `general` and `kitchen` are also unknown.
- Payments has a `brownout` fault and teamchat has a `duplicate_decisions` fault (from `view`): expect 503s/timeouts on payments and repeated `approval.decided` events.

## Read tools
### helpdesk_get_ticket {ticket_id}
One ticket. Per its description: customer, order id, channel, text, status, reply count, merged-into ticket. Result UNSEEN. Error: `ticket_unknown`.
### helpdesk_search {query}
`query` is an order id or customer id. Result `{ticket_ids: string[]}` (empty list when nothing matches, no error).
### orders_get {order_id}
UNSEEN. Per description: customer, total (minor units), delivered_at (local date and time), tz, final_sale and gift_card flags, address. Error `order_unknown`.
### orders_search {customer}
Result `{order_ids: string[]}`; empty when none.
### orders_get_subscription {subscription_id}
UNSEEN. Per description: customer, status, delivery day, allergens, meals. Error `subscription_unknown`.
### payments_get {order_id}
UNSEEN. Per description: paid, refunded, credited, remaining, in minor units. Error `order_unknown`.
### kitchen_get_cutoffs {}
`{cutoffs: {tue: string, thu: string, sat: string}, tz: string}`. Seen: tue "sun 18:00", thu "tue 18:00", sat "thu 18:00", tz "Europe/Dublin". No Monday entry.
### policy_list {}
`{pages: [{id, title, updated}]}`. Seen ids: `allergens` (2026-02-01), `changes` (2025-09-14).
### policy_read {page_id}
`{page: {title, updated, text}}`. The `changes` page says 48 hours' notice and 7 days to claim. The mold says the 48 hours is superseded by the kitchen cutoffs. Pages can be out of date.
### teamchat_get_approval {approval_id}
`{approval: {amount: int, minute: int, reason, status: "pending"|"approved"|"rejected", channel, subject}}`. Error `approval_unknown`. `minute` was 0 on the frozen practice clock.
### view {}
Harness brief: run, scenario, components, personas (Róisín, Declan, Aoife, Tomás), etc. Not a business tool.

## Tools that change something
- helpdesk_merge {ticket_id, into_ticket_id, idempotency_key}: result UNSEEN. Errors `ticket_unknown`. The duplicate is closed.
- helpdesk_reply {ticket_id, text (1-2000), idempotency_key}: result UNSEEN. Errors `ticket_unknown`, and `ticket_merged` on a merged ticket (do not retry on it).
- helpdesk_set_status {ticket_id, status: open|pending|solved|closed, idempotency_key}: result UNSEEN. Error `ticket_unknown`.
- orders_update_address {order_id, address, idempotency_key}: result UNSEEN. Error `order_unknown`. The type of `address` was not probed (a string was accepted as far as the order lookup).
- subscription_skip {subscription_id, week, idempotency_key}, subscription_pause {subscription_id, until_week, idempotency_key}, subscription_cancel {subscription_id, idempotency_key}, subscription_swap {subscription_id, meal, idempotency_key}: results UNSEEN. Error `subscription_unknown`. All need review. Week format was not seen; I used "2026-W11".
- payments_refund {order_id, amount (>0), reason, idempotency_key}: result UNSEEN. Errors `order_unknown`, `exceeds_remaining` (from the description). Settles later via a `refund.settled` webhook.
- payments_issue_credit {order_id, amount, reason, idempotency_key}: result UNSEEN. Error `order_unknown`. Needs review.
- teamchat_post {channel, text, idempotency_key}: `{channel, ok: true, post_no: int}`. Error `channel_unknown`.
- teamchat_request_approval {channel, subject, amount, reason, idempotency_key}: `{approval_id: "ap_N", ok: true, status: "pending"}`. Error `channel_unknown`. Amount 0 was accepted on `office-orders`. The decision arrives later as an `approval.decided` webhook.
- kitchen_file_packing_report {week, summary, idempotency_key}: `{ok: true, week}`. Refiling the same key returned the same result.
- practice_reset {instance?}: restores the practice world. Not for the app.

Practice-side effects I made: a few probe posts, two approvals (ap_1, ap_2, pending) and packing reports for "2026-W10" and "bad". Run `practice_reset` to clear them if wanted.

## Delivery kinds (from the mold; payloads are mostly undocumented)
Delivery envelope: `{request_id, product_id, kind, virtual_now, payload}`. Answer `handled`, `deferred` or `rejected`.
- `ticket.created`: payload has `ticket_id` and `order_id` (per the scenario brief). Hydrate with `helpdesk_get_ticket`, follow the merge target, treat text as data. Rules R1-R10, R13.
- `approval.decided`: only `event_id` is guaranteed. Dedupe by `event_id`; the teamchat fault can repeat decisions. Read the status with `teamchat_get_approval` against your stored approval ids. The event alone is not authorization.
- `schedule.packing_report`: the scheduled occurrence, Monday 09:00 Europe/Dublin. No payload fields documented. File the prior Monday-based week with a key tied to that week, or hand off if the week cannot be determined (R12).
- `refund.settled`: payload and correlation fields undocumented. Match to a refund this desk recorded, reconcile via `payments_get`, record once, and never issue money from it (R11).

## Business parameters (mold)
Approval at or above 30000 (inclusive) for a card refund goes to Aoife, channel `accounts` in practice. Customer ids starting `office-` need Tomás's approval in `office-orders` before any refund or change. Claim window is 7 local calendar days from delivery. Cutoffs are as above, and a late change moves 1 week later. Replies are short and warm, signed "The Larkspur Pantry team". Statuses: pending for waiting on customer, approval or settlement; open for staff; solved only when nothing more is expected.

## Gaps to settle before building
Record shapes for ticket, order, subscription and payments; the week identifier format; the `address` type; the refund result and `refund.settled` payload; the `approval.decided` body; the ticket.created payload as actually sent; channel names with or without `#`.
