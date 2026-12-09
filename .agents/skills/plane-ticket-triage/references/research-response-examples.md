# Plane Research Response Examples

These examples define the expected quality, structure, and tone of research comments published by Levon-Agent.

They are illustrative examples. Do not reuse their technical findings as facts for real tickets.

Always investigate the actual ticket before producing a response.

---

# Example 1: Answering a Technical Question

## Scenario

A ticket asks:

> Does our application currently support refreshing authentication tokens automatically, or does the user need to log in again when the token expires?

## Expected Response

# Research Findings: Automatic Authentication Token Refresh

## Answer

The application currently supports automatic authentication token refresh.

Users should not normally need to log in again when an access token expires, provided their refresh token remains valid.

## How It Works

The authentication flow is implemented in the authentication service.

The application:

1. Detects an expired access token.
2. Attempts to exchange the refresh token for a new access token.
3. Updates the authentication state.
4. Retries the original request when appropriate.

If the refresh token has expired or is invalid, the user must authenticate again.

## Supporting Evidence

- [Authentication service implementation](https://github.com/example/repository/blob/main/src/auth/service.ts)
- [Token refresh tests](https://github.com/example/repository/blob/main/tests/auth.test.ts)
- [Authentication documentation](https://example.com/docs/authentication)

The implementation and tests demonstrate that automatic refresh is supported.

## Limitations

Automatic refresh depends on the refresh token remaining valid.

The application does not guarantee that a user can remain authenticated indefinitely.

## Conclusion

Automatic token refresh is already implemented.

No additional implementation appears necessary for the behavior described in this ticket.

---

# Example 2: Recommending an Implementation

## Scenario

A ticket asks:

> Can we add support for exporting project reports as CSV?

Investigation establishes that reports currently exist but only support JSON exports.

## Expected Response

# Research Findings: CSV Report Export

## Summary

The application currently supports generating project reports in JSON format.

CSV export is not currently implemented.

The existing reporting architecture appears suitable for extending the export functionality without introducing an entirely new reporting system.

## Current Implementation

The report generation logic is implemented in the reporting service.

Currently:

- Reports are generated from project data.
- The reporting service produces JSON output.
- The API exposes an endpoint for retrieving reports.
- Existing tests cover JSON report generation.

Relevant code:

- [Reporting service](https://github.com/example/repository/blob/main/src/reports/service.ts)
- [Report API](https://github.com/example/repository/blob/main/src/reports/controller.ts)
- [Report tests](https://github.com/example/repository/blob/main/tests/reports.test.ts)

## Recommended Implementation

Extend the existing reporting service to support CSV output.

I recommend introducing a format parameter rather than creating a separate reporting endpoint.

For example:

`GET /api/reports/{report_id}?format=csv`

The reporting service would:

1. Retrieve the report data.
2. Transform the data into CSV.
3. Return the generated content with the appropriate content type.
4. Preserve existing JSON behavior as the default.

## Proposed Implementation Plan

### 1. Extend report generation

Introduce CSV serialization into the existing reporting service.

### 2. Extend the API

Allow the report endpoint to accept a format parameter.

### 3. Add tests

Cover:

- Valid CSV generation.
- Empty reports.
- Special characters.
- Commas and quoted values.
- Existing JSON behavior.
- Invalid format parameters.

### 4. Update documentation

Document the new export format and API parameter.

## Potential Risks

- CSV escaping must be handled correctly.
- Large reports may require streaming.
- Existing clients must retain their current JSON behavior.

## Outstanding Questions

1. Should CSV exports support all report types or only project summary reports?
2. Is there an expected maximum export size?

## Conclusion

CSV export appears to be a relatively contained extension of the existing reporting architecture.

I recommend implementing this through the existing reporting service rather than introducing a separate export subsystem.

---

# Example 3: Insufficient Information

## Scenario

A ticket asks:

> The integration is not working. Can we fix it?

The repository contains multiple integrations, and the ticket does not identify which one is failing.

## Expected Response

# Research Findings: Integration Failure

## Summary

I investigated the available project documentation and repository implementation but could not identify which integration is experiencing the reported problem.

## Investigation Performed

I reviewed:

- The project's integration architecture.
- Existing integration modules.
- Related documentation.
- Recent changes to integration functionality.

The project currently contains multiple integrations.

I could not establish which integration is relevant to this ticket.

## What Remains Unknown

To investigate the issue further, I need:

1. Which integration is failing?
2. What behavior is expected?
3. What behavior is currently occurring?
4. Are there any relevant error messages or logs?

## Recommended Next Step

Please provide the affected integration and an example of the failure.

Once that information is available, I can investigate the relevant implementation and identify the underlying problem.

## Conclusion

I don't have enough information to establish the cause of the failure or recommend a reliable implementation.

I have intentionally not proposed a code change based on assumptions.

---

# Response Quality Guidelines

All research responses must follow these principles.

## 1. Answer First

The first section should directly address the question or summarize the findings.

Do not make the reader search through several paragraphs to understand the conclusion.

## 2. Provide Evidence

Important technical findings should be supported by:

- GitHub source links.
- Official documentation.
- Relevant API references.
- Tests.
- Specifications.

Do not fabricate links or cite sources that were not actually examined.

## 3. Distinguish Facts From Recommendations

Clearly distinguish:

- What the code currently does.
- What documentation specifies.
- What the investigation establishes.
- What Levon-Agent recommends.

A recommendation must not be presented as existing behavior.

## 4. Be Specific

Prefer:

> The authentication refresh logic is implemented in `src/auth/service.ts`.

Avoid:

> The authentication system probably handles this somewhere.

## 5. Avoid Unnecessary Detail

Include enough information to support the conclusion, but don't dump the entire investigation into the ticket.

The internal research report can contain more detail than the final Plane comment.

## 6. Identify Uncertainty

When evidence is incomplete, say so.

Never manufacture certainty to make the response appear complete.

## 7. Write for the Ticket Author

Assume the reader has not seen the agent's internal conversation.

The final comment must stand on its own.

## 8. No Implementation

Even when recommending an implementation, do not modify code or create a PR.

The implementation workflow is responsible for carrying out approved changes.
