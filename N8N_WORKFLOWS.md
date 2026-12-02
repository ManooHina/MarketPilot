# n8n workflows

## Business operations integration

An administrator registers a single webhook path segment against the environment-configured `N8N_WEBHOOK_BASE_URL`. After enabling the mapping, the administrator may queue it from a completed internal Supervisor draft that requested no sensitive action. The worker POSTs JSON with `company`, `execution` and `supervisor` UUIDs. It sends an `Idempotency-Key` equal to the execution ID and `X-Pilot-Timestamp` and `X-Pilot-Signature` headers. Compute the signature as hex HMAC-SHA256 over the Unix timestamp, a period, and the exact UTF-8 request body, using `N8N_OUTBOUND_SECRET`. Verify the signature and deduplicate the execution ID before processing.

The workflow can POST `{company, execution, status, error?}` to `/api/workflows/callback` with status `completed` or `failed`. Sign the exact body using the same format and the separate `N8N_CALLBACK_SECRET`. The callback accepts timestamps within five minutes and does not overwrite a final result. A webhook 2xx records acceptance. Completion requires a valid callback. Uncertain dispatches are left for review. The local n8n health check timed out and no live credentials, imported workflows or executions were verified. Transport tests use fixtures.

## Agent Control Center

Interactive agent runs currently execute in Express. No n8n workflows were imported or started for this release. An authorized n8n operator session or scoped instance credential is needed for staging after a signed callback contract and failure tests are implemented.

The local instance at 127.0.0.1:5678 answered health and readiness probes. Instance identity, version, workflows, plan and quota remain unverified. No workflows were executed.

## Planned workflow groups

- Customer events cover incoming messages, classification, product retrieval, stock checks, approved replies and escalations.
- Social events cover new comments, scheduled publishing and product announcements.
- CRM and inventory cover new leads, follow-ups and low-stock alerts.
- Reporting covers ad performance, daily analytics, weekly reports and competitor monitoring.
- Reliability covers failed integration alerts and agent task coordination.

Version exported inactive workflow JSON beside migration and integration tests. Consolidate customer classification, lookups and routing into a single workflow per accepted event when possible. Deduplicate before dispatch, batch scheduled reads and track provider and workflow execution identifiers separately. Signed callbacks must enforce timestamp, nonce and idempotency. Use a scoped n8n credential and a staging workflow before any real triggers. Confirm commercial usage terms for the intended SaaS integration with n8n before launch.

Public n8n pricing tracks executions independently of Assistant credits. The reported 800 credits have not been classified. See [n8n pricing](https://n8n.io/pricing/) and [Assistant credit guidance](https://support.n8n.io/article/fewer-assistant-credits-october-2026).
