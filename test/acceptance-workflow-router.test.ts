/**
 * Workflow registry and event router fixtures.
 * These assertions mock n8n. Live import and execution are covered only by test/live-n8n.test.ts.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import { createApp } from '../src/api.ts';
import { processWorkflow } from '../src/automation.ts';
import { processBusinessTask } from '../src/orchestration.ts';

test('workflow registry and event router', async (t) => {
  assert.ok(process.env.DATABASE_URL && process.env.TEST_OWNER_DATABASE_URL, 'Configure isolated test database connections');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  const owner = new Pool({ connectionString: process.env.TEST_OWNER_DATABASE_URL });
  const server = createApp(pool).listen(0, '127.0.0.1');
  const originalFetch = globalThis.fetch;
  const workflowEnvironment = ['N8N_WEBHOOK_BASE_URL', 'N8N_OUTBOUND_SECRET', 'N8N_CALLBACK_SECRET'] as const;
  const originalWorkflowEnv = workflowEnvironment.map((key) => process.env[key]);
  const companyIds: string[] = [];
  t.after(async () => {
    globalThis.fetch = originalFetch;
    workflowEnvironment.forEach((key, index) => {
      const value = originalWorkflowEnv[index];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    });
    if (companyIds.length) {
      await owner.query(
        `UPDATE pilot.workflow_executions SET status='failed',error='Test cleanup',updated_at=now()
         WHERE company_id = ANY($1::uuid[]) AND status IN ('queued','dispatching','accepted')`,
        [companyIds],
      );
    }
    server.close();
    await pool.end();
    await owner.end();
  });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const port = address.port;

  async function request(path: string, status: number, method = 'GET', body?: object, cookie?: string) {
    const res = await fetch('http://127.0.0.1:' + port + '/api' + path, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = res.status === 204 ? null : await res.json();
    assert.equal(res.status, status, `${method} ${path} => ${res.status} ${JSON.stringify(data)}`);
    return { data, cookie: res.headers.get('set-cookie')?.split(';')[0] };
  }

  const definitions = (await owner.query('SELECT slug,template_path,template_sha256,status FROM pilot.workflow_definitions ORDER BY slug')).rows;
  assert.equal(definitions.length, 7);
  for (const row of definitions) {
    const hash = createHash('sha256').update(readFileSync(row.template_path)).digest('hex');
    assert.equal(hash, row.template_sha256, row.slug);
    assert.equal(row.status, 'active');
    assert.equal(JSON.parse(readFileSync(row.template_path, 'utf8')).active, false);
  }

  const email = `router+${randomUUID()}@example.com`;
  const password = 'Router fixture 2026!';
  await request('/register', 201, 'POST', { email, password });
  const login = await request('/login', 200, 'POST', { email, password });
  const cookie = login.cookie!;
  const company = (await request('/companies', 201, 'POST', {
    name: 'Router Outfitters [SYNTHETIC]', industry: 'Outdoor', country: 'Pakistan',
  }, cookie)).data;
  companyIds.push(company.id);
  const otherLoginEmail = `router-b+${randomUUID()}@example.com`;
  await request('/register', 201, 'POST', { email: otherLoginEmail, password });
  const otherLogin = await request('/login', 200, 'POST', { email: otherLoginEmail, password });
  const other = (await request('/companies', 201, 'POST', {
    name: 'Router Other [SYNTHETIC]', industry: 'Outdoor', country: 'Pakistan',
  }, otherLogin.cookie)).data;
  companyIds.push(other.id);
  const root = '/companies/' + company.id;
  const catalog = (await request('/workflow-catalog', 200, 'GET', undefined, cookie)).data;
  assert.equal(catalog.length, 7);
  await request(root + '/autonomy', 200, 'PUT', {
    enabled: true, objective: 'Protect inventory [SYNTHETIC]', daily_limit: 25, stock_target: 8,
    auto_followups: false, model_reviews: false, inactive_lead_days: 7, max_open_tasks: 20, cycle_token_budget: 0,
  }, cookie);
  await request(root + '/agents/inventory', 200, 'PUT', {
    enabled: true, instructions: 'Use catalog counts only.', catalog_access: true, knowledge_access: false,
  }, cookie);

  const installed = (await request(root + '/workflows/bindings/from-catalog', 201, 'POST', {
    definition_slug: 'inventory_low_stock_alert',
  }, cookie)).data;
  assert.equal(installed.binding.enabled, false);
  assert.equal(installed.binding.action_key, 'low_stock_notify');
  await request(root + '/workflows/' + installed.workflow.id, 200, 'PUT', { enabled: true }, cookie);
  await request(root + '/workflows/bindings/low_stock_notify', 200, 'PUT', {
    workflow_id: installed.workflow.id, enabled: true,
  }, cookie);
  await request(root + '/workflows', 404, 'GET', undefined, otherLogin.cookie);

  const brand = (await request(root + '/brands', 201, 'POST', { name: 'Router Trail', voice: 'Practical' }, cookie)).data;
  const product = (await request(root + '/products', 201, 'POST', {
    brand_id: brand.id, sku: 'RT-1', name: 'Router pack [SYNTHETIC]', price_minor: 1000, currency: 'PKR', quantity: 0,
  }, cookie)).data;
  let queued: { id: string; status: string; action_key: string; authorization_verdict: string; idempotency_key: string; event_id: string }[] = [];
  for (let attempt = 0; attempt < 200 && queued.length === 0; attempt++) {
    const progressed = (await pool.query('SELECT pilot.run_business_cycle(false) AS progressed')).rows[0].progressed;
    queued = (await owner.query(
      `SELECT id,status,action_key,authorization_verdict,idempotency_key,event_id FROM pilot.workflow_executions
       WHERE company_id=$1 AND action_key='low_stock_notify'`,
      [company.id],
    )).rows;
    if (!progressed) break;
  }
  assert.equal(queued.length, 1);
  assert.equal(queued[0].status, 'queued');
  assert.equal(queued[0].authorization_verdict, 'automatic');
  const eventId = queued[0].event_id;
  const task = (await owner.query(
    `SELECT id,status FROM pilot.business_tasks WHERE company_id=$1 AND event_id=$2`,
    [company.id, eventId],
  )).rows[0];
  assert.ok(task);
  const evaluation = (await owner.query(
    'SELECT id FROM pilot.policy_evaluations WHERE company_id=$1 AND event_id=$2',
    [company.id, eventId],
  )).rows[0];
  await pool.query('SELECT pilot.route_event_workflows($1,$2,$3,$4,$5,$6,$7,$8::jsonb)', [
    company.id, eventId, 'low_stock', task.id, evaluation.id, 'inventory_check', 'automatic', '{}',
  ]);
  assert.equal((await owner.query(
    `SELECT count(*)::int AS count FROM pilot.workflow_executions WHERE company_id=$1 AND action_key='low_stock_notify'`,
    [company.id],
  )).rows[0].count, 1);
  let taskCompleted = false;
  for (let attempt = 0; attempt < 100 && !taskCompleted; attempt++) {
    const ran = await processBusinessTask(pool);
    taskCompleted = (await owner.query('SELECT status FROM pilot.business_tasks WHERE company_id=$1 AND id=$2', [company.id, task.id])).rows[0].status === 'completed';
    if (!ran) break;
  }
  assert.equal(taskCompleted, true);

  process.env.N8N_WEBHOOK_BASE_URL = 'https://workflow.example.test/webhook/';
  process.env.N8N_OUTBOUND_SECRET = 'fixture-outbound-secret';
  process.env.N8N_CALLBACK_SECRET = 'fixture-callback-secret';
  let calls = 0;
  globalThis.fetch = async (url, options) => {
    if (String(url) === 'https://workflow.example.test/webhook/inventory-low-stock-alert') {
      const headers = new Headers(options?.headers);
      const body = String(options?.body);
      assert.equal(headers.get('idempotency-key'), queued[0].id);
      assert.equal(headers.get('x-pilot-signature'), createHmac('sha256', 'fixture-outbound-secret').update(headers.get('x-pilot-timestamp') + '.' + body).digest('hex'));
      assert.match(body, /low_stock_notify/);
      calls += 1;
      return new Response(null, { status: 202 });
    }
    return originalFetch(url, options);
  };
  await processWorkflow(pool);
  assert.equal(calls, 1);
  assert.equal((await owner.query('SELECT status FROM pilot.workflow_executions WHERE company_id=$1 AND id=$2', [company.id, queued[0].id])).rows[0].status, 'accepted');
  const payload = JSON.stringify({
    company: company.id, execution: queued[0].id, status: 'completed', nonce: 'router-nonce-0001',
    result: { schema_version: 1, outputs: { notified: false }, external_refs: { n8n_execution_id: 'n8n-fixture-1' } },
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', 'fixture-callback-secret').update(timestamp + '.' + payload).digest('hex');
  const callback = await originalFetch('http://127.0.0.1:' + port + '/api/workflows/callback', {
    method: 'POST', body: payload,
    headers: { 'Content-Type': 'application/json', 'X-Pilot-Timestamp': timestamp, 'X-Pilot-Signature': signature },
  });
  assert.equal(callback.status, 204);
  const replay = await originalFetch('http://127.0.0.1:' + port + '/api/workflows/callback', {
    method: 'POST', body: payload,
    headers: { 'Content-Type': 'application/json', 'X-Pilot-Timestamp': timestamp, 'X-Pilot-Signature': signature },
  });
  assert.equal(replay.status, 409);
  const finished = (await owner.query(
    'SELECT status,external_ref,result_json FROM pilot.workflow_executions WHERE company_id=$1 AND id=$2',
    [company.id, queued[0].id],
  )).rows[0];
  assert.equal(finished.status, 'completed');
  assert.equal(finished.external_ref, 'n8n-fixture-1');
  assert.equal(finished.result_json.outputs.notified, false);

  const forbidden = await pool.query(
    `SELECT * FROM pilot.enqueue_workflow_execution($1,$2,'bypass_policy',$3,NULL,$4,NULL,NULL,NULL,$5,'automation','{}'::jsonb)`,
    [company.id, randomUUID(), installed.workflow.id, eventId, 'wf:forbidden:' + eventId],
  );
  assert.equal(forbidden.rowCount, 0);

  const publishWorkflow = (await request(root + '/workflows', 201, 'POST', {
    name: 'Publish assist', path: 'publish-assist',
  }, cookie)).data;
  await request(root + '/workflows/' + publishWorkflow.id, 200, 'PUT', { enabled: true }, cookie);
  await request(root + '/workflows/bindings/publish', 200, 'PUT', {
    workflow_id: publishWorkflow.id, enabled: true,
  }, cookie);
  const { rows: [actor] } = await owner.query('SELECT user_id FROM pilot.memberships WHERE company_id=$1 AND role=$2', [company.id, 'company_owner']);
  const pendingRun = randomUUID();
  await owner.query(
    `INSERT INTO pilot.supervisor_runs(company_id,id,actor,task,action,status) VALUES($1,$2,$3,'Publish assist [SYNTHETIC]','publish','approval_required')`,
    [company.id, pendingRun, actor.user_id],
  );
  await owner.query(
    `INSERT INTO pilot.approval_requests(company_id,run_id,action,proposal,status) VALUES($1,$2,'publish','Frozen proposal [SYNTHETIC]','pending')`,
    [company.id, pendingRun],
  );
  assert.equal((await pool.query('SELECT pilot.enqueue_approved_workflows()')).rows[0].enqueue_approved_workflows, false);
  assert.equal((await owner.query(`SELECT count(*)::int AS count FROM pilot.workflow_executions WHERE company_id=$1 AND action_key='publish'`, [company.id])).rows[0].count, 0);
  await owner.query(
    `UPDATE pilot.approval_requests SET status='approved',decided_by=$3,decided_at=now(),reason='Synthetic approval' WHERE company_id=$1 AND run_id=$2`,
    [company.id, pendingRun, actor.user_id],
  );
  assert.equal((await pool.query('SELECT pilot.enqueue_approved_workflows()')).rows[0].enqueue_approved_workflows, true);
  const approved = (await owner.query(
    `SELECT status,authorization_verdict,context_json->>'proposal' AS proposal FROM pilot.workflow_executions
     WHERE company_id=$1 AND action_key='publish'`,
    [company.id],
  )).rows[0];
  assert.equal(approved.status, 'queued');
  assert.equal(approved.authorization_verdict, 'approved');
  assert.match(approved.proposal, /Frozen proposal/);
  const rejectedRun = randomUUID();
  await owner.query(
    `INSERT INTO pilot.supervisor_runs(company_id,id,actor,task,action,status) VALUES($1,$2,$3,'Rejected publish [SYNTHETIC]','publish','approval_required')`,
    [company.id, rejectedRun, actor.user_id],
  );
  await owner.query(
    `INSERT INTO pilot.approval_requests(company_id,run_id,action,proposal,status) VALUES($1,$2,'publish','Do not send','pending')`,
    [company.id, rejectedRun],
  );
  const rejectedExecution = randomUUID();
  await owner.query(
    `INSERT INTO pilot.workflow_executions(company_id,id,workflow_id,approval_run_id,action_key,idempotency_key,status)
     VALUES($1,$2,$3,$4,'publish',$5,'queued')`,
    [company.id, rejectedExecution, publishWorkflow.id, rejectedRun, 'wf:reject:' + rejectedRun],
  );
  await owner.query(
    `UPDATE pilot.approval_requests SET status='rejected',decided_by=$3,decided_at=now(),reason='Synthetic rejection' WHERE company_id=$1 AND run_id=$2`,
    [company.id, rejectedRun, actor.user_id],
  );
  assert.equal((await owner.query('SELECT status,error FROM pilot.workflow_executions WHERE company_id=$1 AND id=$2', [company.id, rejectedExecution])).rows[0].status, 'failed');

  const wrong = await pool.query(
    'SELECT pilot.finish_workflow($1,$2,$3,$4,NULL,NULL,false,$5) AS ok',
    [other.id, queued[0].id, 'failed', 'cross tenant', 'router-nonce-999999'],
  );
  assert.equal(wrong.rows[0].ok, false);
  assert.equal((await owner.query('SELECT status FROM pilot.workflow_executions WHERE company_id=$1 AND id=$2', [company.id, queued[0].id])).rows[0].status, 'completed');

  await request(root + '/autonomy', 200, 'PUT', {
    enabled: false, objective: 'Protect inventory [SYNTHETIC]', daily_limit: 25, stock_target: 8,
    auto_followups: false, model_reviews: false, pause_reason: 'Router pause [SYNTHETIC]',
  }, cookie);
  const beforePause = (await owner.query('SELECT count(*)::int AS count FROM pilot.workflow_executions WHERE company_id=$1', [company.id])).rows[0].count;
  await request(root + '/autonomy/events', 200, 'POST', {
    kind: 'manual_signal', event_key: 'router-paused-' + randomUUID(), priority: 5,
  }, cookie);
  await pool.query('SELECT pilot.run_business_cycle(false)');
  assert.equal((await owner.query('SELECT count(*)::int AS count FROM pilot.workflow_executions WHERE company_id=$1', [company.id])).rows[0].count, beforePause);

  const stale = randomUUID();
  await owner.query(
    `INSERT INTO pilot.workflow_executions(company_id,id,workflow_id,event_id,action_key,idempotency_key,status,dispatch_timeout_at,authorization_verdict)
     VALUES($1,$2,$3,$4,'low_stock_notify',$5,'accepted',now()-interval '1 minute','automatic')`,
    [company.id, stale, installed.workflow.id, eventId, 'wf:stale:' + stale],
  );
  await pool.query('SELECT pilot.reap_workflow_executions()');
  assert.equal((await owner.query('SELECT status FROM pilot.workflow_executions WHERE company_id=$1 AND id=$2', [company.id, stale])).rows[0].status, 'uncertain');
  await owner.query(`UPDATE pilot.workflow_executions SET updated_at=now()-interval '20 minutes' WHERE company_id=$1 AND id=$2`, [company.id, stale]);
  await pool.query('SELECT pilot.reap_workflow_executions()');
  assert.equal((await owner.query('SELECT status FROM pilot.workflow_executions WHERE company_id=$1 AND id=$2', [company.id, stale])).rows[0].status, 'dead_letter');

  const early = randomUUID();
  await owner.query(
    `INSERT INTO pilot.workflow_executions(company_id,id,workflow_id,event_id,action_key,idempotency_key,status,authorization_verdict)
     VALUES($1,$2,$3,$4,'low_stock_notify',$5,'dispatching','automatic')`,
    [company.id, early, installed.workflow.id, eventId, 'wf:early:' + early],
  );
  const earlyPayload = JSON.stringify({
    company: company.id, execution: early, status: 'completed', nonce: 'router-nonce-early1',
    result: { schema_version: 1, outputs: { notified: false }, external_refs: { n8n_execution_id: 'n8n-early-1' } },
  });
  const earlyStamp = String(Math.floor(Date.now() / 1000));
  const earlySignature = createHmac('sha256', 'fixture-callback-secret').update(earlyStamp + '.' + earlyPayload).digest('hex');
  const earlyCallback = await originalFetch('http://127.0.0.1:' + port + '/api/workflows/callback', {
    method: 'POST', body: earlyPayload,
    headers: { 'Content-Type': 'application/json', 'X-Pilot-Timestamp': earlyStamp, 'X-Pilot-Signature': earlySignature },
  });
  assert.equal(earlyCallback.status, 204);
  assert.equal((await owner.query('SELECT status,external_ref FROM pilot.workflow_executions WHERE company_id=$1 AND id=$2', [company.id, early])).rows[0].status, 'completed');
  assert.notEqual(process.env.N8N_LIVE_VERIFIED, '1');
});
