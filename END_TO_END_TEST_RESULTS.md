# End-to-end test results

## December 3, 2026

- TypeScript and Vite production build passed. PostgreSQL migrations 001–023 applied to a fresh database. Migration 023 also applied to the local development database, and /api/ready returned ready.
- Full run with real n8n enabled passed four suites, zero failures and zero skips in about 75 seconds. Coverage included tenant boundaries, forbidden and rejected actions, replay rejection, worker and n8n restart, retry, timeout, and dead-letter handling.
- The staging test created a synthetic product with 12 units and adjusted it to zero through the existing API. It ran the background business-cycle and specialist entry points, checked the correlated Inventory task as completed, dispatched the authorized n8n workflow, and asserted the execution, provider reference and nonce receipt in PostgreSQL.
- Chrome opened the built UI served by the same staging Express process, landed on Command Center, selected that exact event ID, and verified the delegated Inventory task, policy, signed callback, provider reference and completed execution. Inventory Pro showed the related activity on its reorder recommendation.
- The staging workflow reported no external side effects. No live purchases, payments, external messages, publishing, ad spend or paid model calls ran. The tested Inventory and business-cycle paths use persisted local data.
- To repeat, build the frontend on a migrated disposable database and set `N8N_LIVE=1`, `N8N_BIN` and `MARKETPILOT_BROWSER_CHECK` to the installed n8n entry point and `test/live-command.browser.mjs`. The browser hook requires Chrome. Optionally set `MARKETPILOT_BROWSER_SCREENSHOT` to a writable path.
