# Agent specifications

## Implemented execution path

The twelve profiles requested in the implementation command ship in the Control Center. Every profile starts disabled with catalog access off. Local runs produce a deterministic report over up to 50 company SKUs. Inventory reports include only quantities at or below five in that sample. OpenAI runs use the selected profile instructions and permitted catalog facts to draft a response. The model does not call external tools. The Workflow Supervisor profile drafts routing suggestions. Durable routing and dispatch remain pending.

Planned capabilities. All invocations carry tenant, optional brand, task ID, agent identity, allowed operations and execution budget. Every result records sources, latency, model usage, confidence, policy outcome and any error.

- Marketing Director proposes cross-channel plans and delegates via the supervisor.
- Brand Intelligence ingests approved sources and cites the tenant knowledge base.
- Customer Support retrieves verified answers and escalates unresolved, uncertain or sensitive cases.
- Social Media drafts posts and replies, and proposes publishing jobs.
- Ads Manager proposes targeting, creatives and budget changes. All paid actions require explicit approval and limits.
- Creative Generation produces brand-scoped drafts and asset metadata.
- SEO reviews authorized sites and permissioned keyword and search data.
- Product Management reads verified catalog data and proposes changes.
- Inventory Monitoring checks provider-backed quantities and proposes alerts.
- Sales & Lead classifies inbound prospects and proposes permitted follow-ups.
- Competitor Research uses permitted public sources with citations.
- Analytics summarizes observed data and labels estimates.
- Workflow Supervisor leases tasks, dispatches allowlisted operations, and records retries and failures.

Before enabling live tools, test prompt-injection resistance, tool authorization, tenant isolation, translation quality, deterministic escalation, and lack of fabricated inventory, pricing and promises.
