# Project audit

## December 2, 2026

- React routes cover Overview, Command Center, teams, brands, products, inventory, CRM, inbox, social, advertising, workflows, subscription, agents, notifications and audit. They call the same-origin Express API.
- PostgreSQL migrations 001–022 define authentication, memberships, tenant RLS, operational records, background queues, approvals, policy decisions, and the workflow registry. Existing workspace changes and prior acceptance evidence were preserved.
- The autonomous Supervisor processes database events independently of the browser. Inventory and other local specialists write persisted results. The optional OpenAI Supervisor delegates structured plans under agent permissions. Existing automated evidence uses intercepted model transport.
- The policy router supports routine, budget-constrained, approval-required and forbidden work. n8n is a downstream executor. The registry includes seven inactive HMAC-signed workflow templates and callback nonce tracking.
- Historical repo evidence records a real loopback n8n test. At audit start, TCP 5678 was idle. The isolated staging CLI package was present under the Windows temporary directory. No n8n or model credentials appeared in the app's local configuration.
- Found a demo blocker. The normal development database had orchestration through migration 019 and lacked the workflow registry. The old startup and readiness checks accepted this stale schema.
- Cursor Agent's current workspace was accessible through Windows UI. An independently controlled IDE editor session was not observed. Existing staged work and files take precedence over speculative edits.
- Provider writes, wider enterprise workflows, production deployment and live AI calls are outside the demonstration baseline.

## Three-day priorities

P0 is a reproducible low-stock event, Inventory Manager result, policy decision, signed n8n workflow and PostgreSQL confirmation. The approval-required reorder recommendation branch must remain a proposal. P1 is richer operator setup and broader workflow coverage. P2 is production infrastructure, additional live providers and enterprise controls.
