# Intent: Lane Administration UI for the Plane → OpenHands Handler

Source: Plane work item `AUTOAGENT-5` "Add small lightweight UI for adding webhook handlers"
(project _Auto AI Agent_).

Continues `AUTOAGENT-2` (`Doc/12-8-2026_plane-openhands-webhook-handler/intent.md`), which built the
intermediary, and `AUTOAGENT-3` (`Doc/12-10-2026_webhook-handler-filtering/intent.md`), which added
lanes and their conditions but deliberately left runtime management to this work.

**Terminology.** The ticket's word "handler" means what this system calls a **lane**: one Plane
webhook paired with one OpenHands destination and its own set of filter conditions. This document
uses _lane_ throughout. A **lane administrator** is the single person who owns the integration and
works from the local network.

## 1. Goal

The person who owns the Plane → OpenHands integration should be able to define, change, and remove
lanes from a screen while the handler is running, and express each lane's conditions in the names
they already use for their work — labels, states, people — instead of editing a configuration file,
decoding identifiers, and restarting the service.

Today a lane only exists once it has been written into configuration before the service starts, and
its conditions are lists of opaque workspace identifiers. Changing what the automation reacts to is
therefore an editing-and-redeploying exercise, and reading a lane back tells the operator nothing
about what it actually admits. The outcome wanted here is that the operator can adjust that behaviour
at the moment they notice the agent reacting to the wrong work, understand what each lane does
without cross-referencing identifiers, and trust that the change took effect immediately and did not
disturb anything else.

This is the runtime path `AUTOAGENT-3` left open: lanes stop being startup configuration and become
something the operator administers.

## 2. User Tasks & Experience

- **Trigger:** The operator decides the automation should start or stop reacting to some kind of Plane
  activity — a new label, a state, one person's changes — or that an existing lane's conditions are
  wrong. They open the lane administration screen.
- **Feedback:**
  - They work with the workspace as it currently is: the conditions they set are chosen from the live
    set of labels, states, and users, so they never type an identifier.
  - The screen shows what a lane is: where it receives, where it forwards, and which conditions it
    applies.
  - A lane they try to save that would not work is refused, with the reason stated plainly, and the
    configuration already in force is left untouched.
  - The screen tells them the values they need to finish the manual setup on the Plane side and the
    OpenHands side.
  - A lane that used to work but can no longer be honoured — because a label, state, or person it
    names has been renamed or removed in Plane — is visibly marked as needing attention.
- **Action:** The operator creates or edits the lane, copies the inbound address into Plane and the
  destination details into OpenHands by hand, then makes a change to a ticket to confirm the
  behaviour they intended.
- **Completion:** The next delivery after the change behaves according to the new lane definition,
  with no restart and no interruption to the service or to other lanes. A lane meeting all its
  conditions reaches its OpenHands destination and the expected automation follows; a lane that does
  not is let go as a deliberate drop, exactly as before. After a restart, the lanes are still there
  and behave the same way.

## 3. Scope Boundaries

### In-Scope

- **The full lane lifecycle** — create, edit, delete — managed from the screen.
- **The whole lane as one unit:** where it receives, which OpenHands destination it feeds, the two
  credentials that protect it, and the conditions it applies.
- **Immediate effect.** A saved change applies to deliveries arriving after it, without restarting the
  service.
- **Persistent lane configuration owned by the handler**, surviving restarts, and serving as the one
  source of truth for which lanes exist.
- **Human-readable conditions.** The operator chooses from the workspace's current labels, states, and
  users; the underlying identifiers are handled for them.
- **Drift handling.** When something a lane names no longer exists in Plane, the lane is marked as
  needing attention and stops admitting deliveries until the operator corrects it.
- **Validation at the point of saving.** A definition that cannot work is rejected with a clear,
  specific reason, and the running configuration is unaffected.
- **Setup assistance.** The screen shows the values the operator needs to complete the Plane and
  OpenHands sides themselves.
- **The three existing condition types**, unchanged: label, state, and who made the change.
- **The condition semantics already agreed**, unchanged: every condition in a lane must be satisfied;
  a condition listing several values is satisfied by any one of them; a lane with no conditions admits
  everything.
- **The existing protections continue to apply** to whatever passes a lane's conditions: deduplication
  by Plane event identity, the quiet-period debounce, preventing concurrent runs on the same ticket,
  and ignoring activity caused by the developer's own agent accounts.

### Out-of-Scope

- **Seeing what happened to deliveries.** No recent-activity view, no outcome list, no counters in the
  screen. Logs remain the only surface for diagnosis; a future ticket owns any such view.
- **Creating or changing anything in Plane or OpenHands.** The operator creates the Plane webhook and
  the OpenHands destination themselves; the screen only tells them the values to use.
- **Additional condition criteria** beyond label, state, and who made the change.
- **Sending one delivery to more than one OpenHands destination.**
- **Holding filtered-out deliveries.** Drops are not stored, queued, retried, or replayed.
- **Multiple accounts, roles, or an audit trail of who changed what.** One operator.
- **Changing what Plane sends**, its event subscription, or OpenHands' ingestion contract.
- **Migrating an existing hand-written lanes configuration.** Nothing running depends on it, so the
  screen's own store starts clean.
- **Editing service-wide settings** such as the listen address, timeouts, size limits, or log level.
  Those stay deployment configuration.

## 4. Constraints

- **Security — access:** The screen is for the operator only, reachable on the local network, and is
  never exposed to the public web. Whoever can edit a lane decides where a whole stream of workspace
  activity is forwarded, so using the screen is equivalent to administering the integration.
- **Security — credentials:** Each lane keeps its own inbound-verification and outbound-signing
  credentials, independent of every other lane. A delivery that cannot be shown to be genuine for its
  lane is refused before any condition is considered; conditions decide what to do with a genuine
  delivery, never whether to trust one. Credentials are **write-only through the screen**: they are
  entered once, can be replaced, and are never shown again afterwards.
- **Privacy:** Conditions are still decided from the delivery itself. The screen's view of Plane is
  limited to the names and identifiers of labels, states, and users — no ticket content is displayed
  or stored.
- **Reliability:** Handling deliveries must not depend on the screen being reachable. If it is down or
  unreachable, the service keeps forwarding from the configuration it already holds. A rejected or
  faulty edit must not stop the service or change how other lanes behave.
- **Fail closed on drift:** a lane whose named label, state, or person can no longer be resolved in
  Plane admits nothing until the operator fixes it. Silence is preferred over guessing.
- **Behavioural continuity:** a lane with no conditions admits everything, and introducing this screen
  must not change what the current single Plane → OpenHands pairing does.
- **Diagnosis stays where it is:** for any delivery, the handler's logs must still answer which lane
  handled it, which conditions applied, whether it was forwarded or dropped and why, and where it
  went.
- **Footprint:** the service stays a small, always-on component deployable alongside the self-hosted
  Plane and OpenHands instances, and the screen is described as lightweight — a practical utility for
  one operator, not a management console.

## 5. Verification & Acceptance Criteria

- [ ] The operator can create a lane entirely from the screen and, without restarting anything, a
      Plane change made afterwards is forwarded or dropped according to that lane's conditions.
- [ ] Editing a lane's conditions changes the behaviour of the next delivery, and deleting a lane stops
      its inbound address admitting work — in both cases without a restart and without changing how any
      other lane behaves.
- [ ] Conditions are chosen from the workspace's current labels, states, and users by name; the
      operator never has to supply an identifier.
- [ ] After a restart, every lane still exists and behaves exactly as it did before.
- [ ] A credential entered for a lane is never displayed again anywhere in the screen, and can still be
      replaced.
- [ ] An unworkable lane definition is refused with a message naming what is wrong, the configuration
      in force is unchanged, and the service keeps handling deliveries.
- [ ] Renaming or removing a label, state, or person in Plane that a lane depends on marks that lane as
      needing attention in the screen, and it forwards nothing until the operator corrects it.
- [ ] The screen shows the inbound address and the destination details the operator needs to complete
      the Plane and OpenHands setup by hand.
- [ ] A delivery that cannot be proven genuine for its lane is refused before its conditions are
      considered, and reaches no OpenHands destination.
- [ ] Forwarded deliveries remain subject to deduplication, the quiet period, per-ticket concurrency
      protection, and exclusion of the agent's own activity.
- [ ] With the screen unreachable, deliveries continue to be handled correctly from the saved
      configuration.
- [ ] Reading the handler's logs alone still answers, for a given delivery: which lane handled it,
      which conditions applied, whether it was forwarded or dropped and why, and where it went.
