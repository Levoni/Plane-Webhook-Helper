# Plane → OpenHands automation: webhook data and ingestion

Scope: how a Plane (self-hosted) webhook reaches the automation service, what the
payload actually contains, and what the handler script receives. Verified against
this deployment (automation service `https://openhands.lsvelocity.org`, DB
`/home/openhands/.openhands/automation/automations.db`) on 2026-12-08.

> Status: the intermediary that will sit in front of this ingestion path is now
> built — see
> `Doc/12-8-2026_plane-openhands-webhook-handler/` (intent, Spec, PLAN and its
> execution log) and `src/` in this repository. Plane is not yet repointed at it;
> the cutover steps, including the OpenHands source-secret rotation, are in
> Spec.md §17.
>
> With lanes configured (`LANES_FILE`, see `README.md`), the one row per org
> below becomes one row per lane: each Plane webhook points at that lane's own
> inbound path (`/plane/gundle`, `/plane/ops`, …) and is verified with that
> lane's own secret before the handler re-signs the delivery for that lane's
> OpenHands destination. The payload shapes, the ingestion path, and everything
> this document records about Plane's side are unchanged by lanes.

## 1. The configured webhook

`custom_webhooks` row (one per org):

| Field              | Value                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------- |
| `id`               | `de0ef42ea91646829a7197476f42f787`                                                    |
| `name` / `source`  | `plane` / **`plane-selfhosted`**                                                      |
| `webhook_url`      | `https://openhands.lsvelocity.org/api/automation/v1/events/{org_id}/plane-selfhosted` |
| `org_id`           | `46d09c5c-7d7d-585f-8c37-a6b45a3de738`                                                |
| `event_key_expr`   | `event`                                                                               |
| `event_id_expr`    | `event_id`                                                                            |
| `signature_header` | `X-Plane-Signature`                                                                   |
| `signature_scheme` | `hmac_sha256_hex` (hex HMAC-SHA256 over the raw body)                                 |
| `admission_expr`   | `null`                                                                                |
| `acknowledgement`  | default (`EventResponse`)                                                             |

`event_id_expr` was added on 2026-12-08; before that Plane deliveries were stored
but **never deduplicated** (`provider_event_id` was `NULL` for all 7 stored events).

## 2. What Plane sends — two different payload shapes

Plane's `workitem.updated` subscription emits **two distinct payload versions**,
and both were observed in this deployment. Do not write a guard against only one.

### Shape A — "v2" envelope (the one that matches our trigger)

`event_key_expr = event` resolves to `workitem.updated`, so this is what the
automation trigger sees. Real stored example (`integration_events.id = 0ccc3e1c…`):

```json
{
  "version": "v2",
  "delivery_id": "033bae2a-52b5-47c0-804c-9c84df926d26",
  "event_id": "a9e9befa-dfa7-45af-b786-6156c30dad14",
  "entity_id": "709afc6a-4b8a-4b66-9c74-0c05a62ae19c",
  "entity_type": "issue",
  "event": "workitem.updated",
  "webhook_id": "66deb43f-518a-4d1e-a13b-ae42f799d03d",
  "workspace_id": "e1e4e926-c506-4542-8459-a4a128fdd09b",
  "data": {
    "id": "709afc6a-4b8a-4b66-9c74-0c05a62ae19c",
    "name": "connection test",
    "project_id": "36563f2b-b8d0-40dd-9511-ad776f387342",
    "workspace_id": "e1e4e926-c506-4542-8459-a4a128fdd09b",
    "state_id": "7f37e150-905d-4800-933b-517a0642203d",
    "state_group": "started",
    "label_ids": ["da2906b4-2183-48eb-b0d3-d445673f9940"],
    "assignee_ids": ["5718884f-b306-4c73-9799-9b4732abdeb7"],
    "min_label_name": "openhands",
    "created_by_id": "5718884f-b306-4c73-9799-9b4732abdeb7",
    "updated_by_id": "5718884f-b306-4c73-9799-9b4732abdeb7",
    "priority": "none",
    "priority_rank": 4,
    "sequence_id": 1,
    "sort_order": 65535,
    "created_at": "2026-12-05T22:37:26.546891+00:00",
    "updated_at": "2026-12-06T00:45:15.718232+00:00",
    "last_activity_at": "2026-12-06T00:45:15.713963+00:00",
    "description_json": {},
    "parent_id": null,
    "type_id": null,
    "estimate_point_id": null,
    "target_date": null,
    "start_date": "2026-12-05",
    "archived_at": null,
    "deleted_at": null,
    "completed_at": null,
    "is_draft": false
  },
  "previous_attributes": { "state_id": "a744efc0-fc73-446d-bee0-dca96fb3f922" }
}
```

Key consequences for guards:

- **`event_id` is the dedupe key** (`delivery_id` is a _separate_ id and is not
  what `event_id_expr` reads). Both are UUIDs; `event_id` is the stable event
  identity, `delivery_id` identifies one HTTP delivery attempt.
- **`data.label_ids` carries the full current label set** — a deterministic label
  guard is possible from the payload alone, no API round-trip needed.
- **`data.min_label_name`** is only the alphabetically-first label name; it is a
  convenience field, not a reliable label test.
- **`data.updated_by_id` / `data.created_by_id`** give the actor, which is what a
  bot-comment/bot-update filter needs. Known ids: `Levon` =
  `5718884f-b306-4c73-9799-9b4732abdeb7`, `Levon-Agent` =
  `1658d4fd-883a-48d0-9772-2130945bc2c2`.
- **`previous_attributes`** names only the fields that changed (e.g.
  `{"label_ids": [...]}` on a label add/remove, `{"state_id": ...}` on a state
  change). Useful for "only react to label changes".
- **`entity_type` varies**: label add/remove arrives with
  `entity_type: "issue_label"` and `data.label_ids` reflecting the post-change
  set; a normal field edit arrives with `entity_type: "issue"`. Same `event`
  value, so both hit the trigger.
- **Not in this shape**: comment bodies, descriptions in HTML, and comment
  events. Plane sends comments on separate event keys; a comment created by the
  agent is _not_ visible in a `workitem.updated` payload.

### Shape B — richer `{"event": "issue", "action": "updated"}` payload

Also observed (2 events, `matched_count = 0` because `event` resolves to `issue`,
which does not match `on = "workitem.updated"`). This shape is richer and easier
to filter:

> **2026-12-09:** the handler now holds Shape-B deliveries back as
> `unsupported-shape` — they are never forwarded, so OpenHands no longer sees the
> `matched = 0` case for them (`AUTOAGENT-4`, FR-122 / AC-123).

```json
{
  "event": "issue",
  "action": "updated",
  "data": {
    "id": "...",
    "labels": [{ "id": "...", "name": "test", "color": "#9900EF" }],
    "state": { "id": "...", "name": "Todo", "group": "unstarted" },
    "description_html": "...",
    "description_stripped": "...",
    "created_by": "...",
    "updated_by": "...",
    "project": "..."
  },
  "activity": {
    "field": "label_ids",
    "new_value": ["..."],
    "old_value": [],
    "actor": { "id": "...", "first_name": "Levon", "email": "...", "display_name": "levonswenson" },
    "new_identifier": "b5ac4004-..."
  },
  "triggered_via": null
}
```

It carries **label names** (not just ids) and a named **`activity.actor`**. If we
ever want a filter on label _name_ or actor _display name_, this is the shape
that supports it — but then the trigger's `on` must be `issue` (or `*`), not
`workitem.updated`. Treat Shape B as an alternate subscription format, not an
extra event: the same user action produced both shapes at different times, so
subscribing to both risks double-processing.

## 3. How the service ingests the delivery

Path: `POST /api/automation/v1/events/{org_id}/{source}`
(`openhands/automation/event_router.py` → `ingest.accept_event()`).

1. **Read raw body**, look up the `custom_webhooks` row for `(source, org_id)`.
   Missing row → `404 Unknown webhook source`.
2. **Verify HMAC**: `X-Plane-Signature` must equal the hex HMAC-SHA256 of the raw
   body under the webhook secret (`hmac_sha256_hex`). Missing header → `401
Missing signature header`; bad signature → `401 Invalid signature`. Note this
   scheme has **no timestamp/replay window** — replay protection comes only from
   step 3.
3. **Derive the delivery id**: `event_id_expr = event_id` is evaluated with
   JMESPath against the _verified_ body. Result must be a non-empty string ≤255
   chars, else `400 Invalid body delivery ID`.
4. **Admission policy** (`admission_expr`) — unset for Plane, so everything
   admitted. When set, a non-`true` result returns `403` and the event is never
   stored.
5. **Parse the event key**: `event_key_expr = event` → `workitem.updated`. An
   unparseable event is acknowledged with `matched = 0` (HTTP 200), not an error.
6. **Dedupe + record, in one transaction** (`ingest.accept_event`): an
   `INSERT … ON CONFLICT DO NOTHING` into `integration_events` on the partial
   unique index `(org_id, source, provider_event_id) WHERE provider_event_id IS
NOT NULL`. A Plane redelivery therefore inserts nothing, logs
   `Dropping duplicate plane-selfhosted event …`, and returns
   `{"received": true, "matched": 0, "runs_created": []}` with `duplicate = true`.
   **This is the only idempotency the platform gives us, and it only works
   because `event_id_expr` is now set.**
7. **Trigger matching** (`trigger_matcher.matches_trigger`): source equality →
   `on` pattern (`fnmatch`, so `workitem.*` works) → optional JMESPath `filter`
   evaluated against the raw payload. Our automation currently has
   `filter = null`, so **every** `workitem.updated` in the workspace matches.
8. **Run creation**: one `automation_runs` row per matched automation, with
   `trigger_source = 'event'`, `trigger_event_id = integration_events.id`, and
   the verbatim payload in `event_payload`. Because
   `destination = "dispatch_run"` and `subject_key_expr = null`,
   `subject_key` is `NULL` → **no subject serialization and no conversation
   reuse**: two events on the same ticket start two independent runs.
9. **Response**: `EventResponse{received, matched, runs_created[],
conversations_continued[]}`. Plane sees `200` even when nothing matched.

## 4. What the handler script actually receives

The dispatcher (`dispatcher._build_event_payload`) injects
`AUTOMATION_EVENT_PAYLOAD` as JSON:

```json
{
  "trigger": "event",
  "trigger_payload": { "type": "event", "source": "plane-selfhosted",
                       "on": "workitem.updated", "filter": null,
                       "destination": "dispatch_run",
                       "subject_key_expr": null, "wake_agent": true },
  "automation_id": "33d641de-5a2b-4add-b736-ecdbbe63839c",
  "automation_name": "OpenHands Labeled work change",
  "event": { "…the full Plane payload from section 2, verbatim…" }
}
```

So `payload["event"]["data"]["label_ids"]` and
`payload["event"]["data"]["updated_by_id"]` are available to a deterministic
guard without any Plane API call. Note the nesting: the provider payload sits
under `event`, not at the top level.

Related env vars available in the run: `AUTOMATION_ID`, `AUTOMATION_RUN_ID`,
`AUTOMATION_ORG_ID`, `AUTOMATION_TRIGGER_SOURCE` (`event` vs `manual`),
`AUTOMATION_TRIGGER_TYPE`, `AUTOMATION_EVENT_PAYLOAD`,
`AUTOMATION_CALLBACK_URL` (`/v1/runs/{run_id}/complete`),
`AUTOMATION_PHASE_URL` (`/v1/runs/{run_id}/phase`), `AUTOMATION_API_URL`,
`AUTOMATION_KV_TOKEN` (per-run JWT scoped to this automation),
`AGENT_SERVER_URL`, `SESSION_API_KEY`.

Manual `/dispatch` sends **no** `event` key at all — guard code must treat a
missing `event` as "manual run", not as a parse failure.

## 5. Guard-relevant capabilities already available

| Need                                         | Mechanism                                                                                                                                                 | Where                                                                                                           |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Event dedupe                                 | `event_id_expr` + partial unique index on `integration_events`                                                                                            | **already configured** (webhook `de0ef42e…`)                                                                    |
| Skip non-matching events before a run exists | trigger `filter` (JMESPath on payload) or webhook `admission_expr`                                                                                        | automation `trigger.filter` is currently `null`                                                                 |
| Debounce / per-ticket lock / bot filter      | KV store: `PUT /v1/kv/{key}?nx=true` → `201` created, `409 {"error":"key_exists"}` if taken; `GET /v1/kv/{key}` returns `updated_at` for the quiet period | handler script, using `AUTOMATION_KV_TOKEN` as `Authorization: Bearer` against `{AUTOMATION_API_URL}/v1/kv/...` |
| Serialize runs per ticket                    | `trigger.subject_key_expr` (sets `runs.subject_key`, pins `AUTOMATION_CONVERSATION_ID`, enables `continue_conversation` coalescing)                       | currently `null`                                                                                                |
| Report a skipped run                         | `POST {AUTOMATION_CALLBACK_URL}` with `{"status":"COMPLETED","run_id":…}` and **no** `conversation_id`                                                    | handler script — required on every exit path                                                                    |

The KV store is per-automation, encrypted at rest, and its writes are serialized
per automation (`automation_kv_meta` row lock), so `nx=true` is a correct
single-writer lock primitive across replicas.

## 6. Observed behaviour of the current automation

7 runs total, all `COMPLETED`, `subject_key` always `NULL`, `deferral_count` 0.
Five were event-triggered (`trigger_event_id` set), two manual. The label guard
is enforced only by the prompt: run `200e53b3…` recorded
`current_phase = "Guard label absent; ended run without changes"`, i.e. an LLM
conversation was started and burned tokens to decide "do nothing". Two
back-to-back events 1m42s apart (`00:10:21` and `00:12:40`) produced two
overlapping conversations on the same ticket — the concurrency case the new
guards must prevent.

## 7. The live Plane subscription, and what the guard reads

Recorded 2026-12-09 from the Plane instance (`plane_default` stack). This is the
subscription whose deliveries the handler receives — the handler never changes it
(AGENTS.md: Plane's subscription settings are carried over as-is).

| Setting        | Value                                                         |
| -------------- | ------------------------------------------------------------- |
| `version`      | `"v2"` — so every live delivery is a Shape-A envelope         |
| `scopes`       | `["workitem.updated", "workitem.created"]`                    |
| `rich_filters` | `{"assignee_id__in": "1658d4fd-883a-48d0-9772-2130945bc2c2"}` |

`1658d4fd-883a-48d0-9772-2130945bc2c2` is the OpenHands agent account, so the
only deliveries Plane sends are ones on tickets assigned to that agent. That is
also why `SUPPRESSED_ACCOUNT_IDS` defaults to it (§5 of the dedup spec).

**Fields the guard reads** (`src/identity.ts`):

| Identity | Field                                                                              | Why                                                                                                                                                          |
| -------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Ticket   | `data.id`                                                                          | **Not** `entity_id`: on an `issue_label` delivery `entity_id` is the **label** id, so keying on it would let one ticket be forwarded twice (FR-109 / AC-125) |
| Actor    | `data.updated_by_id`                                                               | For `workitem.created` only, `data.created_by_id` is used when `updated_by_id` is absent (FR-107)                                                            |
| Event    | `event_id` at the top level                                                        | Non-empty and ≤ 255 chars, measured on the **raw** value so it agrees with the `payload-warning` line; the stored key is trimmed (FR-123)                    |
| Envelope | `event` ∈ the two scopes, `entity_type` ∈ `issue`, `issue_label`, `data` an object | Anything else is `unsupported-shape` (FR-122)                                                                                                                |

The log's `work_item_id` field still comes from `entity_id` (`src/payload.ts`), so
on a label delivery it names the label. That is a display field only — guard
decisions key on `data.id`.

### Runbook: nothing is forwarding

Check `held.actor-suppressed` on `/healthz`. If it climbs on every delivery,
`SUPPRESSED_ACCOUNT_IDS` names an account that signs all of the traffic — most
often the human's own id pasted in place of the agent's. Startup validates that
every entry is a UUID, but nothing can tell an agent id from a human id, so a
mis-set list suppresses everything with no startup warning. Set the list to the
agent account only, or to empty to suppress nothing; `describeConfig` prints the
resolved list on the startup line.
