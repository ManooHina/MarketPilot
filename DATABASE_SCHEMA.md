# Database schema

## Agent Control Center migration

`db/002_agents.sql` adds `pilot.agent_settings` and `pilot.agent_runs`, each keyed by company. Run records include actor, input, provider, status, output, elapsed time, and token use. Both tables apply tenant RLS and existing catalog write-role checks. A run identifier is unique within its company.

The first executable migration is `db/001_core.sql`. It creates the private `pilot` schema, users, sessions, companies, memberships, brands, products and append-only application audit events. Brand and product IDs use composite tenant keys. A composite foreign key prevents attaching a product to a brand owned by another company. Money uses integer minor units and three-letter currencies. Stock is nonnegative.

RLS checks live memberships or the operator-managed platform flag. The application sets its authenticated actor only for the current transaction. Tenant onboarding uses a narrow private database function to atomically create company, administrator membership and activity. The runtime role has no owner, BYPASSRLS or DDL privileges.

## Planned migrations

- Business profiles, asset manifests, variants, stock movements, price rules and import batches.
- Contacts, conversations, messages, tickets, leads, sales stages and conversions.
- Integration accounts, credential references, provider IDs, inbound events, jobs and execution receipts.
- Knowledge sources and chunks, agent permissions, run steps and cost ledger.
- Posts, calendars, creative assets, campaigns, ad groups, budgets, approvals and experiments.
- Competitors, public source observations, metrics, forecasts and reports.

Each tenant-owned table requires a tenant key, applicable brand-scoped constraints, reviewed grants and negative access tests.
