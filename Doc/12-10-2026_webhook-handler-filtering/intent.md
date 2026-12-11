# Intent: Webhook Handler Filtering & Lane Routing

Source: Plane work item `AUTOAGENT-3` "Webhook handler Filtering" (project _Auto AI Agent_).
Continues `AUTOAGENT-2` (see `Doc/12-8-2026_plane-openhands-webhook-handler/intent.md`), which
built the intermediary and deliberately left "which events deserve an automation run" undecided.

## 1. Goal

The operator of the Plane → OpenHands integration should be able to decide, for each delivery,
whether it deserves an automation run at all and which automation destination receives it — instead
of every workspace change reaching the automation pipeline indiscriminately.

Concretely: the handler supports **several independent lanes**, each lane being one Plane webhook
paired with one OpenHands webhook and its own set of filtering rules. A delivery is passed on to
its lane's OpenHands destination only when it satisfies **every** rule in that lane; otherwise it is
let go as a deliberate, recorded drop. The value is that agent effort is spent on work that actually
warrants it, and that different kinds of Plane activity can drive different automation behaviour
without anyone having to police the automation service itself.

## 2. User Tasks & Experience

- **Trigger:** The operator declares a lane — a Plane source, the OpenHands destination it feeds,
  and the conditions that delivery must meet. Someone then changes a ticket in Plane.
- **Feedback:** Nothing changes in Plane's interface. The handler's own logs say, for each delivery,
  which lane handled it, which conditions it met, or which conditions stopped it.
- **Action:** There is no runtime interaction. The operator's only act is declaring the lane and its
  conditions; everything after that is automatic.
- **Completion:** A delivery meeting every condition arrives at that lane's OpenHands destination and
  the expected automation follows. A delivery that does not meet them produces no automation run
  anywhere, and the logs show it was filtered out on purpose — not that anything failed.

## 3. Scope Boundaries

### In-Scope

- **Multiple lanes.** Several Plane-webhook ↔ OpenHands-webhook pairings can coexist, each configured
  independently, and each lane is a one-to-one pairing: one Plane webhook in, one OpenHands
  destination out. A single delivery is never sent to more than one destination — it goes to the
  one its lane names. Because each lane has its own Plane webhook, the same ticket *change* can
  reach several lanes; that is the operator's choice to make by keeping lane conditions disjoint.
- **Condition-based gating per lane**, on the three criteria named in the ticket:
  - **label** — the ticket's label set,
  - **status** — the ticket's state (Backlog / Todo / In Progress / Done / Cancelled),
  - **last updated by** — the **acting user** on the event (who made the change), not a time window.
- **Condition semantics, as agreed:** every condition in the lane must be satisfied; a single condition
  that lists several values is satisfied when **any one** of those values matches.
- **An empty condition set passes everything on**, so a lane configured with no conditions behaves
  exactly as the integration behaves today.
- **Deliberate drops.** A filtered-out delivery is still acknowledged to Plane in the way Plane expects,
  is recorded with the reason it was filtered, and is not treated as a failure by anything watching.
- **Existing protections stay in force.** Deduplication by Plane event identity, the quiet-period debounce,
  preventing concurrent runs on the same ticket, and ignoring activity caused by the developer's own
  agent accounts continue to apply to whatever passes the conditions. Filtering gates entry; it does not
  replace or bypass those behaviours.
- **Per-lane credentials.** Each lane proves the authenticity of its own inbound deliveries and signs
  its own outbound ones.

### Out-of-Scope

- **Managing lanes at runtime** — the interface for adding a handler and its conditions is
  `AUTOAGENT-5`. Here, lanes and their conditions are operator configuration fixed when the service
  starts.
- **Additional filter criteria** beyond label, status, and acting user (priority, project, assignees,
  dates, or anything about comment content). Not requested; deferred.
- **Fan-out.** One delivery is never sent to more than one OpenHands destination. (The same
  ticket change may still reach several lanes, each through its own Plane webhook — see In-Scope
  "Multiple lanes".)
- **Changing what Plane sends**, its event subscription, or OpenHands' ingestion contract.
- **Holding filtered-out events.** Dropped deliveries are not stored, queued, retried, or replayed.
- **Presenting filtered activity** through a dashboard, report, or search. Logs remain the only surface.

## 4. Constraints

- **Security:** Each lane authenticates its own inbound deliveries and signs its own outbound
  deliveries; the credentials are independent per lane and never shared between lanes. A delivery that
  cannot be shown to be genuine for its lane is refused before any condition is considered — conditions
  decide *what to do with* a genuine delivery, never *whether to trust* one.
- **Privacy:** Decisions are made from the delivery itself. No ticket content needs to be stored,
  displayed, or sent anywhere new.
- **Self-contained decisions:** Whether a delivery meets its conditions must be answerable from the
  delivery's own contents; the handler does not ask Plane what the ticket currently looks like.
- **Backward compatibility:** Introducing lanes must not change what the current single Plane → OpenHands
  pairing does when its condition set is empty.
- **Unchanged footprint:** The service stays a small, always-on component deployable alongside the
  self-hosted Plane and OpenHands instances (carried forward from `AUTOAGENT-2`).
- **Ordering with existing behaviour:** Filtering is applied to the delivery as received; it neither
  disables nor depends on the deduplication and debounce protections, which continue to operate on
  forwarded deliveries.

## 5. Verification & Acceptance Criteria

- [ ] A delivery meeting every condition in its lane reaches that lane's OpenHands destination and is
      acknowledged downstream as it is today.
- [ ] A delivery failing at least one condition causes no automation run anywhere, and the logs name the
      lane and every condition that stopped it, distinguishing a condition whose field the delivery
      did not carry from one whose values simply did not match.
- [ ] A condition listing several values passes on any single match; a lane with two conditions passes
      only when both are satisfied.
- [ ] A lane with no conditions forwards everything, matching pre-filtering behaviour.
- [ ] Two lanes configured side by side stay independent: each Plane webhook feeds only its own
      OpenHands destination, and changing one lane's conditions never changes the other lane's outcomes.
- [ ] A filtered-out delivery is still acknowledged to Plane so the integration is not marked failing,
      and reads as a deliberate drop rather than an error.
- [ ] Forwarded deliveries remain subject to deduplication, the quiet period, per-ticket concurrency
      protection, and the exclusion of the agent's own activity — filtering does not reintroduce duplicate
      or overlapping runs.
- [ ] A delivery that cannot be proven genuine for its lane is refused before conditions are evaluated,
      and never reaches any OpenHands destination.
- [ ] Reading the handler's logs alone answers, for a given delivery: which lane handled it, which
      conditions applied, whether it was forwarded or dropped and why, and where it went.
