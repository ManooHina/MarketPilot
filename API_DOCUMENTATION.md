# API documentation

## Agents

- GET /api/companies/:company/agents returns company configuration, recent history, observed metrics and whether the OpenAI adapter is configured.
- PUT /api/companies/:company/agents/:agent accepts enabled, instructions and catalog_access.
- POST /api/companies/:company/agents/:agent/runs accepts id (a client-generated UUID), prompt and provider (local or openai). A repeat with the same company, actor, ID and input returns the existing result. A reused ID with different input returns 409. Runs are synchronous and completed or failed execution is recorded in history.

JSON requests use `Content-Type: application/json`. Registration and sign-in accept `email` and `password`. Errors return `{ "error": "..." }`.

- GET /api/health returns process health.
- POST /api/register creates an account.
- POST /api/login returns a session cookie.
- POST /api/logout revokes the presented session.
- GET /api/me returns the authenticated identity.
- GET /api/companies lists accessible companies.
- POST /api/companies accepts name, industry and country.
- GET /api/companies/:company/brands, products, or audit lists up to 200 scoped records. Audit requires write privileges.
- POST /api/companies/:company/brands accepts name and voice.
- POST /api/companies/:company/products accepts brand_id, sku, name, price_minor, currency and quantity.
- PATCH /api/companies/:company/products/:product accepts quantity.

An inaccessible company returns 404. A visible company with insufficient write privileges returns 403.
