# Spec: Lane Administration UI

Source intent: `Doc/12-11-2026_lane-admin-ui/intent.md` (Plane `AUTOAGENT-5`).
Continues `AUTOAGENT-2` (handler), `AUTOAGENT-3` (lanes + rules, `Doc/12-10-2026_webhook-handler-filtering/Spec.md`),
and `AUTOAGENT-4` (dedup/quiet-window guard, `Doc/12-9-2026_webhook-handler-deduplication/Spec.md`), all merged to `main` at `0691899`.

Requirement ids in this document are local to it (`FR-2xx`, `AC-2xx`). `FR-0xx` refers to the
`AUTOAGENT-2` spec, `FR-1xx` to the `AUTOAGENT-3` and `AUTOAGENT-4` specs as cited.

---

## 1. Overview

The handler today receives, authenticates, filters, guards, and forwards Plane deliveries. What it
cannot do is be **configured while it runs**. A lane — one Plane webhook path, one OpenHands
destination, two secrets, and a set of label/state/actor conditions — exists only if it was written
into a JSON file before the process started (`src/lanes.ts:296` `loadLanes`), and its conditions are
lists of bare Plane UUIDs that mean nothing on screen.

This feature adds a small administration screen served by the handler itself, on the private network,
where the operator can create, edit, and delete lanes; choose conditions by the names they already use
for their work; and have the change apply to the next delivery without a restart. Lane definitions
move from a hand-edited file into a store the handler owns.

One outcome the intent adds that the current code cannot express: a lane whose saved condition no
longer refers to something that exists in Plane is **marked and stops forwarding**. Today a deleted
label simply never matches, which is indistinguishable from a rule that was always too narrow
(`src/lane-state.ts:65` `staleRules()` reports starvation, not non-existence).

## 2. Goals

- **G1** — The operator can create, change, and remove a lane from a screen, and the next delivery
  behaves accordingly. No file editing, no restart, no redeploy.
- **G2** — Conditions are expressed in Plane's own names. The operator never types or reads a UUID.
- **G3** — Lane definitions survive restarts and are held in one place the handler owns.
- **G4** — A lane that can no longer do what it says is visibly marked and forwards nothing, rather
  than quietly doing nothing forever.
- **G5** — Configuration changes never interrupt deliveries that are already in flight, and never
  affect a lane the operator did not touch.
- **G6** — The delivery path stays exactly as reliable and as fast as it is now. Administration is a
  side door, not a dependency of forwarding.

## 3. Non-Goals

- **No view of what happened to deliveries.** No recent-activity list, no per-lane counters on
  screen, no search. Logs remain the only diagnostic surface; a later ticket owns any such view.
- **No automation of the Plane or OpenHands side.** The operator creates the Plane webhook and the
  OpenHands source row by hand. The screen only tells them the values to use.
- **No new condition types** beyond label, state, and acting account (`AUTOAGENT-3` §3).
- **No fan-out** — one delivery, at most one destination.
- **No storage, queueing, retry, or replay** of dropped deliveries.
- **No accounts, roles, logins, or an audit trail of who edited what.** One operator.
- **No editing of service-wide settings** (ports, timeouts, body caps, quiet window, dedup TTL,
  failure threshold, starve window, log level) from the screen.
- **No multi-workspace or multi-tenant support**, and no general-purpose webhook platform.

## 4. Users and Personas

| Persona                                 | Needs                                                                                                                                 | Permissions                                           | Notes                                                                                                                                           |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **Lane administrator** (primary)        | Create/edit/delete lanes; pick conditions by name; see each lane's status; get the values needed for the manual Plane/OpenHands steps | Full control of lane configuration, including secrets | The same person who operates both self-hosted instances. Works from the local network. Reaches the screen only from inside the private network. |
| **Plane workspace members** (secondary) | Unaffected during normal work; what the screen configures decides when the agent runs on their work                                   | None                                                  | They generate the events.                                                                                                                       |
| **The automation agent** (secondary)    | Not to be triggered by its own activity; not to be starved by a lane that silently stopped matching                                   | None                                                  | A lane stuck in "needs attention" is invisible to it — hence the marking requirement.                                                           |

## 5. User Experience

### 5.1 First boot with an empty store

- **Starting condition:** a new container with an empty or absent store.
- **System response:** the service starts normally, serves the health endpoint, and has **no lanes**.
  It forwards nothing. The screen shows an empty state that says so plainly and offers to add the
  first lane.
- **Result:** the operator creates their first lane and automation begins.
- **Edge case:** this is a deliberate change from the current deployment, which builds a lane from
  environment variables. See §17 for the cutover.

### 5.2 Creating a lane

- **Starting condition:** the operator opens the screen and chooses to add a lane.
- **User action:** they supply a name, the inbound path Plane will post to, the OpenHands destination
  URL, the two secrets, and the conditions — each condition chosen from a picker listing the
  workspace's current labels, states, or users by name. A condition may hold several values; any one
  match satisfies it. They may add at most one condition per kind.
- **System response:** on save, the definition is validated. If it is not workable, the save is
  refused, the screen names the field and the reason, and nothing about the running configuration
  changes. If it is workable, the lane is stored and immediately live.
- **Result:** the screen then shows the values needed to finish the manual setup: the full inbound
  address to paste into Plane, and the destination the lane forwards to.
- **Edge cases:**
  - A path already used by another lane, by the health endpoint, or by the admin screen is refused.
  - A destination already used by another lane is refused — two lanes pointing at one OpenHands
    destination silently dedup each other's events (`AUTOAGENT-3` §16).
  - A secret shorter than 16 characters is refused as almost certainly a placeholder.
  - A lane saved with no conditions forwards everything, exactly as the pre-filtering handler does.
  - If the Plane catalog cannot be read, the condition pickers are unavailable and the screen says
    why. The other fields remain editable, and existing lanes keep working.

### 5.3 Editing a lane

- The operator changes conditions, the destination, the path, or replaces a secret, and saves.
- Deliveries arriving **after the save completes** follow the new definition. Deliveries already being
  processed finish under the definition they were accepted with.
- **Renaming a lane changes nothing but its name.** The lane keeps its identity and therefore its
  dedup, quiet-window, and counter state, so an event Plane retries after a rename is still recognised
  as a duplicate.
- **Changing the inbound path breaks the Plane webhook.** The old path starts answering `404` and Plane
  keeps posting to it. The screen says so on save and re-shows the new address to paste.
- The screen shows when a lane was last changed, so an operator with two tabs open can notice.
- **Concurrent edits:** last write wins. There is no locking and no merge.

### 5.4 Deleting a lane

- The operator chooses delete and is asked to confirm, with an explicit reminder to remove the
  matching Plane webhook.
- After deletion the lane's inbound path answers `404 unknown-path`, as any unknown path does today.
  The screen does not soften that: a Plane webhook pointing at a deleted lane is a mistake the
  operator should see.
- Deletion is not reversible from the screen.

### 5.5 Secrets

- Secrets are entered once. After saving, the screen never shows the value again — not in full, not
  masked-with-recoverable-content. It shows only whether one is set.
- Replacing a secret is an explicit action: enter a new value, save.
- An edit that leaves the secret field blank means "keep what is there", not "clear it".

### 5.6 A condition that no longer exists in Plane

- **Starting condition:** a lane requires the label `needs-review`; someone deletes or renames that
  label in Plane.
- **System response:** the lane is marked **needs attention**, naming the condition and the value that
  can no longer be resolved, once that value has been absent from **two consecutive complete catalog
  refreshes**. From that moment the lane forwards nothing; each affected delivery is acknowledged to
  Plane as a deliberate drop and logged with its own reason.
- **Why two refreshes:** a single refresh that is incomplete — one of the three collections failed, a
  response was truncated, a read timed out part-way — must never be read as "this label was deleted".
  A refresh that is not complete counts as a failed refresh: the last-known catalog is kept, affected
  lanes are marked unverified, and no lane is marked needs attention on the strength of it.
- **Recovery:** the operator opens the screen, sees the marking, and re-picks the condition. The lane
  returns to normal on save.
- **Alternative path:** if Plane's API cannot be read at all, the last-known catalog is kept, the lane
  keeps matching, and the lane is marked **unverified** instead. A read outage must not stop
  automation.

### 5.7 Error and recovery states

| State                                                                                                     | What the operator sees                                                                                            | What the handler does with deliveries                                                       |
| --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Catalog unavailable (bad token, Plane down, timeout)                                                      | "Workspace list unavailable — showing the last known values" plus the reason; pickers disabled for new conditions | Unchanged: lanes keep matching on their saved ids; affected lanes marked unverified         |
| Catalog read succeeds but is incomplete (a collection failed, a response was truncated)                   | Treated exactly as an unavailable catalog                                                                         | Same: last-known values kept, matching continues, no lane is marked needs attention from it |
| No catalog has ever been read                                                                             | Same message; pickers empty                                                                                       | Lanes keep matching on their saved ids; marked unverified                                   |
| Save refused                                                                                              | Field-level reason; the form keeps what was typed                                                                 | Nothing changes                                                                             |
| Form submitted without the current form token (stale tab, or another web page posting to the LAN address) | The save is refused and the screen is redrawn with a fresh token                                                  | Nothing changes                                                                             |
| Store write fails                                                                                         | The save is reported as failed                                                                                    | The previous configuration stays in force                                                   |
| Store unreadable at startup                                                                               | Process exits with a message naming the store path                                                                | Nothing runs — same fail-fast rule as today                                                 |

## 6. Functional Requirements

### Configuration and lifecycle

| ID     | Requirement                                                                                                                                                                                                                    |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| FR-201 | Serve an administration screen from the same process and listener as the webhook endpoints, under a configurable path (default `/admin`), reachable only from the private network.                                             |
| FR-202 | Hold lane definitions in a persistent store owned by the handler. The store is the single source of truth for which lanes exist.                                                                                               |
| FR-203 | Start with an empty store when none exists. An empty store means no lanes: the service starts, serves health, and forwards nothing.                                                                                            |
| FR-204 | Load the store at startup and apply it without requiring a restart for any later change.                                                                                                                                       |
| FR-205 | Remove `LANES_FILE` and the four lane-defining environment variables (`WEBHOOK_PATH`, `PLANE_WEBHOOK_SECRET`, `OPENHANDS_URL`, `OPENHANDS_WEBHOOK_SECRET`) from the configuration surface. This is a breaking change; see §17. |
| FR-206 | List every lane on the screen with its name, inbound path, destination host, conditions by name, whether each secret is set, its status, and when it was last changed.                                                         |
| FR-207 | Support create, edit, and delete of a lane. Delete requires an explicit confirmation that names the Plane-webhook cleanup.                                                                                                     |
| FR-208 | Apply a saved create, edit, or delete to deliveries arriving after the save completes, with no restart.                                                                                                                        |
| FR-209 | After a lane is deleted, its inbound path answers `404 unknown-path`, identical to any other unknown path.                                                                                                                     |

### Validation

| ID     | Requirement                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| FR-210 | Validate a lane at save time with the rules `AUTOAGENT-3` applies at startup: unique non-empty name; inbound path unique, literal (no Fastify route syntax, no `.`/`..` segments), not colliding with the health path or the admin path; both secrets non-empty and at least 16 characters; destination an absolute `http`/`https` URL matching the OpenHands events shape; destination unique across lanes; at most one condition per kind; condition values are Plane identifiers. |
| FR-211 | A refused save changes nothing about the running configuration or the store, and reports a message naming the field and the reason.                                                                                                                                                                                                                                                                                                                                                  |
| FR-212 | Cap the length of every operator-supplied string (name, path, URL, secret) and refuse anything over the cap.                                                                                                                                                                                                                                                                                                                                                                         |
| FR-236 | Require, on every configuration-changing submission, a random value issued to that browser when the screen was rendered and held only in process memory. A submission without the current value is refused with no change, and the screen is re-rendered with a fresh value. Accept configuration-changing submissions only with the content type the screen itself uses.                                                                                                            |

### Conditions and the Plane catalog

| ID     | Requirement                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-213 | Read the workspace's labels, states, and users from Plane's API using an operator-provided base URL and token, and present them in the pickers by display name. The operator never supplies an identifier by hand.                                                                                                                                                                                            |
| FR-214 | Store each condition as the underlying Plane identifiers, exactly as `AUTOAGENT-3` does, and resolve display names from the catalog only for presentation.                                                                                                                                                                                                                                                    |
| FR-215 | Cache the catalog in memory, refresh it on a configurable interval (default 5 minutes), and refresh it when the screen is opened.                                                                                                                                                                                                                                                                             |
| FR-216 | Bound every catalog read with a timeout (default 5 s) and a response-size cap. A catalog read must never crash the process, block a delivery, or hold the event loop past its bound.                                                                                                                                                                                                                          |
| FR-217 | Treat a catalog refresh as **complete** only when every collection it reads (labels, states, users) returned successfully and in full; any other outcome is a failed refresh. When a condition's identifier is absent from the catalog in **two consecutive complete refreshes**, mark its lane **needs attention**, naming the condition kind and the unresolvable value, and forward nothing for that lane. |
| FR-218 | Acknowledge a delivery dropped by an unresolved condition to Plane as a deliberate drop (`202 {accepted:true}`), and log it with a reason distinct from `rule-unsatisfied` and `rule-field-absent`.                                                                                                                                                                                                           |
| FR-219 | When a catalog refresh fails or is incomplete, keep the last-known catalog, keep matching on saved identifiers, mark affected lanes **unverified**, and never mark a lane needs attention on the strength of that refresh. Never fail closed on a read outage.                                                                                                                                                |
| FR-220 | Clear the needs-attention marking when the condition is corrected and saved.                                                                                                                                                                                                                                                                                                                                  |
| FR-221 | Make no Plane API call while handling a delivery. The decision step stays synchronous and side-effect free (`AUTOAGENT-4` FR-118).                                                                                                                                                                                                                                                                            |
| FR-233 | Give every lane a stable internal identifier assigned when it is created, distinct from its display name and inbound path. Renaming a lane preserves that identifier and therefore the lane's live guard, dedup, quiet-window, and counter state.                                                                                                                                                             |
| FR-234 | Apply the deployment's starve threshold to every lane, including lanes created in the screen; it is not a per-lane field on the form.                                                                                                                                                                                                                                                                         |
| FR-235 | When a save changes a lane's inbound path, warn the operator that the Plane webhook must be pointed at the new address, and re-show the new address.                                                                                                                                                                                                                                                          |

### Isolation and continuity

| ID     | Requirement                                                                                                                                                                                                                                               |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-222 | Swap the lane set atomically. A delivery in progress completes against the lane definition it was accepted with; a later delivery sees the new one. No delivery sees a half-applied edit.                                                                 |
| FR-223 | Keep the delivery decision order unchanged: authentication → parse → conditions → guard → forward (`src/app.ts:236`). Conditions still run before the guard, so a filtered delivery consumes no dedup slot or quiet window (`AUTOAGENT-3` FR-113/FR-114). |
| FR-224 | Keep condition semantics unchanged: all conditions in a lane must be satisfied; a condition with several values is satisfied by any one; an empty condition set forwards everything.                                                                      |
| FR-225 | Keep the delivery path independent of the screen and the store: if the screen is unreachable or the store is unwritable, deliveries continue under the configuration already loaded.                                                                      |
| FR-226 | Keep guard and dedup state in process memory only, reset by a restart, exactly as `AUTOAGENT-4` FR-116 specifies. Persisting lanes does not persist dedup state.                                                                                          |

### Secrets, logging, and health

| ID     | Requirement                                                                                                                                                                                                       |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-227 | Never render a stored secret in the screen after it has been saved, and never accept an empty submission as a request to clear one.                                                                               |
| FR-228 | Keep secrets out of logs, the health body, and any error message (`AUTOAGENT-3` FR-125).                                                                                                                          |
| FR-229 | Record one log line per successful configuration change: the action, the lane name, what changed in kind (e.g. `rules`, `destination`, `path`, `secret-replaced`), and never a secret value.                      |
| FR-230 | Log at startup the store path and the number of lanes loaded, and log each catalog refresh outcome that is not a success.                                                                                         |
| FR-231 | Include lane status in the existing health body, extending the per-lane object already returned (`src/app.ts:214` `laneHealth`) so a lane in needs-attention or unverified state is visible without reading logs. |

### Setup assistance

| ID     | Requirement                                                                                                                                                                                               |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| FR-232 | Show, for a saved lane, the inbound address to enter in Plane and the destination it forwards to, plus a reminder that the Plane webhook needs its own secret and the OpenHands source row needs its own. |

## 7. Product Behavior

### 7.1 Lane status

A lane carries one status, evaluated from the current catalog:

| Status            | Meaning                                                                       | Effect on forwarding         |
| ----------------- | ----------------------------------------------------------------------------- | ---------------------------- |
| `ok`              | Every condition resolves against a known-good catalog                         | Normal                       |
| `needs-attention` | A condition identifier has been absent from two consecutive complete catalogs | **Forwards nothing**         |
| `unverified`      | The catalog could not be refreshed completely, so resolution is unknown       | Normal, on saved identifiers |

This status is separate from the starvation verdicts already computed in `src/lane-state.ts:78`
(`stale`, `unsatisfiable`), which are about rules that never match in practice. Those keep their
meaning and their counters; the new status is about identifiers that no longer exist. The two must not
share a name in code or in the health body.

### 7.2 Validation and defaults

| Item                     | Rule                                                                                                               | Default                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| Lane name                | Non-empty, unique, ≤ 80 characters                                                                                 | —                                             |
| Inbound path             | Literal path alphabet as `AUTOAGENT-3` `LANE_PATH_PATTERN`; unique; not the health or admin path; ≤ 100 characters | —                                             |
| Plane secret             | Non-empty, ≥ 16 characters, ≤ 256                                                                                  | —                                             |
| OpenHands secret         | Non-empty, ≥ 16 characters, ≤ 256                                                                                  | —                                             |
| Destination URL          | Absolute `http`/`https`, path contains `/events/`, unique across lanes                                             | —                                             |
| Conditions               | 0–3, at most one per kind, each holding 1–50 identifiers                                                           | none (forwards everything)                    |
| Starve threshold         | Positive integer, 1–1000, deployment-wide (FR-234)                                                                 | 20 (`src/lanes.ts:41` `DEFAULT_STARVE_AFTER`) |
| Catalog refresh interval | 60 s – 3600 s                                                                                                      | 300 s                                         |
| Catalog read timeout     | 100 ms – 30 s                                                                                                      | 5 s                                           |
| Admin path               | Literal path, not the health path, not a lane path                                                                 | `/admin`                                      |

### 7.3 Timing, ordering, idempotency, reversibility

- **Timing:** a save is live for the next delivery that arrives after the store write and the lane-set
  swap complete. There is no propagation delay to reason about.
- **Ordering:** unchanged seven-step decision order (`AUTOAGENT-4` FR-111), with conditions before the
  guard (`AUTOAGENT-3` FR-113).
- **Idempotency:** saving a lane with identical content is a no-op in effect; it still counts as a
  change for the last-modified timestamp.
- **Reversibility:** edits are reversible by editing back. Deletion is not reversible from the screen.
- **Concurrency:** one operator, last write wins, no locking, no merge, no conflict prompt.

### 7.4 Business rules

- Conditions decide what to do with a genuine delivery; they never decide whether to trust one.
  Authentication stays first and unchanged (`AUTOAGENT-3` §4).
- A lane that cannot resolve a condition fails **closed** — silence over guessing.
- A catalog that cannot be read fails **open** — a read outage must not stop automation.
- Anyone who can reach the screen is a full administrator of the integration.

## 8. Data Model

| Entity                     | Attributes                                                                                                                                                                                        | Owner             | Lifecycle                                                                      | Sensitivity                            |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------ | -------------------------------------- |
| **Lane**                   | internal identifier (assigned at creation, never reused), name, inbound path, Plane verification secret, OpenHands destination, OpenHands signing secret, conditions, created at, last changed at | Handler store     | Created/changed/deleted from the screen; loaded at startup; live until changed | **High** — two secrets                 |
| **Condition** (was "rule") | kind ∈ {label, state, actor}, set of Plane identifiers                                                                                                                                            | Lane              | Same as its lane                                                               | Low as values; high by association     |
| **Catalog snapshot**       | labels, states, users as (identifier, display name); fetched-at timestamp; last-success timestamp                                                                                                 | Handler memory    | Replaced on each successful refresh; kept across failures                      | Low — names and ids, no ticket content |
| **Lane counters**          | unchanged from `AUTOAGENT-3`                                                                                                                                                                      | Handler memory    | Per process start                                                              | Low                                    |
| **Store file**             | the lane list, plus a schema version                                                                                                                                                              | Disk, on a volume | Written atomically on each accepted change                                     | **High**                               |

Relationships: one lane → 0–3 conditions, at most one per kind; one lane → exactly one inbound path
and one destination; one delivery → exactly one lane, the one whose path it arrived on.

The internal identifier is what ties a lane to its live in-memory state (guard, counters). Name and path
are attributes that may change; the identifier may not, and a deleted identifier is never reused.

**Store file.** Conceptually a versioned document holding the lane list. Written atomically — the new
content is validated, written aside, then moved into place — so a crash mid-write cannot leave a
half-written store. A store that cannot be parsed or fails validation at startup prevents startup with
a message naming the path, matching the existing fail-fast rule. The file must live on a volume: a
container replaced from an image starts with an empty store.

No database is required. No migration of any existing hand-written lanes file is performed.

## 9. Integrations and Dependencies

| Dependency                           | Purpose                                                                                | Direction                                    | Information exchanged              | Constraints                                                                                                                                                                                                                                                                                        | Failure behaviour                                                                                  |
| ------------------------------------ | -------------------------------------------------------------------------------------- | -------------------------------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| **Plane REST API** (new)             | Read the workspace's labels, states, and users for the pickers and for drift detection | Handler → Plane, periodic and on screen open | Identifier + display name per item | Requires `PLANE_API_URL`, a read token `PLANE_API_TOKEN`, `PLANE_WORKSPACE_SLUG`, and `PLANE_PROJECT_IDS`; `X-API-Key` header; labels and states are **project-scoped** and paginated, members are workspace-scoped and unpaged; reached over the private docker network; bounded timeout and size | Never affects deliveries. Last-known catalog kept; lanes marked unverified; refresh failure logged |
| **Plane webhooks** (unchanged)       | Deliver events                                                                         | Plane → handler                              | Signed delivery                    | One webhook per lane, each with its own secret; operator creates them by hand                                                                                                                                                                                                                      | Unchanged                                                                                          |
| **OpenHands automation** (unchanged) | Destination                                                                            | Handler → OpenHands                          | Re-signed delivery                 | One source row per lane, distinct source name, own secret                                                                                                                                                                                                                                          | Unchanged                                                                                          |
| **Container volume** (new)           | Hold the store across container replacement                                            | Handler ↔ filesystem                         | The store file                     | Must be mounted; must not be baked into the image or pushed anywhere                                                                                                                                                                                                                               | Unwritable store → save fails, operator told, running configuration unchanged                      |
| **Existing handler code**            | Delivery path                                                                          | —                                            | —                                  | `src/signature.ts`, `src/forwarder.ts`, `src/guard.ts` unchanged in behaviour                                                                                                                                                                                                                      | —                                                                                                  |

## 10. Technical Architecture

- **One process, one listener.** The administration screen, the health endpoint, and every lane path
  are served by the same Fastify instance that serves deliveries today. No second service, no second
  port, no separate frontend deployment.
- **Lane routing becomes request-time, not startup-time.** Today each lane's route is registered when
  the app is built (`src/app.ts:96`). For lanes to change at runtime, the accepted set of lane paths
  and the definition attached to each must be resolved from the current lane set while the request is
  being handled, while keeping the observable contract identical: unknown path → `404 unknown-path`,
  non-`POST` on a lane path → `405 method-not-allowed`, oversized body → `413` before authentication.
- **Lane registry.** An in-memory, immutable snapshot of the lane set plus each lane's live state
  (its guard and its counters, `src/app.ts:150` `laneRuntime`). A save builds a new snapshot and
  swaps it in one assignment. Requests already in flight keep the snapshot they resolved. Live state is
  keyed by the lane's internal identifier: a new lane starts with empty guard and counters, and any
  edit to an existing lane — conditions, destination, path, name, secrets — keeps them, because that
  state belongs to the ticket traffic the lane has seen, not to the definition currently on screen.
- **Store.** A versioned document on a volume, read at startup, rewritten atomically on each accepted
  change. Validation on read and on write. Secrets are stored as given — they must be usable to verify
  and to sign, so they cannot be hashed.
- **Catalog service.** Fetches labels, states, and users with the operator's token, keeps the last
  successful snapshot, refreshes on an interval and on screen open, and answers the question "does
  this identifier still exist?" for the drift check. It never participates in a delivery.
- **Administration surface.** Server-rendered HTML with plain form submissions, plus the lane list and
  status. No separate build step and no client-side application bundle.
- **Deployment.** Same single container, now with one volume for the store and no published ports —
  the operator reaches the screen the same way they reach the container today, from inside the private
  network.

## 11. Technology Recommendations

**Required** (established by the repository and prior specs):

- Node 22, TypeScript, Fastify 5, single process, Docker Compose deployment.
- ESLint `complexity: 10`, 85 % coverage on all metrics, Prettier clean, no high-severity npm audit
  findings.
- Fail-fast configuration: an unusable setting prevents startup with a message naming the setting.

**Preferred:**

- **Server-rendered HTML from the existing Fastify instance.** A JSON API plus a separate frontend
  would add a build step, a second deployable, and a CORS surface, for one operator on a LAN.
- **A JSON document store with atomic rename**, rather than a database. The data is a handful of
  records written rarely by one writer, and it keeps the shape the existing lanes file already has.
- **No new runtime dependency.** The repository has exactly one (`fastify`). Form bodies, HTML
  escaping, file writes, and timers are all available from Node and Fastify primitives.

**Recommended alternatives** (only if a preference turns out not to hold):

- `node:sqlite` (built into Node 22) instead of the JSON store — better durability and concurrent
  writes, at the cost of a second persistence shape and a migration story the JSON file gets for free.
  Tradeoff: more moving parts than one-operator configuration warrants.
- A tiny static HTML page with `fetch` against a JSON admin API, if form posts prove awkward for the
  condition pickers. Tradeoff: still no build step, but more code on both sides.

## 12. Security and Privacy

- **Authentication: none, by decision.** The control is reachability — the container publishes no
  ports and the screen is only reachable from inside the private network. The spec states explicitly
  that anyone who can reach the screen can redirect a whole workspace's ticket traffic to an OpenHands
  destination of their choosing, and can read every stored secret off the volume.
- **That control lives in the deployment file, not in this spec.** `compose/plane-webhook-handler.yml`
  already omits `ports:` deliberately ("the handler must not be reachable from outside the host"). By
  decision (D14) this spec does **not** turn that into a requirement or an acceptance criterion, so the
  residual risk is stated plainly: adding a `ports:` mapping to that file, or running the container on a
  host with a public interface, exposes an unauthenticated administrator interface and the store's
  secrets. Nothing in the product would notice or report it.
- **Cross-site request forgery.** With no login, a page the operator visits in their own browser can
  submit a form to the LAN address and edit a lane. FR-236 closes that: every configuration-changing
  submission must carry a random value issued to that browser when the screen was rendered, held only in
  process memory, and submissions are accepted only with the content type the screen itself uses. A
  stale tab is refused and redrawn with a fresh value. This is **not** authentication — it does not stop
  anyone else on the network, and it is not a substitute for the reachability control above. It stops an
  unrelated web page from reaching an unauthenticated administrator interface.
- **Secrets at rest.** The store holds two secrets per lane. It must sit on a volume that is not
  committed, not baked into an image, and not included in routine backups unless those are protected
  the same way the current environment file is.
- **Secrets in transit and on screen.** Write-only through the screen (FR-227). Never in logs, the
  health body, or an error message (FR-228).
- **Plane read token.** Environment-provided, read-only in intent, never displayed by the screen,
  never written to the store.
- **Input validation.** Every operator-supplied string is length-capped and validated by kind. In
  particular, the inbound path must stay a literal path: the existing check exists because a `:name`
  or `*` in a path registers a parameterised route and would swallow another lane's deliveries
  (`src/lanes.ts:60`).
- **Output escaping.** Lane names and Plane display names are operator- and workspace-supplied text
  rendered into the screen; they must be escaped so a label named after markup cannot execute in the
  operator's browser.
- **Abuse surface.** The admin path must not be reachable through any lane path, and a lane path must
  not be able to shadow the admin or health path (FR-210).
- **Privacy.** The catalog carries identifiers and display names of labels, states, and users only. No
  ticket content is read from Plane or displayed. Body logging stays opt-in and unchanged.

## 13. Performance and Scalability

- One operator, a handful of lanes (the existing uniqueness rules make a large lane count impractical,
  since each lane needs its own Plane webhook and OpenHands source row). Assume ≤ 20 lanes.
- Configuration changes are rare and cheap: one file write and one snapshot swap.
- Catalog reads are the only recurring external call: every 5 minutes by default, plus on screen open.
  A workspace with a few hundred labels, states, and users is a small response; the size cap bounds it.
- **The delivery path must not slow down.** No per-delivery network call, no per-delivery disk read,
  no lock shared between a save and a delivery. Path resolution stays a lookup over the current
  snapshot.
- Screen response time is not a product requirement beyond feeling immediate; a screen that waits on a
  catalog read is bounded by the read timeout.
- No horizontal scaling is anticipated; the store is single-writer.

## 14. Reliability and Failure Handling

| Failure                                    | Behaviour                                                                                                  | Operator-visible                                  |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Store missing at startup                   | Treated as an empty store: start with no lanes                                                             | Empty state on screen                             |
| Store present but unparseable or invalid   | Refuse to start, message names the path and what is wrong                                                  | Container exits non-zero; visible in compose logs |
| Store recovery after corruption            | No in-product repair. The operator restores the volume from a backup or recreates the lanes in the screen. | The startup message names the path and the fault  |
| Store write fails (disk full, permissions) | Report the save as failed; previous configuration stays in force                                           | Error on screen                                   |
| Store unwritable but readable              | Deliveries continue normally; saves fail                                                                   | Error on screen                                   |
| Catalog read fails                         | Keep last-known snapshot; lanes keep matching; mark unverified; log the failure                            | Status on screen and in health                    |
| Catalog never read                         | Same as above, with pickers empty                                                                          | Message on screen                                 |
| Plane API token invalid or missing         | Catalog unavailable; screen states it; existing lanes keep matching                                        | Message on screen                                 |
| Admin screen unreachable                   | Deliveries continue unaffected                                                                             | —                                                 |
| A lane is mid-edit when a delivery arrives | The delivery uses the definition in force when it was accepted                                             | —                                                 |
| Process restart                            | Lanes persist; dedup, quiet-window, and counter state reset, as before                                     | —                                                 |

**Recovery from a corrupt store is manual.** This is the one place the operator touches a file, and it
is accepted deliberately: an in-product repair path for a store the product itself writes atomically
would be a larger surface than the failure it addresses. The goal in §2 ("no file editing") describes
normal operation, not disaster recovery.

**Detection latency.** A lane stops forwarding at most two refresh intervals after Plane changes the
label, state, or user it depended on — 10 minutes at the default interval, up to 2 hours at the maximum.
That delay is the price of D11's protection against false positives, and it is bounded and observable:
the first of the two refreshes already puts the lane in a state the operator can see.

**Consistency:** the store and the in-memory snapshot are written in that order — a save is not
reported as successful until both the write and the swap have completed. If the write succeeds and the
swap cannot happen, that is a programming fault: the process must not enter a state where it forwards
according to a definition it did not report as saved.

## 15. Observability

- **Startup:** store path, lane count, and per-lane summary in the existing secret-free shape
  (`src/lanes.ts:300` `describeLane`).
- **Configuration changes:** one line per accepted change (FR-229) — action, lane name, kinds changed.
  Never a secret, never a full lane dump.
- **Catalog:** log every refresh failure with the reason and the age of the snapshot still in use; log
  the first refresh after startup at info level.
- **Drift:** when a lane enters needs-attention, log it once as a warning naming the lane, the
  condition kind, and the unresolvable identifier — not once per delivery.
- **Drops:** the existing delivery line gains a distinct reason for an unresolved condition (FR-218),
  so "this lane stopped matching because Plane changed" is distinguishable from "this lane's rule did
  not match" and from the starvation signals.
- **Health:** the per-lane object already in the health body gains the lane status, so needs-attention
  and unverified are detectable without reading logs (FR-231). A needs-attention lane must not make
  the container unhealthy — it is a configuration fault the operator fixes, not a service fault a
  restart would cure.
- No new metrics system, no traces, no alerting channel.

## 16. Configuration and Environment

**New:**

| Variable                  | Purpose                                                                                                                                                                                                                                        | Default                                      |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `LANE_STORE_PATH`         | Where the lane store lives. Must be on a volume.                                                                                                                                                                                               | `/data/lanes.json`                           |
| `ADMIN_PATH`              | Path the screen is served under                                                                                                                                                                                                                | `/admin`                                     |
| `PLANE_API_URL`           | Base URL of the Plane instance's API                                                                                                                                                                                                           | — (required for pickers and drift detection) |
| `PLANE_API_TOKEN`         | Read token for Plane's API (`X-API-Key` header)                                                                                                                                                                                                | —                                            |
| `PLANE_WORKSPACE_SLUG`    | Workspace whose labels, states, and users are read. Required when a token is set: Plane's label and state endpoints are workspace- and project-scoped, so a URL and token alone cannot address them.                                           | —                                            |
| `PLANE_PROJECT_IDS`       | Comma-separated Plane project ids whose labels and states are catalogued. The catalog is the union across the listed projects; a lane's condition resolves if the identifier appears in any of them. Required, non-empty, when a token is set. | —                                            |
| `CATALOG_REFRESH_MS`      | Refresh interval, 60 000–3 600 000                                                                                                                                                                                                             | `300000`                                     |
| `CATALOG_TIMEOUT_MS`      | Per-read timeout, 100–30 000                                                                                                                                                                                                                   | `5000`                                       |
| `STARVE_AFTER_DELIVERIES` | Deliveries a lane can accept before its rules are considered suspect. Deployment-wide, applied to every lane (FR-234); replaces the per-lane `starveAfter` field the lanes file carried.                                                       | `20`                                         |

`PLANE_API_URL`, `PLANE_API_TOKEN`, `PLANE_WORKSPACE_SLUG`, and `PLANE_PROJECT_IDS` are required for
the catalog features. If the URL or the token is absent the service still starts and forwards, the
pickers are unavailable, and every lane with conditions is marked unverified — recorded here as a
decision rather than a startup failure, because a missing read token must not stop a working
deployment. If a token **is** supplied without a workspace slug or with an empty project list, that is
a configuration mistake with no sensible fallback: startup fails with a message naming the missing
setting.

**Endpoints the catalog reads** (Plane v1, self-hosted; base URL is the instance root, no `/api` suffix):

| Collection | Path                                                      | Shape                                                                                      |
| ---------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Labels     | `/api/v1/workspaces/{slug}/projects/{project_id}/labels/` | paginated envelope; `per_page=100`; follow `next_cursor` while `next_page_results` is true |
| States     | `/api/v1/workspaces/{slug}/projects/{project_id}/states/` | same envelope                                                                              |
| Users      | `/api/v1/workspaces/{slug}/members/`                      | bare array, not paginated; `id` is the value the webhook reports as `data.updated_by_id`   |

**Removed:** `LANES_FILE`, `WEBHOOK_PATH`, `PLANE_WEBHOOK_SECRET`, `OPENHANDS_URL`,
`OPENHANDS_WEBHOOK_SECRET`.

**Unchanged:** `PORT`, `HOST`, `HEALTH_PATH`, `FORWARD_TIMEOUT_MS`, `MAX_BODY_BYTES`,
`FAILURE_THRESHOLD`, `LOG_LEVEL`, `LOG_BODIES`, `USER_AGENT`, `QUIET_WINDOW_MS`, `DEDUP_TTL_MS`,
`GUARD_MAX_ENTRIES`, `SUPPRESSED_ACCOUNT_IDS`, and the log and forwarding settings. The starve window
moves from a per-lane field in the lanes file to the deployment-wide `STARVE_AFTER_DELIVERIES` above,
and stays out of the screen.

## 17. Implementation Considerations

- **Breaking configuration change.** Removing the four lane environment variables means an existing
  deployment that upgrades will start with an empty store and forward nothing until the operator
  creates a lane in the screen. This is the confirmed decision; the cutover must be planned as an
  intentional pause: upgrade, open the screen, recreate the lane with the same path and secrets, then
  confirm a delivery flows. The existing Plane webhook and OpenHands source row keep working because
  the path and secrets are re-entered unchanged.
- **Route registration.** `buildApp` currently registers one route per lane at startup
  (`src/app.ts:96`) and resolves a lane from the URL for error lines (`src/app.ts:196`). Both need to
  work against a lane set that changes at runtime. The observable contract in §10 must be preserved
  exactly, including the pre-authentication `413` and the never-after-auth `5xx` rule.
- **Test seams.** `AppDeps.lanes` (`src/app.ts:30`) and `AppHandles.lanes`/`AppHandles.guard`
  (`src/app.ts:41`) are used by existing tests; the shape will change and those tests are the API
  contract. Changing them is a breaking change under the project rules and needs explicit sign-off.
- **Name collision with the existing `stale` state.** `LaneState` in `src/lane-state.ts:11` already
  means "this rule never matched". The new "this identifier no longer exists" status must be a
  different, clearly named thing in code and in the health body.
- **`starveAfter` moves from per-lane to deployment-wide.** `src/lanes.ts:168` parses it per lane and
  `src/lane-state.ts:92,105` reads `this.lane.starveAfter`. Keeping the field on `Lane` and populating
  it from `STARVE_AFTER_DELIVERIES` at load time is the smallest change; removing it touches
  `LaneCounters` and its tests.
- **The container is locked down, and the store has to fit through that.** `compose/plane-webhook-handler.yml`
  sets `read_only: true`, `cap_drop: ALL`, `mem_limit: 128m`, and the image runs as `node` (uid 1000).
  The store volume must be a writable mount owned for uid 1000 — a default root-owned named volume will
  fail the first save. `mem_limit: 128m` also bounds the cached catalog, which is why FR-216 caps
  response size rather than trusting the workspace to be small.
- **The legacy single-lane deployment has no input left.** `defaultLane` (`src/lanes.ts:206`) is built
  from `WEBHOOK_PATH`, `PLANE_WEBHOOK_SECRET`, `OPENHANDS_URL`, and `OPENHANDS_WEBHOOK_SECRET`, all of
  which FR-205 removes. It is not a choice to keep: with those variables gone it cannot be constructed,
  so `defaultLane`, the `lanesMode` branch in `buildApp` (`src/app.ts:30` `AppDeps.lanes`), and the
  shipped 13-key single-lane log line go away, and the lanes-shaped log line becomes the only shape.
- **Catalog endpoints — confirmed.** Plane v1 paths and pagination are recorded in §9 and §16. Two
  consequences for the build: a refresh is complete only when every page of every listed project's
  labels and states has been read and the members call has returned (FR-217), and the catalog is the
  union across `PLANE_PROJECT_IDS`, so an identifier from an unlisted project resolves as missing and
  would eventually mark its lane needs-attention. The screen must make the listed projects visible so
  that gap is diagnosable.
- **Guard and counter continuity.** A lane edit must not reset its guard or counters; a lane deletion
  drops them; a new lane starts them empty.
- **Atomicity.** Write-aside-then-rename, and validate before writing, so an invalid definition can
  never reach disk.
- **Volume in compose.** A named volume for the store, and the read-only-root filesystem the current
  compose file uses has to allow writes at that mount.
- **Rollout.** No feature flag is warranted for a single-operator self-hosted service; the rollout is
  the cutover above.

## 18. Acceptance Criteria

- [ ] AC-201 With an empty store, the service starts, answers health, forwards nothing, and the screen
      shows an empty state offering to add the first lane.
- [ ] AC-202 The operator creates a lane entirely from the screen; a Plane change made afterwards is
      forwarded or dropped according to it, with no restart in between.
- [ ] AC-203 Editing a lane's conditions changes the outcome of the next delivery; deleting it makes
      its path answer `404 unknown-path`. Neither action restarts the service or changes any other
      lane's behaviour.
- [ ] AC-204 Conditions are chosen from the workspace's current labels, states, and users by display
      name; no identifier is typed by the operator.
- [ ] AC-205 After a restart, every lane exists and behaves identically.
- [ ] AC-206 A saved secret is never shown again in the screen, and a blank submission leaves it
      unchanged; entering a new value replaces it and the lane then verifies or signs with the new one.
- [ ] AC-207 An unworkable definition is refused with a message naming the field and reason; the
      store, the running configuration, and the deliveries are unaffected.
- [ ] AC-208 Renaming or deleting a label, state, or user in Plane that a lane depends on marks that
      lane needs-attention after two consecutive complete catalog refreshes, and it forwards nothing
      until corrected. Affected deliveries are acknowledged to Plane as deliberate drops and logged with
      a reason distinct from an ordinary rule miss.
- [ ] AC-209 A Plane read outage does not stop forwarding: lanes keep matching on saved identifiers
      and are marked unverified, and the outage is visible on screen and in the health body.
- [ ] AC-210 The screen shows the inbound address and destination for a saved lane, and the deletion
      confirmation names the Plane-webhook cleanup.
- [ ] AC-211 With the screen unreachable, deliveries continue to be handled correctly from the loaded
      configuration.
- [ ] AC-212 No secret appears in any log line, in the health body, or in an error message, including
      after a lane is created, edited, or marked needs-attention.
- [ ] AC-213 A delivery in flight while its lane is edited completes under the definition it was
      accepted with; the next delivery uses the new one.
- [ ] AC-214 Forwarded deliveries remain subject to dedup, the quiet window, per-ticket concurrency
      protection, and suppression of the agent's own activity; a condition drop still consumes no dedup
      slot and opens no window.
- [ ] AC-215 Reading the logs still answers, for any delivery: which lane handled it, which conditions
      applied, whether it was forwarded or dropped and why, and where it went.
- [ ] AC-216 A lane with no conditions forwards everything, matching pre-filtering behaviour.
- [ ] AC-217 A store that cannot be parsed at startup prevents startup with a message naming the path.
- [ ] AC-218 No network call to Plane happens while a delivery is being handled.
- [ ] AC-219 A catalog read that fails or returns incomplete data never marks a lane needs-attention:
      the last-known catalog stays in use, matching continues, and the lane is marked unverified.
- [ ] AC-220 A lane is marked needs-attention only after its condition's identifier has been absent
      from two consecutive complete catalogs — not from one.
- [ ] AC-221 Renaming a lane leaves its dedup, quiet-window, and counter state intact: an event Plane
      retries after the rename is still suppressed as a duplicate.
- [ ] AC-222 Saving a change to a lane's inbound path warns that the Plane webhook must be repointed
      and shows the new address.
- [ ] AC-223 A lane created in the screen is subject to the deployment's starve threshold and raises
      the same starvation signals as one whose rules never match.
- [ ] AC-224 A configuration-changing submission that does not carry the value the screen issued is
      refused with no change to the store or the running configuration, and the screen is redrawn with a
      fresh value. The normal flow from the screen always carries it.

## 19. Requirements Traceability

| Requirement                                                      | Origin                                                                                                  |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| FR-201–209 (screen, store, lifecycle, live effect)               | Intent §1, §3 In-Scope; `AUTOAGENT-3` Spec §16 "No runtime reload… `AUTOAGENT-5` owns the runtime path" |
| FR-203 empty store on first boot                                 | Confirmed decision D6                                                                                   |
| FR-205 removing `LANES_FILE` and lane env vars                   | Confirmed decision D5                                                                                   |
| FR-209 keep the `404`                                            | Confirmed decision D7                                                                                   |
| FR-210–212 validation at save                                    | Intent §3 "Validation at the point of saving"; `AUTOAGENT-3` FR-102                                     |
| FR-213–216 catalog and pickers                                   | Intent §3 "Human-readable conditions"; confirmed decisions D1, D18                                      |
| FR-217–219 drift, complete-refresh rule, fail-closed / fail-open | Intent §3 "Drift handling", §4 "Fail closed on drift"; confirmed decisions D2, D11                      |
| FR-221 no Plane call on the delivery path                        | `AUTOAGENT-3` §4 "Self-contained decisions"; `AUTOAGENT-4` FR-118                                       |
| FR-222–226 isolation and continuity                              | Intent §4 "Reliability"; `AUTOAGENT-3` FR-113/FR-114                                                    |
| FR-227–228 secrets write-only, never logged                      | Confirmed decision D4; `AUTOAGENT-3` FR-125                                                             |
| FR-229–231 logging and health                                    | Intent §4 "Diagnosis stays where it is"                                                                 |
| FR-232 setup assistance                                          | Confirmed decision D8                                                                                   |
| FR-233 lane identifier and rename continuity                     | Confirmed decision D12                                                                                  |
| FR-234 deployment-wide starve threshold                          | Confirmed decision D13                                                                                  |
| FR-235 path-change warning                                       | Confirmed decision D15                                                                                  |
| FR-236 form token and content-type check on mutations            | Confirmed decision D17                                                                                  |
| §3 Non-goals (no delivery view)                                  | Intent §3 Out-of-Scope; user statement that logs stay the surface for now                               |
| §12 no authentication                                            | Confirmed decision D3                                                                                   |

## 20. Decisions and Assumptions

### Confirmed decisions

| #   | Decision                                                                                                                                                                                                                                                                    | Basis                           |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| D1  | Plane read access comes from `PLANE_API_URL` + `PLANE_API_TOKEN` in the container environment, not from the screen.                                                                                                                                                         | User                            |
| D2  | Drift is detected against a cached catalog refreshed in the background; an unresolvable identifier marks the lane and stops it forwarding. A refresh failure keeps the last-known catalog and keeps matching, marking the lane unverified.                                  | User ("both are good")          |
| D3  | No authentication on the screen; the control is private-network-only reachability.                                                                                                                                                                                          | User                            |
| D4  | The store is a JSON file written atomically; secrets are write-only and never shown again.                                                                                                                                                                                  | User                            |
| D5  | The store is the single source of truth; `LANES_FILE` is removed.                                                                                                                                                                                                           | User                            |
| D6  | First boot starts with an empty store; the operator creates the first lane in the screen.                                                                                                                                                                                   | User                            |
| D7  | A deleted lane's path keeps answering `404`.                                                                                                                                                                                                                                | User                            |
| D8  | The screen shows the values needed for the manual Plane and OpenHands setup.                                                                                                                                                                                                | User                            |
| D9  | The screen is server-rendered with no new build artifacts, kept as simple as possible.                                                                                                                                                                                      | User                            |
| D10 | One `Spec.md`, not a subsystem breakdown.                                                                                                                                                                                                                                   | Agent, accepted by user silence |
| D11 | A refresh counts as complete only if every collection was read in full; anything less is a failed refresh. A condition must be absent from **two consecutive complete refreshes** before the lane is marked needs attention.                                                | User                            |
| D12 | Each lane carries a stable internal identifier; renaming preserves it and the lane's live guard, dedup, quiet-window, and counter state.                                                                                                                                    | User                            |
| D13 | The starve threshold is one deployment-wide setting (`STARVE_AFTER_DELIVERIES`, default 20), not a field on the lane form.                                                                                                                                                  | User                            |
| D14 | Not making "the container publishes no ports" a requirement or acceptance criterion; it stays a deployment fact. Accepted risk recorded in §12.                                                                                                                             | User                            |
| D15 | Changing a lane's inbound path warns the operator and re-shows the new address.                                                                                                                                                                                             | User                            |
| D16 | Recovery from a corrupt store is manual file repair or recreation in the screen; no in-product repair path.                                                                                                                                                                 | User                            |
| D17 | Configuration-changing submissions require a per-process form token and the screen's own content type. Not authentication; it blocks an unrelated web page from editing lanes.                                                                                              | User                            |
| D18 | The catalog's scope comes from `PLANE_WORKSPACE_SLUG` plus `PLANE_PROJECT_IDS` in the environment, because Plane's label and state endpoints are project-scoped. The catalog is the union across the listed projects. A token without a slug or project list fails startup. | User (option a)                 |
| D19 | Existing tests that depend on `AppDeps.lanes`, `AppHandles.lanes`, and `AppHandles.guard` may be changed or removed as part of this work. Signed off: "I UNDERSTAND - this is a breaking change." The break is flagged in the PR description.                               | User                            |

### Recommendations (not yet confirmed)

| #   | Recommendation                                                                                                                                                                          | Why                                                                          |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| R1  | ~~Awaiting a yes/no.~~ **Closed — confirmed as D17** and specified in FR-236 and §12.                                                                                                   | User                                                                         |
| R2  | ~~Delete `defaultLane` and the legacy single-lane branch.~~ **Closed:** no longer a choice. FR-205 removes the four variables `defaultLane` is built from, so it cannot exist. See §17. | Consequence of D5                                                            |
| R3  | Keep the starve window and guard bounds out of the screen.                                                                                                                              | Matches the intent's "service-wide settings out of scope"; confirmed as D13. |

### Assumptions

| #   | Assumption                                                                                                                                                  | What changes if it is wrong                                                                                                       |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| A1  | The admin screen is served under `ADMIN_PATH` (default `/admin`), collision-checked against the health path and every lane path.                            | A different path or a separate listener changes the deployment and the collision rules.                                           |
| A2  | ~~Lane identity is the name.~~ **Superseded by D12**: an immutable internal identifier is the identity; name and path are editable attributes.              | —                                                                                                                                 |
| A3  | At startup, when no catalog has ever been read, lanes keep matching on saved identifiers and are marked unverified — the same posture as a refresh failure. | If the operator wants fail-closed on "never verified", every lane with conditions stops forwarding whenever the token is missing. |
| A4  | Plane's API can list labels, states, and users for the workspace with the token the operator provides, over the private network.                            | If it cannot, the pickers fall back to a manual name→id mapping step, which contradicts G2 and would need re-scoping.             |
| A5  | The screen shows the lane path and states the handler's own address; the operator composes the full URL as they already do today.                           | If the full URL must be shown, a display-only base-URL setting is needed.                                                         |
| A6  | ≤ 20 lanes, one writer, edits rare enough that last-write-wins is acceptable.                                                                               | Concurrent administrators would need locking and an audit trail.                                                                  |
| A7  | ~~Assumption.~~ **Confirmed as D19** — the test seams may change; the break is signed off and must be flagged.                                              | —                                                                                                                                 |

## 21. Open Questions

None. Every material question raised while writing this specification was resolved by the operator and
is recorded in §20. The two items that began as recommendations were closed differently: R1 became
confirmed decision D17, and R2 stopped being a choice once FR-205 removed the variables the legacy
single-lane deployment was built from.
