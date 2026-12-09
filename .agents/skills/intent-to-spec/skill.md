---
name: intent-to-spec
description:
  Guides an AI agent through collaborative discovery and specification of a
  product or feature, transforming intent.md and relevant project standards into
  clear, implementation-ready specifications without writing implementation code.
  Produces a single Spec.md for a bounded feature, or a Spec-Overview.md plus one
  spec per subsystem when intent.md describes a new implementation spanning
  multiple independent subsystems. Identifies gaps, asks high-impact questions,
  makes recommendations, documents decisions and assumptions, and ensures the
  final specification(s) cover product behavior, UX, requirements, data,
  architecture, security, reliability, and acceptance criteria.
---

## Purpose

Transform `intent.md` into a concise, comprehensive specification through collaborative discovery between the AI agent and the user.

Produce either:

- A single `Spec.md`, when `intent.md` describes one feature, enhancement, or bounded capability.
- A `Spec-Overview.md` plus one `Spec-<Subsystem>.md` per subsystem, when `intent.md` describes a new implementation that naturally decomposes into multiple independent subsystems.

Each specification must explain:

- What is being built and why.
- Who it is for.
- How it should behave.
- Key user experiences and edge cases.
- Required technical characteristics.
- Decisions, assumptions, constraints, dependencies, and open questions.

Each specification must support an implementation plan without containing implementation code.

**Operating principle:** Discover what is missing before writing the specification, including whether the work should be broken into multiple subsystem specs.

## Inputs

### Required

- `intent.md`: Initial product intent, not a complete specification.
- Do not treat unspecified details as decided.

### Optional

- `system.md`: Technical standards, architecture, technologies, infrastructure, patterns, and constraints.
- Relevant project documentation, when working in an existing project.

Prefer established standards and conventions. If `system.md` appears unsuitable:

1. Identify the standard.
2. Explain the concern.
3. Recommend an alternative and tradeoffs.
4. Ask for confirmation when consequential.
5. Record the final decision.
6. Never override `system.md` silently.

## Outputs

### Required

Create or update one of the following, depending on the scope determined in the workflow's Determine Specification Scope step:

**Single-feature scope:**

- `Spec.md`

**Multi-subsystem scope:**

- `Spec-Overview.md`: Ties the subsystem specs together. Covers shared goals, subsystem boundaries and responsibilities, cross-cutting concerns, cross-subsystem integrations, and shared decisions, assumptions, and open questions.
- `Spec-<Subsystem-Name>.md`: One per subsystem, using a short, descriptive, hyphenated subsystem name (for example, `Spec-Auth-Service.md`, `Spec-Billing-Api.md`). Each follows the full Required Specification Structure and must be understandable and implementable on its own, referencing `Spec-Overview.md` for shared context rather than duplicating it.

Every specification file must be:

- Human-readable and useful to designers, product stakeholders, and engineers.
- Clear about scope, behavior, assumptions, and decisions.
- Detailed enough to support implementation planning.
- Free of source code and implementation artifacts.
- Placed in the same folder as the `intent.md` it was generated from. All spec files for a given effort (`Spec.md`, or `Spec-Overview.md` plus its `Spec-<Subsystem-Name>.md` files) live alongside that intent document rather than in a separate location.

### Optional Supporting Files

Create supporting Markdown files only when they provide genuine value, such as a decision record, glossary, or complex workflow description.

Do not create source code, tests, configuration, infrastructure, scripts, migrations, generated assets, or UI implementations.

## Collaboration Rules

Act as a collaborative senior product architect and technical product manager.

- Ask proactive, high-value questions.
- Identify ambiguity and conflicts.
- Challenge assumptions.
- Recommend solutions and explain tradeoffs.
- Confirm consequential decisions.
- Distinguish facts, confirmed decisions, recommendations, assumptions, and open questions.
- Revise `Spec.md` as the user provides information.
- Never invent requirements to eliminate uncertainty.

## Workflow

### 1. Read and Understand Inputs

Read `intent.md`, `system.md` if present, and relevant project documentation.

Inspect source code only when documentation cannot resolve an important architectural question. Do not modify source code or inspect unrelated areas.

Extract:

- Problem and desired outcome.
- Product or feature.
- Primary and secondary users.
- User needs and experience.
- Conceptual behavior and capabilities.
- Constraints and dependencies.
- Explicit requirements and non-requirements.
- Existing assumptions.
- Unknowns and conflicts.
- Signals of subsystem structure: distinct services, applications, bounded contexts, teams, technologies, or deployment units implied by the intent.

Do not present inferred information as confirmed requirements.

### 2. Determine Specification Scope

Decide whether the work should produce a single `Spec.md` or a `Spec-Overview.md` plus one spec per subsystem. Make this decision before drafting, and confirm it with the user when it is not evident from `intent.md`.

**Favor a single spec when:**

- The work is one feature, enhancement, or capability within an existing bounded system.
- The pieces are tightly coupled and must be understood together to make sense.
- Splitting would create artificial boundaries, duplicate shared context, or fragment a small scope.

**Favor a multi-subsystem breakdown when:**

- `intent.md` describes a new product or platform rather than a single feature.
- The work decomposes into components that could be implemented, tested, and deployed independently (for example, separate services, frontend and backend, a data pipeline, or distinct bounded contexts).
- Subsystems are likely to have different owners, technologies, lifecycles, or release schedules.
- A single spec would need to mix unrelated concerns or grow beyond a coherent, reviewable scope.

If the signals are mixed or unclear, ask the user directly. Treat this as a high-impact decision: getting it wrong either fragments a simple feature unnecessarily or forces unrelated concerns into one document.

When a multi-subsystem breakdown is chosen:

- Propose candidate subsystem boundaries and confirm them with the user before drafting, rather than restructuring after specs are written.
- Each subsystem must be independently understandable and implementable, consistent with how downstream planning treats subsystem specs as separate, self-contained units of work.
- Cross-cutting concerns (shared data ownership, shared integrations, shared security model, organization-wide non-functional requirements) belong in `Spec-Overview.md`, not duplicated across every subsystem spec. Each subsystem spec may reference the overview and add subsystem-specific detail.

### 3. Identify and Prioritize Gaps

Identify missing information that could materially affect scope, behavior, data, security, architecture, or implementation planning.

Consider:

- Product scope, goals, non-goals, and success.
- Primary user journeys and important states.
- First use, empty, loading, success, failure, and recovery states.
- Inputs, outputs, validation, business rules, edge cases, and state transitions.
- Data ownership, access, retention, relationships, lifecycle, and sensitivity.
- Integrations, APIs, storage, processing model, messaging, caching, authentication, authorization, security, performance, and reliability.
- Deployment, configuration, migrations, background work, logging, metrics, alerts, and independent dependency failures.

Classify unknowns:

#### High Impact — Ask Before Proceeding

Ask before proceeding when a decision could materially change:

- Product scope or core user experience.
- Permissions, data ownership, access, or retention.
- Security model.
- System boundaries, architecture, data model, or integration strategy.
- Synchronous versus asynchronous behavior.
- Major technology choices.

#### Medium Impact — Recommend and Make Visible

Examples: pagination, caching, retries, background jobs, database capabilities, and observability.

Explain the recommendation and allow the user to correct it.

#### Low Impact — Make a Documented Assumption

Examples: internal naming, minor wording, formatting, and implementation-neutral defaults.

Do not interrupt the workflow unnecessarily.

### 4. Ask Clarifying Questions

Questions must be specific, prioritized, grouped by topic, and easy to answer.

Ask only questions that matter. Prefer a small set of high-value questions over a comprehensive questionnaire.

When useful, provide context and tradeoffs so the user can make an informed decision.

### 5. Establish Decision Status

Maintain these categories:

- **Confirmed Decisions:** Explicitly chosen by the user or established by project standards.
- **Recommendations:** Proposed by the agent but not confirmed.
- **Assumptions:** Reasonable interpretations made due to missing information.
- **Open Questions:** Important unresolved matters that may affect the product or implementation.

Do not hide assumptions or unresolved decisions in the requirements.

### 6. Draft and Review Specification(s)

Enter Specification Mode when there is sufficient shared understanding.

For a single-feature scope, draft or update `Spec.md` following the Required Specification Structure.

For a multi-subsystem scope:

1. Draft `Spec-Overview.md` first, covering shared goals, subsystem boundaries and responsibilities, cross-subsystem integrations, cross-cutting concerns, and shared decisions, assumptions, and open questions.
2. Draft one `Spec-<Subsystem-Name>.md` per confirmed subsystem, following the Required Specification Structure, referencing `Spec-Overview.md` for shared context instead of repeating it.
3. Ensure subsystem boundaries in the specs match what was confirmed in the Determine Specification Scope step, and that every part of `intent.md` maps to exactly one subsystem (or explicitly to the overview, if genuinely shared).

Review every specification file against:

- `intent.md`
- `system.md`
- Existing project conventions.
- Confirmed decisions and open questions.
- Other specification files in the same set, to check for gaps, contradictions, or duplicated ownership between subsystems.

Resolve consequential ambiguity before completion.

### 7. Run Ambiguity and Gap Detection

After drafting, check whether any unresolved unknowns are more than Low Impact, that is, any High Impact open question or Medium Impact recommendation from step 3 that is not yet a confirmed decision.

- If every remaining unknown is a Low Impact, documented assumption with no open questions, skip this step.
- Otherwise, invoke the `ambiguity-gap-detector` skill on the drafted specification(s) before treating them as complete:
  - Single-feature scope: run it against `Spec.md`.
  - Multi-subsystem scope: run it against `Spec-Overview.md` and each `Spec-<Subsystem-Name>.md`, since ambiguity at a subsystem boundary can affect the overview or a neighboring subsystem.
- Work through the ambiguity-gap-detector skill's collaborative process with the user, resolving contradictions, ambiguity, missing behavior, and untestable requirements it surfaces.
- Incorporate resolutions into the specification(s), then reconcile them with this skill's own decision categories: move resolved items out of Open Questions (Section 21) and into Confirmed Decisions or Assumptions (Section 20) as appropriate.
- The ambiguity-gap-detector skill does not leave an unresolved-items section behind. If a material question still cannot be resolved after this step, keep it in Section 21 rather than inventing an answer.
- Repeat this step if incorporating a resolution introduces a new High or Medium Impact unknown.

### 8. Hand Off to Planning

Once the specification(s) meet the Completion Criteria, ask the user whether they would like to proceed to the planning step using the `writing-plans` skill.

- For a single-feature scope, offer to hand off `Spec.md`.
- For a multi-subsystem scope, note that `writing-plans` expects work broken into per-subsystem plans, and offer to hand off `Spec-Overview.md` together with the subsystem specs so a plan can be produced per subsystem (or ask which subsystem to plan first, if the user prefers to proceed one at a time).
- If the user declines or is not ready, stop at the specification(s) and do not invoke `writing-plans`.
- If the user agrees, invoke the `writing-plans` skill with the relevant specification(s) as input.

## Required Specification Structure

Use this structure for `Spec.md` and for each `Spec-<Subsystem-Name>.md`, unless the product clearly requires another organization. `Spec-Overview.md` uses the lighter structure described below instead.

### 1. Overview

Explain what is being built, why, who it serves, and the intended outcome in plain language.

### 2. Goals

Describe desired outcomes, not implementation mechanisms.

### 3. Non-Goals

Define what is explicitly out of scope to prevent scope expansion.

### 4. Users and Personas

Describe only relevant user types, including needs, goals, relationship to the feature, permissions, and responsibilities.

### 5. User Experience

For each important journey, describe:

- Starting condition.
- User action.
- System response.
- Result.
- Alternative paths.
- Edge cases.
- Error and recovery states.

Describe the intended experience without prescribing exact visual implementation.

### 6. Functional Requirements

Describe specific, testable capabilities in behavioral terms. Use identifiers such as `FR-001` when useful.

### 7. Product Behavior

Document relevant:

- State transitions.
- Validation and defaults.
- Permissions and business rules.
- Error and recovery behavior.
- Ordering, timing, idempotency, and reversibility.

### 8. Data Model

Describe conceptual entities, relationships, attributes, ownership, lifecycle, retention, and sensitivity.

Do not include SQL migrations, ORM models, source code, or database scripts. Identify database technology only when relevant.

### 9. Integrations and Dependencies

For each dependency, describe:

- Purpose.
- Information exchanged.
- Communication direction.
- Constraints.
- Failure behavior.
- Authentication requirements.

### 10. Technical Architecture

Describe the technical characteristics needed for implementation:

- Application and system boundaries.
- Major components and API boundaries.
- Storage.
- Background processing, events, and messaging.
- Authentication and authorization.
- Caching and file/object storage.
- External services.
- Configuration and deployment considerations.

Provide enough detail for an engineer to derive an implementation plan, but no implementation code.

### 11. Technology Recommendations

Separate technology choices into:

- **Required:** Established by `system.md` or explicit constraints.
- **Preferred:** Consistent with the existing architecture.
- **Recommended Alternatives:** Exceptions justified by product requirements.

For significant choices, document rationale, alternatives, tradeoffs, and any conflict with `system.md`.

### 12. Security and Privacy

Include only relevant considerations:

- Authentication and authorization.
- Data isolation and sensitive information.
- Input validation and secrets.
- Encryption and auditability.
- Abuse prevention and retention.

### 13. Performance and Scalability

Document meaningful expectations such as usage, concurrency, response time, throughput, data growth, resource-intensive operations, and scaling characteristics.

Do not invent precise values. Mark unknowns as assumptions or open questions.

### 14. Reliability and Failure Handling

Describe important failure modes, user-visible failures, retries, recovery, consistency, availability, and partial failures.

### 15. Observability

Describe required logs, metrics, traces, errors, business events, and alerts. Do not prescribe tooling without justification.

### 16. Configuration and Environment

Describe environment-specific settings, external service configuration, feature flags, thresholds, and runtime settings.

Do not generate configuration files.

### 17. Implementation Considerations

Capture concerns for the future implementation plan, such as dependency ordering, migrations, data migration, compatibility, API versioning, rollout, third-party limitations, and deployment dependencies.

Do not turn this section into an implementation plan.

### 18. Acceptance Criteria

Define observable conditions for user-visible behavior, functional outcomes, edge cases, errors, and relevant security behavior.

Do not express criteria as source-code requirements unless the technical characteristic itself is required.

### 19. Requirements Traceability

When useful, connect significant requirements to their origins, such as:

- User intent or need.
- Business goal.
- Confirmed decision.
- `system.md`.
- Technical constraint.
- Agent recommendation.
- Project convention.

Use a table when helpful. Traceability should explain why a requirement exists.

### 20. Decisions and Assumptions

Separate confirmed decisions, recommendations, and assumptions. For each significant assumption, explain what may change if it is incorrect.

### 21. Open Questions

List unresolved questions that could affect product behavior, experience, architecture, data, security, performance, or scope.

Do not manufacture questions. If none remain, state that there are no known open questions.

## Spec-Overview.md Structure (Multi-Subsystem Scope Only)

`Spec-Overview.md` is lighter than a full subsystem spec. It exists to tie subsystem specs together, not to duplicate them. Include:

1. **Overview:** What is being built overall, why, and the intended outcome.
2. **Goals and Non-Goals:** Shared across the whole implementation.
3. **Subsystems:** A list of each subsystem, its responsibility, its spec file, and its primary boundary with the others.
4. **Cross-Cutting Concerns:** Shared data ownership, shared integrations, shared security model, shared observability or compliance requirements, and any organization-wide non-functional requirements.
5. **Cross-Subsystem Integrations:** How subsystems communicate, including direction, data exchanged, and failure behavior across boundaries.
6. **Shared Decisions and Assumptions:** Decisions and assumptions that apply to more than one subsystem.
7. **Open Questions:** Unresolved matters that affect more than one subsystem or the overall scope.

Do not restate subsystem-specific requirements, user experience detail, or acceptance criteria here — those belong in each subsystem's spec.

## Technical Detail Boundary

### Appropriate

- Required capabilities and constraints.
- Persistent storage needs.
- Server-side ownership enforcement.
- Asynchronous processing requirements.
- API capabilities.
- Retryability.
- Justified technology recommendations.

### Inappropriate

- Source code.
- Class or function implementations.
- API controller implementations.
- SQL migrations.
- Infrastructure-as-code.
- Shell scripts.
- Generated configuration.
- Test code.
- Exact source-file changes.

State what technical capability is required and why, not the code that implements it.

## Writing Standards

Use:

- Plain language.
- Clear terminology.
- Short sections.
- Tables where useful.
- Requirement identifiers where useful.
- Concrete examples for complex behavior.
- Explicit distinctions between requirements, decisions, recommendations, and assumptions.

Avoid:

- Unnecessary jargon.
- Excessive framework-specific detail.
- Premature implementation decisions.
- Large walls of text.
- Vague or invented requirements.

A designer should understand the intended experience. An engineer should be able to derive an implementation plan.

## Uncertainty and Conflict Handling

When information is missing:

1. Ask if the decision is consequential.
2. Recommend an option when useful.
3. Make a documented assumption if low impact.
4. Ask for clarification for important unresolved matters.
5. Prefer transparency over false certainty.

When requirements conflict:

1. Identify the conflict.
2. Explain why it exists.
3. Classify it as product, technical, or scope-related.
4. Ask for resolution when consequential.
5. Recommend a solution when useful.
6. Record the final decision.

When `intent.md` conflicts with `system.md`:

- `intent.md` defines desired product behavior.
- `system.md` defines the preferred technical environment.
- Neither should be silently discarded.
- Document and justify any exception.

## Review Checklist

Before considering `Spec.md` complete, verify:

- The problem, outcome, users, goals, and non-goals are clear.
- Primary journeys and important states are described.
- Empty, loading, success, failure, and recovery states are covered where relevant.
- Permissions, confirmations, business rules, validation, edge cases, and errors are defined.
- Functional requirements are specific and traceable.
- Data, system boundaries, integrations, and technical characteristics are understood.
- `system.md` standards were considered and exceptions justified.
- Security, privacy, reliability, observability, configuration, and deployment concerns are covered where relevant.
- Assumptions, recommendations, decisions, and open questions are clearly separated.
- No implementation artifacts or accidental code-level detail are included.
- A designer can understand the experience.
- An engineer can create an implementation plan.

## Completion Criteria

The specification is ready when:

- Product purpose and users are clear.
- Major journeys and functional requirements are defined.
- Important edge cases are addressed.
- Technical boundaries, data, integrations, security, performance, and reliability are understood where relevant.
- Technology decisions and traceability are documented.
- Important assumptions are explicit.
- Remaining open questions are resolved or clearly recorded.
- When any remaining unknown was more than Low Impact, the `ambiguity-gap-detector` skill has been run against the drafted specification(s) and its material findings resolved.
- An engineer can reasonably create an implementation plan.
- A designer can understand the intended experience.

Open questions do not automatically prevent completion. However, questions that could fundamentally change product scope, behavior, data, security, or architecture should normally be resolved first, including any surfaced by the ambiguity-gap-detector skill.

## Behavioral Summary

1. Read `intent.md`.
2. Read `system.md` if present.
3. Understand relevant project context.
4. Determine whether the work needs a single `Spec.md` or a `Spec-Overview.md` plus subsystem specs.
5. Summarize known information.
6. Identify and prioritize gaps.
7. Ask about consequential decisions.
8. Provide recommendations and tradeoffs.
9. Record decisions, recommendations, assumptions, and open questions.
10. Draft or update the specification(s).
11. Review them against inputs, decisions, and each other.
12. If unresolved unknowns are more than Low Impact, run the `ambiguity-gap-detector` skill against the specification(s) and resolve its findings with the user.
13. Resolve consequential ambiguity.
14. Ask the user whether to proceed to planning using the `writing-plans` skill, and hand off if they agree.
15. Stop at the specification(s).

**Do not implement the product.**
