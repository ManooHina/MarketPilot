# System architecture

## Decisions

Use a React and TypeScript SPA served alongside a same-origin Express API. Start with a modular monolith for one deployable and transactional writes. Extend charts with Recharts when observed metrics exist. Current styles use CSS with shared theme variables. PostgreSQL's foreign keys, transaction semantics and row policies address relational ownership and isolation directly. MongoDB Atlas would require more application-level integrity logic for this domain. Target Supabase-managed PostgreSQL and private object storage after provisioning, with managed identity, MFA and account recovery planned before commercial release.

The server authenticates an opaque cookie against a hashed session record, sets current actor within a transaction, and applies API permission checks in addition to RLS. Local sign-in supports testing before a managed identity project exists. A separate database owner applies migrations and can bootstrap the first platform administrator through the documented operator procedure.

Use a PostgreSQL outbox and leased worker jobs with retries, jitter, deadlines, idempotency and dead-letter visibility. Add Redis if measured queue contention or distributed rate limits justify it. n8n should handle provider-specific triggers and scheduled/batched delivery around typed backend endpoints. Tenant identification and approvals remain in the application. Keep provider credentials in managed secrets or under envelope encryption.

## Planned agent and analytics flow

The supervisor leases a tenant-scoped job, resolves its policy and brand scope, and passes narrowly permitted tools to a specialized agent. Retrieval filters on tenant and permitted brand before returning source-labeled chunks. Use private object storage and pgvector after baseline lexical retrieval is measured. Models return structured drafts and citations. A deterministic policy service handles approval, spending limits and verified provider results. Store usage and outcomes for each execution.

Unify provider metrics with their source, collection timestamp, attribution window and currency. Maintain forecasts separately. Store signed webhook receipts with a unique provider event key and reconcile ambiguous provider outcomes before retrying. Deploy the Node container behind HTTPS with managed database and secrets. Sites supports Worker or static hosting and does not directly host the chosen Express/Postgres container.
