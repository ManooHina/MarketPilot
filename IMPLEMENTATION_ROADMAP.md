# Implementation roadmap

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
