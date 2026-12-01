# n8n workflows

The local instance at 127.0.0.1:5678 answered health and readiness probes. Instance identity, version, workflows, plan and quota remain unverified. No workflows were executed.

## Planned workflow groups

- Customer events cover incoming messages, classification, product retrieval, stock checks, approved replies and escalations.
- Social events cover new comments, scheduled publishing and product announcements.
- CRM and inventory cover new leads, follow-ups and low-stock alerts.
- Reporting covers ad performance, daily analytics, weekly reports and competitor monitoring.
- Reliability covers failed integration alerts and agent task coordination.

Version exported inactive workflow JSON beside migration and integration tests. Consolidate customer classification, lookups and routing into a single workflow per accepted event when possible. Deduplicate before dispatch, batch scheduled reads and track provider and workflow execution identifiers separately. Signed callbacks must enforce timestamp, nonce and idempotency. Use a scoped n8n credential and a staging workflow before any real triggers. Confirm commercial usage terms for the intended SaaS integration with n8n before launch.

Public n8n pricing tracks executions independently of Assistant credits. The reported 800 credits have not been classified. See [n8n pricing](https://n8n.io/pricing/) and [Assistant credit guidance](https://support.n8n.io/article/fewer-assistant-credits-october-2026).
