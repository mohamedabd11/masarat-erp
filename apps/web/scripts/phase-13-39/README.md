# Phase 13.39 — credit/debit note HTTP checks

`prepare.py` reuses phase 13.38's isolated Next fixture and SDKs in a fresh
`/workspace/audit1339/fixture`, updates only its local test identifiers, and adds
re-exports of the original credit/debit handlers. Production config is untouched.
The runner requires the fixture identity header before sending mutations and
binds only to `127.0.0.1:31339`; PostgreSQL uses a local Unix socket on 55441.
Never publish this fixture or use production environment files.

Run the delivery package's setup/runner instructions. `guard.cjs` checks the
prepared config's local-only activation rules without making connections.
`http.cjs` covers 16 cases per database role: malformed JSON and metadata,
unchanged nullable payload replays, original VAT versus current agency VAT,
foreign originals/customer mismatch, concurrent cumulative caps, and role/account
rejections. It verifies failed requests leave documents, journals, keys, counters,
credits and audit rows unchanged. Independent readback applies the negative sign
to credit-note AR/revenue/VAT and reconciles credited originals to linked notes.

Firebase token decoding and the database transport remain synthetic/local. Auth,
authorization, original locking, accounting and HTTP handling are original code.
The note APIs retain their existing key/agency retry contract; these tests do not
introduce the direct invoice v2 receipt policy or a new actor ownership policy.
No historical records, accounting/tax policies or schema are changed.
