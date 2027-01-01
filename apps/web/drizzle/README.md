# Database migration chain

`meta/_journal.json` is the only authoritative execution order. The active
chain is deliberately contiguous from journal index 0 through 16:

1. `0000_safe_puff_adder`
2. `0001_quotes_conversion_tracking`
3. `0002_hr_suppliers_constraints`
4. `0003_canonical_schema_reconciliation`
5. `0004_runtime_database_hardening`
6. `0005_runtime_invariant_indexes`
7. `0006_registered_schema_completion`
8. `0007_clever_living_mummy`
9. `0008_normalize_credited_invoice_status`
10. `0009_phase_1322_financial_guards`
11. `0010_exchange_rate_display_fields`
12. `0011_buyer_address_and_audit_backfill`
13. `0012_customer_national_address`
14. `0013_zatca_environment_profiles`
15. `0014_invoice_installment_plans` — optional booking links for direct invoice
    plans, plus one active plan per agency/invoice. No business amounts change.

16. `0015_group_member_billing` — explicit group VAT basis and fixed member
    pricing with a unique canonical booking link. Legacy group prices remain
    undecided; no historical amounts change.

17. `0016_financial_statement_reviews` — period-scoped presentation metadata,
    fail-closed agency RLS and mandatory application audit. No journals, account
    classifications, opening balances or existing business rows are modified.

Files under `archive/legacy-unregistered` are retained for audit history only.
They were never registered in the Drizzle journal and must not be executed.
Their schema effects are superseded by the canonical reconciliation and the
registered completion migrations.

Create future migrations with the repository's pinned Drizzle tooling so the
SQL file, journal entry, and schema snapshot are generated together. Do not add
manual numbered SQL files without a matching journal entry and snapshot.
