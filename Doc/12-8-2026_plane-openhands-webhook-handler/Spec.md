# Spec: Plane → OpenHands Webhook Handler

Origin: `intent.md` (Plane `AUTOAGENT-2`, project _Auto AI Agent_).
Project standards applied: `AGENTS.md` (no `system.md` present in this repo).
Technical ground truth: `Doc/plane-webhook-ingestion.md`.

Status: reviewed (two independent reviews); all material findings resolved. See §20.

---

## 1. Overview

A small, always-on service that sits between self-hosted Plane and self-hosted
OpenHands automation. It becomes Plane's **only** webhook destination, proves each
delivery really came from Plane, decodes the Plane payload, re-encodes it, and
forwards it to the OpenHands automation event endpoint that already exists today.
Every delivery gets one log record saying what happened to it.

Built for the developer who operates both self-hosted instances and for the
automation agent (`Levon-Agent`) that acts on the forwarded events. The intended
outcome: the automation pipeline gains a single, intentional entry point where the
later filtering (`AUTOAGENT-3`) and deduplication (`AUTOAGENT-1` / `AUTOAGENT-4`)
work can be added, with no change to how OpenHands ingests events.

> **Amended 2026-12-09.** Deduplication and agent-activity suppression were built
> in `Doc/12-9-2026_webhook-handler-deduplication/Spec.md` (`AUTOAGENT-4`). Where
> this document defers that work or describes the health body and the
> unusable-`event_id` path, the newer spec wins; the affected items are marked
> below (§3, §5 J5, FR-010, FR-012, FR-014, §10, §13, §14, §15, §16, AC-009,
> AC-013, AC-016). No behaviour in §1-§9 outside those items changed.

## 2. Goals

| #   | Goal                                                                                                                                                                                                                                                                   |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G1  | Plane's events enter the automation pipeline through exactly one intentional point.                                                                                                                                                                                    |
| G2  | Only deliveries that can be proven authentic from Plane are passed on.                                                                                                                                                                                                 |
| G3  | No regression: a legitimate Plane change produces the same automation outcome as before the handler existed.                                                                                                                                                           |
| G4  | The operator can determine, from the handler's own logs alone, whether a delivery was received, accepted, and forwarded.                                                                                                                                               |
| G5  | During correctly configured operation, Plane's webhook integration stays healthy — no retry storms and no automatic disabling caused by the handler's responses. Rejected unauthenticated deliveries may still count toward Plane's failure rule (accepted risk, §21). |
| G6  | The receive → verify → decide → forward seam is clean enough that filtering and dedup can be added later without rebuilding it.                                                                                                                                        |
| G7  | A misconfigured outbound secret or a persistently failing OpenHands is detectable without reading logs.                                                                                                                                                                |

## 3. Non-Goals

- **Filtering** by label, status, or any other rule, and routing to different
  destinations — `AUTOAGENT-3`.
- **Deduplication** by Plane `event_id`, quiet-period debounce, per-ticket
  concurrency prevention, ignoring events caused by the developer's own agent
  accounts — `AUTOAGENT-1` / `AUTOAGENT-4`.
  *(Amended 2026-12-09: no longer a non-goal. `AUTOAGENT-4` delivered all four —
  duplicate suppression, quiet window, single-replica requirement, and agent
  suppression. `AUTOAGENT-1` is cancelled. See
  `Doc/12-9-2026_webhook-handler-deduplication/Spec.md`.)*
- **Persistence, queueing, or retry** of events that could not be forwarded.
  At-most-once semantics are accepted.
- Any UI, dashboard, admin screen, or event browser. Logs plus a health endpoint
  are the only surfaces.
- Changes to OpenHands' automation **contract**: the events endpoint, its path,
  its trigger key (`event`), and its dedup key (`event_id`) stay as they are.
  The one permitted change at cutover is rotating the HMAC secret OpenHands holds
  for the Plane source, so that Plane's inbound secret and the handler's outbound
  secret are independent (§12, §17).
- Multi-destination routing, multiple Plane workspaces, or any integration other
  than Plane → OpenHands.
- Changing Plane's own subscription settings (event scopes, assignee filter). The
  existing subscription is carried over as-is; only the destination URL and its
  secret change.

## 4. Users and Personas

| Persona                             | Relationship                                   | Needs                                                                                     | Permissions / responsibilities                                           |
| ----------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Operator-developer (the repo owner) | Configures, deploys, and diagnoses the handler | Predictable automation behavior; one place to read what happened; simple local run/deploy | Owns the compose stack, the Plane webhook configuration, and all secrets |
| Automation agent (`Levon-Agent`)    | Consumes what the handler forwards             | Receives Plane events in the shape its automation already understands                     | No interaction with the handler                                          |
| Workspace members                   | Generate events indirectly                     | Unaffected day-to-day                                                                     | None                                                                     |

## 5. User Experience

There is no user interface. The "journeys" are delivery journeys.

**J1 — Normal path.** Operator edits a ticket in Plane. Plane posts a signed
delivery to the handler. The handler verifies the signature, parses the payload,
forwards the re-encoded payload to OpenHands, and returns success to Plane.
OpenHands accepts the event; the log records whether it matched an automation and
whether a run was created. One log line records the delivery id, event, work
item, `event_id`, and outcome.

**J2 — OpenHands unreachable or slow.** Same as J1 up to the forward step. The
handler waits at most the forward timeout (default 5s), gives up, logs the drop
with the reason (`upstream-timeout` or `upstream-unreachable`), and still returns
success to Plane. Result: normally no run and no Plane retry — with the exception
in the note below.

> A timeout does not prove non-delivery: OpenHands may have accepted the event
> after the handler gave up, so a run can exist while the log says
> `dropped(upstream-timeout)`.

**J3 — Forged or tampered delivery.** A request arrives without a valid
`X-Plane-Signature`. The handler rejects it with `401`, logs the rejection, and
forwards nothing.

**J4 — Unusable body.** Body is not valid JSON, is not a JSON object, is over the
size cap, or is not JSON content type. Rejected with `400`, `413`, or `415` and
logged. Nothing is forwarded.

**J5 — Handler is down or restarts.** Plane cannot reach the endpoint, so Plane
retries with backoff (up to 5 attempts, then it disables the webhook and emails
its creator). If the handler comes back within that window, a retried delivery is
processed normally. Plane's redelivery carries the **same** `event_id`, and
OpenHands already enforces a unique `(org_id, source, provider_event_id)`, so the
redelivery inserts nothing, OpenHands answers
`{"received": true, "matched": 0, "runs_created": []}`, and the handler's log
shows `matched = 0` for it. Handler-side dedup (`AUTOAGENT-1` / `AUTOAGENT-4`) is
therefore about local work, not about this duplicate-run risk.
*(Amended 2026-12-09: the handler now also suppresses the redelivery itself —
`duplicate-event` — and holds follow-on activity on a ticket inside a quiet
window, so the retried delivery never reaches OpenHands.)*

**J6 — Diagnosis.** Operator reads container logs and finds the delivery by its
Plane delivery id or work item id.

**J7 — Misconfigured outbound secret.** Every forward is rejected by OpenHands
(`401`). Plane still sees success, so Plane's failure email never fires. The
health endpoint reports `degraded` after the consecutive-failure threshold, which
is how this is caught (G7).

**Edge cases covered:** a payload that is not the expected v2 envelope (still
forwarded, with a warning naming any missing identity field — §7); an empty body;
JSON that is not an object (`[]`, `"x"`, `123`, `null`); a body at or just over
the size cap; a payload with a missing, empty, or over-long `event_id`.

Plane's UI offers no webhook test/verify action in this deployment, so there is
no test-request path to handle; cutover is verified with a real ticket edit (§17).

## 6. Functional Requirements

| ID     | Requirement                                                                                                                                                                                                                                                                                                                                                |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-001 | Accept webhook deliveries over HTTP at a single configured path, and capture the request body as received bytes before any transformation.                                                                                                                                                                                                                 |
| FR-002 | Verify the delivery's `X-Plane-Signature` against the raw body using the configured Plane webhook secret and the HMAC-SHA256 hex scheme Plane uses; a missing or non-matching signature is rejected. Verification uses a constant-time comparison.                                                                                                         |
| FR-003 | Enforce the size cap while reading the body (not after a full read), then parse the body as JSON; reject bodies that are not parseable JSON, do not parse to a JSON object, are not JSON content type, or exceed the cap.                                                                                                                                  |
| FR-004 | Preserve the complete parsed payload when re-encoding — every field Plane sent, including fields the handler does not understand. Preservation means **semantic equality**: the object OpenHands receives must deep-equal the object parsed from Plane's body. Key order, whitespace, and JSON formatting are not significant.                             |
| FR-005 | Carry downstream-critical identity fields through unchanged: `event`, `event_id`, `delivery_id`, `entity_id`, `entity_type`, `workspace_id`, `webhook_id`, `data.*` (including `label_ids`, `state_id`, `state_group`, `updated_by_id`, `created_by_id`), and `previous_attributes`.                                                                       |
| FR-006 | Sign the re-encoded body with the secret OpenHands holds for the Plane source, using the HMAC-SHA256 hex scheme OpenHands expects, and send it in the header OpenHands reads. The signature MUST be computed over the exact bytes transmitted — never over a separately serialized copy.                                                                   |
| FR-007 | Forward the signed payload to the configured OpenHands automation endpoint as JSON, within a bounded timeout.                                                                                                                                                                                                                                              |
| FR-008 | Respond to Plane with a success status for every authentic, parseable delivery — whether or not the forward succeeded — and a client-error status only for verification or parse failures. Status codes are pinned in §7.                                                                                                                                  |
| FR-009 | Record one log entry per delivery: outcome, Plane delivery id, event name, `event_id`, work item id, project id, upstream response status when a forward was attempted, upstream response fields when a body was returned (§FR-015), reason for any non-forward outcome, and handling duration.                                                            |
| FR-010 | Expose a health endpoint suitable for a container healthcheck. It always answers `200` while the process is serving — including when the forward-failure threshold (FR-016) is reached — with a JSON body reporting `status: "ok"                                                                                                                          | "degraded"`, the consecutive-failure count, and the last upstream status. A `degraded` status must never make the container unhealthy, because a restart would reset the in-memory counter and hide the fault. |
| FR-011 | Take all configuration from the environment. Fail to start, with a clear message naming the missing setting, when a required setting is absent.                                                                                                                                                                                                            |
| FR-012 | Persist nothing. No database, queue, cache, or file store.                                                                                                                                                                                                                                                                                                 |
| FR-013 | Run as a single lightweight process/container.                                                                                                                                                                                                                                                                                                             |
| FR-014 | Keep the decision point where a future filter or dedup rule will be inserted distinct from verification and forwarding, without implementing any rule now. Verification, decision, and forwarding are three separate steps with a single allow-everything decision step between the last two.                                                              |
| FR-015 | Read OpenHands' response body and log `received`, `matched`, the length of `runs_created`, and `conversations_continued` when present. A `200` with `matched = 0` is a normal accepted delivery, not an error. (`duplicate` is an OpenHands log flag, not a field of its `EventResponse` — do not depend on it.)                                           |
| FR-016 | Count consecutive forward failures (non-2xx, timeout, or connection failure). When the count reaches the configured threshold (default 3), the health endpoint reports `degraded` until a forward succeeds.                                                                                                                                                |
| FR-017 | Send only the headers the outbound contract requires: `Content-Type: application/json`, a static `User-Agent`, and the signature header OpenHands is configured to read — which is `X-Plane-Signature` (`Doc/plane-webhook-ingestion.md` §1). Plane's other inbound `X-Plane-*` headers (`X-Plane-Delivery`, `X-Plane-Event`) are logged, never forwarded. |

Amendments to these requirements, 2026-12-09 (`AUTOAGENT-4`):

- **FR-010** — the health body additionally carries a nested `guard` object
  (FR-120). `status` stays `ok` / `degraded` and guard counters never affect it.
- **FR-012** — still holds: nothing is persisted. The guard's state is two
  bounded in-memory maps, cleared by expiry or restart (§10).
- **FR-014** — the seam is no longer empty: the dedup guard now occupies it, so
  the pipeline is verify → **guard** → forward. The inert allow-everything
  `decideFn` seam and its `Decision` type were removed (FR-118); the guard
  interface is the seam for `AUTOAGENT-3` label filtering.
- **§7 outcome states** — `dropped(rule)` is now reachable, with the guard's hold
  reason in the `reason` field (AC-110).

## 7. Product Behavior

**Per-delivery outcome states.** Every delivery ends in exactly one terminal
outcome, and every terminal outcome is logged:

`rejected(auth)` · `rejected(body)` · `forwarded` · `dropped(upstream-status)` ·
`dropped(upstream-timeout)` · `dropped(upstream-unreachable)` · `dropped(internal)`

**Validation and response rules:**

| Condition                                                                                          | Response to Plane | Forwarded?               | Logged                                                                                                                                                                                          |
| -------------------------------------------------------------------------------------------------- | ----------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Valid signature, valid JSON object, forward succeeded                                              | `202`             | yes                      | yes, with upstream status and `received` / `matched` / `runs_created` count / `conversations_continued`                                                                                         |
| Valid signature, valid JSON object, OpenHands returned non-`2xx`                                   | `202`             | attempted                | yes, `dropped(upstream-status)` with the status                                                                                                                                                 |
| Valid signature, valid JSON object, forward timed out                                              | `202`             | unknown                  | yes, `dropped(upstream-timeout)`                                                                                                                                                                |
| Valid signature, valid JSON object, OpenHands unreachable                                          | `202`             | no                       | yes, `dropped(upstream-unreachable)`                                                                                                                                                            |
| Missing signature                                                                                  | `401`             | no                       | yes, `rejected(auth)`                                                                                                                                                                           |
| Signature mismatch (tampered body, wrong secret)                                                   | `401`             | no                       | yes, `rejected(auth)`                                                                                                                                                                           |
| Body empty or not parseable as JSON                                                                | `400`             | no                       | yes, `rejected(body)`                                                                                                                                                                           |
| Body parses but is not a JSON object                                                               | `400`             | no                       | yes, `rejected(body)`                                                                                                                                                                           |
| Body over size cap                                                                                 | `413`             | no                       | yes, `rejected(body)`                                                                                                                                                                           |
| Not JSON content type                                                                              | `415`             | no                       | yes, `rejected(body)`                                                                                                                                                                           |
| Payload is JSON but `event_id` is unusable — absent, empty, not a string, or longer than 255 chars | `202`             | yes, unchanged structure | yes: a warn entry naming the unusable `event_id`, then the terminal outcome the upstream response produces — normally `dropped(upstream-status)` with OpenHands' `400 Invalid body delivery ID` |

`404` for an unknown path and `405` for an unsupported method on a known path.

**Check order:** enforce the content type and the size cap **while reading** the
body (these are the only rejections that happen before authentication, so an
unauthenticated oversized or wrong-type body is never fully buffered) → verify the
signature over those exact bytes → parse and validate the body. A body that fails
signature verification is `401` regardless of what its content would have been.

**Timing:** the forward happens synchronously, before the handler answers Plane.
Total handler handling time must stay inside Plane's delivery timeout; the forward
timeout default is 5s. Plane's exact delivery timeout is not documented for this
deployment and must be confirmed at cutover (§20 assumption).

**Idempotency:** none provided by this spec. Plane redelivers only after a
`5xx`/timeout, which FR-008 is designed to prevent; if a redelivery does occur it
carries the same `event_id`, and OpenHands' unique
`(org_id, source, provider_event_id)` index inserts nothing and answers
`matched = 0`.

**Ordering:** not guaranteed. **Reversibility:** none — a forwarded event cannot
be recalled. **Defaults:** forward timeout 5s; body cap 1 MB; consecutive-failure
threshold 3; log level info; body logging off.

## 8. Data Model

No persisted entities. One transient conceptual record, materialized only as a log
line:

**Delivery outcome** — Plane delivery id (from `X-Plane-Delivery`), event name
(from `X-Plane-Event` and the body), `event_id`, body `delivery_id`, work item id,
project id, received timestamp, terminal outcome, reason (for `rejected` /
`dropped`), upstream response status, upstream `received` / `matched` /
`runs_created` count / `conversations_continued` when returned, duration ms.

Three distinct identifiers are easy to confuse and are logged separately:
`X-Plane-Delivery` (Plane's per-delivery header), the body's `delivery_id`, and
the body's `event_id` (OpenHands' dedup key).

- **Ownership:** Plane owns the event content; OpenHands owns runs and its own
  event records; the handler owns nothing.
- **Lifecycle:** created at receipt, emitted to logs, gone on process restart.
- **Retention:** whatever the container log driver retains (Docker default).
- **Sensitivity:** Plane payloads can contain ticket names and descriptions.
  Full bodies are not logged at the default level; body logging is an explicit,
  opt-in debug setting.

## 9. Integrations and Dependencies

| Dependency                     | Purpose                         | Direction                                                                                      | Exchanged                                                                                                                                                      | Constraints                                                                                                                                                                                                                                                     | Failure behavior                                                                                      | Auth                                                               |
| ------------------------------ | ------------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Plane (self-hosted)            | Event source                    | Plane → handler, HTTP POST                                                                     | Signed v2 payload; headers `X-Plane-Delivery`, `X-Plane-Event`, `X-Plane-Signature`                                                                            | Webhook URL must be reachable from Plane's containers; Plane retries `5xx`/timeouts with ~10 min backoff, does not retry `4xx`, disables the webhook after 5 failed attempts and emails the creator (whether `4xx` counts toward that rule is unverified — §21) | Plane retries then disables — visible to the operator by email and in the webhook detail view         | Handler verifies Plane's HMAC signature                            |
| OpenHands automation event API | Event destination               | Handler → OpenHands, HTTP POST to the existing automation events endpoint for the Plane source | Re-encoded payload plus `X-Plane-Signature` (hex HMAC-SHA256 over the transmitted bytes — the header and scheme OpenHands' `custom_webhooks` row already uses) | Endpoint, path, trigger key, and dedup key are fixed by OpenHands today; the source secret is rotated at cutover (§17). OpenHands answers `200` even when nothing matched, and `400 Invalid body delivery ID` when `event_id` cannot be resolved                | Handler logs the drop and still succeeds toward Plane; repeated failures surface as `degraded` health | Handler signs with the secret OpenHands holds for the Plane source |
| Docker runtime                 | Deployment, networking, logging | —                                                                                              | Environment config, log stream                                                                                                                                 | Must share a reachable network with Plane's containers (§10)                                                                                                                                                                                                    | —                                                                                                     | —                                                                  |

**Behavioral facts carried from `Doc/plane-webhook-ingestion.md`:** OpenHands
derives its trigger key from `event` and its dedup key from `event_id`; it returns
`200` with `matched = 0` when nothing matched; and it enforces a unique
`(org_id, source, provider_event_id)`, so a redelivered `event_id` inserts nothing
and answers `{"received": true, "matched": 0, "runs_created": []}`. Its response
body is `EventResponse{received, matched, runs_created[], conversations_continued[]}`
— `runs_created` is an array, and `duplicate` is a log flag rather than a response
field. A `2xx` from OpenHands therefore does **not** mean a run started — the
handler must never claim more than "accepted by OpenHands".

## 10. Technical Architecture

- **Boundary:** one container/service in a Docker Compose stack on the same Docker
  host as Plane. It joins the Plane stack's network so Plane can post to it by
  service name over internal HTTP; no host port is published and no public ingress
  is used. If Plane's stack cannot be joined, fall back to a port published on the
  Docker bridge (not a public interface) or the existing reverse proxy with TLS —
  that fallback changes §12 and makes the authenticity gate the only protection.
- **Major parts (capabilities, not code):**
  1. HTTP ingress — single POST path plus a separate health path, raw-bytes capture
     under a streaming size cap, content-type check.
  2. Authenticity gate — HMAC verification over the raw bytes, constant-time
     comparison.
  3. Payload handling — JSON parse to an object, structural pass-through re-encode
     that keeps unknown fields.
  4. Decision seam — the single point where a future filter/dedup rule will sit;
     today it always allows.
  5. Forwarder — serialize once, sign those exact bytes, POST to the configured
     OpenHands URL, bounded timeout, capture status and response body.
  6. Response and logging — outcome mapping per §7, one structured log line per
     delivery, consecutive-failure counter for the health endpoint.
- **Storage / caching / background work:** none. No queues, no timers that outlive
  a request.
  *(Amended 2026-12-09: the guard keeps two in-memory maps — seen event ids and
  open per-ticket windows — bounded by `GUARD_MAX_ENTRIES` and cleared by
  expiry. Still no persistence, no queue, and no timer that outlives a request:
  expiry is evaluated on the next delivery. FR-012 still holds.)*
- **AuthN/AuthZ:** no user authentication; the HMAC check is the only gate. The
  service publishes no host port under the assumed topology.
- **Configuration/deployment:** environment-driven config; restart policy
  (`unless-stopped` or `always`); container healthcheck against the health
  endpoint; logs to stdout.

## 11. Technology Recommendations

| Tier                        | Choice                                                 | Rationale / tradeoffs                                                                                                                                                                                                    |
| --------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Required**                | Node.js application, TypeScript                        | Ticket states a lightweight Node application; repo standards (`AGENTS.md`) assume an ESLint/Prettier/coverage toolchain. Confirmed by user.                                                                              |
| **Required**                | Docker Compose deployment on Plane's Docker host       | Ticket constraint; confirmed by user.                                                                                                                                                                                    |
| **Preferred**               | Fastify for the HTTP layer                             | Small footprint, first-class access to the raw request bytes needed for HMAC. Tradeoff: one runtime dependency, and its default JSON serializer must be bypassed so the signature covers the transmitted bytes (FR-006). |
| **Recommended alternative** | Node's built-in HTTP server, zero runtime dependencies | Smallest possible surface; more manual plumbing for raw body, timeouts, and routing.                                                                                                                                     |
| **Preferred**               | Vitest for tests                                       | Matches the 85% coverage bar in `AGENTS.md`; fast startup for a small service.                                                                                                                                           |
| **Preferred**               | ESLint (`complexity: 10`) + Prettier                   | Existing project standards.                                                                                                                                                                                              |
| **Assumption**              | Current Node LTS runtime image                         | Not yet confirmed; low impact.                                                                                                                                                                                           |

No conflict with `AGENTS.md`. No framework is implied by `intent.md` beyond "lightweight Node".

## 12. Security and Privacy

- **Authenticity:** every inbound delivery must pass HMAC verification over the
  exact received bytes; comparison must be constant-time; a missing signature is
  treated the same as a wrong one.
- **Outbound integrity:** the signature sent to OpenHands must cover the exact
  bytes transmitted. A serializer that re-stringifies the payload between signing
  and sending causes every forward to fail with `401 Invalid signature`.
- **Secrets:** Plane's webhook secret (inbound verification) and the
  OpenHands-side Plane-source secret (outbound signing) are supplied via
  environment only, never committed, never logged. Startup logs which secrets are
  _present_, not their values.
- **Two genuinely distinct secrets (decision):** today OpenHands holds the same
  secret Plane signs with. At cutover the OpenHands Plane-source secret is
  rotated to a new value used only by the handler, and Plane's webhook secret is
  regenerated. After cutover the two are independent and rotatable separately.
- **Exposure:** internal Docker network only; no published host port. If the
  fallback topology is used, TLS through the existing reverse proxy is mandatory.
- **Input hardening:** streaming size cap enforced before authentication, JSON
  content-type enforcement (a `charset` parameter is accepted; a missing or
  different type is refused), JSON object check, parse failure rejection. The
  signature header must be 64 hex characters (an optional `sha256=` prefix is
  tolerated); anything else is a mismatch, never an exception. A repeated header
  value is treated as missing rather than picking one.
- **Upstream trust:** the target URL scheme is restricted to `http`/`https` — an
  HMAC of the payload must never be sent over a scheme that would leak it. The
  upstream response body is not parsed past a fixed size cap (64 KB), so a
  hostile or misconfigured upstream cannot make the handler allocate without
  bound.
- **No 5xx toward Plane:** an unexpected fault is answered `400` before
  authentication and `202` after it. Plane counts failures and disables a
  webhook after five, so a handler bug must never look like a delivery failure.
- **Privacy:** payload content is not retained by the handler; default logs carry
  identifiers only, never ticket descriptions.
- **Abuse prevention:** size cap plus internal-only exposure. No rate limiting at
  the observed volume (single-digit events/hour).
- **Not provided (accepted):** no replay window — the HMAC scheme carries no
  timestamp, so a captured valid delivery could be replayed; no check that
  `workspace_id` / `webhook_id` match the expected deployment. Both are accepted
  for a single-workspace, non-public deployment (§21).

## 13. Performance and Scalability

- **Observed volume:** 7 webhook events across 3 days in the current deployment;
  single-digit events per hour is the realistic expectation. Bursts of a handful of
  near-simultaneous deliveries must be tolerated.
- **Latency:** the handler adds at most the forward timeout to Plane's delivery;
  the whole exchange must stay inside Plane's delivery timeout.
- **Scaling:** single instance is sufficient; the service is stateless apart from
  the consecutive-failure counter, so running more than one replica is possible
  later without redesign (each replica would keep its own counter). No scaling work
  is in scope.
  *(Amended 2026-12-09: this is no longer true. The guard's seen-event and
  quiet-window state is per-process, so exactly one replica may run — FR-116 /
  AC-114. A second replica keeps a second window and forwards the same ticket
  twice.)*
- **Footprint:** small — tens of MB of memory and negligible CPU at this volume
  (assumption, not a measured requirement).
- **Idle and slow clients:** the HTTP layer must not leave sockets open
  indefinitely — connection, request and keep-alive timeouts and a per-socket
  request cap are set explicitly, because the framework defaults are "no limit".
  The container additionally carries a memory and process-count limit so a
  pre-authentication buffer flood ends as a bounded restart rather than host
  pressure.

## 14. Reliability and Failure Handling

**Delivery semantics: at-most-once.** An event can be lost; the handler never
re-delivers an event itself.

| Failure mode                                                             | Behavior                                                                                        | Consequence                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenHands down or slower than the forward timeout                        | Drop, log `dropped(upstream-unreachable)` / `dropped(upstream-timeout)`, succeed toward Plane   | Event lost; no run; Plane does not retry (intended). A timeout does not prove non-delivery.                                                                                                                                           |
| OpenHands returns `4xx`/`5xx`                                            | Log `dropped(upstream-status)` with the status and response body fields, succeed toward Plane   | Event lost; visible in logs and, past the threshold, in health status. OpenHands' `200 / matched = 0` case is normal and must not be counted as a failure.                                                                            |
| Payload with an unusable `event_id`                                      | Forwarded; OpenHands answers `400`                                                              | Counted as a forward failure like any other non-`2xx`; the health body's last-upstream-status distinguishes a payload problem from a broken secret or a down OpenHands                                                                |
| Handler's own fault after authentication (a bug, not a delivery problem) | `202`                                                                                           | no                                                                                                                                                                                                                                    | yes, `dropped(internal)`; counted as a forward failure |
| Handler's own fault before authentication                                | `400`                                                                                           | no                                                                                                                                                                                                                                    | yes, `rejected(body)` with reason `unhandled-error`    |
| Wrong outbound secret                                                    | Every forward rejected `401` by OpenHands; Plane still sees `202`                               | Plane's failure email never fires. Detected by the `degraded` health endpoint (G7) and by `dropped(upstream-status)` logs.                                                                                                            |
| Handler container down                                                   | Plane retries with backoff, up to 5 attempts, then disables the webhook and emails the creator  | Operator is notified by Plane. A redelivered `event_id` is deduped by OpenHands (`matched = 0`, nothing inserted), so no second run starts. Recovery: re-enable the webhook in Plane's UI; events dropped during the outage are gone. |
| Wrong inbound secret                                                     | Every delivery rejected `401`                                                                   | Plane records repeated failures and may disable the webhook — visible, diagnosable.                                                                                                                                                   |
| Re-encode drops a downstream-critical field                              | OpenHands matches nothing (`200 / matched = 0`) or returns `400` for an unresolvable `event_id` | Detected by the FR-005 / AC-003 field-preservation tests and by the logged `matched` count.                                                                                                                                           |
| Process crash mid-delivery                                               | In-flight event lost                                                                            | Accepted under at-most-once semantics.                                                                                                                                                                                                |

**Availability:** restart policy plus healthcheck. **Consistency:** not applicable
— no state beyond the in-memory failure counter. **Partial failure:** the only
partial state is "verified but not forwarded", which is terminal and logged.

*(Amended 2026-12-09: the "Payload with an unusable `event_id`" row is superseded
— such a delivery is now held back as `event-id-unusable` and never forwarded, so
it is no longer counted as a forward failure (AC-123). A restart also clears the
guard's seen-event and quiet-window state, which is accepted: Plane's redelivery
carries the same `event_id` and OpenHands still enforces its unique
`(org_id, source, provider_event_id)` (§14, AC-113).)*

## 15. Observability

- **One structured log line per delivery** with the fields in FR-009, at info
  level; rejections and drops at warn level with a machine-readable reason; the
  missing-identity-field warning of §7's last row at warn level.
- **Startup log:** effective non-secret configuration (listen path, target host,
  timeout, size cap, failure threshold) and which secrets are set — by presence
  only.
- **Health endpoint:** always `200` with a JSON body — `{"status":"ok"|"degraded",
"consecutive_forward_failures": n, "last_upstream_status": s}` — `degraded` once
  the threshold is reached, clearing on the next success. It must never return a
  non-`2xx` for `degraded`: a non-`2xx` would let the healthcheck restart the
  container, reset the in-memory counter, and hide the fault this exists to expose.
  This is the operator's signal for the failure modes Plane can never report
  (wrong outbound secret, persistently failing OpenHands).
- **Alerting:** none of the handler's own. Plane's webhook failure email covers
  "the handler is not accepting deliveries"; the health endpoint covers "the
  handler accepts but cannot forward". Wiring the health endpoint to a monitor is
  a deployment concern, not a requirement here.
- **No body logging by default**; opt-in debug logging for troubleshooting.

*(Amended 2026-12-09: the health body gained a nested `guard` object —
`forwarded`, `held` per reason, `evictions` — and the delivery line gained two
optional fields, `window_expires_at` and `trigger_event_id`, on
`quiet-window` records. One new warn line, `guard-eviction`, is emitted when the
seen-event cap evicts entries. Counters are observability only and never change
`status`. See `Doc/12-9-2026_webhook-handler-deduplication/Spec.md` §15.)*

## 16. Configuration and Environment

Settings required (exact names are an implementation detail):

*(Amended 2026-12-09: four more settings were added — `QUIET_WINDOW_MS` (60000),
`DEDUP_TTL_MS` (86400000), `GUARD_MAX_ENTRIES` (10000), and
`SUPPRESSED_ACCOUNT_IDS` (default: the OpenHands agent account). README is the
canonical table.)*

| Setting                       | Meaning                                                | Default                 |
| ----------------------------- | ------------------------------------------------------ | ----------------------- |
| Listen port / host            | Where the service binds                                | required / `0.0.0.0`    |
| Webhook path                  | Path Plane posts to                                    | `/plane` (assumption)   |
| Health path                   | Liveness/health endpoint for the container healthcheck | `/healthz` (assumption) |
| OpenHands target URL          | Full automation events URL for the Plane source        | required                |
| Plane webhook secret          | Verifies inbound deliveries                            | required (secret)       |
| OpenHands-side Plane secret   | Signs outbound deliveries                              | required (secret)       |
| Forward timeout               | Max wait for OpenHands                                 | 5000 ms (max 30 s)      |
| Max body bytes                | Inbound size cap                                       | 1 MB (max 5 MB)         |
| Consecutive-failure threshold | Forward failures before health goes `degraded`         | 3                       |
| Log level                     | info / debug                                           | info                    |
| Log bodies                    | Opt-in payload logging                                 | false                   |

No feature flags are required. No migrations. A forward timeout longer than
Plane's own delivery timeout would make Plane record every delivery as a
failure, and a size cap large enough to hold a whole request in memory removes
the only pre-authentication limit, so both settings are refused above the bounds
above; listen paths must start with `/` and the target URL must be `http`/`https`.
Compose-level concerns (restart policy, an init process so `SIGTERM` reaches Node
and in-flight forwards can finish, an environment-aware healthcheck, memory and
process limits, network attachment to the Plane stack, log driver, no published
host port) are part of the deployment contract and live in the compose file
committed to this repository.

## 17. Implementation Considerations

- **Cutover order:**
  1. Deploy the handler and confirm it starts with all required settings.
  2. Generate a new Plane webhook secret and a new OpenHands Plane-source secret;
     configure the handler with both.
  3. Update the OpenHands `custom_webhooks` source secret to the new outbound
     value.
  4. Point Plane's webhook at the handler's URL and set the new Plane secret.
  5. Edit a real ticket in Plane (there is no webhook test button in this
     deployment) and confirm the handler logs `forwarded` with
     `matched ≥ 1` / `runs_created ≥ 1`, and that OpenHands received no direct
     Plane delivery.
  6. Rollback is a single Plane URL change back to the OpenHands endpoint — but
     only valid before step 3; once the OpenHands source secret is rotated,
     Plane's direct deliveries fail signature verification, so rollback also
     requires restoring the previous OpenHands secret.
- **Raw bytes first:** verification must operate on the bytes as received, before
  any parse or re-encode, or the signature check cannot be trusted.
- **Serialize once:** the outbound body is serialized a single time; that exact
  buffer is what gets signed and sent.
- **Forward-compatible re-encode:** Plane's payload shape has already varied
  (v2 envelope vs. the richer `issue`/`action` shape documented in
  `Doc/plane-webhook-ingestion.md`). Re-encoding must not drop unknown fields and
  must not assume one shape; the missing-`event_id` case is handled per §7.
- **Keep the seam:** do not implement filtering or dedup now, but do not fuse
  verification, decision, and forwarding into one step either.
- **Test fixtures:** store a recorded real delivery (raw body + expected
  signature) as a test fixture so FR-002 and FR-004 are tested against genuine
  Plane bytes rather than hand-written JSON.
- **Project standards:** ESLint `complexity: 10`, 85% coverage on lines/functions/
  branches/statements, Prettier clean, conventional commits with `Plane:`
  references, feature branch/worktree per `AGENTS.md`.
- **Dependency audit:** any added runtime dependency must pass
  `npm audit --audit-level=high`.

## 18. Acceptance Criteria

| ID      | Criterion                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-001  | Plane's webhook is configured to the handler's URL and OpenHands receives no direct Plane deliveries.                                                                                                                                                                                                                                                                                                                                                                                         |
| AC-002  | A Plane ticket change that previously started an automation run still starts a run after cutover, confirmed by the handler's log showing `forwarded` with a non-empty `runs_created`.                                                                                                                                                                                                                                                                                                         |
| AC-003  | Given the recorded Plane fixture, the object OpenHands receives deep-equals the object parsed from that fixture's raw body, and specifically carries `event`, `event_id`, `entity_id`, `data.label_ids`, `data.updated_by_id`, and `previous_attributes` unchanged.                                                                                                                                                                                                                           |
| AC-004  | A delivery with a missing signature and a delivery with a deliberately altered body both receive `401`, are not forwarded, and are logged as `rejected(auth)`.                                                                                                                                                                                                                                                                                                                                |
| AC-005  | With a **validly signed** request: an empty body, a non-JSON body, and a JSON body that is not an object each receive `400`. Without any signature: a body of cap+1 bytes receives `413`, a body of exactly cap bytes proceeds to signature verification, and a non-JSON content type receives `415` — proving those two checks run before authentication. An unknown path receives `404`; a non-POST method on the webhook path receives `405`. None of these are forwarded; all are logged. |
| AC-005b | A request whose body exceeds the cap by one byte is rejected before the full body is buffered — verified by sending an oversized body with no `Content-Length` (chunked) and asserting the handler answers `413` without having read the whole stream.                                                                                                                                                                                                                                        |
| AC-006  | With a stub upstream that never responds, the handler replies `202` to Plane within the forward timeout plus 1s, logs `dropped(upstream-timeout)`, and Plane's webhook remains active with no retry recorded for that delivery.                                                                                                                                                                                                                                                               |
| AC-007  | With a stub upstream returning `200 {"received":true,"matched":0,"runs_created":[],"conversations_continued":[]}`, the handler logs `forwarded` at info level with `matched = 0` and a `runs_created` count of 0, and produces no error-level entry.                                                                                                                                                                                                                                          |
| AC-008  | With a stub upstream returning `401`, the handler replies `202` to Plane, logs `dropped(upstream-status)` with status `401`, and increments the consecutive-failure counter.                                                                                                                                                                                                                                                                                                                  |
| AC-009  | After the configured number of consecutive forward failures, the health endpoint still answers `200` with `status: "degraded"`, the failure count, and the last upstream status; after one success it answers `status: "ok"`. The container's healthcheck never reports unhealthy because of a `degraded` status.                                                                                                                                                                             |
| AC-010  | Given a Plane delivery id, reading the handler's logs alone shows whether it was received, accepted, and forwarded, and whether OpenHands matched it.                                                                                                                                                                                                                                                                                                                                         |
| AC-011  | The compose file in this repository starts the service with a restart policy and a healthcheck, publishes no host port, and the container reports healthy.                                                                                                                                                                                                                                                                                                                                    |
| AC-012  | Secrets are supplied only through the environment, never appear in logs, and a missing required setting prevents startup with a message naming that setting.                                                                                                                                                                                                                                                                                                                                  |
| AC-013  | For each of three payloads whose `event_id` is absent, empty, and longer than 255 chars: the payload is forwarded unchanged, a warn entry names the unusable `event_id`, the terminal outcome is `dropped(upstream-status)` carrying the upstream `400`, and the consecutive-failure counter is incremented.                                                                                                                                                                                  |
| AC-014  | The outbound signature verifies against the exact bytes the handler transmits (verified by an upstream stub that recomputes the HMAC over the received body).                                                                                                                                                                                                                                                                                                                                 |
| AC-015  | Project gates pass: tests green with ≥85% coverage on lines, functions, branches, and statements; ESLint clean including `complexity: 10`; Prettier format check clean; `npm audit --audit-level=high` clean.                                                                                                                                                                                                                                                                                 |
| AC-016  | The container runs with a read-only root filesystem and no volumes, and still completes deliveries — proving FR-012 (nothing persisted).                                                                                                                                                                                                                                                                                                                                                      |
| AC-017  | The upstream stub asserts the outbound request carries exactly `Content-Type: application/json`, `X-Plane-Signature`, and the configured static `User-Agent`, and carries no `X-Plane-Delivery` or `X-Plane-Event` header.                                                                                                                                                                                                                                                                    |
| AC-018  | A single delivery log line contains every FR-009 field by name: outcome, Plane delivery id, event name, `event_id`, body `delivery_id`, work item id, project id, received timestamp, reason (when not forwarded), upstream status, upstream response fields (when returned), and duration ms.                                                                                                                                                                                                |
| AC-019  | A signature header that is not 64 hex characters — non-hex, non-ASCII, wrong length, empty — is answered `401` with `rejected(auth)` and nothing forwarded, and a repeated signature header is treated as missing. No unauthenticated request can produce a `5xx`. A fault injected after authentication (a decision seam that throws) is answered `202` with `dropped(internal)` and increments the failure counter.                                                                         |
| AC-020  | Configuration is refused with a named error for: an `OPENHANDS_URL` whose scheme is not `http`/`https`, a forward timeout above 30 s, a body cap above 5 MB, and a listen path that does not start with `/`. An upstream response declaring (or carrying) more than the response size cap is not parsed, and the delivery still succeeds toward Plane.                                                                                                                                        |

Amendments to this table, 2026-12-09 (`AUTOAGENT-4` — the shipped tests were
updated to match, and the developer confirmed each as an intended change):

- **AC-009** — superseded on the body shape: `/healthz` also returns the nested
  `guard` object (AC-116). The `ok`/`degraded` behaviour itself is unchanged.
- **AC-013** — superseded: a payload whose `event_id` is absent, empty,
  non-string, or over-long is now **held back** as `event-id-unusable` (or
  `unsupported-shape` when the envelope itself is not a v2 work-item delivery),
  never forwarded, and never counted as a forward failure (AC-123). The
  `payload-warning` warn line is still emitted unchanged.
- **AC-016** — unchanged and still enforced: the container keeps its read-only
  root filesystem and no volumes. Its "proving FR-012" wording is narrowed: the
  guard holds bounded in-memory state, so the read-only posture proves *no
  persistence*, not *no state*.
- **AC-019** — the injected fault is now a throwing **guard** rather than a
  throwing decision rule; the observable behaviour (`202`, `dropped(internal)`,
  failure counter incremented) is unchanged (AC-120).

FR-014 (the decision seam) and FR-002's constant-time comparison are structural
properties, verified by code review at PR time — that verification, decision, and
forwarding are three distinct steps, and that the comparison uses a constant-time
helper — not by an automated test.

## 19. Requirements Traceability

| Requirement                  | Origin                                                                                                                                                                      |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-001, FR-006, FR-007       | Intent §5 (receive, forward to existing OpenHands endpoint); confirmed decision (OpenHands contract unchanged)                                                              |
| FR-002, FR-003               | Intent §5 (accept only genuine Plane deliveries); `Doc/plane-webhook-ingestion.md` (HMAC scheme in use)                                                                     |
| FR-004, FR-005               | Confirmed decision: decode the Plane payload and re-encode for OpenHands, so future filtering stories can use the data; semantic-equality definition set in this spec       |
| FR-008                       | Confirmed decision on ack semantics; Plane retry/disable policy (external constraint)                                                                                       |
| FR-009                       | Confirmed decision: logs are the primary observability surface                                                                                                              |
| FR-010, FR-016               | Added in this spec to close the review finding that a wrong outbound secret is undetectable (G7); user chose the degraded-health option                                     |
| FR-011, FR-012               | Intent §7 (no persistence); confirmed decision ("let it go")                                                                                                                |
| FR-013                       | Intent §7 (small always-on service, Docker Compose)                                                                                                                         |
| FR-014                       | Intent §5 (extensible for later filtering/dedup); `AUTOAGENT-3` / `AUTOAGENT-4`                                                                                             |
| FR-015                       | Confirmed decision: read and log OpenHands' response body; `Doc/plane-webhook-ingestion.md` (`EventResponse{received, matched, runs_created[], conversations_continued[]}`) |
| FR-017                       | Set in this spec; OpenHands ignores Plane's inbound headers (`Doc/plane-webhook-ingestion.md`)                                                                              |
| §3 secret-rotation exception | Confirmed decision: rotate the OpenHands Plane-source secret at cutover                                                                                                     |
| Non-goals                    | Intent §6; ticket boundaries confirmed by user                                                                                                                              |
| AC-015                       | `AGENTS.md`                                                                                                                                                                 |

## 20. Decisions and Assumptions

**Confirmed decisions (user):**

1. New project in this fresh repo; single bounded capability.
2. Plane points only at the handler; OpenHands no longer receives Plane events directly.
3. Core receive-verify-forward only; filtering and dedup are separate future tickets.
4. Undeliverable events are let go — no hold, no retry, no persistence.
5. OpenHands' endpoint and ingestion contract stay as they are.
6. The handler decodes the Plane payload and re-encodes it for OpenHands, so future filtering stories can use the decoded data.
7. The handler runs on the same Docker machine as Plane.
8. Ack semantics: always success to Plane for authentic deliveries (even on forward failure), client error only for auth/parse failures, synchronous forward with a bounded timeout.
9. Stack: TypeScript on Node LTS, minimal HTTP layer, Vitest.
10. The operator will supply the needed secrets.
11. Detect upstream failure through a degraded health endpoint (threshold-based), not log-only and not alerting.
12. Rotate the OpenHands Plane-source secret at cutover so the inbound and outbound secrets are genuinely independent.
13. G5 is scoped to correctly configured operation; the risk that rejected `4xx` deliveries count toward Plane's disable rule is accepted.
14. A payload with no `event_id` is still forwarded, with a warning naming the missing field; OpenHands' `400` is logged.
15. There is no Plane webhook test button in this deployment, so no test-request handling is specified.
16. "Preserve every field" means semantic (deep-equal parsed object) equality, not byte equality.
17. The handler reads and logs OpenHands' response body (`received`, `matched`, `runs_created`, `conversations_continued`).

**Decisions added after the QA review of the implementation branch:**

18. No code path may answer Plane with `5xx`: pre-authentication faults are `400`
    (`rejected(body)`), post-authentication faults are `202` (`dropped(internal)`) and
    count as forward failures. Rationale: Plane disables a webhook after five failed
    deliveries, so a handler bug would otherwise take the pipeline down by itself.
19. The signature header is validated as 64 hex characters before any buffer
    comparison, so a malformed header can never reach a constant-time compare with
    mismatched lengths and throw.
20. Runtime limits are part of the contract: `http`/`https` only for the upstream
    URL, a 64 KB cap on parsing the upstream response, explicit HTTP connection /
    request / keep-alive timeouts and a per-socket request cap, and container memory
    and PID limits with an init process so `SIGTERM` lets in-flight forwards finish.
21. `FORWARD_TIMEOUT_MS` is bounded at 30 s (a longer wait makes Plane time out
    before the handler does) and `MAX_BODY_BYTES` at 5 MB; listen paths must be
    absolute paths.

**Recommendations (proposed here, not yet confirmed):**

- Fastify over zero-dependency `node:http`.
- Internal Docker-network HTTP with no published host port.
- Forward timeout 5s; body cap 1 MB; consecutive-failure threshold 3;
  identifier-only logging with opt-in body logging.
- Webhook path `/plane`, health path `/healthz`.
- The cutover order in §17 — the rotation step itself is confirmed (decision 12);
  only the ordering of the steps is provisional.

**Assumptions:**

| Assumption                                                                                                                                   | If wrong                                                                                                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plane's containers can reach the handler over a shared Docker network using an internal HTTP URL                                             | Use the §10 fallback (bridge-published port or reverse proxy with TLS); §12 hardening becomes mandatory and the authenticity gate becomes the only protection |
| Plane's delivery timeout comfortably exceeds the 5s forward timeout (Plane's value is undocumented for this deployment — confirm at cutover) | Shrink the forward timeout, or move the forward off the request path                                                                                          |
| The v2 envelope is the shape Plane sends for the current subscription; the alternate `issue`/`action` shape was observed historically        | Already handled: FR-004 pass-through plus §7's missing-`event_id` row                                                                                         |
| A current Node LTS image is acceptable                                                                                                       | Pin a different runtime; no design impact                                                                                                                     |
| One Plane workspace, one OpenHands destination                                                                                               | Multi-destination routing pulls `AUTOAGENT-3` scope into this spec                                                                                            |

## 21. Accepted Risks

| Risk                                                                                                                                                                                                                                 | Severity | Decision                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Rejected `4xx` deliveries may count toward Plane's "5 failed attempts → disable webhook" rule; a burst of forged or malformed deliveries could disable the integration. Whether they count is unverified against this Plane version. | high     | Accepted (decision 13). G5 is scoped to correctly configured operation. Mitigating by accepting unauthenticated deliveries would defeat the authenticity gate and is rejected. |
| At-most-once delivery: events arriving while the handler is down past Plane's retry budget, or while OpenHands is down, are lost.                                                                                                    | high     | Accepted (decision 4); no persistence in this scope.                                                                                                                           |
| No replay protection — the HMAC scheme has no timestamp, so a captured valid delivery can be replayed.                                                                                                                               | medium   | Accepted for a non-public, single-workspace deployment.                                                                                                                        |
| No verification that `workspace_id` / `webhook_id` match the expected deployment; any delivery signed with the configured secret is forwarded.                                                                                       | medium   | Accepted for a single-workspace deployment.                                                                                                                                    |
| A forward that times out may still have been stored by OpenHands, so a run can exist while the log says `dropped(upstream-timeout)`.                                                                                                 | medium   | Accepted; the outcome name distinguishes it from a definite non-delivery.                                                                                                      |
| Rotating the OpenHands source secret makes a Plane-URL-only rollback insufficient (§17 step 6).                                                                                                                                      | medium   | Accepted as the cost of independent secrets (decision 12).                                                                                                                     |
