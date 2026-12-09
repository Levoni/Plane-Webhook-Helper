# Intent: Webhook Handler Deduplication & Agent-Activity Suppression

Source: Plane work item `AUTOAGENT-4` "Webhook handler Deduplication" (project _Auto AI Agent_).
Follows `AUTOAGENT-2` (the handler itself, built and shipped). `AUTOAGENT-1`, which carried the
same four requirements on the OpenHands side, will **not** be implemented — these guards live in
the handler.

## 1. Goal

Once a Plane change has been allowed to start automation, the handler should stop that same change
from starting automation a second time, stop a burst of near-simultaneous changes on one ticket
from starting automation more than once, and stop the automation agent's own ticket activity from
starting automation at all.

This matters because the deployment has already shown the cost of not doing it: two events on the
same ticket, 1m42s apart, started two overlapping agent conversations, and one run was started
purely to conclude "do nothing". Overlapping runs on one ticket compete with each other, and the
agent's own edits to a ticket keep generating work for itself.

## 2. User Tasks & Experience

- **Trigger:** Someone changes a ticket in Plane. The handler receives the delivery and decides
  whether it should reach the automation pipeline.
- **Feedback:** There is no interface. The handler's own log stays the only surface: each delivery
  shows whether it was forwarded or held back, and which rule held it back — duplicate event,
  inside the ticket's quiet window, caused by the automation account, or acting account could not
  be identified. Plane receives the acknowledgement it expects either way, so the integration is
  never treated as failing because the handler chose to hold something back.
- **Action:** Nothing is asked of anyone. When an expected automation run did not appear — or an
  unexpected one did — the developer reads the handler's log to see which rule applied.
- **Completion:** A burst of changes on one ticket produces one automation run. A delivery of an
  event already handled produces none. The agent's own ticket edits produce none. A human change
  made right after an ignored agent edit still produces a run.

## 3. Scope Boundaries

### In-Scope

- Recognize a delivery whose Plane event identity has already been handled within the past day,
  and hold it back.
- A per-ticket quiet period, counted from the first event that is let through: the first eligible
  change on a ticket goes out immediately, and further eligible changes for that same ticket
  within one minute are held back.
- That same per-ticket window serves as the concurrency guard for now: no second automation start
  for a ticket until its window has passed.
- Hold back deliveries caused by the automation account **Levon-Agent**
  (`1658d4fd-883a-48d0-9772-2130945bc2c2`) — the ticket changes it makes, such as editing a ticket
  or moving its state.
- Hold back deliveries whose acting account cannot be identified. This fail-closed posture is
  chosen deliberately for now and is expected to be revisited. The same posture applies to a
  delivery whose event identity or ticket identity cannot be identified.
- Interpret only the v2 delivery envelope. A delivery in any other shape is held back as
  unidentifiable rather than guessed at.
- Guard both kinds of ticket delivery the subscription actually carries today — a ticket being
  created and a ticket being updated.
- When a delivery is let through but the forward to the automation service then fails, give the
  event identity and the ticket's window back, so Plane's retry can still succeed.
- Deliveries held back by any rule do not start or extend a ticket's quiet window, and do not
  count as handled activity — a later human change is unaffected by them.
- The handler may keep state in order to apply these rules. That state does not have to survive a
  restart.
- Everything the handler already does continues to work: authenticity check, forwarding, the
  single log line per delivery, health reporting.

### Out-of-Scope

- Comment events, and any change to what Plane sends. The ticket's "ignore comments" requirement
  is deferred: comment deliveries do not reach the handler today, and the subscription itself is
  unchanged (ticket updated, ticket created).
- Guarding the older non-v2 delivery shape. It is held back, not interpreted.
- Filtering by label or status, and routing different events to different automation endpoints —
  `AUTOAGENT-3`.
- Learning whether an automation run has actually finished, and releasing a ticket's window on
  completion. A separate later ticket will cover run progress.
- Any change to the OpenHands automation service, including the event-identity deduplication it
  already performs. That stays in place as a second, independent safety net.
- Holding, queueing, delaying, or retrying a held-back event. A held-back event is dropped, not
  postponed.
- Waiting for a ticket to go quiet before forwarding anything. The first event in a burst goes out
  immediately.
- Any UI, dashboard, search, or report.
- Suppressing changes made by the human account **Levon** (`5718884f-b306-4c73-9799-9b4732abdeb7`).
  Those still start automation.

## 4. Constraints

- Only Plane's ticket deliveries are in play; the webhook subscription is unchanged by this work.
- Plane's own event identity is the dedup key, as the ticket states. It is distinct from the
  identifier Plane attaches to each delivery attempt — the same event redelivered keeps the same
  event identity. One event identity belongs to exactly one ticket.
- The ticket identity behind the quiet window is the ticket itself, not the entity a delivery names:
  a label change names the label, and must still land on the ticket's window.
- The quiet period is one minute per ticket. Duplicate memory lasts one day.
- A restart may clear all duplicate and quiet-window state. This is accepted because Plane retries
  failed deliveries and OpenHands' own event-identity deduplication catches the stragglers.
- The handler must keep answering Plane exactly as it does today for held-back deliveries.
- Still one small always-on process/container. The state it keeps is small and self-limiting,
  bounded by the one-day memory window.
- **Security:** the authenticity check stays in front of every rule. A delivery that cannot be
  shown to come from the configured Plane instance is refused before any rule runs, and never
  leaves a mark on the handler's state — it cannot claim an event identity or start a ticket's
  quiet window.
- **Privacy:** no new personal information is recorded beyond what the logs already carry (acting
  account id, ticket id, event identity).

### Explicitly accepted assumptions

- The one-minute quiet window is the concurrency guard until run-progress tracking arrives in a
  later ticket; a run longer than the window can still be overlapped.
- Suppression is keyed to the automation account `Levon-Agent` only; the human account is not
  suppressed.
- State may be kept, but durability across restarts is not required.
- Unidentifiable acting account, event identity, or ticket → hold back (fail-closed), for now.
- Only the v2 delivery envelope is supported; anything else is held back.
- Some behavior the previous spec pinned is deliberately changed by this work (forwarding a
  delivery with an unusable event identity, the exact health body, the exact log-line key set, and
  the promise that the decision step is a pure function of the payload). The developer has
  confirmed these as breaking changes.

## 5. Verification & Acceptance Criteria

- [ ] The same Plane event delivered twice within a day: the first is forwarded, the second is held
      back and logged as a duplicate; the automation pipeline sees it once.
- [ ] Three distinct changes on one ticket inside a minute: exactly one is forwarded; the other two
      are logged as inside the ticket's quiet window.
- [ ] A further change on that ticket after the window has passed is forwarded.
- [ ] Changes on two different tickets inside the same minute are both forwarded — the window is
      per ticket, not global.
- [ ] A ticket change caused by `Levon-Agent` is held back, logged with the acting-account reason,
      and starts no run.
- [ ] A human change arriving seconds after an ignored `Levon-Agent` change is still forwarded —
      ignored deliveries did not consume the ticket's window.
- [ ] A delivery whose acting account cannot be identified is held back and logged as such.
- [ ] A delivery that fails the authenticity check is still refused before any rule applies, and
      creates neither a duplicate entry nor a quiet window.
- [ ] After a restart in the middle of a window, the next eligible change on that ticket is
      forwarded — expected and documented behavior.
- [ ] Held-back deliveries still return the success response Plane expects; Plane never marks the
      webhook as failing.
- [ ] Every held-back delivery produces exactly one log line naming the rule that held it.
- [ ] Changes made by the human account still start automation.
- [ ] A delivery in the unsupported older shape, and a delivery with an unusable event identity,
      are held back and logged with the matching reason; neither is forwarded.
- [ ] A label change on a ticket that already has an open window is held back, even though the
      delivery names the label rather than the ticket — one user action produces one run.
- [ ] A ticket-created delivery is guarded the same way as a ticket-update delivery.
- [ ] A delivery whose forward fails leaves no duplicate entry and no window behind: a retry of it
      can still be forwarded, and the failure is still counted.
