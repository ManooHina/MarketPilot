# n8n workflows

## Business operations integration

An administrator registers a single webhook path segment against the environment-configured `N8N_WEBHOOK_BASE_URL`. After enabling the mapping, the administrator may queue it from a completed internal Supervisor draft that requested no sensitive action. The worker POSTs JSON with `company`, `execution` and `supervisor` UUIDs. It sends an `Idempotency-Key` equal to the execution ID and `X-Pilot-Timestamp` and `X-Pilot-Signature` headers. Compute the signature as hex HMAC-SHA256 over the Unix timestamp, a period, and the exact UTF-8 request body, using `N8N_OUTBOUND_SECRET`. Verify the signature and deduplicate the execution ID before processing.

The worker POSTs a version 2 body that still includes `company`, `execution`, and `supervisor`, plus `action_key`, `definition`, `authorization`, `context`, and `callback_url`. `context.snapshot` contains allowlisted read-only fields only. `callback_url` is `/api/workflows/callback` unless `MARKETPILOT_PUBLIC_URL` is an http localhost origin or an https origin, in which case it is that origin plus `/api/workflows/callback`. A webhook 2xx records acceptance (`accepted`). Completion requires a valid callback. A signed callback with a new nonce may also complete an execution that is still `dispatching`. Uncertain dispatches are not automatically retried.

Callbacks POST to `/api/workflows/callback` with `{company, execution, status, nonce, error?, result?}`. `status` is `completed` or `failed`. `nonce` is 16–128 characters from `[A-Za-z0-9_-]` and is stored once per execution. Sign the exact body with `N8N_CALLBACK_SECRET`. Timestamps must fall within five minutes. Replays and illegal status transitions return 409 and do not overwrite a final result. HTTP acceptance is not business success.

Inactive JSON templates live in `n8n/templates/` and are seeded into `pilot.workflow_definitions`. Each file keeps `"active": false`. Importing a file does not activate it. The templates read the raw webhook body, verify `X-Pilot-Signature`, ignore a repeated execution ID, and POST one signed callback. They do not pay, purchase, publish, or message a customer. `npm test` mocks this transport. `test/live-n8n.test.ts` calls a real n8n process only when `N8N_LIVE=1`.

## Import and activation

Use environment variables for every secret. Do not put them in the workflow JSON, PostgreSQL, or the browser.

MarketPilot process:

- `N8N_WEBHOOK_BASE_URL` — webhook root ending in `/webhook/`, for example `http://127.0.0.1:5678/webhook/`
- `N8N_OUTBOUND_SECRET` — HMAC key for dispatch
- `N8N_CALLBACK_SECRET` — HMAC key for callbacks
- `MARKETPILOT_PUBLIC_URL` — MarketPilot origin, for example `http://127.0.0.1:4173`
- `N8N_HEALTH_URL` — optional, same origin as the webhook base, default `/healthz/readiness`

n8n process, same secret values:

- `N8N_USER_FOLDER` — instance data directory
- `N8N_ENCRYPTION_KEY` — n8n's own encryption key
- `N8N_OUTBOUND_SECRET` and `N8N_CALLBACK_SECRET`
- `N8N_BLOCK_ENV_ACCESS_IN_NODE=false`
- `NODE_FUNCTION_ALLOW_BUILTIN=crypto,http,https`
- `N8N_DEFAULT_BINARY_DATA_MODE=default`
- `N8N_RUNNERS_ENABLED=false`
- `N8N_HOST=127.0.0.1`, `N8N_PORT=5678`, `N8N_PROTOCOL=http`, `WEBHOOK_URL=http://127.0.0.1:5678/`

1. Start n8n and create the instance owner at `POST /rest/owner/setup`. The owner password stays in the n8n user store. The response sets the `n8n-auth` cookie.
2. For each file in `n8n/templates/`, `POST /rest/workflows` with the file JSON and `"active": true`. n8n assigns the workflow id and version. This writes the workflow history row that production webhooks load. Leave the files themselves `"active": false`.
3. Restart n8n. On n8n 1.122, `n8n import:workflow` plus `n8n update:workflow --active=true` stores an active flag without that history row, so the webhook is not registered. Production webhooks are `http://127.0.0.1:5678/webhook/<path>`.
4. In MarketPilot, add the catalog binding while it is disabled. Put the returned n8n id in `n8n_workflow_ref` with `PUT /api/companies/:company/workflows/:workflow`. Enable the workflow and the binding only after the webhook rejects a bad signature and accepts a good one.
5. Restarting MarketPilot resumes queued executions. It does not replay `uncertain` or `dead_letter` rows.

Readiness returning 200 does not prove webhook authentication. A missing or invalid signature must get HTTP 401. A valid signature gets HTTP 202 only after the template has checked the HMAC.

## Central catalog (version 2)

MarketPilot remains the authority. The Supervisor plans sensitive work. The Policy Engine classifies every action as `automatic`, `limited`, `approval_required`, or `forbidden`. PostgreSQL stores bindings and executions. n8n only runs an enabled webhook path after MarketPilot has queued it.

| Category | Slug | Action key | Event kinds | Minimum policy |
|---|---|---|---|---|
| Customer management | `customer_onboarding_notify` | `customer_onboarding_notify` | `customer_created` | automatic |
| CRM and lead follow-ups | `crm_lead_followup` | `lead_triage` | `lead_created`, `lead_inactive` | automatic |
| Inventory alerts | `inventory_low_stock_alert` | `low_stock_notify` | `low_stock`, `purchase_recorded` | automatic |
| Customer support | `support_inbox_triage_assist` | `inbox_triage` | `incoming_message` | automatic |
| Marketing and social media | `marketing_campaign_report` | `campaign_analyze` | `campaign_metric`, `social_engagement` | automatic |
| Business reporting | `business_daily_report` | `daily_review` | `daily_review` | automatic |
| Operational notifications | `ops_signal_alert` | `ops_alert_notify` | `payment_status`, `order_status`, `supplier_overdue`, `manual_signal` | automatic |

Company bindings are disabled until an administrator enables them. `publish` and other approval-required actions enqueue only after a MarketPilot approval. Forbidden actions are never dispatched. `manual_draft_dispatch` remains the administrator test queue from a completed draft Supervisor run with no sensitive suggestion.

Outbound idempotency key is the execution UUID. Tenant idempotency for router-created rows is `wf:{company}:{action_key}:{event_or_approval_id}`. Secrets stay in server environment variables and are never returned to the browser.

## Agent Control Center

Interactive agent runs execute in Express. n8n does not approve work, change policy, or change autonomy. `npm test` does not call n8n. `test/live-n8n.test.ts` does, and only when `N8N_LIVE=1`.

On 2026-12-02 that live test passed against n8n 1.122.5 on `127.0.0.1:5678` and an isolated PostgreSQL database. The company was synthetic. All seven catalog webhooks verified the outbound HMAC, rejected a bad signature, and posted one signed callback with `side_effects: none`. The same run checked nonce replay, a repeated webhook, tenant mismatch, a forbidden action, approval before dispatch, HTTP 500 retry, acceptance without a callback, timeout to `uncertain`, then `dead_letter`, and recovery of a queued execution after restarting the MarketPilot worker and n8n. The timeout and dead-letter clocks were moved with SQL; the reap function itself ran. No payment, purchase, ad spend, publish, or customer message was executed. A `dead_letter` row is not automatically replayed. This does not verify a production n8n instance.

## Planned workflow groups

- Customer events cover incoming messages, classification, product retrieval, stock checks, approved replies and escalations.
- Social events cover new comments, scheduled publishing and product announcements.
- CRM and inventory cover new leads, follow-ups and low-stock alerts.
- Reporting covers ad performance, daily analytics, weekly reports and competitor monitoring.
- Reliability covers failed integration alerts and agent task coordination.

Version exported inactive workflow JSON beside migration and integration tests. Consolidate customer classification, lookups and routing into a single workflow per accepted event when possible. Deduplicate before dispatch, batch scheduled reads and track provider and workflow execution identifiers separately. Signed callbacks must enforce timestamp, nonce and idempotency. Use a scoped n8n credential and a staging workflow before any real triggers. Confirm commercial usage terms for the intended SaaS integration with n8n before launch.

Public n8n pricing tracks executions independently of Assistant credits. The reported 800 credits have not been classified. See [n8n pricing](https://n8n.io/pricing/) and [Assistant credit guidance](https://support.n8n.io/article/fewer-assistant-credits-october-2026).
