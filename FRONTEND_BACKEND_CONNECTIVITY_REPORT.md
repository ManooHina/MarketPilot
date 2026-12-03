# Frontend and backend connectivity

- **IMPLEMENTED AND VERIFIED** • Command Center uses `GET /api/companies/:company/autonomy` for business events, metrics, orchestration stages, tasks, policy, workflows and recent approvals. It polls every five seconds, renders actual timestamps, and labels retained records stale when refresh fails.
- **IMPLEMENTED AND VERIFIED** • Agent roster uses `GET /api/companies/:company/agents`. The UI distinguishes enabled configurations and actual running tasks. It does not label configured agents as working.
- **IMPLEMENTED AND VERIFIED** • Inventory Pro uses existing catalog, categories, stock movements, stock adjustments and agent-run endpoints. The Reorder Intelligence view polls the autonomy endpoint for related activity. Recommendations are advisory.
- **IMPLEMENTED AND VERIFIED** • Every new query filters by company and uses the existing Express membership check and PostgreSQL RLS. Migration 023 grants receipt metadata access only for company editors. The API does not return nonce values or signing material.
- **PARTIALLY IMPLEMENTED** • A workflow's last update is available, and the signed callback has its own verified time. An exact historical dispatch timestamp is unavailable in the existing response. The UI reports recorded attempt counts without inventing a timestamp.
- **BLOCKED BY CONFIGURATION** • Ordinary app tenants require their own configured n8n bindings. The readiness endpoint checks required migrations through 023, independently of provider readiness.
