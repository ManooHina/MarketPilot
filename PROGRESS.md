# Progress

## Workflow registry and automation router

- Added migrations 020–021 for a global workflow catalog, company action bindings, nonce-protected callbacks, and policy-gated enqueue from business events and approved actions.
- Migration 022 records the operational inactive template hashes. Each template verifies the outbound HMAC and posts a signed callback. It does not pay, purchase, publish, or message a customer.
- On 2026-12-02, `test/live-n8n.test.ts` with `N8N_LIVE=1` completed a staging round-trip against n8n 1.122.5 and synthetic company data. All seven catalog workflows, signed callbacks, replay rejection, tenant isolation, the approval gate, a forbidden action, retry, timeout, dead letter, and worker and n8n restarts were exercised on that instance. `dead_letter` rows are not replayed. `npm test` still skips this file. No payment, purchase, ad spend, publish, or customer message was executed.
- The existing Supervisor, Policy Engine, specialist task worker, and manual draft workflow queue stay in place.

## Autonomous acceptance (Horizon Trail synthetic)

- Ran `test/acceptance-autonomous.test.ts` against an isolated PostgreSQL company labeled `[SYNTHETIC ACCEPTANCE FIXTURE]`.
- Verified event-driven observe→decide→task loops without a browser, local specialist `agent_runs`, inactive-lead detection, approval rejection, approved `product_price` application, and pause enforcement.
- Supervisor multi-agent planning was exercised with intercepted OpenAI fixtures only (not live credentials).
- Fixed genuine blocker: orchestration tasks stuck under RLS; migration `019_task_completion.sql` adds SECURITY DEFINER start/complete/fail helpers and returns claim actor.
- Full TypeScript, production build, core + acceptance suites passed. Artifacts: `ACCEPTANCE_REPORT.md`, `ACCEPTANCE_REPORT.json`.

## Autonomous business operations

- Audited the existing React, Express and PostgreSQL modules, migrations 001–014, background Supervisor, provider paths, and tenant controls. Pending business work had no shared event intake or company scheduling settings.
- Added migrations 015–017 for company objectives and limits, transactional events, immutable application decision history, membership controls, and bounded retries. Migration 018 (`db/018_orchestration_os.sql`) adds persistent business objectives, orchestration cycles and tasks, policy evaluations, learning records, extended autonomy limits, and agent capability flags (`crm_access`, `finance_access`, `tools`).
- Command Center and the autonomy API surface objectives CRUD, task cancellation, policy history, learning records, and orchestration metrics from PostgreSQL.
- The existing worker processes opted-in queues without a browser and claims ready business tasks through `pilot.claim_business_task()`.
- Added deterministic stock recommendations, inbound and lead triage, optional creation of an internal follow-up for assigned new leads, and daily verified reviews with comparison against the previous saved review.
- Added Command Center, company pause/resume, queued-event cancellation, audit entries, and safe optional routing into the existing model Supervisor. Withdrawal of authorization prevents subsequent dispatch. Existing provider permissions and external action approvals are unchanged.
- PostgreSQL integration coverage includes pause/resume, duplicate stock detection and daily scheduling, tenant denial, stock calculations, internal follow-up writes, daily caps, retries, model dispatch denial, objectives, policy evaluation, manual event ingest, orchestration task completion, and command-overview tenant isolation.
- TypeScript check, production build, and the full integration suite passed after migration 018. Chrome previously passed activation, review completion after browser close/reopen, and Command Center pause.
- Still pending live provider inbound webhooks, custom schedules beyond UTC daily review, post-approval executors for remaining sensitive actions, OCR, and audited production support access. No live provider calls were used in this phase.

## Integration and readiness audit

- **Identity, onboarding, companies, brands and team.** React workflows and PostgreSQL records are backed by session, role, invitation and tenant integration tests. Invitation email and signed delivery are implemented and locally tested with intercepted Resend. Live sender configuration, managed identity, email verification, password recovery and MFA remain open.
- **Catalog and inventory.** Product, category, variant, supplier, CSV and stock-history APIs and pages use tenant policies and composite foreign keys. Integration tests cover approvals and stale prices, history and CSV rollback. Catalog media remains URL metadata. Commerce synchronization is unavailable.
- **Agents, Supervisor, knowledge and approvals.** Twenty-six agent identities (25 specialists plus Workflow Supervisor) with distinct tool scopes, CRM/finance observation flags, tenant RLS, durable runs, validated dependencies, approval records, knowledge soft-delete/version fields, and isolation tests are in place. The worker and OpenAI adapter are locally tested with intercepted transport. Live credentials and provider reconciliation remain open. Scanned PDF OCR is unavailable.
- **CRM, inbox and notifications.** Customer, lead, interaction, conversation and draft data persist with tenant checks and fixture coverage. In-app reply and overdue reminders use recipient-scoped policies. External customer messaging and account-related email are unavailable.
- **Social.** Stored Facebook Page token verification, scopes and expiry, local disconnect, and scheduled text publishing are implemented. Queue authorization, unchanged approved snapshots, duplicate prevention, and uncertain lease recovery passed. Provider publishing was not exercised. Meta credentials, Page grants and explicit production activation are pending. Other social and media adapters are unavailable.
- **Advertising.** Local planning, approval, recorded metrics and model drafts remain in place. The Meta read-only adapter verifies the ad account, records campaign budget and seven-day insight snapshots, and passed transport fixtures. Google Ads, TikTok Ads and spending operations are unavailable. Meta credentials and permissions are missing locally.
- **n8n.** The integration audit found port 5678 closed and no configured instance. Fixture coverage of readiness, retry, signatures, and callback persistence was already in place. A later staging run is recorded under Workflow registry and automation router. Production n8n is still not configured.
- **Subscription and payment records.** Foundation limits and billing UI are tested. A signed, deduplicated Stripe event ledger for operator-mapped subscription and customer IDs records payment failures and lifecycle observations. Live signing secrets and mappings are missing. Checkout, dunning and paid entitlement transitions are unavailable.
- **Production controls.** Added database readiness, security headers, optional explicit proxy trust, expired-session cleanup, provider and notification lookup indexes, and backup and restore guidance. Full migration, TypeScript, build, PostgreSQL and Chrome checks were run. Deployment, live integrations and production restore drills remain pending.

## Business operations

- Added migrations 005–010 for ownership and invitations, advanced catalog and stock history, CRM and channel drafts, Foundation subscriptions, n8n mapping and execution history, and approved internal product price changes.
- Added persisted Team, Advanced catalog, CRM, Inbox, Social, Advertising, Workflows, and Subscription pages. The Product and Inventory agents use authorized product descriptions, thresholds and variant stock.
- Verified PostgreSQL migration upgrade and fresh install. Integration tests cover membership and role restrictions, cross-tenant links, transactional CSV import, stock audit, lead conversion, reply drafts, campaign analysis and approvals, stale prices, plan limits, and signed n8n fixtures.
- Chrome passed sign-in, navigation, invitation creation, CRM customer persistence after reload, and the subscription page.
- Pending verified email delivery, ownership transfer, configurable pipeline stages and notification delivery, upload-backed catalog media, provider authentication and live publishing/messaging/ad execution, live n8n workflow testing, and paid subscription administration. No external paid or write operations were performed.

## Background Supervisor and document ingestion

- Added PostgreSQL-backed Supervisor jobs, stage leases, a cross-instance concurrency limit, queue cancellation, provider operation records, and review-driven terminal job states. Browser polling is read-only.
- A new Express process resumes queued stages from committed results. Stale dispatched operations are recorded as uncertain and do not replay. The operation key identifies a whole stage, including model and retrieval requests.
- Added server-side PDF and DOCX extraction in bounded child processes with a restricted environment, file metadata and tenant-scoped indexing.
- Verified TypeScript, production build, and PostgreSQL integration tests for worker restart, stale lease handling, duplicate submission, model retry limits, dependency permissions, approval transitions, cancellation, and document validation and retrieval boundaries.
- Verified in Chrome that a queued job finished after the browser closed and history was visible in a fresh browser and after signing out and signing back in. The Express test server intercepted all model requests.
- Pending live OpenAI verification, provider-specific reconciliation and execution adapters, scanned PDF OCR, and automated retry for a stage whose provider outcome is uncertain.

## Agent execution engine

- Added the shared OpenAI Responses and embeddings client with request deadlines, one bounded retry for explicit 429/503 responses, and server-only credential checks.
- Added specialist instructions, permitted company catalog/brand/knowledge context, and persisted completion time, errors and usage for individual executions.
- Implemented Supervisor planning with structured model output, up to five ordered specialist steps, dependency permission checks, persisted results, synthesis, and a terminal approval gate for sensitive proposals.
- Implemented scoped semantic retrieval over the latest 500 chunks of the active embedding model, with source references in drafts. Supports text entry and TXT, Markdown and CSV upload.
- Added reviewer identity, decision timestamps, reasons and audit records. Provider write adapters are unavailable.
- Verified routing, retries, failed steps, RAG isolation and approvals using real PostgreSQL and intercepted OpenAI requests. No paid calls were made.
- Pending live provider verification, autonomous server-side dispatch, crash-safe provider call reconciliation, PDF/DOCX extraction, source versioning/deletion, and integrations for external actions and specialist data.

## Agent Control Center

- [x] Added twelve agent identities, scoped configuration, catalog permission, playground, recent run history, failed-run filter and observed run metrics.
- [x] Applied the additive migration in local development and the separate test database. Verified disabled-agent denial, analyst denial, tenant separation, catalog facts, repeat request handling and database policies. TypeScript, production build and Chrome flow passed.
- [x] Added the OpenAI Responses draft adapter. Local catalog checks use no model or provider credits.
- [ ] Live OpenAI execution requires a project key and a supported model ID. No live call was made.
- [ ] Durable dispatch, soft-failure retries, live running status, strict cost quotas, approval actions, semantic knowledge ingestion and specialist provider tools remain pending.
- [ ] Membership and teams, advanced catalog, CRM and unified inbox, social, advertising, creative assets, subscription billing and n8n workflow imports remain pending.

## Local development launch

- Added `npm run dev` to serve React through Vite and the existing Express API from one loopback origin. The launcher checks PostgreSQL connectivity before starting and accepts the runtime connection in a gitignored `.env.local`.
- Verified in Chrome that registration, sign-in, dashboard, navigation and company onboarding work on localhost. A page reload and API read confirmed company persistence. The PostgreSQL integration test also passed again.

## December 1, 2026

- Inspected the workspace and verified Cursor CLI, GitHub CLI authentication, and local n8n health and readiness.
- Created a local Git repository and documented the product, architecture, schema, integrations, safety controls and costs.
- Built the initial tenant-backed application with registration, sessions, onboarding, simple brands and products, stock editing and company activity.
- Applied the migration to an isolated PostgreSQL 17 test database. API integration tests passed for authentication, tenant isolation, a cross-tenant foreign key, read-only permissions, platform administrator visibility, audit and session revocation.
- TypeScript checks, the production frontend build, API health and six HTTP route smoke checks passed. The npm production dependency audit reported zero known vulnerabilities. Interactive browser testing, the Docker build and hosted GitHub Actions runs are pending.
- Added a deployment container definition and a GitHub Actions workflow that provisions a disposable PostgreSQL service.
- No external workflow executions, paid AI calls, deployments or provider uploads.

Production requires the managed identity, hosting, provider and operational gates in the roadmap.

## Business Assistant Phase 1

- Command Center now includes a company-scoped conversational lookup panel.
- The assistant uses PostgreSQL and the existing role checks and audit log. No migration was added.
- Optional OpenAI intent classification uses the existing server adapter, requires explicit configuration and has mocked transport coverage. Live verification remains pending.
- See BUSINESS_ASSISTANT_IMPLEMENTATION_REPORT.md, BUSINESS_ASSISTANT_TEST_RESULTS.md and CHATBOT_ARCHITECTURE.md.
