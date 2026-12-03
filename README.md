# MarketPilot AI

## Autonomous Command Center

Apply migrations 015–022 after 014, then run `npm run dev`. Open **Overview** for the Business Command Center (verified KPIs, goals, decisions, queued work) or **Command Center** as a company owner or administrator. Set an objective, a daily decision budget (1–25 per UTC day), inventory target, inactive-lead window, and max open tasks. Enable background operations to begin. Internal follow-up creation is a separate switch. Pause preserves queued events and records a pause reason. Cancel removes a queued event or orchestration task from processing while retaining history.

The worker handles customer creation, new leads, incoming inbox messages, low-stock transitions, purchases, campaign metric rows, inactive open leads, ingested manual signals, and one daily review per UTC day. Each cycle records observe→learn stages, a policy verdict, and optional specialist follow-up tasks completed from verified PostgreSQL snapshots. Failed transactions retry up to three times. Optional model-assisted daily reviews require company opt-in, enabled agents, existing OpenAI configuration, and explicitly enabled server setting `ENABLE_AUTONOMOUS_MODEL_REVIEWS=1`. Leave the flag unset unless model usage is authorized. This pipeline does not send messages, publish, purchase, or spend.

## Integration setup

Apply migrations 011–014 after 010. They add private notifications and email delivery, provider read checks, advertising snapshots and billing observations, and the Facebook text-post queue.

- **n8n** uses `N8N_WEBHOOK_BASE_URL`, `N8N_OUTBOUND_SECRET`, and `N8N_CALLBACK_SECRET`. Set `MARKETPILOT_PUBLIC_URL` to the server origin when n8n must call back with an absolute URL. The readiness probe defaults to `/healthz/readiness`; `N8N_HEALTH_URL` can override it on the same origin. An instance readiness response does not verify workflow permissions or delivery. The receiver must validate the signature and deduplicate the execution ID. Import and activation steps are in [n8n protocol](N8N_WORKFLOWS.md).
- **Email** requires a Resend sending key in `RESEND_API_KEY` and a verified sender in `MARKETPILOT_EMAIL_FROM`. Configure `RESEND_WEBHOOK_SECRET` and register `/api/email/callback` for delivery events. A company administrator explicitly sends an invitation from Team within an hour of creating it. Delivery records distinguish acceptance from delivery. In-app reminders and assigned reply notifications need no email service.
- **Meta** requires `META_APP_ID`, `META_APP_ACCESS_TOKEN`, `META_GRAPH_VERSION`, and one `META_ACCOUNT_TOKEN_<LOCAL_ACCOUNT_UUID_WITHOUT_HYPHENS_IN_UPPERCASE>` per account. Store tokens in the deployment secret store. Facebook Page reads use `pages_read_engagement`. Meta Ads reads use `ads_read`. Advertising snapshots contain up to 50 campaigns and reporting rows from the last seven days, with a truncation flag.
- **Facebook publishing** requires Page publishing scopes, a connected Page, approval on the unchanged text-only draft, an explicit administrator queue action, and `ENABLE_META_PUBLISHING=1`. The existing calendar determines when the worker sends the post. Leave the flag unset outside an authorized publishing deployment. Local disconnection stops new claims. Revoke credentials in Meta and remove the corresponding environment secret when retiring an account.
- **Stripe observations** require `STRIPE_WEBHOOK_SECRET`, a Stripe endpoint pointing to `/api/billing/stripe`, and an operator-created mapping in `pilot.billing_links` for the exact company, customer, subscription, and live or test mode. The ledger records signed subscription and invoice events. Checkout, charging, and entitlement changes are pending.
- **Readiness** is `GET /api/ready`. Enable `TRUST_PROXY_HOPS` only when production ingress strips untrusted forwarded headers and the hop count is known. See [Security and recovery](SECURITY.md).

Current provider and module audit is in [PROGRESS.md](PROGRESS.md).

## Agent playground

Apply `db/002_agents.sql` as the migration owner after `db/001_core.sql`. Existing installations need only the new migration. In a company, open **AI Agents**, select an agent, enable it, and optionally grant read access to the company catalog. The local mode runs a deterministic catalog check. To enable model-generated drafts, configure `OPENAI_API_KEY` and `OPENAI_MODEL` in the server environment or in the local launcher's gitignored `.env.local`. Model drafts send the task, company instructions, and permitted catalog context to OpenAI and may incur API charges.

Apply migrations 001 through 023 in order, skipping those already applied. Use the migration-owner connection. Run `npm ci` and `npm run dev` from the project directory, then open http://127.0.0.1:5173.

- Set `OPENAI_MODEL` to a Responses model that supports strict structured output for Supervisor planning. The optional `OPENAI_EMBEDDING_MODEL` defaults to `text-embedding-3-small`. Use a model that supports 256-dimensional embeddings.
- In **AI Agents**, enable the Workflow Supervisor and at least one specialist. Use **Supervisor** to submit a task and see its timeline. Both Express launchers start the worker, which commits each stage even after the browser closes. Keep an Express process running to drain the queue. The submitter can cancel a queued task.
- PostgreSQL allows up to two running stages across all Express instances and one per company. A 90-second lease protects each dispatched stage. An expired dispatched operation without a confirmed result is marked uncertain and is left for review. Explicit 429/503 responses can get one bounded provider retry. Restart resumes queued work from the last committed stage.
- Use **Knowledge base** to index pasted text or TXT, Markdown, CSV, PDF and DOCX files. PDF and DOCX uploads allow 2 MiB and 20,000 extracted characters. PDFs also have a 75-page limit and require a text layer. The application sends extracted text to the configured embedding provider and stores filename, type, size and chunk references in PostgreSQL.
- Use **Approval inbox** to approve, reject or request changes. Approval completes the review, and rejection or a change request closes the job as cancelled. Decisions do not execute provider writes. Submit a revised task after a request for changes.
- Run `npm run check`, `npm run build`, and `npm test`. Apply all migrations to the disposable integration database before testing. Tests intercept OpenAI and n8n transport.

## Business operations

- **Team** creates a seven-day single-use invitation code for a specific email. Share it privately. The recipient signs into that email's MarketPilot account and enters the code on Team. Owners can manage administrators. Administrators can manage managers and members. Managers can operate supported business workspaces. Company ownership stays protected.
- **Advanced catalog** edits product details, adds categories, variants and suppliers, records purchases, and shows stock history. CSV import expects `brand_id,sku,name,price_minor,currency,quantity` in that order, with at most 100 data rows. Selling-price proposals use the existing Approval inbox and only apply if the recorded price still matches the proposal's starting price.
- **CRM and Inbox** store customers, leads, follow-up due dates, notes and conversations. The inbox can draft replies with the enabled Customer Support agent. Outbound drafts enter the Approval inbox. **Social and Advertising** record accounts, drafts, calendar dates, proposed budgets and observed metrics. Accounts are records only until a provider is connected.
- **Workflows** requires `N8N_WEBHOOK_BASE_URL`, `N8N_OUTBOUND_SECRET`, and `N8N_CALLBACK_SECRET` on the server. An administrator can register, enable, and queue a mapped workflow from a completed internal Supervisor draft. The receiving workflow must verify the HMAC and deduplicate the execution ID before taking action. See [n8n protocol](N8N_WORKFLOWS.md).
- **Subscription** displays the free Foundation plan, recorded billing events, rolling execution use, members and indexed storage estimates. There is no payment provider.

Local foundation for a multi-company marketing platform. The current application supports account registration, sign-in, company onboarding, brands, products, stock updates, and company activity.

## Run locally

1. Install Node.js 24, npm, and PostgreSQL 17 or newer.
2. In a fresh PostgreSQL database, have the database operator create a login role named `marketpilot_app` with no administrative privileges and assign its password through a secure prompt such as psql's `\password marketpilot_app`. Use a separate migration owner to apply `psql -v ON_ERROR_STOP=1 -f db/001_core.sql`.
3. Set `DATABASE_URL` in the shell or in a gitignored `.env.local` in the project directory. Use the runtime role's connection string, for example `DATABASE_URL=postgresql://marketpilot_app:<password>@127.0.0.1:5432/marketpilot_dev`.
4. From the project directory, run `npm ci` once and then `npm run dev`. Open [MarketPilot AI on localhost](http://127.0.0.1:5173) and register an account. Express serves `/api` on the same origin as Vite's React frontend, including live updates. Keep the command running while using the app. If port 5173 is occupied, set `PORT` in the shell or in `.env.local`.
5. To validate, run `npm run check` and `npm test`. Tests add synthetic records, so point both `DATABASE_URL` and `TEST_OWNER_DATABASE_URL` in the shell at a dedicated test database.

For a built frontend, run `npm run build` and then `npm start` with `DATABASE_URL` set in the shell. Express serves the build at http://127.0.0.1:4173.

See [progress](PROGRESS.md), [system architecture](SYSTEM_ARCHITECTURE.md), and [roadmap](IMPLEMENTATION_ROADMAP.md).

## Business Assistant

Open **Command Center → Business Assistant**. Company-data lookup works locally for supported English, Urdu and Roman Urdu questions. It queries PostgreSQL using the selected company and existing role permissions. Answers show the record source and retrieval time. Conversation history lasts for the selected company view. Queries from write-capable members record the topic in the existing audit log.

Optional OpenAI interpretation uses the existing adapter. Configure server-side OPENAI_API_KEY, OPENAI_MODEL and ENABLE_ASSISTANT_MODEL=1, then choose OpenAI from the assistant's interpretation control. That mode sends the entered question to the provider and can incur API charges. The server retrieves and renders the company records after validating the returned intent. Both modes offer read-only company lookups.
