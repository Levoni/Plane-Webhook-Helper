## Git workflow

Use feature branches with Git Worktrees off the default branch. One conventional commit per PR (e.g. `feat: add patient search filter`). Rebase onto the latest default branch before PR. Remove worktree after merge.

## QA review: required before opening a PR

Before opening any PR, run an independent QA review using the `qa-review` skill. The QA reviewer did not implement the feature — their job is to try to break it.

Provide the QA reviewer with:

- Acceptance criteria from the Jira story
- The diff against the default branch (e.g. `git diff origin/HEAD...HEAD`)
- The test files written

All `critical` and `high` findings must be resolved or explicitly accepted with written rationale before the PR is opened. Update the PR template's QA Review section with findings count, resolved count, and any accepted risks.

## Pull requests

Always use `gh pr create --fill` (gh targets the repo's default base branch). Use `--body` for custom descriptions. Never just print a URL.

## Complexity: max 10

ESLint enforces `complexity: 10`. Each `if`/`else if`/ternary/`&&`/`||`/`case`/`for`/`while`/`catch`/`?.` counts +1. Stay under by extracting sub-components, helper functions, and lookup objects.

## CI/CD

CI workflows are provisioned per repository by the Architecture Hub golden path — they are not shipped by this kit. The standards below are the bar those pipelines enforce, and you should verify them locally before opening a PR regardless of where they run.

## Test coverage: 85% minimum

Run your project's coverage script and ensure lines, functions, branches, and statements each meet the 85% threshold. Write or update tests for any new or changed logic in touched files. Re-run to confirm all thresholds pass.

## Existing tests are the API contract

Changing an existing test to make it pass is a breaking API change. Do not modify, delete, skip, or weaken one without asking the developer to reply with **"I UNDERSTAND — this is a breaking change."** Nothing softer counts. On confirmation, touch only the listed tests and flag the break in the PR description.

## Test must pass

Before committing a PR, the tests for the framework must pass.

## QA and Product Verification

Before writing code, derive test cases from acceptance criteria. For each acceptance criterion in the Jira story or PRD:

- **Criterion**: The specific acceptance criterion
- **Test strategy**: How it will be verified (unit test, E2E test, manual verification)
- **Type**: Automated or manual
- **Result**: Pass/fail status

Every feature must have tests covering:

- **Happy path**: Expected user flow with valid inputs
- **Negative cases**: Invalid inputs, error conditions, validation failures
- **Edge cases**: Boundary values, empty states, maximum limits
- **Permissions**: Authorization checks when relevant
- **Regressions**: Existing behavior that could break

The goal is to turn acceptance criteria into verifiable test coverage before implementation begins.

## Dependency audit: no high-severity vulnerabilities

If adding or updating dependencies, run `npm audit --audit-level=high` and resolve any high-severity vulnerabilities before pushing.

## Documentation

Check `Doc/`, `adrs/`, `*_PLAN.md`. Update anything referencing changed behavior/APIs/models. Mark completed plan steps as done.

## Prettier: must pass

Run your project's format script to format the entire project, then its format-check script to confirm clean (all files, not just touched ones).

## Commit messages: conventional commits

Use conventional commits (e.g. `feat:`, `fix:`, `test:`, `doc:`, `chore:`). Every commit must include a ticket reference in the body: `Plane: GUANDLETDL`.
