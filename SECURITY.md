# Security

Implemented locally: restricted database role, tenant row policies, joint tenant/brand keys, transactional audit entries, parameterized queries, schema validation, bounded JSON bodies, scrypt password hashing, digested sessions, HttpOnly and SameSite cookies, session revocation, and local login throttling.

Bootstrap a first super administrator by registering a dedicated account and setting its `pilot.users.super_admin` flag for the verified account through the database owner. Restrict and record privileged operator access. Super administrators have intentional cross-tenant visibility.

Before release: use managed identity and MFA for privileged users, verified email, session lifecycle management, distributed throttling, explicit reverse proxy config, signed webhooks with replay rejection, encryption and key rotation for credentials, TLS enforcement, restore rehearsals, monitoring, privacy export/erasure, retention and incident response. Conduct a tenant isolation review covering APIs, jobs, cache, backups, exports, retrieval and storage.

Advertising and other high-impact actions require a control enforced by API and workers, independent of model output. Bind an approval to tenant, exact action version, limits and expiry. Reserve funds transactionally before provider calls. Reconcile ambiguous outcomes and prohibit retries that could duplicate spend.
