# MarketPilot AI

Local foundation for a multi-company marketing platform. The current application supports account registration, sign-in, company onboarding, brands, products, stock updates, and company activity.

## Run locally

1. Install Node.js 24, npm, and PostgreSQL 17 or newer.
2. In a fresh PostgreSQL database, have the database operator create a login role named `marketpilot_app` with no administrative privileges and assign its password through a secure prompt such as psql's `\password marketpilot_app`. Use a separate migration owner to apply `psql -v ON_ERROR_STOP=1 -f db/001_core.sql`.
3. Set `DATABASE_URL` in the shell to the runtime role's connection string. Use a dedicated test database for tests, with `TEST_OWNER_DATABASE_URL` pointing to its migration owner.
4. Run `npm ci`, `npm run check`, `npm run build`, and `npm start`. Open http://127.0.0.1:4173 and register an account.
5. Run `npm test` against the disposable database. Tests add synthetic records.

See [progress](PROGRESS.md), [system architecture](SYSTEM_ARCHITECTURE.md), and [roadmap](IMPLEMENTATION_ROADMAP.md).
