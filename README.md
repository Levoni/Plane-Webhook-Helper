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

Filter rules (AUTOAGENT-3), dedupe and debounce (AUTOAGENT-1/4) are not
implemented yet; they attach at the single decision seam in `src/decision.ts`.
