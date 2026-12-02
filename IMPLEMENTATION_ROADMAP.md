# Implementation roadmap

## Autonomous operations release

Implemented the first event-to-action path using real tenant data, per-company policy and limits, an internal CRM write, daily reviews, and optional Supervisor delegation. Migration 018 adds orchestration OS tables (objectives, cycles, tasks, policy evaluations, learning records), autonomy limit columns, 26 agent identities with tool/CRM/finance scopes, knowledge soft-delete, Overview command metrics, and policy evaluation APIs. Locally verified with TypeScript, production build, and PostgreSQL integration tests. Next phases are provider-backed inbound webhooks, custom schedules, post-approval executors for remaining sensitive actions, and live integration verification. External writes still need explicit dispatch authorization plus existing approval and provider checks. Production still needs audited support access.

## Integration release gates

The local integration release adds signed n8n and email handling, in-app notifications, Meta account verification and ad snapshots, a gated Facebook publishing queue, and a signed billing observation ledger. Production requires a repaired or reachable n8n instance, least-privilege provider credentials, verified sender and callback registrations, Facebook Page authorization, monitored HTTPS deployment, and a restore exercise. Finish provider-side token revocation, password recovery, messaging adapters and regulated spending or billing workflows before enabling those capabilities.

## Current implementation gate

The PostgreSQL worker, tenant knowledge base and approval inbox now support the business operations workspaces. Team and catalog data, CRM and inbox records, social and advertising drafts, company workflow mappings, and Foundation limits are implemented. Next, stage provider authentication, verified invitations, notification delivery, and approval-bound provider writes with real test accounts. Preserve usage enforcement and external operation reconciliation during that work.

- [x] Discovery. Inspect the requested workspace, verify available tools, define architecture, schema and release plan.
- [ ] Core infrastructure. Complete managed identity, membership administration, distributed rate limits, CI, observability and staging after the local tenant foundation.
- [ ] Business management. Extend onboarding, assets, product fields, imports, customers, stock movements and e-commerce sync.
- [ ] AI infrastructure. Implement structured outputs, tenant-scoped ingestion and retrieval, supervisor, tools, jobs and cost caps.
- [ ] Customer Care and CRM. Ship website chat fixtures, inbox, escalation, CRM, then stage authorized providers.
- [ ] Social and content. Implement draft-to-publish workflow, private asset library, scheduling and provider approvals.
- [ ] Advertising. Ship authorization controls and reconciliation first, then provider staging and analytics.
- [ ] n8n. Ship inactive exports and contract tests, then stage imports and monitor executions.
- [ ] Analytics and intelligence. Ship provenance-aware metrics, reports, SEO and competitor analysis.
- [ ] Testing and deployment. Close browser, security, integration, load, staging and backup/restore gates before production.

Planning estimate for one engineer with timely provider access is 16–28 engineering weeks for a limited commercial pilot, with further work for broad provider coverage. At 40 hours per week, 640–1,120 hours multiplied by the applicable engineering rate gives labor cost. Provider approval times and commercial licensing are separate dependencies.

Local validation incurs no new provider charges. Supabase Pro starts at $25/month. n8n Cloud Starter lists €20/month when billed annually with 2,500 executions per month. These public figures do not identify the user's plan. At 10,000 GPT-5.4 mini calls averaging 1,500 input and 300 output tokens, the illustrated text cost is $24.75. Compute, monitoring, creative media, storage, messaging, search data, taxes and ad spend are additional. See [Supabase pricing](https://supabase.com/pricing), [n8n pricing](https://n8n.io/pricing/) and [OpenAI model pricing](https://developers.openai.com/api/docs/models/gpt-5.4-mini).
