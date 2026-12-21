# Phase 13.38 — isolated Next.js HTTP checks

`prepare.py` creates a new disposable Next.js app under `/workspace/audit1338/fixture`.
The production app and its Next config are never rewritten. This fixture imports
its original invoice and settings handlers, auth checks and invoice component.
It replaces only Firebase SDK entry points and the Neon transport with synthetic
SDKs and local `pg`/Drizzle. Next's HTTP routing and serialization remain real.

The config requires the exact isolated flag, source checkout and local database
URL shape. `guard.cjs` verifies those constraints without making connections.
The runner binds the fixture to **127.0.0.1:31338**, uses a Unix-only PostgreSQL
cluster, clears inherited environment variables and stops both servers afterward.
Before sending test mutations, readiness checks require the fixture identity
header and database-role suffix, preventing accidental writes to an unrelated
listener on the test port. Never expose the fixture as a preview or deploy these test SDKs.

Use the delivery package's runner README for database setup and test commands.
`http.cjs` covers 15 cases per database role, including six browser journeys in
Arabic/English. Missing/invalid identities, account state, role, tenant and actor
checks use the real application code after synthetic token decoding. It also
checks malformed bodies, the actual development memory limiter, VAT changes and
lost committed responses. No live Firebase, Neon, Upstash or ZATCA is contacted.

This is a minimal Next application around the original handlers and form. It does
not prove the original dashboard shell, middleware, deployment headers, production
build serving or proxy behavior. ZATCA follows its original no-onboarding skip gate.
