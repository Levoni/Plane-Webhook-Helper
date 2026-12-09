---
name: focused-investigation
description: Investigate an existing codebase narrowly for a requested feature or change. Use before feature implementation to discover relevant files, execution paths, business logic, database tables and stored procedures, external API calls, and other direct dependencies. Present concise evidence-backed findings and, after asking permission, save a feature-specific Markdown reference and update existing documentation the findings show to be outdated. Never map the whole repository or modify application code.
---

# Focused Investigation

Investigate only the existing code and dependencies needed to understand a specific requested feature. This is a read-only discovery task, not implementation or repository-wide architecture documentation.

## Rules

- **Do not modify code, configuration, schemas, tests, or any existing application files.** Do not run mutating commands, migrations, or external requests with side effects.
- **Do not map the entire repository or application.** Avoid broad inventories of frameworks, packages, directories, or unrelated components.
- **Do not automatically create or update documentation.** First present findings and explicitly ask whether the user wants a Markdown file and whether existing documentation should be updated. Write only the files the user approves.
- Inspect source code before claiming behavior. Cite repository-relative paths and function/symbol names; add line numbers when practical.
- Distinguish verified facts, inferences, and items not verified. Never infer SQL tables, endpoints, or business rules from names alone.
- Prefer concise summaries over raw code dumps or exhaustive file lists.

## Workflow

### 1. Establish feature scope

Identify the requested feature, affected user flow, and known entry point, if supplied. Ask a focused question only when the feature cannot be located or its intent is materially ambiguous. Define the smallest plausible search boundary; avoid expanding beyond it without a concrete dependency trail.

### 2. Locate relevant code

Start with targeted searches for feature terms, UI labels, endpoint names, domain entities, handlers, or related tests. Inspect matching code and follow direct calls/dependencies outward only as needed to explain the feature. Use entry points such as routes, UI actions, jobs, or consumers when applicable.

Stop expanding when additional files no longer affect the requested behavior. Do not perform a general repository structure inventory.

### 3. Trace important logic

Explain the relevant execution path in plain language, for example `endpoint -> controller -> service -> repository -> database`.

Capture only meaningful behavior:

- Key functions/classes and their responsibilities.
- Business rules, branching, validation, permissions, calculations, and state changes.
- Important inputs, outputs, side effects, and error handling.
- Relevant feature flags or configuration that change this behavior.
- Existing tests that demonstrate feature behavior, if found in the targeted scope.

Avoid restating straightforward code line by line.

### 4. Identify direct external dependencies

Include only dependencies actually used in the traced feature path:

- **Database:** table/view names, stored procedures, significant queries, and read/write purpose.
- **External APIs:** service name, HTTP method and route when verified, request purpose, and response usage. Never expose credentials or secrets.
- **Other integrations:** message topics/queues, caches, file storage, events, or third-party services and their role.

For dynamically constructed identifiers or indirect clients, label unresolved targets **Not verified**. Do not invent schemas, payloads, or dependencies.

### 5. Present findings concisely

Use the following outline, omitting irrelevant sections:

```markdown
# Feature Discovery: <feature name>

## Scope

<One or two sentences describing what was investigated.>

## Relevant Code

- `path/file.ext` — `symbol`: why it matters.

## Execution Flow

1. <Entry point and what it does>
2. <Key processing steps>
3. <Result or side effect>

## Important Logic

- <Rule, condition, or behavior, with source path>

## External Dependencies

- **Database:** <table/procedure and purpose, or none verified>
- **APIs:** <method, endpoint, purpose, or none verified>
- **Other:** <queue/cache/etc. only if relevant>

## Gaps / Unverified Findings

- <Only material uncertainties, if any>
```

Keep each section short, group related files, and omit implementation recommendations unless explicitly requested. Clearly label **Inferred** or **Not verified** statements. "None found in inspected scope" does not mean none exist anywhere.

### 6. Check for related existing documentation

Before offering to save anything, look for existing documentation that covers the investigated feature. Search targeted locations such as `docs/`, `adrs/`, `*_PLAN.md`, `README` files near the traced code, and any prior feature discovery files (for example under `docs/feature-discovery/`). Search for the feature's terms, entry points, and key symbols; do not read every document in the repository.

For each related document found, compare it with the verified findings and note:

- statements that are now inaccurate or outdated (changed paths, symbols, flow, rules, tables, or endpoints)
- behavior the document omits that the investigation verified
- statements the investigation could not verify, which should be left as they are and not rewritten as fact

Present these as a short list of proposed updates, each citing the document path and the section affected. Do not edit anything yet.

### 7. Ask about persistence and documentation updates

After presenting the summary, ask the user about both of the following in one question:

- **Save:** "Would you like me to save this feature discovery summary as a Markdown file for future use?"
- **Update:** if related documentation was found, "Would you like me to update the existing documentation listed above to match these findings?"

Do not create or edit any file unless the user says yes. If approved:

- Save the concise findings to a feature-specific file such as `docs/feature-discovery/<feature-slug>.md`, or another user-specified location. Confirm the destination when unclear. Include the date and the commit SHA that was investigated so readers can tell when the summary may be stale.
- If a prior discovery file for the same feature exists, update it in place rather than creating a duplicate, and ask before overwriting it.
- Update only the statements in existing documents that the investigation verified to be wrong or missing, and only in the documents the user approved. Keep each document's structure and tone. Leave unverified statements unchanged and mention them in your final message.
- Do not change application code, configuration, schemas, tests, or any other files.

## Completion check

- Findings are tied to the requested feature, not a full application map.
- Important logic and direct external dependencies are identified where verifiable.
- Every material claim is backed by inspected source or marked uncertain.
- Output is short and readable.
- Related existing documentation was checked, and any needed updates were proposed.
- No changes were made without approval; documentation is offered rather than automatically written or updated.
