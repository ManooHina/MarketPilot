import express from 'express';
import { Pool } from 'pg';
import { createApp } from './api.ts';
import { startSupervisorWorker } from './supervisor-worker.ts';
import {checkDatabase} from './readiness.ts';
if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL to the restricted runtime connection');
const pool = new Pool({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:5000,statement_timeout:10000});
try {
 await checkDatabase(pool);
} catch {
 await pool.end();
 throw new Error('Check DATABASE_URL and apply pending migrations through 023 before starting MarketPilot.');
}
const app = createApp(pool,process.env.NODE_ENV==='production');
startSupervisorWorker(pool);
app.use(express.static('dist'));
app.get('/{*page}',(_req,res)=>res.sendFile('index.html',{root:'dist'}));
app.listen(Number(process.env.PORT ?? 4173),process.env.BIND_HOST ?? '127.0.0.1');
