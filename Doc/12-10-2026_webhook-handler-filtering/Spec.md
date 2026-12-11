# Spec: Webhook Handler Filtering & Lane Routing

Origin: `intent.md` (Plane `AUTOAGENT-3` "Webhook handler Filtering", project _Auto AI Agent_).
Continues `Doc/12-8-2026_plane-openhands-webhook-handler/Spec.md` (`AUTOAGENT-2`), whose §3
Non-Goals and §21 explicitly deferred filtering and multi-destination routing to this feature.

Project standards applied: `AGENTS.md` (no `system.md` present in this repo).
Technical ground truth: `Doc/plane-webhook-ingestion.md`.

Requirement numbering continues the handler spec's `FR-001…FR-017`; this feature uses
`FR-101…FR-119`. References to the earlier spec are written `Handler FR-nnn`.

Status: reviewed by the ambiguity detector; five material findings resolved with the requester
(§20 D10–D14, §21 R10). Not yet code-reviewed.

Delivery: implemented on branch `feat/lane-filtering` — Tasks 0–8 of `PLAN.md` are
complete and every FR in this spec has at least one test against it. Task 9's
gates (independent QA review, code review, coverage/format/audit) are still open.
The execution log in `PLAN.md` records four errata found in this spec's own test
sketches while executing it, each corrected there.

---

## 1. Overview

The existing Plane → OpenHands handler gains **lanes**. A lane is one Plane webhook
paired with one OpenHands automation destination, carrying its own credentials and its own
set of filtering rules. Each lane is served at its own inbound path, so several independent
Plane ↔ OpenHands pairings coexist in the same process.

A delivery is forwarded to its lane's OpenHands destination only when it satisfies **every**
rule configured in that lane. Otherwise it is let go as a deliberate, recorded drop: Plane is
still acknowledged, the log names the lane and the rule that stopped it, and nothing watching
treats it as a failure.

The three rule criteria are the ones named in the ticket: **label**, **ticket state**, and
**acting user** ("last updated by"). Rules are matched on Plane's stable identifiers, not names.

Nothing about OpenHands' ingestion contract changes. Nothing about Plane's event subscription
changes. The receive → verify → decide → forward seam built in `AUTOAGENT-2` is what this
feature fills in.

---

## 2. Goals

| #   | Goal                                                                                                                                                          |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G1  | The operator decides which Plane activity earns an automation run, per lane, without touching the automation service.                                         |
| G2  | Several Plane ↔ OpenHands pairings can run side by side and stay independent: one lane's rules, credentials, or outage never change another lane's behaviour. |
| G3  | A filtered-out delivery is visibly a deliberate drop — acknowledged to Plane, logged with its reason, and excluded from failure accounting.                   |
| G4  | The existing single Plane → OpenHands pairing behaves exactly as it does today when its rule set is empty.                                                    |
| G5  | Authenticity stays per lane and comes before any filtering decision: rules never decide whether to trust a delivery.                                          |
| G6  | A lane that is misconfigured, pointed at a destination that does not exist, or matching nothing is detectable from the health endpoint without reading logs.  |
| G7  | Reading the handler's logs alone answers, for one delivery: which lane handled it, which rules applied, and whether it was forwarded or dropped and why.      |

---

## 3. Non-Goals

- **Runtime or UI lane management.** Adding a lane and its conditions through an interface is
  `AUTOAGENT-5`. Here a lane exists once the service starts with it in the lanes file.
- **Additional rule criteria** beyond label, state, and acting user — priority, project,
  assignees, dates, cycles, or anything about comment content. Not requested; deferred.
- **Fan-out.** One delivery is never sent to more than one OpenHands destination.
- **Cross-lane arbitration.** No lane claims a delivery out of another lane; see §21 R1.
- **Persistence, queueing, retry, or replay** of dropped deliveries. Carried from Handler FR-012.
- **Plane-side filtering as the mechanism.** Plane's own `scopes` / `rich_filters` / `pql_filters`
  may narrow what a lane's webhook receives, but they are not the decision point (§11, §21 R2).
- **Comment events.** A lane gates the `workitem.updated` subscription; comment deliveries are
  out of scope and are not routed to any lane.
- **Changes to OpenHands' contract** — the events endpoint path, its trigger key (`event`),
  its delivery-id key (`event_id`), and its per-source dedup index stay as they are.
- **Any UI, dashboard, or event browser.** Logs plus the health endpoint remain the only surfaces.

---

## 4. Users and Personas

| Persona                          | Relationship                                               | Needs                                                                                                             | Permissions / responsibilities                                                                                       |
| -------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Operator-developer (repo owner)  | Declares lanes and their rules; deploys and diagnoses them | One file describing every pairing; per-lane outcomes readable without cross-referencing two systems               | Owns the compose stack, the lanes file (including all 2N secrets), the N Plane webhooks, and the N OpenHands sources |
| Automation agent (`Levon-Agent`) | Consumes only what its lane forwards                       | Receives Plane events in the shape its automation already understands; no runs for activity that was filtered out | No interaction with the handler                                                                                      |
| Workspace members                | Generate events that lanes may or may not forward          | Unaffected day-to-day; no visible change in Plane                                                                 | None                                                                                                                 |
| Future lane administrator        | Would add lanes at runtime                                 | Not served yet — `AUTOAGENT-5`                                                                                    | Not present in this feature                                                                                          |

---

## 5. User Experience

There is no interface. The journeys are delivery journeys.

**J1 — Configuring a lane.** The operator adds a lane to the lanes file: a name, an inbound
path, the two secrets, the OpenHands destination, and the rules. They create the matching
Plane webhook (its `url` must be unique within the workspace) and the matching OpenHands
source row. They restart the stack. A malformed or duplicate lane stops the service from
starting, naming the lane and the field.

**J2 — Matching delivery.** Someone edits a ticket. Plane posts to that lane's path. The
handler proves authenticity with that lane's Plane secret, evaluates the rules, forwards the
re-encoded payload to that lane's OpenHands destination signed with that lane's OpenHands
secret, and returns success to Plane. The log line names the lane and the outcome `forwarded`.

**J3 — Non-matching delivery.** The same kind of edit arrives at a lane whose rules exclude
it. The handler returns success to Plane, logs `dropped(rule:label)` with the lane name —
naming **every** rule that was unsatisfied, not just the first — and no automation run is
created anywhere. The lane's failure counter does not move. If a rule could not be evaluated
because the delivery does not carry its field, the log says so: `dropped(rule:state;
field-absent)` (§7.3, FR-119).

**J4 — Label add/remove event.** A ticket gains the lane's gating label: the delivery carries
the post-change label set, so the rule is satisfied and the delivery is forwarded. A ticket
loses that label: the delivery carries the post-change set, the rule is no longer satisfied,
and the delivery is dropped. This is intended and documented (§7, §21 R5) — removing the
label is how the operator stops the automation, not triggers it.

**J5 — State change.** A ticket moves Backlog → Todo. The state rule is evaluated against the
delivery's current `state_id`; `previous_attributes` is never used for matching. A lane gated
on Todo forwards; a lane gated on Backlog drops.

**J6 — Acting-user rule.** A change made by `Levon-Agent` arrives at a lane whose actor rule
lists only human users. It is dropped with `dropped(rule:actor)`. This is the mechanism by
which the agent's own activity stops re-triggering itself at the entry point.

**J7 — Lane with no rules.** Every delivery it receives is forwarded, byte-for-byte the
behaviour of today's single pairing.

**J8 — One lane's destination is down or missing.** OpenHands answers `404 Unknown webhook
source` or is unreachable. That lane's deliveries are dropped with the upstream reason, its
own failure counter climbs, and its health entry turns `degraded`. Other lanes keep working;
Plane still gets success on every delivery.

**J9 — Wrong path or wrong secret.** A POST to a path no lane serves gets `404`. A delivery
signed with lane A's secret posted to lane B's path gets `401` from lane B and is never
forwarded to B's destination.

**J10 — Stale rule.** A label is deleted in Plane, leaving an id in a lane's rule that no
delivery can ever carry. After the lane has seen enough deliveries, its health entry names
that rule as **stale** — its identifiers appear in none of the deliveries the lane has seen.

**J11 — Unsatisfiable combination.** Each rule in a lane matches sometimes, but no delivery
has ever satisfied all of them together. The lane reports **unsatisfiable combination**. A
lane that legitimately forwards almost nothing because its rules are strict is _not_ flagged
by either signal — both signals require evidence that a rule or combination can never match,
not merely that it rarely does (§15, §16).

---

## 6. Functional Requirements

| ID     | Requirement                                                                                                                                                                                                                                                                                                            | Source                                               |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| FR-101 | The service is configured with one or more **lanes**, each declaring: a lane name, one inbound path, one Plane verification secret, one OpenHands destination, one OpenHands signing secret, and a rule set (declaration order is presentation only — rules are ANDed across types and ORed within one).               | intent §3 In-Scope; user decision D5                 |
| FR-102 | All lanes are declared in a single configuration file, loaded and fully validated at startup. Any invalid lane prevents startup with a message naming the lane and the field. No two lanes may declare the same OpenHands destination.                                                                                 | user decision D5, D13; Handler FR-011                |
| FR-103 | Each lane is served at exactly one configured inbound path. A request to a path no lane serves gets `404`; a non-POST method gets `405`.                                                                                                                                                                               | Handler FR-001; user decision D1                     |
| FR-104 | Authenticity is proven per lane, using only that lane's Plane secret. A delivery that fails verification at a lane's path is refused with `401` and is never forwarded to that lane's destination.                                                                                                                     | intent §4 Security; Handler FR-002                   |
| FR-105 | Rule evaluation happens after authenticity and parsing, and before forwarding. Rules never influence whether a delivery is trusted.                                                                                                                                                                                    | intent §4 Security; Handler FR-014                   |
| FR-106 | Three rule types exist: **label ids**, **state ids**, **actor ids**. Each rule holds a set of Plane identifiers and is satisfied when any one of them appears in the delivery's corresponding field.                                                                                                                   | ticket bullets; user decision D2b                    |
| FR-107 | A lane's rule set is satisfied only when **every** configured rule is satisfied. A single unsatisfied rule drops the delivery.                                                                                                                                                                                         | user decision D2a                                    |
| FR-108 | A lane with no rules forwards every delivery it receives.                                                                                                                                                                                                                                                              | intent §3 In-Scope                                   |
| FR-109 | When a rule's corresponding field is absent or empty in the delivery, that rule is **not** satisfied and the delivery is dropped.                                                                                                                                                                                      | recommendation R6 (§21 R6)                           |
| FR-110 | Rules are evaluated against the delivery's current values only. `previous_attributes` is never used for matching.                                                                                                                                                                                                      | recommendation R7 (§21 R7)                           |
| FR-111 | A dropped delivery is acknowledged to Plane with the same success status a forwarded delivery gets, so Plane's webhook integration is not marked failing.                                                                                                                                                              | intent §3 Deliberate drops; Handler FR-008           |
| FR-112 | A dropped delivery is logged as a distinct outcome naming the lane and **every** rule type the delivery failed — split into `rules_unsatisfied` (the field was present, no value matched) and `field_absent` (the delivery did not carry the field, per FR-119) — and does not increment that lane's failure counter.  | user decision D12; intent §3; Handler FR-009, FR-016 |
| FR-113 | A forwarded delivery goes to that lane's OpenHands destination, re-encoded semantically, signed with that lane's OpenHands secret.                                                                                                                                                                                     | user decision D1; Handler FR-004, FR-006             |
| FR-114 | Failure accounting is per lane: each lane keeps its own consecutive-failure counter and its own health entry. The overall status is degraded when any lane is degraded.                                                                                                                                                | user decision D4                                     |
| FR-115 | Every log line for a delivery names the lane that handled it.                                                                                                                                                                                                                                                          | intent §5 last criterion                             |
| FR-116 | Two distinct starvation signals are reported, from counters the handler already holds: a **stale rule** — a rule whose identifiers appear in none of the lane's deliveries — and an **unsatisfiable combination** — every rule has matched at least once individually, but no delivery has ever satisfied all of them. | user decision D11 (b+c)                              |
| FR-117 | Lanes are independent: no lane's rules, credentials, counters, or destination state affect another lane's outcome.                                                                                                                                                                                                     | user decision D1/D6a                                 |
| FR-118 | An existing single-pairing configuration (today's environment variables, no lanes file) starts as one lane named `default` at today's path with an empty rule set, behaving exactly as before.                                                                                                                         | intent §4 Backward compatibility                     |
| FR-119 | When a rule is not satisfied because the delivery does not carry the field that rule reads, the log names the missing field, distinguishing it from "field present, no value matched". Such drops are counted per lane.                                                                                                | user decision D10                                    |

---

## 7. Product Behavior

### 7.1 Outcome states

The handler's per-delivery outcome vocabulary from `AUTOAGENT-2` is extended by one state.

| Outcome                                                                      | Meaning                                                                                         | Plane sees    | Counted as failure?                                     |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------- |
| `rejected(auth)`                                                             | Signature absent or invalid for that lane                                                       | `401`         | Yes (unchanged, accepted risk carried from Handler §21) |
| `rejected(body)`                                                             | Unparseable or wrong content type / over size cap                                               | `400` / `413` | Yes (unchanged)                                         |
| `dropped(rule:<types>)`                                                      | **New.** Authentic delivery excluded by lane rules; `<types>` lists every unsatisfied rule type | success       | **No**                                                  |
| `dropped(rule:<type>;field-absent)`                                          | The delivery does not carry the field that rule reads                                           | success       | **No**                                                  |
| `forwarded`                                                                  | Passed to that lane's OpenHands destination                                                     | success       | No                                                      |
| `dropped(upstream-status)` / `(upstream-timeout)` / `(upstream-unreachable)` | Forward attempt failed                                                                          | success       | Yes, per lane                                           |
| `dropped(internal)`                                                          | Handler's own fault                                                                             | success       | Yes, per lane                                           |

### 7.2 Decision order (pinned, unchanged from `AUTOAGENT-2`)

1. Content type and size cap, evaluated while reading the body.
2. HMAC verification over the exact bytes, with that lane's Plane secret, constant-time compare.
3. Parse and validate the envelope.
4. **Evaluate the lane's rules** — the seam `src/decision.ts:20` already reserves.
5. Forward, or drop.

Rules are synchronous, side-effect free, and answered entirely from the delivery. The handler
never calls Plane to ask what a ticket currently looks like.

### 7.3 Rule semantics, stated plainly

- **All rules must pass.** Two rules means both must be satisfied.
- **Any value may match.** A label rule listing three ids passes if the ticket carries any one.
- **No rules means pass.** A lane with an empty rule set is today's behaviour.
- **Missing field means fail — and says so.** A label rule against a delivery with no
  `label_ids` drops, and the log names the absent field. "Field absent" and "field present,
  no value matched" are different outcomes in the log even though both are drops.
- **Every unsatisfied rule is named.** When several rules fail, the log lists all of them;
  the operator sees the whole reason, not the first one hit.
- **Current values only.** For a label add/remove event (`entity_type: "issue_label"`, same
  `event` value `workitem.updated`), the label set present in the delivery is the set _after_
  the change.

### 7.4 Response contract per lane

| Situation                           | Status  | Body                                   |
| ----------------------------------- | ------- | -------------------------------------- |
| Unknown path                        | `404`   | No lane detail beyond "not found"      |
| Non-POST                            | `405`   | —                                      |
| Signature missing/invalid           | `401`   | —                                      |
| Content type not `application/json` | `415`   | — (unchanged from the shipped handler) |
| Body unparseable                    | `400`   | —                                      |
| Over size cap                       | `413`   | —                                      |
| Dropped by rule                     | success | Empty body; the log carries the reason |
| Forwarded or upstream drop          | success | Empty body                             |

### 7.5 Timing, idempotency, ordering, reversibility

- Rules are evaluated in-request, before any network call. A dropped delivery costs no
  outbound request at all — that is where the saving comes from.
- Idempotency is unchanged and remains OpenHands' job: `INSERT … ON CONFLICT DO NOTHING`
  on the partial unique index `(org_id, source, provider_event_id)`. Because that index is
  **per source**, each lane gets its own dedup scope, which is correct: each Plane webhook
  posts to exactly one lane.
- No ordering guarantee between deliveries, unchanged.
- A drop is not reversible. Nothing is stored that could be replayed.

---

## 8. Data Model

No storage is introduced. Everything below is in-memory, owned by configuration, and lives
for the process lifetime.

| Entity                      | Fields                                                                                                                                                                            | Owner                 | Lifecycle                         | Sensitivity                                                                       |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- | --------------------------------- | --------------------------------------------------------------------------------- |
| **Lane**                    | name, inbound path, Plane verification secret, OpenHands destination (org id + source), OpenHands signing secret, rule set                                                        | Operator (lanes file) | Created at startup; never mutated | **High** — holds two secrets                                                      |
| **Rule**                    | type ∈ {label, state, actor}, set of Plane identifiers                                                                                                                            | Operator              | Same as its lane                  | Low — identifiers are not secrets, but they live in a secret file                 |
| **Lane counters**           | deliveries seen, forwarded, dropped-by-rule-type, dropped-for-field-absent, per-rule id sightings, per-rule match counts, all-rules-satisfied count, consecutive forward failures | Handler               | Per process start                 | Low                                                                               |
| **Delivery outcome record** | lane name, delivery id, event, work item id, `event_id`, outcome, rule type that stopped it, OpenHands `received`/`matched`/`runs_created`                                        | Handler log           | Append-only log line              | Medium — identifiers and actor ids, not ticket bodies (body logging stays opt-in) |

Relationships: one lane → zero or more rules (at most one per type; multiple ids inside a
rule). One lane → exactly one inbound path and exactly one OpenHands destination. One
delivery → exactly one lane (the one whose path it arrived on).

Identifier discipline: rules store Plane **ids** (`label_ids`, `state_id`, `updated_by_id`
values), never display names. Plane's Shape A payload carries ids only; `data.min_label_name`
is the alphabetically-first label and is not a reliable label reference. Known actor ids in
this workspace (`Doc/plane-webhook-ingestion.md:98`): `Levon` =
`5718884f-b306-4c73-9799-9b4732abdeb7`, `Levon-Agent` =
`1658d4fd-883a-48d0-9772-2130945bc2c2` — an actor rule is how the agent's own activity is
excluded at the entry point.

---

## 9. Integrations and Dependencies

| Dependency                   | What it provides                                                                                                                                                   | What this feature needs from it                                                                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Plane (self-hosted)**      | Workspace-level webhooks; each has its own `url`, `scopes`, optional filters, and `secret_key`; `url` is unique within the workspace                               | One webhook **per lane**, each pointing at that lane's path, each with its own secret. Owner/admin rights required to create them.                              |
| **OpenHands automation**     | `POST /api/automation/v1/events/{org_id}/{source}`; a `custom_webhooks` row per `(source, org_id)` with its own secret; missing row → `404 Unknown webhook source` | One source row **per lane**, distinct `source` name per lane, its own signing secret, and `event_id_expr = event_id` + `event_key_expr = event` set on each row |
| **Docker Compose**           | Runs the handler beside both instances                                                                                                                             | Mount the lanes file read-only; keep the single container serving all lanes                                                                                     |
| **Operator secret handling** | Two secrets per lane                                                                                                                                               | The lanes file becomes secret material; backups and image layers must not carry it                                                                              |
| **Existing handler code**    | `src/decision.ts:20` decision seam, `src/signature.ts`, `src/forwarder.ts`, failure tracking, health endpoint                                                      | Parameterised by lane rather than by global config                                                                                                              |

No new external service, no new language runtime, no new API surface exposed to the network
beyond additional inbound paths on the same listener.

---

## 10. Technical Architecture

```
listener
  └─ path → Lane lookup (in-memory map built at startup)
       └─ Lane pipeline (identical to AUTOAGENT-2, parameterised by lane):
            read + cap → verify(lane.planeSecret) → parse
              → decide(lane.rules, payload) → { allow } | { deny, unsatisfied[], fieldAbsent[] }
              → forward(lane.openhandsUrl, lane.openhandsSecret)
              → lane.counters.update(outcome)
health
  └─ aggregate: status = degraded if any lane degraded
     lanes[] = { name, state: ok|degraded|stale|unsatisfiable,
                 deliveries_seen, forwarded, dropped_by_rule, field_absent_drops,
                 rule_signals[], consecutive_forward_failures }
```

- **Ingress** becomes a path→lane table instead of one configured path. The lookup is exact
  and case-sensitive; unknown path → `404`.
- **Authenticity** is unchanged in mechanism, scoped per lane.
- **The decision seam** (`src/decision.ts:20`, currently `decide(_payload): { allow: true }`)
  becomes a rule engine taking the lane's rule set. It stays synchronous and side-effect free,
  and remains the only place a delivery may be denied for a business reason.
- **Forwarding** is unchanged in mechanism, parameterised by destination and secret.
- **Failure tracking** moves from one global counter to one per lane.
- **Health** aggregates: overall `status` plus a `lanes[]` array.
- **No storage layer.** Dropped deliveries leave no trace but a log line and a counter.

`AGENTS.md` constraint: ESLint enforces `complexity: 10`. The rule engine must stay under it
— evaluate rules through a lookup object keyed by rule type rather than a chain of conditionals.

---

## 11. Technology Recommendations

| Concern                 | Recommended                                                | Alternative                                                                                  | Why                                                                                                                               |
| ----------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Lane declaration format | **JSON file** (`LANES_FILE` env var pointing at it)        | YAML (needs a parser dependency) · per-lane env vars (rejected by the requester)             | The project is already JSON/TS; validation is straightforward; one artifact per lane set keeps a lane's parts from drifting apart |
| Where filtering happens | **Handler rules**                                          | Plane `rich_filters`/`pql_filters` · OpenHands trigger `filter` · OpenHands `admission_expr` | See below                                                                                                                         |
| Rule matching           | Exact identifier comparison over the delivery's own arrays | Name matching                                                                                | Names are mutable and absent from the v2 payload                                                                                  |
| Health shape            | Overall `status` + `lanes[]`                               | Flat global status                                                                           | The requester asked for per-lane information                                                                                      |
| Starvation detection    | Handler-held counters (per-rule match counts)              | Querying Plane for whether an id still exists                                                | The handler must answer from the delivery alone; a Plane query would add a dependency and a new failure mode                      |

**Why not Plane-side filters.** Plane can evaluate `rich_filters` (e.g.
`{"label_ids__contains": "…"}`) or a PQL filter per webhook, and would simply not deliver
non-matching events. It is not the decision point here because: (a) the ticket asks for the
handler to do it, (b) Plane skips the delivery silently when a filter cannot be evaluated,
which is indistinguishable from a broken webhook, (c) Plane's filters cannot express per-lane
routing, and (d) the operator would then have two places holding the same policy. Plane-side
filters remain available as optional noise reduction and are explicitly not relied upon.

**Why not OpenHands-side gating.** `admission_expr` returning non-true yields `403`, which
Plane counts as a failed delivery and can disable the webhook after repeated failures — a
worse failure mode than a handler drop. The trigger `filter` (JMESPath, currently `null`)
returns `matched = 0` harmlessly but is per-automation configuration that cannot route to a
different destination and would drift from the handler's lane file.

---

## 12. Security and Privacy

- **Per-lane authenticity, no cross-lane trust.** Lane A's secret is never used to verify a
  delivery arriving at lane B's path. A delivery signed with A's secret at B's path is
  `401`. This is the property that makes independent lanes safe to expose on one listener.
- **Verification precedes rules.** An unauthenticated body never reaches the rule engine, so
  rules cannot be probed by an outside party.
- **Constant-time comparison** of the HMAC digest, unchanged.
- **The lanes file is secret material.** It holds 2N secrets. It must be mounted read-only,
  excluded from version control and images, and treated as a backup-sensitive artifact.
  `.env.example` gains a pointer to the file path, never its contents.
- **Secret independence.** Rotating one lane's Plane secret does not affect any other lane.
  Rotating a lane's OpenHands signing secret must be matched on that lane's OpenHands source
  row in the same maintenance window, or that lane degrades alone.
- **Path obscurity is not a control.** Inbound paths may be readable (`/plane/<lane-name>`);
  authenticity comes only from the signature. `404` on an unknown path does not confirm or
  deny lane existence beyond what the operator chose to name.
- **Privacy.** Decisions use identifiers already inside the delivery. No ticket body is stored
  or newly transmitted. Body logging remains opt-in and off by default.
- **Outbound headers** remain `Content-Type`, a static `User-Agent`, and `X-Plane-Signature`
  (Handler FR-017). No lane identifier is leaked to OpenHands in headers.

---

## 13. Performance and Scalability

- Lane count is expected to be small (single digits). Path lookup is a map access.
- Rule evaluation is a scan over short identifier arrays already in memory — microseconds,
  and it replaces a full outbound HTTPS round trip for every dropped delivery.
- Startup cost grows linearly with lanes; validation is the only work.
- Memory: one lane record and one counter set per lane. No growth over time; counters are
  fixed-size integers.
- The single process still serves every lane (Handler FR-013). A lane count large enough to
  need multiple processes is not a scenario this feature targets.
- Plane cost: N webhooks each receiving the same event means N inbound deliveries per event
  when all lanes subscribe to the same scope. With small N this is negligible; §21 R1 records
  the overlap consequence rather than pretending it is free.

---

## 14. Reliability and Failure Handling

| Failure                                                                                                                                      | Handler behaviour                                                                                            | Blast radius                                          |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| Lanes file missing, malformed, duplicate path, duplicate lane name, duplicate OpenHands destination, unknown rule type, malformed identifier | Service refuses to start, naming the lane and field                                                          | Whole service (fail fast; no partially serving lanes) |
| Lane's OpenHands source row missing                                                                                                          | OpenHands answers `404 Unknown webhook source`; outcome `dropped(upstream-status)`; that lane turns degraded | One lane                                              |
| OpenHands unreachable or slow                                                                                                                | Bounded wait (default 5s), then `dropped(upstream-timeout/unreachable)`                                      | One lane                                              |
| Rule references a deleted label or renamed state                                                                                             | That rule is reported **stale** once enough deliveries have been seen with none carrying the id              | One lane                                              |
| Rule set is internally unsatisfiable                                                                                                         | Lane reports **unsatisfiable combination**; each rule's own match count shows which rule is the blocker      | One lane                                              |
| Delivery lacks a field a rule reads                                                                                                          | Dropped with `field-absent` in the log and counted separately                                                | One lane                                              |
| A delivery fails verification at a lane                                                                                                      | `401`; the lane's failure counter does **not** move (unchanged from the shipped handler)                     | One lane                                              |
| One lane degraded while others are healthy                                                                                                   | Overall status degraded; healthy lanes keep forwarding                                                       | One lane                                              |

- A rule drop never counts toward any failure counter, so a heavily filtered lane never
  looks broken. A verification failure never moves the counter either: it is Plane's
  problem (a wrong or rotated secret), not the lane's, and counting it would let an
  unauthenticated 401 storm turn a healthy lane `degraded`. The shipped handler already
  behaves this way, so FR-118 keeps it.
- Plane's own rule — repeated failed deliveries can disable a webhook — still applies to
  `401`/`400` responses. Rule drops deliberately return success so filtering cannot itself
  disable a lane's webhook.
- No retry, no queue, no replay: a delivery dropped by an upstream failure is lost. Carried
  from Handler FR-012 and accepted there.

---

## 15. Observability

**One log line per delivery**, now always naming the lane:

`lane, delivery id, event, work item id, event_id, outcome, rule type (when dropped),
OpenHands received/matched/runs_created (when forwarded)`

The last field matters because OpenHands answers `200` even when nothing matched an
automation — a lane can be forwarding successfully while producing no runs, and this is the
field that reveals it.

**Health endpoint** (always `200`, body carries state):

```
{ status: "ok" | "degraded",
  consecutive_forward_failures, last_upstream_status, guard: { forwarded, held, evictions },
  lanes: [ { name, state: "ok" | "degraded" | "stale" | "unsatisfiable",
             deliveries_seen, forwarded,
             dropped_by_rule: { label, state, actor },
             field_absent_drops,
             rule_signals: [ { type, ids_seen, matched } ],
             consecutive_forward_failures, last_upstream_status, guard: {…} } ] }
```

The top-level keys keep their shipped, process-wide meaning (FR-118); `lanes[]` is additive. Key names are snake_case because they are log/health fields, not code identifiers.

`rule_signals[].ids_seen == 0` is the stale-rule evidence; `matched > 0` for every rule while
the lane's all-rules-satisfied count stays at zero is the unsatisfiable-combination evidence.
Neither signal is a Plane query — both come from counters the handler already holds (FR-116,
intent §4 "Self-contained decisions"). Overall `status` reflects outages only: a lane reporting
`stale` or `unsatisfiable` does not turn the whole service `degraded`, because the lane is doing
exactly what it was configured to do — the configuration itself is the problem, and the lane entry
is where the operator sees it.

```

**Alerting** stays manual: the operator checks the health endpoint and watches Plane's
"webhook disabled" notifications. There is no alert channel to integrate with.

**Cross-system diagnosis.** A delivery that was forwarded but produced no run is diagnosed
by comparing the handler's log (`matched`, `runs_created`) with OpenHands' automation run
records. The handler does not attempt to mirror OpenHands' state.

---

## 16. Configuration and Environment

**Global (unchanged):** `PORT`, `HOST`, `HEALTH_PATH`, `FORWARD_TIMEOUT_MS` (default 5000),
`MAX_BODY_BYTES` (default 1048576), `FAILURE_THRESHOLD` (default 3), `LOG_LEVEL`,
`LOG_BODIES`, plus `LANES_FILE` (path to the lanes file).

**Per lane (required):** `name`, `path`, `planeSecret`, `openhandsUrl`,
`openhandsSecret`, `rules`. **Optional:** `rules` may be omitted or empty.

| Validation | Rule |
| --- | --- |
| Lane name | Non-empty, unique across lanes |
| Lane path | Starts with `/`, unique across lanes, must not collide with `HEALTH_PATH` |
| Secrets | Non-empty; length ≥ 16 characters (a short value is almost certainly a placeholder) |
| OpenHands URL | Absolute, matching the events endpoint shape |
| Rules | At most one rule per type; type ∈ {label, state, actor}; each value a valid UUID |
| OpenHands destination | Unique across lanes — two lanes may not share one destination, because OpenHands dedup is scoped to `(org_id, source, provider_event_id)` and shared sources would silently dedup each other's events |
| Signal window | `STARVE_AFTER`, optional per-lane integer, default 20 deliveries seen; both FR-116 signals require it before reporting |
| Stale-rule signal | A rule whose ids appear in zero of the deliveries that **carried** that field; when the field never appears at all, `fieldAbsentDrops` is the evidence instead |
| Unsatisfiable-combination signal | Every rule matched at least once, but the all-rules-satisfied count is zero |

**Backward compatibility:** when `LANES_FILE` is unset, today's `WEBHOOK_PATH`,
`PLANE_WEBHOOK_SECRET`, `OPENHANDS_URL`, and `OPENHANDS_WEBHOOK_SECRET` produce one lane
named `default` with an empty rule set. The existing deployment is unaffected until the
operator adds the file.

**No runtime reload.** Changing the file requires a restart. `AUTOAGENT-5` owns the runtime
path.

---

## 17. Implementation Considerations

**Cutover, per lane (in order):**
1. Create the OpenHands source row for the lane, with `event_id_expr = event_id` and
   `event_key_expr = event`, and record its signing secret.
2. Create the Plane webhook pointing at the lane's path and record its secret.
3. Add the lane to the lanes file and restart.
4. Confirm from the log that deliveries arrive, are verified, and are forwarded.

**The silent-dedup trap.** OpenHands' dedup index is `(org_id, source, provider_event_id)`.
A new lane whose source row omits `event_id_expr` loses deduplication entirely — the
`AUTOAGENT-4` protections silently stop applying to that lane. This is a provisioning step,
not a code step, and is the single most dangerous cutover mistake. §18 makes it an
acceptance criterion.

**Secret rotation.** Plane offers `POST …/webhooks/{pk}/regenerate/`. Rotating a lane's
Plane secret and its OpenHands signing secret must both land before that lane's next
delivery, or the lane returns `401` or OpenHands returns `401`.

**Rollback.** Repoint that lane's Plane webhook at OpenHands directly (the pre-handler
arrangement) or disable it. No data migration exists in either direction.

**Code shape.** The `AUTOAGENT-2` seam was built for exactly this: `src/decision.ts:20`
`decide(_payload: JsonObject): Decision` becomes a rule engine taking the lane's rules;
`src/signature.ts` and `src/forwarder.ts` take per-lane parameters; the ingress map replaces
the single configured path; the failure tracker becomes per-lane. `Decision` keeps
`{ allow: boolean; reason?: string }` — `reason` carries the rule type.

**Health body change.** The body gains `lanes[]`. Anything parsing today's flat body must be
updated. Nothing in this repo consumes it programmatically; flagged as accepted risk §21 R4.

**Complexity budget.** `AGENTS.md` caps ESLint `complexity: 10`. Rule dispatch goes through
a lookup object keyed by rule type; lane validation goes through a table of field checkers.

**Entity-type compatibility.** A lane whose rule set spans more than one type depends on
every delivery carrying each field those rules read. The label add/remove delivery
(`entity_type: "issue_label"`) is documented as carrying `data.label_ids` post-change
(`Doc/plane-webhook-ingestion.md:105-106`); whether that same delivery also carries
`state_id` and `updated_by_id` is **not** recorded anywhere in this repo. Under FR-109 such
a delivery is dropped by the rules whose fields are missing, and FR-119 names those fields
in the log, so the operator sees the mismatch on the first occurrence instead of inferring
it. Accepted risk §21 R10.

**Tests required** (vitest, coverage ≥ 85% lines/functions/branches/statements):
happy path per rule type; multi-value any-of; multi-rule all-of; empty rule set; missing
field with `field-absent` in the log; label-add and label-remove events; state change;
actor exclusion; multiple unsatisfied rules all named; unknown path; cross-lane secret
mismatch; per-lane failure isolation; stale-rule reporting; unsatisfiable-combination
reporting; duplicate destination rejected at startup; config validation failures;
legacy env fallback.

**Existing tests are the API contract.** The `AUTOAGENT-2` tests encode today's single-lane
behaviour. Changing one requires the requester's explicit "I UNDERSTAND — this is a breaking
change." acknowledgement. The `default`-lane compatibility requirement exists so that
changing them is not necessary.

---

## 18. Acceptance Criteria

| # | Criterion | Verified by |
| --- | --- | --- |
| AC-1 | A delivery satisfying every rule in its lane reaches that lane's OpenHands destination and is acknowledged downstream as today. | Unit test + one live lane |
| AC-2 | A delivery failing one or more rules creates no automation run anywhere, and the log names the lane and every rule type that was unsatisfied. | Unit test + log inspection |
| AC-2b | A delivery missing a rule's field is logged as `field-absent` for that rule and counted separately from value mismatches. | Unit test |
| AC-3 | A rule with several values passes on any single match; a lane with two rules passes only when both are satisfied. | Unit tests |
| AC-4 | A lane with no rules forwards everything, identical to pre-filtering behaviour. | Unit test + existing `AUTOAGENT-2` tests still passing unmodified |
| AC-5 | Two lanes configured together stay independent: each Plane webhook feeds only its own destination; changing one lane's rules never changes the other's outcomes. | Unit test + two live lanes |
| AC-6 | A rule drop returns success to Plane and does not move the lane's failure counter. | Unit test |
| AC-7 | A delivery unverifiable for its lane is refused before rules are evaluated and never reaches any destination. | Unit test |
| AC-8 | A lane whose OpenHands source is missing turns degraded while other lanes stay `ok`. | Unit test + deliberate misconfiguration |
| AC-9 | After ≥ `STARVE_AFTER` deliveries, a rule whose ids appeared in none of them is reported **stale**; a lane whose rules each matched but never together is reported **unsatisfiable**. Neither signal fires for a lane whose rules simply match rarely. | Unit tests (three cases) |
| AC-10 | Forwarded deliveries remain subject to OpenHands dedup: a Plane redelivery of the same `event_id` on the same lane creates no second run. | Live check against that lane's source row |
| AC-11 | Every log line names the lane; reading logs alone answers lane, rules, outcome, and destination. | Log review |
| AC-12 | With no `LANES_FILE`, today's env-only configuration starts one `default` lane and behaves as before. | Unit test + existing deployment |
| AC-13 | A malformed lanes file prevents startup with a message naming the lane and field. | Unit tests per validation rule |

---

## 19. Requirements Traceability

| FR | Origin |
| --- | --- |
| FR-101, FR-117 | intent §3 In-Scope ("Multiple lanes", "Per-lane credentials"); user decision D1 ("each lane has its own plane webhook pointing inbound and one OpenHands destination") |
| FR-102 | user decision D5 ("lanes declared in one config file") |
| FR-103 | Handler FR-001, extended per lane |
| FR-104, FR-105 | intent §4 Security (authenticity precedes conditions); Handler FR-002, FR-014 |
| FR-106 | Ticket bullets "filter by label / status / last updated by"; user decision D2 ("acting user") and D2b (any-of within a rule) |
| FR-107 | user decision D2a ("it must match all the rules to be passed on") |
| FR-108 | intent §3 ("an empty condition set passes everything on") |
| FR-109 | recommendation R6 — no requester input; rationale in §21 R6 |
| FR-110 | recommendation R7 — derived from `Doc/plane-webhook-ingestion.md` Shape A (`previous_attributes` present but not used) |
| FR-111, FR-112 | intent §3 "Deliberate drops"; Handler FR-008, FR-009, FR-016 |
| FR-113 | user decision D1; Handler FR-004, FR-006 |
| FR-114, FR-116 | user decision D4 ("per lane info"), D3 ("report it"), D11 (two signals, b+c) |
| FR-119 | user decision D10 ("a, but make sure to log missing fields") |
| FR-115 | intent §5 final acceptance criterion |
| FR-118 | intent §4 Backward compatibility |

---

## 20. Decisions and Assumptions

**Confirmed by the requester**

| ID | Decision | Rationale given |
| --- | --- | --- |
| D1 | Each lane has its own Plane webhook inbound and one OpenHands destination. | Verbatim: "each lane hos it's own plane webhook pointing inbound and one openHnads destiation" |
| D2a | Every configured rule must be satisfied for a delivery to be passed on. | Verbatim: "It must match all the rules to be passed on." |
| D2b | Within a rule, any single matching value satisfies it. | "a rule with serveral values would pass if any of the vlues match while each rule must have at least one match" |
| D2c | "Last updated by" means the **acting user** on the event, not a time window. | Verbatim: "it means acting user" |
| D3 | A lane whose rules match nothing is reported, not silent. | Chose option (a) |
| D4 | Failure counters and health reporting are per lane. | Chose "per lane info" |
| D5 | Lanes are declared in one configuration file. | Chose option (a) |
| D6a | Lanes are fully independent; no cross-lane arbitration. | Chose option (a) |
| D6b | Handler rules are the single source of truth for filtering. | Verbatim: "handler rules are source of truth" |
| D7 | Rules are configured by Plane **identifier**, not display name. | Chose option (a) in the spec question round |
| D8 | Rules are configuration fixed at startup; runtime management belongs to `AUTOAGENT-5`. | "they are configuration for now and will later be at runtime for AUTOAGENT-5" |
| D9 | An empty rule set forwards everything; existing dedup/debounce protections stay active. | "no rules would pass it on. The genearal debuouce things should still be active." |
| D10 | A missing field keeps failing its rule (fail-closed), **and** the missing field is named in the log. | Verbatim: "a, but make sure to log missing fields" |
| D11 | Starvation is reported as two signals — stale rule, and unsatisfiable combination — not a single "forwarded nothing" flag. | Chose "b+c" |
| D12 | Every unsatisfied rule type is named in the log, not the first one only. | Chose "b" |
| D13 | Two lanes may not share one OpenHands destination; startup validation forbids it. | Chose "forbid" |
| D14 | The same Plane **event** may be handled by several lanes; each lane remains a one-to-one Plane↔OpenHands pairing. | Verbatim: "the same event could be linked to multiple lanes (plane webhook->handler->openhands) but each lane is 1 to 1." |

**Recommendations (requester chose "use recommended" where offered)**

| ID | Recommendation | Why |
| --- | --- | --- |
| R6 | A rule whose field is absent or empty in the delivery is not satisfied → drop. | Fail-closed: a lane that cannot see the field it depends on cannot claim the field matched. |
| R7 | Rules match current values only; `previous_attributes` is ignored. | One rule set, one meaning. Matching history would make a lane's behaviour depend on which change happened, which the ticket does not ask for. |
| R8 | Lanes gate the `workitem.updated` subscription, including label add/remove (`entity_type: "issue_label"`) and state changes; comment events are not routed. | Same `event` value covers all of these; comment content is out of scope per intent §3. |
| R9 | Starvation is detected from handler-held counters, never by querying Plane. | intent §4 "Self-contained decisions". |
| R10 | Inbound paths readable (`/plane/<lane>`); authenticity from signature only. | Path obscurity is not a security control; readable paths make logs legible. |

**Assumptions**

| ID | Assumption | Basis | Risk if wrong |
| --- | --- | --- | --- |
| A1 | Plane supports multiple webhooks per workspace, each with its own `url`, `scopes`, and `secret_key`, and `url` is unique within the workspace. | Plane API v2 webhook object and "Webhooks in Plane work at the workspace level. A single webhook can subscribe to events from every project." | If only one webhook were allowed, lanes would have to share one inbound path and be distinguished by payload — a different design. Verified against Plane's own reference; low risk. |
| A2 | OpenHands accepts one `custom_webhooks` row per lane, keyed `(source, org_id)`, each with its own secret. | `Doc/plane-webhook-ingestion.md` §3 step 1 and the `(org_id, source, provider_event_id)` index | If a single source were forced, per-lane signing secrets and per-lane dedup scope collapse. |
| A3 | Lane count stays small (single digits). | The deployment is one developer's stack. | Large N multiplies Plane deliveries per event; §13 notes it. |
| A4 | The operator provisions each lane's OpenHands source with `event_id_expr` set. | Already true for today's source (`de0ef42e…`). | Silent loss of dedup for that lane — mitigated by AC-10 and §17. |
| A5 | Plane's `updated_by_id` identifies the acting user for `workitem.updated` deliveries, including label changes. | Shape A payload in `Doc/plane-webhook-ingestion.md` | If a delivery omits it, FR-109 drops the delivery — fail-closed, visible in logs. |

---

## 21. Accepted Risks

| # | Risk | Why accepted | Mitigation |
| --- | --- | --- | --- |
| R1 | The same Plane event reaches every lane subscribed to its scope, so one ticket change can drive more than one agent. | Requester confirmed this model (D14): "the same event could be linked to multiple lanes … but each lane is 1 to 1"; no cross-lane arbitration was asked for (D6a). | Per-lane counters and `matched`/`runs_created` make overlap visible; keeping rule sets disjoint is the operator's responsibility. |
| R2 | Plane-side `rich_filters`/PQL filters go unused, so Plane delivers events the handler will drop. | Handler is the single policy location (D6b); Plane's silent skip on unevaluable filters is a worse failure mode. | Plane filters remain available; the drop costs microseconds, not a round trip. |
| R3 | A deleted label or renamed state leaves a stale id, and the lane forwards nothing. | Detecting it requires either a Plane query (forbidden by intent §4) or a counter-based signal. | Two counter-based signals: **stale rule** and **unsatisfiable combination** (FR-116, AC-9). A lane that simply matches rarely is deliberately not flagged. |
| R4 | The health body changes shape (`lanes[]` added). | Per-lane information was explicitly requested (D4). | Nothing in this repo parses the body programmatically; the change is documented here. |
| R5 | Removing a lane's gating label produces a drop, not a forward — an operator might expect the removal to be an event worth acting on. | Rules match post-change values (R7); forwarding a "label removed" event would defeat the lane's purpose. | Documented in J4 and §7.3; the drop is logged with `dropped(rule:label)`. |
| R6 | A delivery missing the field a rule depends on is dropped, so a Plane payload change could silence a lane. | Fail-closed is safer than forwarding on unknown evidence. | `fieldAbsentDrops` plus the `field-absent` log outcome surface it on the first occurrence (FR-119). |
| R7 | `401`/`400` responses still count toward Plane's webhook-disabling rule (carried from Handler §21). | Unchanged behaviour; only misconfiguration or attack produces them. | Rule drops return success, so filtering itself cannot disable a lane. |
| R8 | A forwarded delivery lost to an upstream failure is unrecoverable — no queue, no replay. | Carried from Handler FR-012; at-most-once accepted there. | Per-lane degraded state plus the log line. |
| R9 | The lanes file holds 2N secrets in one place. | Requester chose one file (D5/D7). | Read-only mount, excluded from VCS and images, `.env.example` carries only the path. |
| R10 | It is unverified whether an `issue_label` delivery carries `state_id` and `updated_by_id`, so a multi-rule lane may drop the delivery that grants its gating label. | Requester chose fail-closed behaviour (D10) rather than per-field fail-open; the payload shape is not recorded in this repo. | FR-119 names the absent field on the first occurrence, so the operator can remove the incompatible rule from that lane; the shape can also be confirmed from a stored payload before implementation. |

---

Next step: `intent-to-spec` is complete for this feature. When you are ready to build, run
the `writing-plans` skill against this file.
```
