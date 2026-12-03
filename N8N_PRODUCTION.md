# n8n production plan

This is a deployment plan. It has not been applied. The staging npm install and the `marketpilot_phase3` database stay as they are.

The staging round-trip used n8n 1.122.5 from npm on loopback HTTP. That result does not make this host, that package, or those secrets production-ready. The npm package for this line is deprecated and receives security fixes only. Production uses the official image `docker.n8n.io/n8nio/n8n`, pinned to an exact tag chosen after reading the release notes between 1.122.5 and that tag. Docker is not installed on this machine, so this plan cannot be rehearsed here yet.

Do not point production at the staging prefix, the staging SQLite directory, or the staging PostgreSQL database. Generate a new encryption key, a new owner account, and new HMAC secrets. MarketPilot production and n8n production share one outbound secret and one callback secret. Staging uses a different pair.

## Separate credentials

| Secret | Staging | Production |
|---|---|---|
| `N8N_ENCRYPTION_KEY` | Random key for the disposable staging process | New key in the production secret store |
| `N8N_OUTBOUND_SECRET` | Generated per staging run | New value, set on both production processes |
| `N8N_CALLBACK_SECRET` | Generated per staging run | New value, set on both production processes |
| n8n owner password | Created through `/rest/owner/setup` for that run | New owner, with MFA when the chosen image supports it |
| n8n database | SQLite under a temporary `N8N_USER_FOLDER` | Dedicated PostgreSQL database, not MarketPilot's `pilot` schema |
| MarketPilot database | Isolated test database | Production MarketPilot database |

Store production values in the deployment secret store or in files mounted outside the image. Do not commit them, do not copy them from staging, and do not place them in workflow JSON.

## What production runs

Two processes, on separate hosts or at least separate containers and databases:

1. MarketPilot, with `MARKETPILOT_PUBLIC_URL` set to its public `https` origin, `N8N_WEBHOOK_BASE_URL` set to `https://<n8n-host>/webhook/`, and the production HMAC secrets.
2. n8n, one pinned image, its own PostgreSQL database, and a persistent volume at `/home/node/.n8n`.

The current templates read the HMAC secrets from the n8n process environment inside a Code node and call `crypto`, `http`, and `https`. Staging set `N8N_BLOCK_ENV_ACCESS_IN_NODE=false`, `NODE_FUNCTION_ALLOW_BUILTIN=crypto,http,https`, and `N8N_RUNNERS_ENABLED=false`. Those switches are not a production baseline. Import the seven inactive templates into a disposable Docker rehearsal of the pinned image and confirm webhook authentication there before any production cutover. Keep that rehearsal's keys distinct from both staging and production.

n8n does not approve work, change policy, or change autonomy. The seven templates stay free of payment, purchase, ad spend, publishing, and customer messaging.

## Compose shape

Pin the image. Do not use `latest`. The volume name and database name below are production names, not the staging prefix.

```yaml
services:
  n8n:
    image: docker.n8n.io/n8nio/n8n:${N8N_IMAGE_TAG}
    restart: unless-stopped
    env_file: .env.production
    ports:
      - "127.0.0.1:5678:5678"
    volumes:
      - n8n_data:/home/node/.n8n
    depends_on:
      n8n-db:
        condition: service_healthy
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://127.0.0.1:5678/healthz/readiness || exit 1"]
      interval: 15s
      timeout: 5s
      retries: 8
      start_period: 40s
  n8n-db:
    image: postgres:17
    restart: unless-stopped
    environment:
      POSTGRES_USER: ${N8N_DB_USER}
      POSTGRES_PASSWORD: ${N8N_DB_PASSWORD}
      POSTGRES_DB: ${N8N_DB_NAME}
    volumes:
      - n8n_db:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U ${N8N_DB_USER} -d ${N8N_DB_NAME}"]
      interval: 10s
      timeout: 5s
      retries: 8
volumes:
  n8n_data:
  n8n_db:
```

Publish port 5678 only on loopback. The public entry is the HTTPS proxy.

## Environment

n8n `.env.production`:

- `N8N_ENCRYPTION_KEY` — long random value, identical across restarts and upgrades of this instance
- `DB_TYPE=postgresdb`
- `DB_POSTGRESDB_HOST=n8n-db`
- `DB_POSTGRESDB_PORT=5432`
- `DB_POSTGRESDB_DATABASE`, `DB_POSTGRESDB_USER`, `DB_POSTGRESDB_PASSWORD`
- `DB_POSTGRESDB_SCHEMA=n8n`
- `N8N_HOST` and `N8N_PROTOCOL=https`
- `WEBHOOK_URL=https://<n8n-host>/`
- `N8N_PROXY_HOPS=1` when a reverse proxy terminates TLS
- `N8N_SECURE_COOKIE=true`
- `N8N_DIAGNOSTICS_ENABLED=false`
- `GENERIC_TIMEZONE=UTC`
- `EXECUTIONS_DATA_PRUNE=true` and a retention window chosen for audit needs
- The production `N8N_OUTBOUND_SECRET` and `N8N_CALLBACK_SECRET`

MarketPilot production receives only the webhook base URL, the public origin, the health URL if it is not the default `/healthz/readiness`, and the same two HMAC secrets. It does not receive the n8n encryption key or the n8n database password.

## HTTPS

Terminate TLS at the reverse proxy. Set n8n's public URL and MarketPilot's `MARKETPILOT_PUBLIC_URL` to `https` origins with no userinfo, query, or fragment. The templates accept an `http` callback only for localhost, so a production callback must be `https://<marketpilot-host>/api/workflows/callback`. Restrict the proxy to `/webhook/` for workflow traffic and keep the editor off the public internet or behind the identity provider.

A `200` from `/healthz` or `/healthz/readiness` means the process is up. It does not prove webhook signatures or workflow permissions. After import, send one bad signature and expect HTTP 401, then one signed synthetic dispatch and expect a stored callback.

## Persistence

- `n8n_data` holds `/home/node/.n8n`, including the on-disk encryption key if one is generated there, instance logs, and binary data. Keep it even when PostgreSQL stores workflows and executions.
- `n8n_db` holds workflows, credentials, and execution history.
- MarketPilot's database holds bindings, execution rows, callback nonces, and results. Losing either side breaks correlation.

`docker compose down -v` deletes these volumes. Do not use it.

The staging run did not leave this persistence behind. Its `N8N_USER_FOLDER` was removed at the end of the test. The npm prefix under the temporary directory is only the unpacked package.

## Backups

Before every upgrade, and on a schedule:

1. Stop writes or take a consistent snapshot.
2. `pg_dump` the n8n database and the MarketPilot database as separate dumps.
3. Archive `n8n_data`.
4. Confirm the encryption key is present in the secret store. A database restore without that key cannot read saved credentials.
5. Restore both dumps and the volume into an empty rehearsal and start the pinned image before trusting the backup.

## Upgrade and rollback

1. Read the breaking-change notes for every version between the running tag and the target tag.
2. Import the seven templates and run one synthetic signed round-trip on a copy of the backup.
3. Record the newest row in the n8n `migrations` table.
4. Back up both databases and `n8n_data`.
5. Change the pinned tag, pull that image, and recreate the n8n container. Leave the volumes in place.
6. Confirm readiness, a rejected bad signature, and one synthetic completion whose n8n execution id matches `external_ref` in MarketPilot.

Rollback is a restore, not a tag change by itself. n8n applies database migrations on startup and does not undo them when the previous image starts. To roll back, stop n8n, restore the n8n database dump and `n8n_data` from the backup taken at the recorded migration, and start the previous image tag. Restore the MarketPilot dump from the same window if that release also changed MarketPilot schema. Keep the production encryption key. Do not fall back to the npm 1.122.5 process or its staging keys.

## Activation

Import each file in `n8n/templates/` through the n8n API with activation turned on, then restart n8n so the version history is what the production webhook loader reads. Leave the files on disk inactive. Store the returned workflow id in the company binding's `n8n_workflow_ref`. Enable the binding only after the bad-signature check and one synthetic completion. Restarting MarketPilot resumes queued executions. It does not replay `uncertain` or `dead_letter` rows.
