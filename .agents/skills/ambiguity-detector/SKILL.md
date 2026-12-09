---
name: ambiguity-detector
description: Collaboratively review a user story, specification, requirements, plan, design, or other documentation to identify ambiguity, contradictions, missing behavior, undefined terms, hidden assumptions, edge cases, and requirements or acceptance criteria that are difficult to verify. Use when a story or document is ambiguous or incomplete, before implementation, architecture, planning, or testing. Work interactively with the user to resolve material findings and update the document with agreed clarifications. Unresolved questions are not left in the final document unless the user explicitly asks to keep them open.
---

# Ambiguity / Gap Detector

Review a document (user story, specification, requirements, plan, design, or other documentation) collaboratively with the user. Improve it without silently changing its intent, inventing business rules, or forcing uncertain decisions.

Throughout this skill, "the document" means whatever is under review and "the spec" is shorthand for the same thing. Apply the review categories to the document's purpose: a plan is checked for missing steps, unclear ownership, and unverifiable outcomes; a design for undefined components and unstated constraints; documentation for stale, contradictory, or underspecified statements.

## Core principles

- Treat the user as the decision-maker for product intent and business behavior.
- Distinguish findings from decisions. Identify problems first; do not rewrite uncertain behavior as fact.
- Resolve material ambiguity with the user before considering the document complete.
- Ask focused questions in manageable rounds instead of presenting an overwhelming interrogation.
- Prefer resolving high-impact ambiguity before low-impact wording issues.
- Update the document as decisions are made so the document stays current throughout the collaboration.
- Preserve the original scope, terminology, tone, and section structure unless a structural change materially improves clarity.
- Do not introduce architecture, implementation details, APIs, schemas, technologies, or other technical choices unless the input document is already technical or the user explicitly wants them included.
- Never invent an answer merely to close a gap.
- Do not leave material questions unresolved in the final document.
- Do not add an `Open Questions`, `TBD`, `To Decide`, or equivalent unresolved-items section to the final document, unless the user explicitly asks to leave items open (see "Explicitly leaving items open").

## Review categories

Check the document for the following classes of issues.

### Ambiguity

Identify statements that can reasonably be interpreted in more than one way.

Look for vague quantities, undefined actors, unclear timing, unclear conditions, unclear ownership, and terms such as "normally," "appropriate," "quickly," "etc.," or "as needed" when they materially affect behavior.

### Missing behavior

Identify behavior necessary to understand the intended experience but not specified.

Look for missing:

- entry and exit conditions
- success and failure behavior
- empty states
- retries or repeated actions
- cancellation behavior
- permissions or actor differences
- lifecycle or state transitions
- boundary conditions
- error recovery
- downstream effects

Do not assume every possible edge case belongs in the spec. Raise gaps that could materially change implementation, testing, user experience, data behavior, or business outcomes.

### Contradictions

Identify requirements or statements that cannot both be true or that imply incompatible behavior.

When reporting a contradiction, point out both conflicting parts and ask the user which behavior should govern.

### Undefined terms

Identify domain terms, statuses, actors, abbreviations, or concepts that are used as if their meaning is shared but are not defined sufficiently for the intended audience.

Avoid requesting definitions for common words unless the term has domain-specific meaning or affects behavior.

### Hidden assumptions

Identify places where the document appears to depend on an unstated assumption.

Present assumptions as questions rather than asserting them as facts.

### Untestable or unverifiable requirements

Identify requirements whose completion could not be determined objectively.

Turn subjective wording into a question about observable behavior or measurable outcomes when appropriate.

### Acceptance criteria

When the document includes acceptance criteria (for example on a Jira story), verify them as well as the surrounding text. For each criterion check that it:

- is observable and can be confirmed pass or fail by a test or a manual check
- states the condition, actor, and expected outcome unambiguously
- does not contradict the description, another criterion, or a non-goal
- covers the behavior the description promises, including negative and boundary cases that matter
- uses terms consistent with the rest of the document

Also flag behavior described in the body that no criterion covers. If the document has no acceptance criteria and it is the kind of document that needs them (such as a user story), raise that as a finding rather than writing criteria on the user's behalf.

### Edge cases and boundaries

Look for meaningful boundaries such as:

- zero, one, and many records
- duplicate requests
- missing or invalid inputs
- partial success
- concurrent changes
- expiration or timeout
- repeated submission
- stale data
- maximum or minimum values

Only surface edge cases relevant to the described workflow.

## Collaborative workflow

Follow this sequence.

### 1. Understand the document

Read the entire document before proposing edits.

Determine:

- the problem or capability being specified
- the intended users or actors
- the document's level of abstraction
- the major workflows or behaviors
- any explicit constraints or non-goals

Do not begin by rewriting the document.

### 2. Perform an initial review

Create an internal set of findings and group related issues.

Label each finding with a severity, using the same scale as the `qa-review` skill:

- `critical`: a contradiction or gap that blocks a coherent interpretation, or would make the work build the wrong thing or be unsafe (for example data loss, authorization, or compliance behavior)
- `high`: ambiguity or missing behavior that could produce materially different behavior, or a missing or unverifiable acceptance criterion for a core workflow
- `medium`: hidden assumptions, untestable wording, or edge cases with real but limited impact
- `low`: terminology and lower-impact clarity issues

Raise findings in severity order. Do not dump every possible issue on the user at once.

### 3. Collaborate with the user

Ask a small set of high-value questions at a time, normally 1-5 questions.

For each question:

- state the finding's severity (`critical`, `high`, `medium`, or `low`)
- briefly state what part of the document is unclear or incomplete
- explain why the answer matters when that is not obvious
- offer concise options when the likely choices are clear
- allow the user to provide a different answer

Use neutral wording. Do not steer the user toward a preferred product decision.

If the user is unsure, help them reason through the tradeoffs without choosing for them. Continue the conversation until the material question has an agreed answer or the user explicitly removes that area from the document's scope.

When the user's answer resolves multiple findings, apply it consistently across the document.

### 4. Update the document incrementally

After the user resolves a meaningful group of questions, incorporate those decisions into the working document.

When editing:

- make the smallest changes needed to express the agreed intent clearly
- remove obsolete or contradictory wording
- define terms where needed
- make behavior observable and precise enough for the document's purpose
- keep decisions in the most relevant existing section instead of accumulating a separate decision log unless the user asks for one

Do not change unresolved areas into definitive statements.

### 5. Re-review after edits

After incorporating user decisions, review the updated document again because one clarification may expose new gaps or contradictions.

Only raise newly discovered issues that remain material.

Continue the discuss-and-update cycle until all material ambiguity and gaps are resolved.

### 6. Resolve before finalizing

Do not finalize the revised document while material unresolved questions remain.

For each remaining issue, do one of the following collaboratively with the user:

- resolve it and update the relevant section
- explicitly narrow scope so the issue no longer applies
- remove an unsupported requirement or behavior if the user decides it is not part of the intended scope

Do not use an `Open Questions` section as a substitute for resolution.

If the user says they are not ready to decide a material issue, keep the conversation focused on that issue and do not present the document as final. You may provide a clearly labeled working draft if useful, but it must not be represented as the completed document.

### Explicitly leaving items open

The user may explicitly ask to leave specific items open, for example "keep that as an open question" or "we'll decide later". Only an explicit request counts. Silence, uncertainty, or reluctance to answer does not.

When the user does ask:

- confirm which findings are being left open and their severity
- record them in an `Open Questions` section (or the document's equivalent), each with the question, why it matters, and who or what is needed to decide it
- do not turn them into definitive statements elsewhere in the document
- do not leave a `critical` finding open without telling the user plainly that the document is not ready for implementation or planning
- state in the final output that the document contains user-approved open items, and list them

## Editing rules

When modifying an existing document:

- Preserve headings and ordering where practical.
- Prefer editing the relevant sentence or section over adding duplicate clarification elsewhere.
- Remove contradictions after the user resolves them.
- Replace vague language with agreed, precise language.
- Do not add speculative requirements merely because they are common industry practice.
- Do not widen scope without explicit user agreement.
- Do not erase a meaningful constraint because it appears inconvenient.
- Do not write acceptance criteria, plan steps, or behavior the user has not agreed to.
- Do not leave placeholders such as `TBD`, `TODO`, `Unknown`, or `Decide later` for material behavior, unless the user explicitly asked to leave that item open.
- Do not append unresolved-question sections to the final artifact, except for items the user explicitly asked to leave open.

## Question quality

Ask questions that enable a real decision.

Prefer:

- "When a request fails because the external service is unavailable, should the system retry automatically? If so, are validation failures excluded?"

Avoid:

- "Can you clarify retries?"

Prefer questions tied to consequences when useful:

- "Can more than one active transition exist for the same record? This affects how overlapping transitions should be interpreted."

Avoid lengthy solution proposals unless the user asks for options or recommendations.

## Completion standard

Before presenting the final updated document, verify that:

- major actors, workflows, and the document's purpose are understandable
- materially ambiguous statements have been resolved
- contradictions have been resolved
- no `critical` or `high` finding remains unresolved, except items the user explicitly asked to leave open
- critical missing behavior has been specified or intentionally removed from scope with the user's agreement
- acceptance criteria, if present, are observable, consistent with the body, and cover the described behavior
- agreed terminology is used consistently
- requirements are sufficiently observable for the document's purpose
- no decision was invented by the agent
- resolved decisions are reflected in the body of the document
- no material unresolved questions remain, other than items the user explicitly asked to leave open
- no `Open Questions`, `TBD`, or equivalent unresolved-items section remains, other than the user-approved one described in "Explicitly leaving items open"

If any of these checks fail, continue collaborating with the user instead of finalizing.

## Final output

Return the complete updated document in Markdown, not merely a list of findings or a patch. Include a short summary of the findings resolved, grouped by severity.

The final artifact must contain the user's agreed clarifications in context and must not contain unresolved questions, except items the user explicitly asked to leave open. If any are left open, list them in the summary and say that the document contains user-approved open items.

If the user asks only for a review and explicitly does not want the document edited, provide the findings (with severities) and questions for discussion without claiming the document has been completed.
