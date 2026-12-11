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

## Endpoints

| Method | Path       | Behaviour                                                                                                                                                 |
| ------ | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST` | `/plane`   | `202` accepted (even when the forward to OpenHands fails), `401` bad signature, `400` unparseable body, `413` over the size cap, `415` wrong content type |
| `GET`  | `/healthz` | always `200` with `{"status":"ok"\|"degraded","consecutive_forward_failures":n,"last_upstream_status":s,"guard":{...}}`                                   |

`degraded` appears after `FAILURE_THRESHOLD` consecutive forward failures. It
never makes the container unhealthy — a restart would reset the counter and hide
the misconfiguration it is meant to reveal.

The `guard` object counts what the dedup guard did since the process started:
`forwarded` (forwards that succeeded), `held` (one count per hold reason), and
`evictions` (seen entries dropped by `GUARD_MAX_ENTRIES`). Counters are
observability only — they never change `status`.

With lanes configured (`LANES_FILE`, see the Lanes section) there is one `POST`
path per lane instead of the single `/plane`, and `/healthz` gains a `lanes`
array with one entry per lane, in declaration order.

## Configuration

Set these in the environment (see `.env.example` and `compose/.env.example`):

| Variable                   | Default    | Purpose                                                                     |
| -------------------------- | ---------- | --------------------------------------------------------------------------- |
| `PORT`                     | —          | listen port (required)                                                      |
| `HOST`                     | `0.0.0.0`  | listen address                                                              |
| `WEBHOOK_PATH`             | `/plane`   | path Plane posts to                                                         |
| `HEALTH_PATH`              | `/healthz` | health path                                                                 |
| `OPENHANDS_URL`            | —          | absolute `http`/`https` URL of the OpenHands automation endpoint (required) |
| `PLANE_WEBHOOK_SECRET`     | —          | secret Plane signs with; verifies inbound (required)                        |
| `OPENHANDS_WEBHOOK_SECRET` | —          | secret the handler signs forwards with (required)                           |
| `FORWARD_TIMEOUT_MS`       | `5000`     | bounded timeout for the forward (max 30000)                                 |
| `MAX_BODY_BYTES`           | `1048576`  | request body cap, enforced before authentication (max 5242880)              |
| `FAILURE_THRESHOLD`        | `3`        | consecutive forward failures before `degraded`                              |
| `QUIET_WINDOW_MS`          | `60000`    | per-ticket window that holds back follow-on activity (`1000`–`600000`)      |
| `DEDUP_TTL_MS`             | `86400000` | how long an event identity is remembered (`60000`–`604800000`)              |
| `GUARD_MAX_ENTRIES`        | `10000`    | cap on remembered event identities, oldest evicted first (max 100000)       |
| `SUPPRESSED_ACCOUNT_IDS`   | agent id   | comma-separated account ids whose activity is held back                     |
| `LOG_LEVEL`                | `info`     | `info` or `debug`                                                           |
| `LOG_BODIES`               | `false`    | opt-in payload logging for local debugging                                  |

`SUPPRESSED_ACCOUNT_IDS` defaults to the OpenHands agent account
(`1658d4fd-883a-48d0-9772-2130945bc2c2`), so the agent's own writes on a ticket
it is working never re-trigger it. Set it to empty to suppress nothing.

`DEDUP_TTL_MS` must be at least `QUIET_WINDOW_MS`; a pair that violates this
stops startup with a message naming the setting.

## Lanes

A **lane** is one Plane-to-OpenHands pairing: an inbound path, the Plane secret
that verifies deliveries on that path, an OpenHands events URL, the secret used
to re-sign the forward, and a rule set (declaration order is presentation only —
rules are ANDed across types and ORed within one). Declare them in a JSON file
named by `LANES_FILE` (shape in `.env.example`). Without that variable the
service is the single pairing above, unchanged: one lane named `default` at
`WEBHOOK_PATH` with an empty rule set.

Per lane, the handler verifies Plane's signature with **that lane's** secret,
evaluates the rule set against the delivery, and forwards to **that lane's**
OpenHands destination. Rules are ANDed across types and ORed within a type:
a lane with a `label` rule and a `state` rule forwards only deliveries that
carry one of the lane's labels **and** one of the lane's states. A delivery
whose payload field is missing for a rule is dropped and logged with
`reason: 'rule-field-absent'` — it is not treated as a non-match, because a
missing field cannot prove the rule is satisfied.

Validation happens at startup, and the message names the lane and the field:

- `name`, `path` and `openhandsUrl` must each be unique across lanes — two
  lanes sharing one OpenHands destination would silently collapse, because
  OpenHands deduplicates on `(org_id, source, provider_event_id)`. Destination
  equality is judged after normalising host case, a trailing slash and percent-
  encoding, so `/events/org/x` and `/events/org/X/` are one destination.
- `path` must start with `/` and must not equal `HEALTH_PATH`. It is also a Fastify
  route pattern, so it must be a literal path: segments of letters, digits and
  `-._~` only (`:name`, `*`, `?`, `{}`, `()` would match paths no lane declared),
  and `.`/`..` segments are refused because Fastify normalises the request path,
  which leaves the lane unreachable at every spelling.
- Unknown keys in a lane record are refused. A misspelled `rules` key would leave
  the lane with no rules, and a lane with no rules forwards everything.
- `planeSecret` and `openHandsSecret` must be at least 16 characters.
- `openhandsUrl` must be an absolute `http`/`https` URL whose path contains
  `/events/`.
- at most one rule per type (`label`, `state`, `actor`), each with a non-empty
  array of Plane UUIDs.
- `starveAfter` is an optional per-lane integer (default 20): the number of
  deliveries the lane must see before a rule that matched none of them is reported
  `stale`. Set it low on a quiet lane to get the warning sooner; it must be a
  positive integer.

Each lane keeps its own dedup guard, quiet window, and counters, so one lane's
broken upstream cannot degrade another lane's counters or consume another lane's
dedup slots. `/healthz` reports that per lane:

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
      "guard": { "forwarded": 2, "held": {}, "evictions": 0 }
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
would forward work nobody asked for.

Nothing that reaches a log line carries a secret: startup logs each lane's
name, path, destination host, and rule shape (`describeLane`), never either
secret.

### One replica only

The guard keeps its state in process memory, so run exactly one replica
(`deploy.replicas: 1`, no horizontal scaling). A second replica would keep a
second window and forward the same ticket twice (FR-116).

The two secrets are independent: Plane's source secret in OpenHands is rotated
at cutover so a single value is not shared.

## Running

```bash
npm install
npm run dev            # local, tsx watch
npm run check          # lint + format check + coverage + audit
docker compose -f compose/plane-webhook-handler.yml up --build
```

The compose file runs the container read-only, with `cap_drop: ALL`, no
published ports, and joins Plane's docker network (`plane_default` — confirm the
name with `docker network ls`). Plane and OpenHands reach it by container DNS.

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

Dedupe and debounce (AUTOAGENT-1/4) and lane filtering with per-lane credentials
and counters (AUTOAGENT-3) are implemented. `src/rules.ts` evaluates a lane's
rule set, `src/guard.ts` decides whether a delivery is a duplicate, and
`src/lane-state.ts` counts what each lane did for `/healthz`.
