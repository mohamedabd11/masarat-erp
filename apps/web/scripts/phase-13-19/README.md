# Deferred revenue regression tests — 13.19

The isolated suite checks the fixes against the 13.18 scenarios. It replaces
the old diagnostic expectations with accounting invariants. The reader remains
unchanged. The full suite is separate from the default Vitest and Next.js builds.
Run all tests in file order, including the first single-invoice retry case.

## Reader

`reconcile(pool, agency, today)` in `reconcile.mjs` accepts a dedicated local
node-postgres pool, an agency ID and a YYYY-MM-DD UTC business date. The date
classifies due vs future invoices, not a cutoff for reconstructing past ledgers.
The reader uses a REPEATABLE READ, READ ONLY transaction, sets the transaction's
agency context, also filters each table by agency, and rolls back. It neither
imports application posting code nor corrects data.

Scope is the current snapshot of 380/388 invoices with a deferral date, recognition
marker, or linked 3201 movement, their non-cancelled 381 notes and posted
invoice/receipt journals. Each row includes status, reasons and account balances.
Amounts are signed credit minus debit, serialized as decimal integer strings in
halalas. A null expectation means the original could not be used. A review flag
takes precedence over any numeric comparison. Expected amounts are analytical
targets, not recommended journal entries.

The comparison uses cumulative gross cancellation against the original sale for
2000/4000/3201/4100, with integer rounding per account. The marker moves the
expected remaining principal to 4100. For 2200 the comparator uses invoice tax
less linked note tax, including the effect of retained fees. It is not a tax
calculation or an audit of unsupported documents. Manual journals without
document links, unsupported sources, non-proportional historical allocations and
orphan notes require separate review. The reader holds one agency snapshot in
memory. It is intended for small synthetic datasets.

## Fixture runner

Use only a fresh disposable PostgreSQL 16 cluster on a private Unix socket
`/workspace/audit1319/socket`, port 55419, with TCP disabled, in an isolated
workspace. The evidence archive contains the setup and runner scripts. Apply
the registered 0000–0008 migrations to each **empty** database. The fixture
writer is separate from the reader. It inserts synthetic records, invokes real
handlers with mock identity and local transport, and retains test data for
inspection until the disposable cluster is retired. It refuses nonempty
agency/invoice tables. No external Firebase or ZATCA credentials are needed.

Run from apps/web using the archive's `runtest.sh` wrapper with
`--config scripts/phase-13-19/vitest.config.mjs`. Use a fresh database for
each invocation. The order of the tests matters. Do not shuffle or filter them.
Database suffixes are labels only. Both candidate and fixed run identical
application code. The reverse runs swap both insertion order and synthetic creation times.

| Database suffix | Database user | First group inserted |
|---|---|---|
| candidate | auditlimited | 200 missing journals |
| fixed | auditowner | 250 valid sales |
| reverse_limited | auditlimited | 250 valid sales |
| reverse_owner | auditowner | 200 missing journals |

## Acceptance criteria

- A failed attempt during a closed period remains eligible after reopening.
  Success clears the retry record. An expired budget starts no new posting.
- With a partial historical release both routes return HTTP 409 and leave the
  original financial state intact. A valid prior credit reduces the required
  release. Three equal credits on the mixed sale leave no residual balances.
- Over four runs of at most 200 attempts, 250 distinct healthy invoices post
  exactly once for a combined 2,500,000 halalas. The 200 invalid invoices never
  get recognition markers. Counts are 0/200/50/0 with older invalid invoices
  and 200/50/0/0 with older valid invoices. These counts assume each invocation
  fits the time budget. The test also exercises an already exhausted budget.

These are synthetic workloads. They do not measure remote database latency,
historical customer balances or the incidence of anomalies in production.
