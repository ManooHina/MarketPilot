import express from 'express';
import { Pool } from 'pg';
import { createApp } from './api.ts';
if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL to the restricted runtime connection');
const app = createApp(new Pool({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:5000,statement_timeout:10000}),process.env.NODE_ENV==='production');
app.use(express.static('dist'));
app.get('/{*page}',(_req,res)=>res.sendFile('index.html',{root:'dist'}));
app.listen(Number(process.env.PORT ?? 4173),process.env.BIND_HOST ?? '127.0.0.1');
