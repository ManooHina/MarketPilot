# Integration guide

## OpenAI draft adapter

The Control Center enables the OpenAI option when both server-side `OPENAI_API_KEY` and `OPENAI_MODEL` are configured. It uses the Responses endpoint with response storage disabled, a 15-second timeout, and an 800-token output ceiling. Provider access and billing must be verified with an authorized project before staging. The adapter has not made a live call.

All connections below require separate staging and production identities. Place credentials in the deployment secret store.

- Supabase or managed PostgreSQL requires a project, separate migration and runtime connections, TLS verification, backup permissions and a region. Managed identity needs project URL, publishable key, JWT identity configuration, allowed redirects and email/MFA settings. Private storage requires scoped bucket access.
- OpenAI requires a project API key, budgets and model access. Track model, tokens, images or video units, and estimated versus billed charges per tenant. Text, embedding and asset adapters need fixture coverage before paid smoke tests.
- n8n requires the intended instance URL, authorized operator login or scoped API key, callback URL, signing secret and confirmed usage allowance. Local health alone grants no administrative access.
- Meta requires an authorized app, access to the appropriate business assets, channel scopes, webhook credentials and applicable review for Facebook, Instagram, WhatsApp and Ads.
- Google Ads requires an approved developer token, customer identity and OAuth credentials. Search Console and Analytics require authorized properties and read scopes.
- LinkedIn and TikTok require approved developer apps, permitted products, brand/page access and approved scopes. Treat ads, publishing and analytics as separate capabilities.
- Shopify/WooCommerce require store-operator authorization, minimum inventory/catalog scopes and webhook verification secrets.
- Email and website chat require sender/domain or site ownership verification and inbound webhook authorization. Asset generation and licensed SEO data require separate provider contracts and limits.

GitHub CLI is authenticated and no matching repository was found in the first 100 listed for the active account. Cursor CLI responded. Browser account sessions and production hosting remain unverified.
