# Test results

## December 2, 2026

- TypeScript and Vite production build passed.
- Migrations 001–022 applied to a fresh PostgreSQL database. The persistent local development database was upgraded from 019 to 022.
- The full test run passed 4 suites, 0 failures, 0 skipped, in about 72 seconds. Suites covered autonomous business acceptance, registry/router behavior, authentication and CRUD/tenant/audit checks, and actual local n8n staging.
- The real n8n suite imported and exercised seven existing catalog templates in its disposable loopback process. It checked signed dispatch and callbacks, replay handling, approval and forbidden-action gates, tenant separation, retries, dead letters and restarts.
- MarketPilot HTTP readiness returned ready and the sign-in screen was visible in the in-app browser. The full business-to-n8n workflow was verified through the API and database harness. Live OpenAI and external business-provider writes were outside this test.
- After the readiness change, the endpoint returned HTTP 503 against a database on migration 001. The focused real n8n suite passed again in approximately 44 seconds. The isolated n8n browser preview returned ready and showed its owner setup form.
