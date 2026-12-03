import { createServer } from 'node:http';
import express from 'express';
import { Pool } from 'pg';
import { createServer as createViteServer } from 'vite';
import { createApp } from './api.ts';
import { startSupervisorWorker } from './supervisor-worker.ts';
import {checkDatabase} from './readiness.ts';

if (!process.env.DATABASE_URL) {
  throw new Error('Set DATABASE_URL in the shell or in .env.local before running npm run dev.');
}

const host = '127.0.0.1';
const port = Number(process.env.PORT ?? 5173);
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 5000,
  statement_timeout: 10000,
});
try {
  await checkDatabase(pool);
} catch (error) {
  await pool.end();
  throw new Error('Check DATABASE_URL and apply pending migrations through 023 before starting the dev server.', { cause: error });
}

const app = express();
app.use(createApp(pool));
const server = createServer(app);
const vite = await createViteServer({
  server: { middlewareMode: true, hmr: { server } },
});
app.use(vite.middlewares);
server.listen(port, host, () => {
  startSupervisorWorker(pool);
  console.log(`MarketPilot AI development server: http://${host}:${port}`);
});
