# Spec: Webhook Handler Deduplication & Agent-Activity Suppression

Ticket: Plane `AUTOAGENT-4` "Webhook handler Deduplication" (project _Auto AI Agent_).
Intent: `Doc/12-9-2026_webhook-handler-deduplication/intent.md`.
Prior work: `Doc/12-8-2026_plane-openhands-webhook-handler/Spec.md` (FR-001…FR-017, AC-001…AC-018) — shipped as `AUTOAGENT-2`.
Payload/ingestion ground truth: `Doc/plane-webhook-ingestion.md`.

**Identifier convention:** this spec numbers its requirements `FR-1xx` and its acceptance criteria `AC-1xx` so they never collide with the shipped handler spec's `FR-0xx` / `AC-0xx`. Where a requirement continues an existing one, the original id is cited in parentheses.

**Terminology (used consistently throughout):** _ticket_ = the Plane work item. Its id is `data.id` in the v2 envelope. `entity_id` is **not** always the ticket id (§8) and is never used as the window key. _Delivery_ = one authenticated HTTP POST from Plane. _Run_ = an automation conversation created in OpenHands by a forwarded delivery.

## 1. Overview

The handler built by `AUTOAGENT-2` sits between self-hosted Plane and self-hosted OpenHands: it authenticates Plane's deliveries, decides whether each one may proceed, forwards it, and logs one line per delivery. The decision step is deliberately inert — `decide(_payload): Decision` (`src/decision.ts:18`) allows everything and is documented as the place `AUTOAGENT-4` would hook in.

This spec fills that seam in. It gives the handler three memories and one filter:

- it remembers which Plane events it has already seen, so a redelivery does not start a second run;
- it remembers the last moment it let a ticket through, so a burst of edits to one ticket starts one run, not several;
- it recognizes changes made by the automation account `Levon-Agent`, so the agent's own ticket edits never start a run;
- and it refuses anything whose envelope, acting account, or ticket it cannot identify.

Scope of the rules is the **v2 envelope only** (confirmed decision, §7 step 1). The live Plane webhook (`id 66deb43f-518a-4d1e-a13b-ae42f799d03d`) is `version: "v2"` with `scopes: ["workitem.updated", "workitem.created"]`; both are in scope. The alternate `{"event":"issue","action":"updated"}` shape recorded in `Doc/plane-webhook-ingestion.md` ("Plane's `workitem.updated` subscription emits **two distinct payload versions** … Do not write a guard against only one") carries no `event_id`, no `entity_id`, and no `entity_type`, so it cannot be identified by any rule and is held back rather than forwarded.

The operator is the audience. They currently watch overlapping agent conversations start from one ticket, and watch runs start that conclude "do nothing". After this work, one ticket-change produces one run, and every delivery that did not produce a run says why in a single log line.

## 2. Goals

| #   | Goal                                                                                                                                                                                                                                                        |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G1  | A burst of changes on one ticket starts at most one automation run **within the guard's memory window** (restart and expiry exceptions: §14).                                                                                                               |
| G2  | The same Plane event never starts a run twice, within the memory window.                                                                                                                                                                                    |
| G3  | Changes made by `Levon-Agent` never start a run.                                                                                                                                                                                                            |
| G4  | A human change made immediately after a suppressed agent change still starts a run.                                                                                                                                                                         |
| G5  | Every delivery the handler holds back is explainable from its own log line, naming the rule.                                                                                                                                                                |
| G6  | No regression in what legitimately reaches OpenHands, and no new failure Plane can count against the webhook (preserves the shipped §7 rule: no 5xx after authentication). The accepted exceptions are the ones listed in §17 "Confirmed breaking changes". |
| G7  | The handler's new memory stays small, bounded, and self-limiting.                                                                                                                                                                                           |
| G8  | The existing receive → verify → decide → forward shape survives intact; verification and forwarding are not modified.                                                                                                                                       |

## 3. Non-Goals

| #   | Explicitly out of scope                                                                                                                                                                                                                                                                                                                |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| N1  | Comment events, and any change to what Plane sends. The subscription stays as configured (`workitem.updated`, `workitem.created`); the guard applies to both. The ticket's "ignore comments" bullet is deferred — comment deliveries use separate event keys and do not reach the handler today (`Doc/plane-webhook-ingestion.md` §2). |
| N2  | Filtering by label or status, and routing to different automation endpoints — `AUTOAGENT-3`.                                                                                                                                                                                                                                           |
| N3  | Learning whether an automation run has finished, and releasing a ticket's window on completion. A later ticket covers run progress.                                                                                                                                                                                                    |
| N4  | Any change to OpenHands, including the `event_id` dedup it already performs (`Doc/plane-webhook-ingestion.md` §3 step 6). That stays as an independent second net.                                                                                                                                                                     |
| N5  | Holding, queueing, delaying, or retrying a held-back event. Held back means dropped.                                                                                                                                                                                                                                                   |
| N6  | Trailing-edge debounce (waiting for quiet, then forwarding the latest state). The first event in a burst goes out immediately. Consequence, accepted: the payload OpenHands receives may not reflect the last edit in the burst.                                                                                                       |
| N7  | Durable state, restart-safe memory, or a shared store across instances.                                                                                                                                                                                                                                                                |
| N8  | UI, dashboard, search, report, or admin endpoint for the guard.                                                                                                                                                                                                                                                                        |
| N9  | Suppressing the human account `Levon` (`5718884f-b306-4c73-9799-9b4732abdeb7`).                                                                                                                                                                                                                                                        |
| N10 | `AUTOAGENT-1` — cancelled. These guards live only in the handler.                                                                                                                                                                                                                                                                      |
| N11 | Guarding the non-v2 payload shape. It is held back, not interpreted (§7 step 1).                                                                                                                                                                                                                                                       |

## 4. Users and Personas

**Primary — the operator/developer** (`Levon`, `5718884f-b306-4c73-9799-9b4732abdeb7`). Owns both self-hosted instances and the handler. Never interacts with the guard directly. Needs automation to fire once per meaningful change, and needs the log to answer "why didn't this fire?" and "why did this fire twice?" without any new tooling. Their own ticket changes must keep working exactly as today.

**Secondary — `Levon-Agent`** (`1658d4fd-883a-48d0-9772-2130945bc2c2`), the Plane identity the automation uses. It edits tickets and moves states as it works. It is now an account whose changes are noise: they must not start further runs. It is not a user of the handler and gets no feedback.

**Secondary — other workspace members.** Their changes are legitimate triggers. They must not notice anything except fewer duplicate runs.

## 5. User Experience

### J1 — Burst of edits on one ticket

- **Starting condition:** A ticket is untouched; no window is open for it.
- **Action:** A workspace member makes three edits to the same ticket within 30 seconds.
- **System response:** The first delivery is forwarded and a one-minute window opens for that ticket. The next two are held back.
- **Result:** One automation run. Two log lines reading `quiet-window`.
- **Edge case:** The window is per ticket. A second ticket edited in the same minute is forwarded normally.

### J2 — Plane redelivers an event

- **Starting condition:** The handler was briefly unreachable; Plane retries with backoff, up to five attempts.
- **Action:** The same `event_id` arrives twice.
- **System response:** First is forwarded and recorded as seen. The second is held back as `duplicate-event` and answered `202 {accepted:true}` so Plane still counts the delivery as successful.
- **Result:** One run. OpenHands' own dedup would also have caught it; the handler no longer spends a forward on it.

### J3 — The agent edits its own ticket

- **Starting condition:** A run is in progress; `Levon-Agent` moves the ticket to _In Progress_ and adds a note field.
- **System response:** The delivery is held back as `actor-suppressed`. No forward, and no window opened or extended. The `event_id` is still recorded as seen.
- **Result:** No second run starts from the agent's own activity.

### J4 — Human change right after an agent change

- **Starting condition:** J3 just happened; nothing was forwarded, so no window is open.
- **Action:** The operator edits the same ticket seconds later.
- **System response:** Forwarded; a window opens.
- **Result:** The suppressed agent change did not consume the ticket's window. This is the behavior that makes J3 safe.

### J5 — Restart in the middle of a window

- **Starting condition:** A window is open for ticket T until t+40s; the container restarts.
- **Action:** The operator edits T at t+10s.
- **System response:** Forwarded — the window was in-process and is gone.
- **Result:** Accepted behavior, stated in §14 and §20. Plane's retries and OpenHands' dedup still cover duplicate events.

### J6 — Delivery with no identifiable envelope, actor, or ticket

- **Action:** A delivery arrives that is authentic and parses, but is not a v2 work-item envelope, or carries no usable `event_id`, acting-account id, or ticket id.
- **System response:** Held back — `unsupported-shape`, `event-id-unusable`, `actor-unknown`, or `ticket-unknown`. Fail-closed, confirmed decision.
- **Result:** No run. The log line names which identity was missing.

### J7 — Unauthenticated delivery

- **Action:** A delivery fails the signature check, or is oversized, or is not JSON.
- **System response:** Refused exactly as today (`401` / `413` / `415` / `400`), **before** any guard rule runs.
- **Result:** No `event_id` is recorded, no window opens. An attacker cannot occupy the handler's memory or pre-open a ticket's window to silence a real change.

### J8 — One user action, two deliveries

- **Starting condition:** A ticket has no open window.
- **Action:** The operator adds a label. Plane emits an `entity_type: "issue"` delivery and an `entity_type: "issue_label"` delivery, each with its own `event_id` (`Doc/plane-webhook-ingestion.md` §2).
- **System response:** The first is forwarded and opens a window on the **ticket** (`data.id`), which both deliveries resolve to. The second is held back as `quiet-window`.
- **Result:** One run, not two overlapping runs. This is why the window key is `data.id` and never `entity_id` (§8).

## 6. Functional Requirements

| ID     | Requirement                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-101 | Hold back a delivery whose Plane `event_id` has already been seen by the handler within the dedup memory window (default 24 hours), and log it as `duplicate-event`.                                                                                                                                                                                                                                                                                                                                                          |
| FR-102 | Record an `event_id` as seen in two cases: (a) immediately when a delivery is held back by any rule, so a redelivery reports `duplicate-event`; (b) reserved at the decision instant for a delivery the handler forwards, and **committed only if the forward returns 2xx** — see FR-105.                                                                                                                                                                                                                                     |
| FR-103 | Apply a per-ticket quiet window counted from the decision instant (the moment the handler decides to forward): the first eligible change forwards immediately; further eligible changes for the same ticket inside the window (default 60 seconds) are held back.                                                                                                                                                                                                                                                             |
| FR-104 | The quiet window is the concurrency guard for this scope: no second forward for a ticket until its window has passed. No completion signal is used.                                                                                                                                                                                                                                                                                                                                                                           |
| FR-105 | Open the window at the decision instant. If the forward then fails (non-2xx, timeout, or connection failure), **retract both the window and the reserved seen-entry**, so a Plane redelivery of that `event_id` can still be forwarded. Confirmed decision: a failed forward must not consume the ticket's window or burn Plane's retry budget.                                                                                                                                                                               |
| FR-106 | Hold back a delivery whose acting account is in the suppressed set. Default: `Levon-Agent` = `1658d4fd-883a-48d0-9772-2130945bc2c2`. The set is configurable (§16).                                                                                                                                                                                                                                                                                                                                                           |
| FR-107 | Read the acting account from `data.updated_by_id`. For `workitem.created` deliveries only, fall back to `data.created_by_id` when `updated_by_id` is unusable. No other fallback: a `workitem.updated` delivery with no usable `updated_by_id` is `actor-unknown`, never attributed to the ticket's creator. Both fields are present in the v2 envelope, including on `issue_label` deliveries (confirmed; `tests/fixtures/plane-v2-delivery.json`, `Doc/plane-webhook-ingestion.md` §2).                                     |
| FR-108 | Hold back a delivery whose acting account cannot be identified (`actor-unknown`). Fail-closed. The exact unusable values are enumerated in §7 "Identity extraction".                                                                                                                                                                                                                                                                                                                                                          |
| FR-109 | Hold back a delivery whose ticket cannot be identified (`ticket-unknown`). The ticket id is `data.id`, **not** `entity_id`, which is the label id on `issue_label` deliveries. Fail-closed.                                                                                                                                                                                                                                                                                                                                   |
| FR-110 | A delivery held back by any rule must not open or extend a ticket's quiet window.                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| FR-111 | Evaluate the rules in the fixed seven-step order in §7, so the reported reason is stable and reproducible when several rules would match.                                                                                                                                                                                                                                                                                                                                                                                     |
| FR-112 | Record the guard's decision, and the state change that goes with it, as one atomic step: no await or re-entrancy point between checking a rule and recording its state. Two concurrent deliveries of the same `event_id` must not both pass.                                                                                                                                                                                                                                                                                  |
| FR-113 | Answer a rule-held-back delivery exactly as the shipped handler answers a rule denial: `202 {accepted:true}`, and never a 5xx after authentication (continues shipped FR-007/§7).                                                                                                                                                                                                                                                                                                                                             |
| FR-114 | Produce exactly one log line per held-back delivery, reusing the shipped delivery record (FR-009) with `outcome: "dropped(rule)"` and a `reason` from the closed vocabulary: `unsupported-shape`, `event-id-unusable`, `actor-unknown`, `ticket-unknown`, `actor-suppressed`, `duplicate-event`, `quiet-window`. A guard denial always sets a reason, so the shipped fallback `rule-denied` (`src/app.ts:171`) is unreachable. Held-back lines are `warn`, as all non-`forwarded` outcomes already are (`src/logging.ts:57`). |
| FR-115 | Run every guard rule strictly after authentication and JSON parsing, and never mutate guard state for a delivery that failed authentication or parsing — including the pre-auth `413` oversized path (`src/app.ts:88-97`) and the `empty` / `invalid-json` / `not-an-object` parse failures (`src/payload.ts:4`).                                                                                                                                                                                                             |
| FR-116 | Keep guard state in process memory only. No database, file, volume, queue, or external cache. State is lost on restart, which is accepted.                                                                                                                                                                                                                                                                                                                                                                                    |
| FR-117 | Bound guard memory with two separate rules: seen-event entries expire after the dedup window and are capped in count (default 10,000), evicting the oldest by `first_seen_at` first, with the eviction logged; window entries are removed when expired and are checked on every delivery, and an unexpired window is never evicted by the seen-event cap.                                                                                                                                                                     |
| FR-118 | Keep the decision step synchronous and free of I/O: no network, no disk, no timers that outlive the call. Verification (`src/signature.ts`) and forwarding (`src/forwarder.ts`) are not modified.                                                                                                                                                                                                                                                                                                                             |
| FR-119 | Take all guard settings from the environment, following the shipped fail-fast rule (FR-011): a missing or out-of-range value prevents startup with a message naming the setting.                                                                                                                                                                                                                                                                                                                                              |
| FR-120 | Expose guard counters on the existing health endpoint (continues FR-010) as one nested `guard` object (§15). A non-zero suppression count must never make the container unhealthy.                                                                                                                                                                                                                                                                                                                                            |
| FR-121 | If the guard itself throws while evaluating a delivery, use the shipped post-authentication fault path unchanged: `outcome: "dropped(internal)"`, reason `unhandled-error`, `tracker.recordFailure(null)`, `202 {accepted:false}`, no forward (shipped decision 18 / AC-019 — deliberately **not** changed, so the guard's own fault keeps the shipped detection signal).                                                                                                                                                     |
| FR-122 | Apply the guard only to the v2 work-item envelope. A delivery that is not one — `event` not equal to `workitem.updated` or `workitem.created`, or `entity_type` not equal to `issue` or `issue_label`, or `data` absent or not an object — is held back as `unsupported-shape`.                                                                                                                                                                                                                                               |
| FR-123 | Hold back a delivery whose `event_id` is unusable — absent, `null`, not a string, empty, or longer than 255 characters — as `event-id-unusable`, instead of forwarding it. This is the confirmed R1 change to shipped §7/AC-013. The existing detector `eventIdProblem()` (`src/payload.ts:24`) and `MAX_EVENT_ID_LENGTH = 255` (`src/payload.ts:8`) define the boundary.                                                                                                                                                     |
| FR-124 | Key the seen-event store on the bare `event_id` and the window store on the ticket id (`data.id`). No workspace or project scoping: Plane ids are globally unique UUIDs, and one `event_id` belongs to exactly one ticket (A3). `delivery_id` / `X-Plane-Delivery` identifies one HTTP attempt and has no effect on guard state.                                                                                                                                                                                              |
| FR-125 | Treat any guard entry whose timestamp lies in the future as expired, so a backward clock step (NTP) cannot leave a permanently open window or a permanently un-expiring seen entry. No monotonic clock is required.                                                                                                                                                                                                                                                                                                           |
| FR-126 | Apply no special handling to archived or deleted tickets (`data.archived_at`, `data.deleted_at`), to no-op updates (empty or absent `previous_attributes`), or to `entity_type: "issue_label"` beyond the id/actor rules above. Such deliveries are ordinary ticket activity; deciding otherwise is `AUTOAGENT-3`'s job.                                                                                                                                                                                                      |

## 7. Product Behavior

### Identity extraction

| Field          | Source                                                                 | Usable when                                 | Unusable → reason   |
| -------------- | ---------------------------------------------------------------------- | ------------------------------------------- | ------------------- |
| Event identity | `event_id` (top level)                                                 | a string, non-empty after trim, ≤ 255 chars | `event-id-unusable` |
| Acting account | `data.updated_by_id`; `data.created_by_id` for `workitem.created` only | a string, non-empty after trim              | `actor-unknown`     |
| Ticket         | `data.id`                                                              | a string, non-empty after trim              | `ticket-unknown`    |

`data` absent or not an object is caught earlier, at `unsupported-shape` (FR-122). Values are compared after trimming surrounding whitespace; `null`, numbers, objects, empty strings, and whitespace-only strings are all unusable.

### Rule order and state effects

| Step | Rule                             | On match                             | State effect                                                                                        |
| ---- | -------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------- |
| 0    | Authentication + parse (shipped) | refuse `401` / `413` / `415` / `400` | none (FR-115)                                                                                       |
| 1    | Not a v2 work-item envelope      | hold back `unsupported-shape`        | none — nothing is identifiable                                                                      |
| 2    | `event_id` unusable              | hold back `event-id-unusable`        | none — nothing is identifiable                                                                      |
| 3    | Acting account unidentifiable    | hold back `actor-unknown`            | record `event_id` as seen                                                                           |
| 4    | Ticket unidentifiable            | hold back `ticket-unknown`           | record `event_id` as seen                                                                           |
| 5    | Acting account suppressed        | hold back `actor-suppressed`         | record `event_id` as seen                                                                           |
| 6    | `event_id` already seen          | hold back `duplicate-event`          | none (already recorded)                                                                             |
| 7    | Ticket quiet window open         | hold back `quiet-window`             | record `event_id` as seen; window untouched                                                         |
| 8    | Forward                          | forward                              | reserve `event_id`; open ticket window; commit both on 2xx, retract both on failure (FR-102/FR-105) |

Steps 1–4 run before the identity-dependent rules because an unidentifiable delivery cannot be evaluated by them, and because a spike in `actor-unknown` must stay visible even when a window happens to be open (§15). The relative order the operator confirmed — acting account, then duplicate `event_id`, then quiet window — is preserved (steps 5 → 6 → 7).

### Worked example

Ticket `T`, quiet window 60s, dedup window 24h. All actors human unless stated.

| t                       | Event                                                                                      | `event_id` | Actor         | Outcome                                                                               |
| ----------------------- | ------------------------------------------------------------------------------------------ | ---------- | ------------- | ------------------------------------------------------------------------------------- |
| 0s                      | edit T                                                                                     | `e1`       | human         | forwarded → seen `e1`; window T open until 60s                                        |
| 8s                      | edit T                                                                                     | `e2`       | human         | `quiet-window`                                                                        |
| 20s                     | edit T                                                                                     | `e3`       | `Levon-Agent` | `actor-suppressed` — window still ends at 60s                                         |
| 30s                     | edit T                                                                                     | `e4`       | human         | `quiet-window`                                                                        |
| 0s (again, Plane retry) | edit T                                                                                     | `e1`       | human         | `duplicate-event`                                                                     |
| 61s                     | edit T                                                                                     | `e5`       | human         | forwarded → window T open until 121s                                                  |
| 70s                     | edit U (other ticket)                                                                      | `e6`       | human         | forwarded — windows are per ticket                                                    |
| 71s                     | label added to U (`entity_type: "issue_label"`, `entity_id` = the label id, `data.id` = U) | `e7`       | human         | `quiet-window` — both deliveries of one user action resolve to the same ticket window |

### Idempotency, expiry, and collisions

- The quiet window is measured from the decision instant, using the handler's injected clock.
- A seen-event entry expires one dedup window after `first_seen_at`. An open window expires at `expires_at`. Expired entries are indistinguishable from absent ones.
- The reported reason for a redelivery is whatever the first matching rule says, in the fixed order. A redelivered `Levon-Agent` event therefore reports `actor-suppressed` again, not `duplicate-event` — the actor check (step 5) precedes the duplicate check (step 6). The invariant is that the **state effect** is idempotent per `event_id`, not the reason string.
- Windows are never extended. A forward creates a fresh window only when none is open for that ticket.
- Collision resolution is defined by the table order and is asserted per pair in AC-124.

### What never changes

- A held-back delivery is never stored, queued, or replayed.
- The response Plane sees is unchanged in every case.
- OpenHands receives the same payload, headers, and signature as before (shipped FR-015, FR-017).

## 8. Data Model

No persisted entities. Two in-process records, both transient and restart-erasable.

**Seen event** — one per `event_id` the handler has acted on.

| Attribute       | Meaning                                                                                                            |
| --------------- | ------------------------------------------------------------------------------------------------------------------ |
| `event_id`      | Plane's stable event identity. Key. Not `delivery_id`, which identifies one HTTP attempt (FR-124).                 |
| `first_seen_at` | When it was recorded; drives expiry and eviction order.                                                            |
| `disposition`   | `forwarded` or `held:<reason>` (e.g. `held:quiet-window`) — for counters and debugging only, never for a decision. |

Lifecycle: created at the decision instant for a forwarded delivery (committed on 2xx, retracted otherwise) and immediately for a held-back delivery at steps 3–7. Expires after the dedup window, or when the entry cap evicts the oldest. Ownership: the handler alone. Sensitivity: opaque UUIDs.

**Ticket window** — one per ticket with an open window.

| Attribute                  | Meaning                                                                                                                                                                                                                                                                                                                                                                                               |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `work_item_id`             | Plane ticket id = `data.id` in the v2 envelope. Key. **Not** `entity_id`: on `entity_type: "issue_label"` deliveries `entity_id` is the label id (`Doc/plane-webhook-ingestion.md` §2), which would key the window on the wrong object. `deliveryIds()` (`src/payload.ts:45`) currently reads `entity_id` for logging; that stays as-is for the log record, and the guard reads `data.id` separately. |
| `opened_at` / `expires_at` | Window bounds; default 60s.                                                                                                                                                                                                                                                                                                                                                                           |
| `trigger_event_id`         | The `event_id` that opened it — for the log line only (FR-114, §15).                                                                                                                                                                                                                                                                                                                                  |

Lifecycle: created when a delivery is forwarded; expires at `expires_at`; never created or extended by a held-back delivery (FR-110); never extended by a second forward while open (a second forward cannot happen while open).

**Suppressed accounts** — a configured set of Plane user ids, default `{1658d4fd-883a-48d0-9772-2130945bc2c2}`. Configuration, not data.

## 9. Integrations and Dependencies

| Dependency                           | Purpose              | Direction       | Exchanged                                                                                                          | Constraints                                                                                                                                                                                        | Failure behavior                                                                                                                      | Auth                              |
| ------------------------------------ | -------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| Plane (self-hosted)                  | Source of deliveries | Inbound         | Signed v2 `workitem.updated` / `workitem.created` JSON; `event_id`, `data.id`, `data.updated_by_id`, `entity_type` | Subscription unchanged (`version: "v2"`, `scopes: ["workitem.updated","workitem.created"]`, `rich_filters: {"assignee_id__in": "1658d4fd-…"}`); signature verified over raw bytes (shipped FR-002) | Unauthenticated → refused before any rule; no state written                                                                           | HMAC-SHA256 `X-Plane-Signature`   |
| OpenHands automation events endpoint | Destination          | Outbound        | Re-encoded payload + `X-Plane-Signature`                                                                           | Contract unchanged (shipped FR-015/FR-017); OpenHands keeps its own `event_id` dedup                                                                                                               | Unchanged: drop + log + failure counter (shipped FR-016). A failed forward retracts guard state (FR-105) so Plane's retry can succeed | Shared secret, rotated at cutover |
| Guard state                          | Dedup + windows      | In-process only | Seen events, ticket windows                                                                                        | In-memory, bounded, restart-erasable (FR-116/FR-117)                                                                                                                                               | Loss on restart is accepted; OpenHands dedup covers duplicate events                                                                  | n/a                               |

No new external dependency, service, or library is introduced by this spec's chosen approach (§11).

## 10. Technical Architecture

- **Boundary unchanged.** One container, one process. The pipeline stays receive → verify → **decide** → forward → log. Only the decide step gains behavior; verification and forwarding are untouched (FR-118).
- **The decision step becomes state-aware but stays synchronous.** Today `decide(_payload): Decision` (`src/decision.ts:18`) is a pure function of the payload; the seam type is `decideFn?: (payload: Record<string, unknown>) => Decision` (`src/app.ts:21`, default at `:42`). The guard needs guard state and the clock, so the seam contract changes (§17 "Confirmed breaking changes"). Keeping it synchronous is a requirement, not a preference: in a single-threaded process a synchronous check-and-record has no interleaving point, which is what makes FR-112's atomicity achievable. If a future rule needs I/O, that is a separate design change.
- **Guard state is one component** holding the seen-event map and the ticket-window map, with expiry, a hard entry cap, and the commit/retract step of FR-105. It is the only writer of that state, and the only place the dedup window, quiet window, and suppressed-account set are read.
- **Clock injection.** All timing reads the injected `now: () => Date` already threaded through `buildApp` (`src/app.ts:22`, default at `:43`), so windows and expiry are testable without real waiting.
- **Storage.** None. No volume, no file, no database. The container keeps its read-only root filesystem (shipped AC-016) — this spec does not relax that; it relaxes only the "no in-process cache" reading of shipped FR-012.
- **Health.** The existing health endpoint gains a nested `guard` object without changing its meaning: `200` while serving, `degraded` still driven only by consecutive forward failures (shipped FR-010/FR-016).
- **Configuration.** New environment settings, validated at startup like the rest of `src/config.ts`.
- **Deployment.** Same compose unit (`compose/plane-webhook-handler.yml`). Rollout is a restart; there is no migration, no backfill, and nothing to roll forward — a rollback simply returns to allow-everything.

## 11. Technology Recommendations

**Required**

- Node application, single process/container, Docker Compose alongside Plane and OpenHands (ticket `AUTOAGENT-2`, carried forward).
- No new runtime dependency for the guard (project convention: lightweight; and the shipped read-only-filesystem criterion AC-016 stays intact).
- In-process memory for guard state, with expiry and an entry cap (confirmed decision).

**Preferred**

- Plain in-process maps with lazy expiry (entries checked against `now()` on read, plus eviction on insert when over cap) rather than a timer-driven sweeper. Rationale: no background timers to reason about, no drift if the process is suspended, and the cost is one comparison per delivery. Window entries are swept on every delivery, which bounds them to the number of tickets active within one quiet window.
- Guard state behind one small interface so the shipped test seam (`decideFn` injection, `src/app.ts:21`) keeps working in shape and rule tests stay unit-testable.

**Recommended alternatives (not chosen)**

- A small embedded durable store (e.g. SQLite in a volume): survives restart, but buys durability nobody asked for, breaks the read-only filesystem posture, and adds a volume and a migration story. Rejected.
- An off-the-shelf LRU/TTL cache library: less code, but a new dependency and a second mental model for a two-entry-type problem. Rejected.

## 12. Security and Privacy

- **Authentication stays first.** No rule runs, and no state is written, for a delivery that failed the signature check or parsing (FR-115). This is the anti-poisoning requirement: an unauthenticated sender must not be able to record fake `event_id`s or pre-open a ticket's quiet window to silence a real change.
- **Constant-time verification is unchanged** (shipped FR-002); this spec adds no new secret comparison.
- **Actor identity is trusted only because the payload is signed.** The guard reads actor ids from the body; that is sound only behind the HMAC gate, which is why the ordering requirement is a security requirement, not a style one.
- **Memory as a resource limit.** Plane can retry up to five times per event and can generate many events; the entry cap (FR-117) bounds growth, and eviction of the oldest entries is logged so silent loss of dedup coverage is detectable.
- **Fail-closed is the posture for unknown identity** (FR-108/FR-109/FR-122/FR-123): the failure mode is a missing run, which is visible and recoverable, rather than an unwanted agent run, which is not.
- **Privacy.** No new personal data. The guard holds opaque ids (event, ticket, account) and timestamps; logs carry the same fields they already carry plus the two window-context fields in §15. No secrets in logs (shipped FR-009).
- **Auditability.** Every suppression is one log line with a reason code — the audit surface stays the log.

## 13. Performance and Scalability

- Plane-to-OpenHands volume here is one workspace: a handful of deliveries per minute at most, with bursts during retries. Per-delivery guard work is a few map lookups plus a window sweep — negligible against the existing forward round-trip; no latency budget is consumed and the forward timeout bound (shipped `FORWARD_TIMEOUT_MS` ≤ 30,000) is unchanged.
- Memory: bounded by the seen-event cap (default 10,000) plus at most one window per ticket active within one quiet window. At the cap this is well under a megabyte. Assumption A5: 10,000 seen events is far more than 24 hours of this workspace's traffic; if wrong, dedup coverage silently shrinks — which is why eviction is logged.
- Single instance only, and this is now a **correctness** requirement rather than a footprint preference: two instances would each hold independent state and duplicate suppression would be unreliable. The deployment is one container (shipped FR-013); the shipped spec's §13 claim that replicas are possible "without redesign" is amended in §17.

## 14. Reliability and Failure Handling

| Failure mode                                                               | Behavior                                                                                                                                                                                            | Consistency                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Handler restarts mid-window                                                | Windows and seen events are gone; next eligible change forwards                                                                                                                                     | Accepted (confirmed decision). OpenHands' `event_id` dedup still prevents a duplicate run from a redelivered event.                                                                                                                                                                                                                                                                            |
| Plane redelivers after an outage                                           | First accepted, rest `duplicate-event`, all answered `202`                                                                                                                                          | Handler-side dedup covers the dedup window; after it expires OpenHands' dedup is the net.                                                                                                                                                                                                                                                                                                      |
| Forward fails (OpenHands down, non-2xx, timeout, connection failure)       | Unchanged from shipped: drop, log, count consecutive failure. Guard state is **retracted** (FR-105): the `event_id` is not seen and no window remains, so a Plane redelivery can still be forwarded | A forward that never reached OpenHands must not consume the ticket's window or Plane's retry budget. Shipped §5 J2 notes a timeout does not prove non-delivery; if the event did land, OpenHands' own `event_id` dedup absorbs the retry.                                                                                                                                                      |
| Guard throws unexpectedly                                                  | Shipped post-auth fault path unchanged (FR-121): `dropped(internal)`, reason `unhandled-error`, failure counter incremented, `202 {accepted:false}`, no forward                                     | Fail-closed. A missing run is recoverable by the operator editing the ticket later; an unwanted run is not.                                                                                                                                                                                                                                                                                    |
| Entry cap reached                                                          | Oldest seen entries evicted by `first_seen_at`; eviction logged (FR-117). Unexpired windows are never evicted                                                                                       | Dedup coverage is reduced for the oldest events; surfaced in the log. A redelivered event whose entry was evicted forwards again — OpenHands' dedup is the backstop.                                                                                                                                                                                                                           |
| Clock skew / process suspend                                               | Windows and seen entries are evaluated against `now()` at read time; an entry timestamped in the future is treated as expired (FR-125)                                                              | A window can open or close early/late by the skew amount. Assumption A6: host clock is sane.                                                                                                                                                                                                                                                                                                   |
| A follow-on delivery was held by a window whose opening forward then fails | The held delivery is already acked `202` and is **not** replayed. The failed forward retracts its window, so the next delivery on that ticket forwards.                                             | **Accepted risk** (QA HIGH-2, 2026-12-09). The ack-`202`-even-on-failure contract is shipped behaviour, and Plane's retry policy keys on the status code, not the response body, so answering `accepted:false` would not buy a redelivery. The loss is bounded to deliveries that arrived while the failed forward was in flight (≤ `FORWARD_TIMEOUT_MS`). Pinned by a test rather than fixed. |
| Health                                                                     | Guard counters exposed; suppressions never make the container unhealthy (FR-120)                                                                                                                    | Counters reset on restart, which is why health stays driven only by forward failures (shipped FR-010 rationale).                                                                                                                                                                                                                                                                               |

At-most-once delivery semantics from the shipped spec are unchanged: events arriving while the handler is down past Plane's retry budget are still lost. Stale-state forwarding under N6 (the forwarded payload may not be the last edit of a burst) is accepted.

## 15. Observability

- **One delivery log line per delivery** (continues shipped FR-009), with `outcome: "dropped(rule)"` and `reason` from the closed vocabulary in FR-114. The record already carries `event_id`, `delivery_id`, `work_item_id`, `project_id`, `event`, `duration_ms`, `warnings`, and the optional body.
- **Window context (pinned fields).** A `quiet-window` line carries two additional fields on the delivery record: `window_expires_at` (ISO timestamp) and `trigger_event_id` (the `event_id` that opened the window), so "why didn't this fire?" is answerable from one line. Adding fields to the delivery record amends shipped FR-009/AC-018 (§17).
- **Counters on health (FR-120), pinned shape.** The health body gains one nested object:

  ```json
  {
    "status": "ok",
    "consecutive_forward_failures": 0,
    "last_upstream_status": 200,
    "guard": { "forwarded": 0, "held": { "quiet-window": 0 }, "evictions": 0 }
  }
  ```

  `forwarded` counts forwards that returned 2xx; `held` is keyed by the FR-114 reason vocabulary only (the shipped `dropped(internal)` path keeps its own counter, `consecutive_forward_failures`); `evictions` counts cap-driven discards. `held` always carries all seven FR-114 reasons as keys, zero-initialized, so the health body shape never changes as counters move. All counters are cumulative since process start and reset on restart. Purpose: a spike in `actor-suppressed` or `actor-unknown` is a signal that the payload shape or the account set changed, without reading logs.

- **Eviction log line** when the entry cap discards entries (FR-117): `outcome` unchanged for the delivery being served, plus a separate `guard-eviction` line at `warn` carrying `evicted_count` and `cap`.
- No new metrics system, no alerting infrastructure — logs and the health endpoint remain the whole surface.

## 16. Configuration and Environment

| Setting                  | Default                                | Bounds / rule                                                                                                                                                                                                                                                             |
| ------------------------ | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `QUIET_WINDOW_MS`        | `60000`                                | Integer, `1000`–`600000` (1 s – 10 min). Upper bound pinned so suppression can never outlast a typical run.                                                                                                                                                               |
| `DEDUP_TTL_MS`           | `86400000` (24 h)                      | Integer, `60000`–`604800000` (1 min – 7 days). Must be ≥ `QUIET_WINDOW_MS`; a violating pair prevents startup.                                                                                                                                                            |
| `SUPPRESSED_ACCOUNT_IDS` | `1658d4fd-883a-48d0-9772-2130945bc2c2` | Comma-separated Plane user ids. Parsing: split on `,`, trim each entry, discard empty entries, deduplicate. Each remaining entry must be a UUID; anything else prevents startup. An unset value uses the default; an explicitly empty value means no account suppression. |
| `GUARD_MAX_ENTRIES`      | `10000`                                | Integer, `1`–`100000`. Bounds the seen-event map only (FR-117).                                                                                                                                                                                                           |

- All validated at startup with the shipped fail-fast behavior and message style (`Missing required setting: X` / `Invalid setting: X must be …`) — FR-119, continuing shipped FR-011.
- The secret-free config summary (shipped `describeConfig`) gains these values.
- No feature flag is required: the guard is either on or the container is running the previous image.
- Misconfiguring the operator's own id into `SUPPRESSED_ACCOUNT_IDS` is not detectable by the handler (it has no human-account setting) and is an operator responsibility; the health `held` counters make the resulting silence observable.

## 17. Implementation Considerations

### Confirmed breaking changes (developer confirmed "I UNDERSTAND — this is a breaking change.")

| Shipped item                                                                                                                                                                   | Change                                                                                                                                                                                                           | Tests to amend                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| §7 last row, AC-013, decision 14 — unusable `event_id` is forwarded, answered `dropped(upstream-status)` with OpenHands' `400`, and increments the consecutive-failure counter | Now held back as `event-id-unusable` (FR-123, confirmed R1). The `upstream_status: 400` line and the failure-count signal for that payload fault disappear; the guard reason and the `held` counter replace them | `tests/app-outcomes.test.ts:170-194`, `:196-211`                                                                                                                                         |
| AC-009 / FR-010 — health body is exactly `{status, consecutive_forward_failures, last_upstream_status}`                                                                        | Gains the nested `guard` object (§15)                                                                                                                                                                            | `tests/app-outcomes.test.ts:126-131,141-146,150-155,245-250`, `tests/failure-tracker.test.ts:9-11,20-22,30-32,40-42,53-55`                                                               |
| AC-018 — the delivery log line has exactly 13 fixed keys                                                                                                                       | `quiet-window` lines add `window_expires_at` and `trigger_event_id` (§15)                                                                                                                                        | `tests/e2e-fixture.test.ts:116-140`                                                                                                                                                      |
| FR-014 / decision seam contract — `decideFn?: (payload) => Decision`, "pure function of the payload — no I/O, no state" (`src/decision.ts:7-17`)                               | The seam becomes state- and clock-aware (FR-111/FR-112, §10). Signature change; purity is dropped by design                                                                                                      | `tests/decision.test.ts:9-13`, `:15-19`; `tests/helpers/buildTestApp.ts:18`; `tests/app-outcomes.test.ts:214-226` (reason `label-mismatch` is outside the FR-114 vocabulary), `:228-234` |
| Repeated single-delivery expectations                                                                                                                                          | A second delivery of the same fixture to the same app instance is now `duplicate-event`                                                                                                                          | `tests/app-ingress.test.ts:19-36,53`, `tests/e2e-fixture.test.ts:119`                                                                                                                    |

Deliberately **not** changed: AC-019 / decision 18 (post-auth seam throw → `dropped(internal)` + failure counter + `202 {accepted:false}`), preserved by FR-121; `tests/qa-hardening.test.ts:104-117` stays valid.

### Doc updates required (AGENTS.md)

- Shipped `Spec.md` FR-012 ("Persist nothing. No database, queue, cache, or file store") and §10 ("Storage / caching / background work: none") — carve-out for in-process guard state.
- Shipped `Spec.md` §13 ("stateless … running more than one replica is possible later without redesign") and §14 ("Consistency: not applicable") — the handler is now stateful and single-instance is a correctness requirement.
- Shipped `Spec.md` AC-016 — the read-only/no-volume posture is unchanged; only its "proving FR-012" rationale is narrowed.
- Shipped `Spec.md` FR-010 and §15 health body — gains the `guard` object.
- Shipped `Spec.md` FR-014 — "without implementing any rule now / allow-everything" is superseded.
- Shipped `Spec.md` §3 Non-Goals and `src/decision.ts:7-17` — both cite `AUTOAGENT-1`, which is cancelled.
- `Doc/plane-webhook-ingestion.md` — record that the guard reads `data.id` (not `entity_id`) and `data.updated_by_id`, and that the live subscription is `scopes: ["workitem.updated","workitem.created"]` with `rich_filters: {"assignee_id__in": "1658d4fd-…"}`.

### Verification items (closed)

- **V1 — closed by the operator.** The v2 envelope carries `data.id` and `data.updated_by_id` on label-change (`entity_type: "issue_label"`) deliveries, so neither `ticket-unknown` nor `actor-unknown` suppresses label automation. Still worth one fixture: capture a real `issue_label` delivery and assert the guard forwards it (AC-125).
- **V2 — closed by the operator.** `data.updated_by_id` identifies the actor of the current change in the v2 envelope.

### Other considerations

- **Test seams already exist**: `decideFn` injection (`src/app.ts:21`, `:42`) and `now()` (`src/app.ts:22`, `:43`). Timing rules must be tested with a fake clock, never with sleeps.
- **Citation note:** earlier drafts cited `src/decision.ts:20`, `src/payload.ts:47`, `src/payload.ts:22`, `src/app.ts:26`, `src/app.ts:39`. Correct locations: `src/decision.ts:18`, `src/payload.ts:45`, `src/payload.ts:24`, `src/app.ts:22`/`:43`, `src/app.ts:21`/`:42`.
- **No migration, no backfill, no rollout ordering** beyond a restart. Rollback = previous image.
- The Plane subscription already filters to tickets assigned to `Levon-Agent` (`rich_filters`). That is orthogonal to the actor rule: assignee is who owns the ticket, the actor is who made the change.

## 18. Acceptance Criteria

| ID     | Criterion                                                                                                                                                                                                                                                                                                                                                                                |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-101 | The same `event_id` delivered twice within the dedup window: first forwarded, second held back with reason `duplicate-event`; OpenHands receives one forward.                                                                                                                                                                                                                            |
| AC-102 | Three distinct changes on one ticket inside the quiet window, each with a distinct `event_id` and an identifiable non-suppressed actor: exactly one forward; two lines with reason `quiet-window`.                                                                                                                                                                                       |
| AC-103 | A change on that ticket after the window has passed is forwarded, and opens a new window.                                                                                                                                                                                                                                                                                                |
| AC-104 | Changes on two different tickets inside the same window: both forwarded.                                                                                                                                                                                                                                                                                                                 |
| AC-105 | A change caused by `Levon-Agent` is held back with reason `actor-suppressed`; no forward is attempted.                                                                                                                                                                                                                                                                                   |
| AC-106 | A human change arriving seconds after a suppressed `Levon-Agent` change is forwarded — the suppressed delivery neither opened nor extended a window.                                                                                                                                                                                                                                     |
| AC-107 | A suppressed delivery does not add a ticket window, and a delivery held back as duplicate does not extend one.                                                                                                                                                                                                                                                                           |
| AC-108 | For each unusable actor value in §7 "Identity extraction" (absent, `null`, number, empty, whitespace-only) a delivery is held back with reason `actor-unknown`. One case per row.                                                                                                                                                                                                        |
| AC-109 | For each unusable ticket id in §7 (`data.id` absent, `null`, number, empty, whitespace-only) a delivery is held back with reason `ticket-unknown`.                                                                                                                                                                                                                                       |
| AC-110 | A delivery that fails signature verification creates no seen-event entry and no window: a later authentic delivery with the same `event_id` is not reported as a duplicate.                                                                                                                                                                                                              |
| AC-111 | Every held-back delivery produces exactly one log line with `outcome: "dropped(rule)"` and a reason from the FR-114 vocabulary, at `warn`; a `quiet-window` line carries `window_expires_at` and `trigger_event_id`.                                                                                                                                                                     |
| AC-112 | Every rule-held-back delivery is answered `202 {accepted:true}`; no path answers an authenticated delivery with 5xx.                                                                                                                                                                                                                                                                     |
| AC-113 | Two concurrent HTTP POSTs with the same `event_id` against one `buildApp` instance: exactly one forward call, one `forwarded` line, one `duplicate-event` line. Same for two different `event_id`s on the same ticket: one forward, one `quiet-window`.                                                                                                                                  |
| AC-114 | After a restart, a previously seen `event_id` and an open window are gone, and the next eligible change forwards.                                                                                                                                                                                                                                                                        |
| AC-115 | With `GUARD_MAX_ENTRIES` set low, inserting beyond the cap evicts the oldest entries by `first_seen_at`, emits a `guard-eviction` line with `evicted_count` and `cap`, and the handler keeps answering `202`. A redelivered `event_id` whose entry was evicted is forwarded again.                                                                                                       |
| AC-116 | Health returns the pinned `guard` object (§15); with suppressions recorded it still returns `200`, `status` stays `ok`, and the container is not marked unhealthy. (App-level assertion; the compose healthcheck behavior is verified in AC-118's deployment check.)                                                                                                                     |
| AC-117 | Startup fails with a message naming the setting for: `QUIET_WINDOW_MS` out of `1000`–`600000`; `DEDUP_TTL_MS` out of range or `< QUIET_WINDOW_MS`; `GUARD_MAX_ENTRIES` out of `1`–`100000`; `SUPPRESSED_ACCOUNT_IDS` containing a non-UUID entry.                                                                                                                                        |
| AC-118 | Deployment check (same method as shipped AC-016 — run the container): still runs with a read-only root filesystem and no volumes (`compose/plane-webhook-handler.yml:15-17`), and completes deliveries.                                                                                                                                                                                  |
| AC-119 | A change made by the human account `Levon` still starts automation — no suppression.                                                                                                                                                                                                                                                                                                     |
| AC-120 | If the guard raises unexpectedly, the shipped fault path is unchanged: `dropped(internal)`, reason `unhandled-error`, consecutive-failure counter incremented, `202 {accepted:false}`, no forward.                                                                                                                                                                                       |
| AC-121 | Verification and forwarding are unchanged. Automated: the shipped signature, forwarding, and payload-identity tests still pass. Manual (needs a live Plane instance, same method as shipped AC-001/AC-002): one real ticket edit by `Levon` produces exactly one OpenHands run.                                                                                                          |
| AC-122 | A Shape-B delivery (`tests/fixtures/plane-shape-b.json`) is held back with reason `unsupported-shape`; no forward is attempted.                                                                                                                                                                                                                                                          |
| AC-123 | For each unusable `event_id` (absent, `null`, number, empty, 256 chars) the delivery is held back with reason `event-id-unusable`, answered `202 {accepted:true}`, and no forward is attempted.                                                                                                                                                                                          |
| AC-124 | Rule collisions, one assertion per pair, pinning the reported reason: suppressed actor + duplicate → `actor-suppressed`; unknown actor + open window → `actor-unknown`; unknown actor + unknown ticket → `actor-unknown`; unknown ticket + already-seen → `ticket-unknown`; unusable `event_id` + unknown actor → `event-id-unusable`; non-v2 envelope + anything → `unsupported-shape`. |
| AC-125 | An `entity_type: "issue_label"` v2 delivery (captured fixture) is forwarded on first arrival and opens a window keyed on `data.id`; a second delivery of the same user action with a different `event_id` and the same `data.id` inside the window is held back as `quiet-window`.                                                                                                       |
| AC-126 | A forward that returns non-2xx, times out, or fails to connect leaves no seen-entry and no window: a later delivery with the same `event_id` is forwarded again. The consecutive-failure counter still increments (shipped FR-016 unchanged).                                                                                                                                            |
| AC-127 | A seen entry older than `DEDUP_TTL_MS` is gone: the same `event_id` delivered after the TTL is forwarded.                                                                                                                                                                                                                                                                                |
| AC-128 | A parse-failure delivery (`empty`, `invalid-json`, `not-an-object`, oversized `413`) writes no guard state: a later authentic delivery with the same `event_id` is not a duplicate.                                                                                                                                                                                                      |
| AC-129 | With the clock stepped backwards past an entry's timestamp, that entry is treated as expired (FR-125): the window is closed and the `event_id` is not seen.                                                                                                                                                                                                                              |
| AC-130 | A `workitem.created` delivery is guarded like an update: first forwards and opens a window; a second within the window is `quiet-window`. With `updated_by_id` absent it falls back to `created_by_id`; a `workitem.updated` delivery with `updated_by_id` absent is `actor-unknown` even when `created_by_id` is present.                                                               |
| AC-131 | A `workitem.updated` delivery with `entity_type` outside `{issue, issue_label}` is held back as `unsupported-shape`.                                                                                                                                                                                                                                                                     |

## 19. Requirements Traceability

| Requirement    | Origin                                                                                                                                                                                                                                                                                                                  |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-101, FR-102 | Ticket bullet "Use Plane's event_id for deduplication"; intent §3; 24h retention confirmed by user                                                                                                                                                                                                                      |
| FR-103, FR-104 | Ticket bullet "Debouce automations with a 1 minute quite period"; leading-edge choice confirmed by user; intent §3                                                                                                                                                                                                      |
| FR-105         | Agent recommendation, revised after review: retract guard state on a failed forward so Plane's retry can succeed — confirmed by user                                                                                                                                                                                    |
| FR-106, FR-107 | Ticket bullet "Ignore comments created by it or Levon-Agent", narrowed by user to changes by `Levon-Agent` only; comment events deferred (intent §3 out-of-scope); `created_by_id` fallback restricted to `workitem.created` after review (a human edit of an agent-created ticket must not be attributed to the agent) |
| FR-108, FR-109 | Fail-closed confirmed by user (intent §4 constraint; accepted assumption)                                                                                                                                                                                                                                               |
| FR-110         | Confirmed by user — ignored events must not consume the quiet window                                                                                                                                                                                                                                                    |
| FR-111         | Agent recommendation, confirmed by user (acting account → duplicate → quiet window), extended with shape/identity preconditions after review                                                                                                                                                                            |
| FR-112         | Agent recommendation from the single-threaded process model; protects against concurrent redelivery                                                                                                                                                                                                                     |
| FR-113         | Shipped FR-007 / Spec §7 (never 5xx after authentication)                                                                                                                                                                                                                                                               |
| FR-114         | Shipped FR-009 (one log line per delivery); intent §2                                                                                                                                                                                                                                                                   |
| FR-115         | Intent §4 security constraint (authenticity gate in front of every rule)                                                                                                                                                                                                                                                |
| FR-116         | Confirmed by user: in-process memory; restart may clear state. Relaxes shipped FR-012 only for in-process state                                                                                                                                                                                                         |
| FR-117         | Agent recommendation (memory bound); G7; split into seen-cap and window-sweep after review                                                                                                                                                                                                                              |
| FR-118         | Shipped FR-014 (seam separation); G8                                                                                                                                                                                                                                                                                    |
| FR-119         | Shipped FR-011 (fail-fast config)                                                                                                                                                                                                                                                                                       |
| FR-120         | Agent recommendation, extending shipped FR-010/FR-016 detection philosophy                                                                                                                                                                                                                                              |
| FR-121         | Shipped decision 18 / AC-019, kept unchanged after review to avoid an unnecessary break                                                                                                                                                                                                                                 |
| FR-122         | Confirmed by user — "should only support v2 envelope"; `Doc/plane-webhook-ingestion.md` §2 two payload versions                                                                                                                                                                                                         |
| FR-123         | Agent recommendation R1, confirmed by user; amends shipped AC-013                                                                                                                                                                                                                                                       |
| FR-124         | Agent recommendation after review (`entity_id` is the label id on `issue_label` deliveries); ticket key confirmed by user                                                                                                                                                                                               |
| FR-125         | Agent recommendation after review (backward clock step)                                                                                                                                                                                                                                                                 |
| FR-126         | Agent recommendation after review; consistent with N2 (`AUTOAGENT-3` owns label/status semantics)                                                                                                                                                                                                                       |
| N1             | Confirmed by user — subscription unchanged; guard covers both configured scopes                                                                                                                                                                                                                                         |
| N3             | Confirmed by user — run progress is a later ticket                                                                                                                                                                                                                                                                      |
| N4             | `Doc/plane-webhook-ingestion.md` §3 (OpenHands dedup exists); intent §3                                                                                                                                                                                                                                                 |
| N10            | Confirmed by user — `AUTOAGENT-1` will not be implemented                                                                                                                                                                                                                                                               |

## 20. Decisions and Assumptions

**Confirmed decisions (user)**

1. `AUTOAGENT-1` is cancelled; these guards live in the handler only.
2. Debounce is leading-edge: forward immediately, drop the rest of the burst. No holding or coalescing.
3. Persistent memory is permitted, and in-process memory is chosen; a restart may clear all state.
4. Dedup memory lasts one day.
5. Concurrency guard = the quiet window, for now; run-progress tracking is a separate later ticket.
6. Suppression covers comments **and** ticket changes by `Levon-Agent` (`1658d4fd-883a-48d0-9772-2130945bc2c2`); within this ticket's subscription that means ticket changes by that account.
7. Comment events are out of scope; the subscription is unchanged (`workitem.updated`, `workitem.created`).
8. Unidentifiable acting account → hold back (fail-closed), for now.
9. A held-back event does not start or extend a ticket's quiet window.
10. Rule order: acting account → duplicate event → quiet window; a held-back event's `event_id` is still recorded as seen.
11. Unidentifiable ticket → hold back (fail-closed), same posture as the actor rule.
12. R1 confirmed: a delivery with an unusable `event_id` is held back, not forwarded to a `400`.
13. The guard supports the v2 envelope only; other shapes are held back.
14. The ticket key is `data.id` (the v2 `data` object carries `id` and `updated_by_id`, including on `issue_label` deliveries).
15. The guard applies to `workitem.created` as well as `workitem.updated`.
16. A failed forward retracts guard state so Plane's retry can succeed.
17. Breaking changes to shipped AC-009, AC-013, AC-018, and the decision-seam purity tests are confirmed ("I UNDERSTAND — this is a breaking change.").

**Recommendations (agent, accepted)**

- R1 (§17): hold back deliveries with an unusable `event_id` instead of forwarding them to a `400` — accepted as decision 12.
- R2: expose guard counters on the health endpoint (FR-120).
- R3: lazy expiry on read plus cap-driven eviction, rather than background timers (§11).
- R4: make the remaining window visible on the `quiet-window` log line (§15).
- R5: keep the shipped post-auth fault path (AC-019) instead of inventing a guard-specific internal drop (FR-121).

**Assumptions**

- A1: `data.updated_by_id` identifies the actor of the current change for the delivery types in scope — confirmed by the operator; one captured `issue_label` fixture still asserts it (AC-125).
- A2: the v2 envelope carries `data.id` and `data.updated_by_id` on `issue_label` deliveries — confirmed by the operator; verified by AC-125.
- A3: Plane's `event_id` is stable across redelivery attempts, distinct per event, and belongs to exactly one ticket, as `Doc/plane-webhook-ingestion.md` §2 records. If wrong, dedup either misses duplicates or suppresses distinct events.
- A4: one handler instance serves the workspace. If a second is added, each holds independent state and suppression becomes unreliable.
- A5: 10,000 seen events exceeds 24 hours of this workspace's traffic. Note that agent-generated deliveries also fill the seen set. Observed traffic is 7 events / 3 days (`Doc/plane-webhook-ingestion.md` §6), but a run that edits a ticket repeatedly generates deliveries. If wrong, dedup coverage silently shrinks; eviction logging is the mitigation.
- A6: the host clock is sane enough for 60-second windows; FR-125 bounds the backward-step case.
- A7: a typical agent run finishes within the time the operator expects between changes; the 60-second window will not suppress a change the operator wanted. If wrong, raise `QUIET_WINDOW_MS` or land the run-progress ticket.

## 21. Open Questions

None. All product scope, behavior, data, security, and architecture questions were resolved with the operator (decisions 1–17). The two former verification items (V1, V2) are closed by operator confirmation and remain as automated assertions in AC-125. The breaking changes to shipped criteria are confirmed and listed in §17.
