# Readiness follow-up — 2027-01-01

Decision: **NO-GO**. R02 technical acceptance remains in place; independent accounting sign-off remains open. No Production deployment, paid upgrade or merge is authorized.

## Security change and rollout order

- Every ordinary Drizzle statement now requires an authenticated agency scope and binds its connection with transaction-local `app.current_agency_id`. Explicit transactions bind once. Failed statements roll back before releasing the connection.
- Authentication creates an empty request-local lease synchronously before its first await. It grants the tenant only after identity, membership, subscription and feature checks pass. No cross-request authorization cache is introduced. Lazy query builders execute inside their explicit scope.
- Global platform and scheduled work require separate explicit authorization, then use `ADMIN_DATABASE_URL`; ordinary missing context never selects that connection. Platform authorization checks the current Firebase user, including disabled/deleted accounts. Public registration bootstraps only its newly generated agency through the restricted role.
- Custom migration **0017** applies forced restrictive policies to all 59 business tables: direct tenant columns, the agency's own ID, and ticket coupons through their parent ticket. Nullable legacy idempotency keys are service-only. The seven shared GOSI reference rows are readable; runtime writes are denied. Unknown public tables abort activation for classification.
- The trusted DDL role is the only global policy exception, captured as an actual PostgreSQL role, never a client-settable bypass flag. Runtime must not own tables or inherit that role. Activation also revokes runtime TRUNCATE/REFERENCES/TRIGGER and public-schema CREATE.
- **Do not run 0017 against an existing serving environment before the context-aware runtime is deployed and verified.** Fresh empty targets apply the complete migration chain before receiving traffic. Existing Preview activation is a fixed-operation endpoint, requiring a fresh platform identity and the exact approved Preview project, Firebase project and build ID. It never accepts SQL or changes financial rows.
- Activate only after the approved alias serves this runtime. Then verify the runtime role, all restrictive policies, missing/wrong context, A/B APIs and UI, valid administration/onboarding/jobs, and unchanged financial snapshots. An older boot cannot override the new restrictive policies by reinstalling its permissive policy.
- After activation, rollback may only use a context-aware runtime. Never restore the previous fail-open policy to make an old deployment work.

## Validation recorded so far

- Isolated PostgreSQL tests exercise the actual Drizzle Neon adapter using local PostgreSQL transport, a distinct non-owner/NOBYPASSRLS runtime role and a single reused connection. All 59 business tables deny unbound reads; positive A/B rows test tenant reads, cross-tenant write rejection, idempotency, and parent-owned coupons. HTTP continuations and concurrent requests test context separation. Explicit service scopes, failed authentication and onboarding are covered.
- Initial full regression: 157 files passed; five files had 25 failures. Six failures were outdated platform identity mocks; sixteen were an obsolete context mock. Three UI test failures were reproduced on unchanged HEAD: two fixed dates became equal to the default at the new year; one assertion used an old aging heading. Only the test fixtures/assertions changed. The five files subsequently passed all 106 tests. The expanded strict runtime suite passed 11 tests.
- Settings support/VAT/quote/document views now select only their response fields in SQL, without fetching SMTP/ZATCA secret columns. Context authorization and role checks remain uncached. Live performance must be assessed from the saved matched samples, not inferred from source changes.
- Live baseline: eight read-only financial requests across existing A/B accounts, and twelve serial settings requests (context/document/VAT, same account). No financial or account writes. Provider metrics are retained separately for actual comparison after rollout.

## Resource progress and remaining evidence

- Created empty Vercel project `masarat-erp-production-ready` (`prj_gSsMujVrVG7qR1irzbuVLbIYvQAd`), with no Git link or deployment.
- Created independent Neon `purple-frost-73503353` / Vercel store `store_hpWE7IotLLLixg9l`, verified `free_v3` / Free / no payment method required. Connected only to the new project, as sensitive ADMIN-prefixed variables for Preview and Production. No business data copied. Schema/runtime-role initialization and inventory are still pending; resource creation alone is not a clean-production PASS.
- Created independent private Blob store `store_jSFScZpGXVpsDeET`. Empty provider inventory; application binding and credential isolation still pending.
- Firebase CLI has no owner session. A fresh official authorization session was requested; the first link failed `invalid_request: Unable to verify client`, and a new session was generated. Independent production/restore identities remain unproved.
- Managed periodic backup and full managed recovery remain OPEN. The previously recorded 9.919-second local/emulator rehearsal remains local evidence only, not managed recovery acceptance. A feature-branch workflow cannot prove a periodic default-branch schedule while PR #26 must remain unmerged.
- Latest pre-test Hobby CPU: 3.4040025 / 4 hours (85.1000625%), 35m45.591s remaining, rolling window 2026-12-02 06:44:09.671 UTC through 2027-01-01 06:44:09.672 UTC. No load test is authorized on the shared Preview.

All live security activation, independent identity, managed periodic/recovery and final accounting gates remain open until actual evidence is attached. Keep PR #26 draft and preserve A/B data.
