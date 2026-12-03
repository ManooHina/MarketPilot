# Security

## Backup and recovery

Use encrypted PostgreSQL backups with provider-managed point-in-time recovery for production. For a portable restore test, export using a restricted operator connection with `pg_dump --format=custom --file=marketpilot.backup`. Restore into a fresh isolated database using `pg_restore --exit-on-error --dbname=<isolated-database> marketpilot.backup`. Restore role grants using the environment's reviewed role provisioning. Keep backup files off developer workstations where practical, record recovery timings, and test tenant isolation and queue state on the restored database before a cutover.

Keep model, email, n8n and publishing credentials absent on a restore target until queues have been reviewed. Uncertain operations must be reconciled against the provider before any restart or replay. Secrets and provider app credentials require their own recovery and rotation procedure. Configure ingress TLS and explicit proxy hop count, audit access to backups and secrets, and alert on database readiness, queue backlog and uncertain operations. A production restore drill has not been run.

## Agent boundary

The Control Center checks company write access in Express and in RLS. Catalog access is opt-in per company and agent. The model adapter has no tools that publish, contact customers, alter records or spend on advertising. Prompts and results are persisted and available to authorized company editors. Configure retention, audit access and provider usage quotas before a production rollout. The synchronous run transaction cannot guarantee exactly-once charging if a process fails after the provider accepted a request.

Implemented locally: restricted database role, tenant row policies, joint tenant/brand keys, transactional audit entries, parameterized queries, schema validation, bounded JSON bodies, scrypt password hashing, digested sessions, HttpOnly and SameSite cookies, session revocation, and local login throttling.

Bootstrap a first super administrator by registering a dedicated account and setting its `pilot.users.super_admin` flag for the verified account through the database owner. Restrict and record privileged operator access. Super administrators have intentional cross-tenant visibility.

Signed n8n callbacks require a one-time nonce in addition to the five-minute HMAC window. `pilot.workflow_callback_nonces` records each `(company, execution, nonce)` and rejects replays. A callback that carries a valid nonce may complete an execution that is still `dispatching`, so a fast callback is stored before the worker records acceptance. A callback cannot approve an action, change a policy verdict, or dispatch a forbidden action. Rotate `N8N_OUTBOUND_SECRET` and `N8N_CALLBACK_SECRET` together with the n8n credential store. Do not place those values in the database or the browser. Uncertain workflow executions are not replayed automatically; `pilot.reap_workflow_executions` moves timed-out acceptances to uncertain and stale uncertain rows to dead letter for review.

Before release: use managed identity and MFA for privileged users, verified email, session lifecycle management, distributed throttling, explicit reverse proxy config, signed webhooks with replay rejection, encryption and key rotation for credentials, TLS enforcement, restore rehearsals, monitoring, privacy export/erasure, retention and incident response. Conduct a tenant isolation review covering APIs, jobs, cache, backups, exports, retrieval and storage.

Advertising and other high-impact actions require a control enforced by API and workers, independent of model output. Bind an approval to tenant, exact action version, limits and expiry. Reserve funds transactionally before provider calls. Reconcile ambiguous outcomes and prohibit retries that could duplicate spend.
