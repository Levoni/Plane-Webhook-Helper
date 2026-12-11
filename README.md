# Plane-Webhook-Helper

A small Node service that sits between a self-hosted Plane instance and a
self-hosted OpenHands automation endpoint, so Plane deliveries can be verified,
decoded and re-encoded before they reach OpenHands.

```
Plane ──(signed delivery)──▶ this handler ──(re-signed delivery)──▶ OpenHands
```

Plane points **only** at the handler. The handler verifies Plane's signature,
parses the payload, decides whether to forward it, forwards it to OpenHands
signed with OpenHands' own secret, and answers Plane with `202` as soon as the
delivery has been accepted.

Which Plane traffic goes to which OpenHands is a **lane**, and lanes are created
on the handler's own admin screen — not in a file, and not in Plane.

## Endpoints

| Method       | Path         | Behaviour                                                                                                                                                 |
| ------------ | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST`       | one per lane | `202` accepted (even when the forward to OpenHands fails), `401` bad signature, `400` unparseable body, `413` over the size cap, `415` wrong content type |
| `GET`        | `/healthz`   | always `200` with `{"status":"ok"\|"degraded","consecutive_forward_failures":n,"last_upstream_status":s,"guard":{...},"lanes":[...]}`                     |
| `GET`/`POST` | `/admin`     | the lane list, the create/edit form, and the delete action. No authentication — see [Security](#security)                                                 |

A delivery to a path no lane owns gets `404` with a body that names no lane, so
probing for configured lanes tells an attacker nothing.

`degraded` appears after `FAILURE_THRESHOLD` consecutive forward failures. It
never makes the container unhealthy — a restart would reset the counter and hide
the misconfiguration it is meant to reveal.

The `guard` object counts what the dedup guard did since the process started:
`forwarded` (forwards that succeeded), `held` (one count per hold reason), and
`evictions` (seen entries dropped by `GUARD_MAX_ENTRIES`). Counters are
observability only — they never change `status`.

## Configuration

Set these in the environment (see `.env.example` and `compose/.env.example`):

| Variable                  | Default            | Purpose                                                                          |
| ------------------------- | ------------------ | -------------------------------------------------------------------------------- |
| `PORT`                    | —                  | listen port (required)                                                           |
| `HOST`                    | `0.0.0.0`          | listen address                                                                   |
| `HEALTH_PATH`             | `/healthz`         | health path the container's `HEALTHCHECK` uses                                   |
| `ADMIN_PATH`              | `/admin`           | the configuration surface; may not equal `HEALTH_PATH`                           |
| `LANE_STORE_PATH`         | `/data/lanes.json` | the lane store: one versioned JSON document, on a volume                         |
| `PLANE_API_URL`           | —                  | Plane's base URL, for the condition pickers and drift detection                  |
| `PLANE_API_TOKEN`         | —                  | a **read-only** Plane API key; the handler never writes to Plane                 |
| `PLANE_WORKSPACE_SLUG`    | —                  | workspace the catalog reads                                                      |
| `PLANE_PROJECT_IDS`       | —                  | comma-separated project ids the pickers list and drift checks                    |
| `FORWARD_TIMEOUT_MS`      | `5000`             | bounded timeout for the forward (max 30000)                                      |
| `MAX_BODY_BYTES`          | `1048576`          | request body cap, enforced before authentication (max 5242880)                   |
| `FAILURE_THRESHOLD`       | `3`                | consecutive forward failures before `degraded`                                   |
| `QUIET_WINDOW_MS`         | `60000`            | per-ticket window that holds back follow-on activity (`1000`–`600000`)           |
| `DEDUP_TTL_MS`            | `86400000`         | how long an event identity is remembered (`60000`–`604800000`)                   |
| `GUARD_MAX_ENTRIES`       | `10000`            | cap on remembered event identities, oldest evicted first (max 100000)            |
| `SUPPRESSED_ACCOUNT_IDS`  | agent id           | comma-separated account ids whose activity is held back                          |
| `CATALOG_REFRESH_MS`      | `300000`           | how often the Plane catalog is re-read (`60000`–`3600000`)                       |
| `CATALOG_TIMEOUT_MS`      | `5000`             | how long one catalog read may take                                               |
| `STARVE_AFTER_DELIVERIES` | `20`               | deliveries a lane must see before a never-matching rule is reported (`1`–`1000`) |
| `LOG_LEVEL`               | `info`             | `info` or `debug`                                                                |
| `LOG_BODIES`              | `false`            | opt-in payload logging for local debugging                                       |

`SUPPRESSED_ACCOUNT_IDS` defaults to the OpenHands agent account
(`1658d4fd-883a-48d0-9772-2130945bc2c2`), so the agent's own writes on a ticket
it is working never re-trigger it. Set it to empty to suppress nothing.

`DEDUP_TTL_MS` must be at least `QUIET_WINDOW_MS`; a pair that violates this
stops startup with a message naming the setting.

There is no `LANES_FILE`, `WEBHOOK_PATH`, `OPENHANDS_URL`, `PLANE_WEBHOOK_SECRET`
or `OPENHANDS_WEBHOOK_SECRET`: every one of those is now per lane and lives in the
lane store.

## Lanes

A **lane** is one Plane-to-OpenHands pairing: an inbound path, the Plane secret
that verifies deliveries on that path, an OpenHands events URL, the secret used
to re-sign the forward, and a rule set. Create one at `/admin`, and Plane's
webhook for that project points at the lane's path.

The lane store (`LANE_STORE_PATH`) is the only source of truth for which lanes
exist. It is a versioned JSON document holding the secrets in plaintext, because
they have to be usable to verify an inbound signature and to sign an outbound
one — so the volume it lives on must be neither committed nor baked into an image.
An absent store is not an error: it is an empty deployment that forwards nothing
until the first lane is created.

Rules are ANDed across types and ORed within one: a lane with a `label` rule and
a `state` rule forwards only deliveries that carry one of the lane's labels
**and** one of the lane's states. A delivery whose payload field is missing for a
rule is dropped and logged with `reason: 'rule-field-absent'` — it is not treated
as a non-match, because a missing field cannot prove the rule is satisfied.

The condition pickers list Plane's real labels, states, and people, and the list
marks a lane whose saved conditions no longer exist in Plane (`drift`). Reading
Plane is a convenience, never a dependency: if the catalog is unreachable, every
lane still forwards, and the screen and `/healthz` say the conditions are
unverified rather than implying they were checked.

A save is validated with the same parser the store uses on read, so what the
screen accepts is exactly what a restart would read back. The message names the
field and the reason, and nothing is written:

- `name`, `path` and the OpenHands URL must each be unique across lanes — two
  lanes sharing one OpenHands destination would silently collapse, because
  OpenHands deduplicates on `(org_id, source, provider_event_id)`. Destination
  equality is judged after normalising host case, a trailing slash and percent-
  encoding, so `/events/org/x` and `/events/org/X/` are one destination.
- `path` must start with `/` and must be a literal path: segments of letters,
  digits and `-._~` only (`:name`, `*`, `?`, `{}`, `()` would match paths no lane
  declared), and `.`/`..` segments are refused because Fastify normalises the
  request path, which leaves the lane unreachable at every spelling. It must not
  collide with `HEALTH_PATH` or `ADMIN_PATH`.
- Unknown keys in a lane record are refused. A misspelled `rules` key would leave
  the lane with no rules, and a lane with no rules forwards everything.
- Both secrets must be at least 16 characters. The form never shows a secret, and
  leaving the field blank keeps the stored one.
- The OpenHands URL must be an absolute `http`/`https` URL whose path contains
  `/events/`.
- At most one rule per type (`label`, `state`, `actor`), each with a non-empty
  array of Plane ids, and at most 50 lanes, 20 ids per rule, and 200 ids per lane.

Each lane keeps its own dedup guard, quiet window, and counters, so one lane's
broken upstream cannot degrade another lane's counters or consume another lane's
dedup slots. Routing is resolved per request from the current lane set, so a lane
created, edited, or deleted on the screen takes effect on the next delivery — no
restart, and no window in which a path that was just deleted still forwards.

`/healthz` reports that per lane:

```json
{
  "status": "ok",
  "consecutive_forward_failures": 0,
  "last_upstream_status": 200,
  "guard": { "forwarded": 2, "held": { "quiet-window": 1 }, "evictions": 0 },
  "lanes": [
    {
      "name": "gundle",
      "state": "ok",
      "deliveries_seen": 3,
      "forwarded": 2,
      "dropped_by_rule": { "label": 1, "state": 0, "actor": 0 },
      "field_absent_drops": 0,
      "rule_signals": [{ "type": "label", "ids_seen": 3, "matched": 2 }],
      "consecutive_forward_failures": 0,
      "last_upstream_status": 200,
      "openhands_host": "openhands.lsvelocity.org",
      "guard": { "forwarded": 2, "held": {}, "evictions": 0 },
      "status": "ok",
      "unresolved_conditions": []
    }
  ]
}
```

The top-level keys keep their process-wide meaning (they come from the shared
failure tracker). A lane whose own counters cross `FAILURE_THRESHOLD` still
shows up as a top-level `"status": "degraded"`, so an operator does not have to
diff per-lane state to notice a broken lane. The converse is also possible: with
several lanes, interleaved failures can cross the threshold while no single lane
has, so `lanes[].state` — not the top-level status — is the authority on which
lane to fix. `lanes[].state` is one of:

| State           | Meaning                                                                  |
| --------------- | ------------------------------------------------------------------------ |
| `ok`            | nothing unusual since the process started                                |
| `degraded`      | `FAILURE_THRESHOLD` consecutive forwards failed on this lane             |
| `stale`         | a rule whose ids appear in none of the deliveries that carried the field |
| `unsatisfiable` | every rule has matched at least once, but no delivery satisfied them all |

`stale` and `unsatisfiable` are the two starvation signals: the lane is
forwarding nothing because the rule set does not fit what this Plane project
actually sends. They are reported, never acted on — auto-disabling a rule
would forward work nobody asked for. They need `STARVE_AFTER_DELIVERIES`
deliveries before they are trusted, which is why a lane that has seen three
deliveries does not yet report them.

`lanes[].status` answers a different question — whether the conditions the lane
saves still exist in Plane: `ok` (nothing to report, or the lane has no
conditions), `needs-attention` (a saved condition has been absent from two
consecutive complete catalog reads, so it was probably deleted or renamed in
Plane), or `unverified` (the catalog could not be read, so nothing was checked).
`unresolved_conditions` lists the ids that could not be resolved. The two keys
are deliberately different: `state` asks whether the rules ever match in
practice, `status` asks whether they still name something.

Nothing that reaches a log line carries a secret: startup logs each lane's name,
path, destination host, and rule shape (`describeLane`), never either secret.

## Security

The admin screen has **no authentication**, by decision: it is reachable from
containers on the shared Docker network and is never published to a host port.
Every form carries a single-use token, which stops a cross-site request from
changing configuration — that token is CSRF defence, not authentication. A lane
created by someone who can reach the screen forwards real ticket data to a URL
they choose, so network reach is the trust boundary.

The lane store holds both signing secrets in plaintext. Keep it on a volume that
is not committed and not baked into an image, and back it up with the rest of the
deployment. The read-only Plane API token is a secret with the same handling.

## Running

```bash
npm install
npm run dev            # local, tsx watch
npm run check          # lint + format check + coverage + audit
docker compose -f compose/plane-webhook-handler.yml up --build
```

Then open `http://<host>:8080/admin` from a container on the shared network (or
`http://localhost:8080/admin` when running locally) and create the first lane.
Nothing is forwarded until you do, and each lane's path is what Plane's webhook
for that project must point at.

The compose file runs the container read-only, with `cap_drop: ALL`, no published
ports, a `lane-store` volume mounted at `/data`, and joins Plane's docker network
(`plane_default` — confirm the name with `docker network ls`). Plane and OpenHands
reach it by container DNS.

### One replica only

The guard keeps its state in process memory, so run exactly one replica
(`deploy.replicas: 1`, no horizontal scaling). A second replica would keep a
second window and forward the same ticket twice (FR-116).

The two secrets are independent: Plane's source secret in OpenHands is rotated
at cutover so a single value is not shared.

## Documentation

- `Doc/12-8-2026_plane-openhands-webhook-handler/intent.md` — product intent
- `Doc/12-8-2026_plane-openhands-webhook-handler/Spec.md` — specification, acceptance criteria, accepted risks
- `Doc/12-8-2026_plane-openhands-webhook-handler/PLAN.md` — implementation plan and execution log
- `Doc/plane-webhook-ingestion.md` — how OpenHands ingests Plane webhooks
- `Doc/12-9-2026_webhook-handler-deduplication/Spec.md` — dedupe and debounce
  (AUTOAGENT-1/4), as shipped
- `Doc/12-10-2026_webhook-handler-filtering/Spec.md` — lanes, rules, and per-lane
  counters (AUTOAGENT-3)
- `Doc/12-10-2026_webhook-handler-filtering/PLAN.md` — implementation plan and
  execution log
- `Doc/12-11-2026_lane-admin-ui/Spec.md` — the admin screen, the lane store, and
  the Plane catalog (AUTOAGENT-5)
- `Doc/12-11-2026_lane-admin-ui/PLAN.md` — implementation plan and execution log

Dedupe and debounce (AUTOAGENT-1/4), lane filtering with per-lane credentials and
counters (AUTOAGENT-3), and the admin screen that configures them (AUTOAGENT-5)
are implemented. `src/lanes.ts` validates a lane, `src/lane-store.ts` is the
document on disk, `src/lane-registry.ts` swaps the running lane set,
`src/catalog.ts` reads Plane's conditions, `src/admin/` is the screen,
`src/rules.ts` evaluates a lane's rule set, `src/guard.ts` decides whether a
delivery is a duplicate, and `src/lane-state.ts` counts what each lane did for
`/healthz`.
