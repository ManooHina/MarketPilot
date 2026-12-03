# Final delivery report

## Low-stock demonstration

The existing app already had tenant-scoped workflows, the event observer, background Supervisor, Inventory Manager, policy evaluations, approvals, signed n8n templates and callback nonce tracking. This delivery fixed a readiness defect and upgraded the normal local database using existing migrations. The low-stock vertical slice uses the existing orchestration and no additional architecture.

### Show the local app

1. Start PostgreSQL with the existing local cluster and make the restricted runtime connection available as `DATABASE_URL` in the shell or gitignored `.env.local`.
2. For a database on 019, apply `db/020_workflow_registry.sql`, `db/021_automation_router.sql` and `db/022_workflow_templates.sql` in order using the migration-owner connection. For a fresh database, apply all migrations in numeric order.
3. From the project directory run `npm ci`, then `npm run dev`. Open [MarketPilot](http://127.0.0.1:5173) and check [database readiness](http://127.0.0.1:5173/api/ready).
4. Use a synthetic company. Enable autonomy, select the inventory objective, and enable the Inventory Manager with catalog permission. Create a brand and a product whose stock starts above its low threshold. Reduce stock below the threshold from Inventory.
5. Show the resulting event, task, policy verdict and recommendation in Command Center. Any purchase or reorder recommendation remains a proposal. When a staging mapping for `inventory_low_stock_alert` is active, show the confirmed callback and execution record under Workflows.

### Reproduce the signed staging evidence

Use a disposable database with all migrations, a restricted `DATABASE_URL`, and a migration-owner `TEST_OWNER_DATABASE_URL`. Confirm that port 5678 is free and set `N8N_BIN` to the installed staging n8n CLI entry. In PowerShell run:

```powershell
npm run check
npm run build
$env:N8N_LIVE = '1'
npm test
```

The suite starts n8n on loopback, creates disposable workflow data and sends signed callbacks to the test API. The stable user-facing demo and the automatically managed staging test use separate databases and processes. See [test evidence](TEST_RESULTS.md) and [remaining issues](REMAINING_ISSUES.md).
