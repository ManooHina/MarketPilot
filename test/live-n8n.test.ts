/**
 * Live staging round-trip against a real n8n process.
 * Skipped unless N8N_LIVE=1. Fixture tests do not call this file's assertions.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import express from 'express';
import { createApp } from '../src/api.ts';
import {processBusinessTask} from '../src/orchestration.ts';
import { n8nHealth, processWorkflow, reapWorkflowExecutions } from '../src/automation.ts';

const catalog = [
  ['customer_onboarding_notify', 'customer-onboarding-notify', 'customer_onboarding_notify', 'customer_created', 'customer_management'],
  ['crm_lead_followup', 'crm-lead-followup', 'lead_triage', 'lead_created', 'crm_lead_followups'],
  ['inventory_low_stock_alert', 'inventory-low-stock-alert', 'low_stock_notify', 'low_stock', 'inventory_alerts'],
  ['support_inbox_triage_assist', 'support-inbox-triage-assist', 'inbox_triage', 'incoming_message', 'customer_support'],
  ['marketing_campaign_report', 'marketing-campaign-report', 'campaign_analyze', 'campaign_metric', 'marketing_social'],
  ['business_daily_report', 'business-daily-report', 'daily_review', 'daily_review', 'business_reporting'],
  ['ops_signal_alert', 'ops-signal-alert', 'ops_alert_notify', 'manual_signal', 'operational_notifications'],
] as const;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('live n8n staging round-trip', { skip: process.env.N8N_LIVE === '1' ? false : 'N8N_LIVE is not 1; this file does not call n8n' }, async (t) => {
  assert.ok(process.env.DATABASE_URL && process.env.TEST_OWNER_DATABASE_URL, 'Configure isolated test database connections');
  const n8nBin = process.env.N8N_BIN ?? '';
  assert.ok(n8nBin, 'Set N8N_BIN to the n8n CLI entry point');
  const outbound = randomBytes(24).toString('hex');
  const callbackSecret = randomBytes(24).toString('hex');
  const encryptionKey = randomBytes(24).toString('hex');
  const ownerPassword = `Mp${randomBytes(6).toString('hex')}A1`;
  const secrets = [outbound, callbackSecret, encryptionKey, ownerPassword];
  const redact = (value: string) => secrets.reduce((text, secret) => text.split(secret).join('[redacted]'), value).slice(-2500);
  const folder = mkdtempSync(join(tmpdir(), 'marketpilot-n8n-live-'));
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
  const owner = new Pool({ connectionString: process.env.TEST_OWNER_DATABASE_URL });
  const app=createApp(pool);
  app.use(express.static('dist'));
  app.get('/{*page}',(_req,res)=>res.sendFile('index.html',{root:'dist'}));
  const server = app.listen(0, '127.0.0.1');
  const children: ChildProcess[] = [];
  let n8n: ChildProcess | undefined;
  let n8nLog = '';
  const previous = ['N8N_WEBHOOK_BASE_URL', 'N8N_OUTBOUND_SECRET', 'N8N_CALLBACK_SECRET', 'N8N_HEALTH_URL', 'MARKETPILOT_PUBLIC_URL']
    .map((key) => [key, process.env[key]] as const);
  t.after(async () => {
    for (const child of children) await stopProcess(child);
    await stopProcess(n8n);
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    server.close();
    await pool.end();
    await owner.end();
    rmSync(folder, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const port = address.port;
  const publicOrigin = `http://127.0.0.1:${port}`;
  process.env.MARKETPILOT_PUBLIC_URL = publicOrigin;
  process.env.N8N_WEBHOOK_BASE_URL = 'http://127.0.0.1:5678/webhook/';
  process.env.N8N_OUTBOUND_SECRET = outbound;
  process.env.N8N_CALLBACK_SECRET = callbackSecret;
  delete process.env.N8N_HEALTH_URL;

  const n8nEnv: NodeJS.ProcessEnv = {
    ...process.env,
    N8N_USER_FOLDER: folder,
    N8N_ENCRYPTION_KEY: encryptionKey,
    N8N_OUTBOUND_SECRET: outbound,
    N8N_CALLBACK_SECRET: callbackSecret,
    N8N_BLOCK_ENV_ACCESS_IN_NODE: 'false',
    NODE_FUNCTION_ALLOW_BUILTIN: 'crypto,http,https',
    N8N_DEFAULT_BINARY_DATA_MODE: 'default',
    N8N_RUNNERS_ENABLED: 'false',
    N8N_HOST: '127.0.0.1',
    N8N_PORT: '5678',
    N8N_PROTOCOL: 'http',
    N8N_LISTEN_ADDRESS: '127.0.0.1',
    WEBHOOK_URL: 'http://127.0.0.1:5678/',
    N8N_DIAGNOSTICS_ENABLED: 'false',
    N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
    N8N_TEMPLATES_ENABLED: 'false',
    N8N_HIRING_BANNER_ENABLED: 'false',
    N8N_PERSONALIZATION_ENABLED: 'false',
    N8N_SECURE_COOKIE: 'false',
    N8N_LOG_LEVEL: 'info',
    GENERIC_TIMEZONE: 'UTC',
  };

  function startN8n() {
    n8nLog = '';
    const child = spawn(process.execPath, [n8nBin], { env: n8nEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    n8n = child;
    const append = (chunk: Buffer) => { n8nLog = (n8nLog + chunk.toString()).slice(-8000); };
    child.stdout?.on('data', append);
    child.stderr?.on('data', append);
  }
  async function waitReady() {
    const started = Date.now();
    let last = '';
    while (Date.now() - started < 120000) {
      if (n8n?.exitCode !== null && n8n?.exitCode !== undefined) break;
      try {
        const response = await fetch('http://127.0.0.1:5678/rest/settings');
        const text = await response.text();
        if (response.status === 200 && text.includes('"data"') && !text.includes('starting up')) return;
        last = text.slice(0, 80);
      } catch (error) {
        last = error instanceof Error ? error.message : 'connection failed';
      }
      await delay(500);
    }
    assert.fail(`n8n API did not become ready (${last})\n${redact(n8nLog)}`);
  }

  startN8n();
  await waitReady();
  const setup = await fetch('http://127.0.0.1:5678/rest/owner/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'marketpilot-staging@example.com', firstName: 'Staging', lastName: 'Operator', password: ownerPassword }),
  });
  assert.equal(setup.status, 200, `owner setup returned ${setup.status}`);
  await setup.body?.cancel();
  const n8nLogin = await n8nJson('POST', '/rest/login', { emailOrLdapLoginId: 'marketpilot-staging@example.com', password: ownerPassword });
  const session = n8nLogin.cookies.map((item) => item.split(';')[0]).filter(Boolean).join('; ');
  assert.equal(n8nLogin.status, 200, `n8n login returned ${n8nLogin.status}`);
  assert.ok(session.includes('n8n-auth'), `n8n login did not issue a session (${n8nLogin.cookies.length}; ${Object.keys(n8nLogin.headers).join(',')}; ${redact(JSON.stringify(n8nLogin.json)).slice(0, 300)})`);

  const probes = join(folder, 'probes.json');
  const imported = [
    ...catalog.map(([slug]) => JSON.parse(readFileSync(join('n8n', 'templates', `${slug}.v1.json`), 'utf8'))),
    {
      name: 'staging_retry_probe', active: false,
      nodes: [{
        id: 'retry-webhook', name: 'Webhook', type: 'n8n-nodes-base.webhook', typeVersion: 2, position: [240, 300], webhookId: 'staging-retry-probe',
        parameters: { httpMethod: 'POST', path: 'staging-retry-probe', responseMode: 'responseNode', options: {} },
      }, {
        id: 'retry-code', name: 'Count', type: 'n8n-nodes-base.code', typeVersion: 2, position: [520, 300],
        parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: "const data=$getWorkflowStaticData('global'); const first=!data.seen; data.seen=true; return [{json:{statusCode:first?500:202,responseBody:{probe:'retry',accepted:!first}}}];" },
      }, {
        id: 'retry-respond', name: 'Respond', type: 'n8n-nodes-base.respondToWebhook', typeVersion: 1.1, position: [800, 300],
        parameters: { respondWith: 'json', responseBody: '={{ JSON.stringify($json.responseBody) }}', options: { responseCode: '={{ $json.statusCode }}' } },
      }],
      connections: { Webhook: { main: [[{ node: 'Count', type: 'main', index: 0 }]] }, Count: { main: [[{ node: 'Respond', type: 'main', index: 0 }]] } },
      settings: { executionOrder: 'v1' },
    },
    {
      name: 'staging_accept_only', active: false,
      nodes: [{
        id: 'accept-webhook', name: 'Webhook', type: 'n8n-nodes-base.webhook', typeVersion: 2, position: [240, 300], webhookId: 'staging-accept-only',
        parameters: { httpMethod: 'POST', path: 'staging-accept-only', responseMode: 'onReceived', options: {} },
      }],
      connections: {},
      settings: { executionOrder: 'v1' },
    },
  ];
  writeFileSync(probes, JSON.stringify(imported));
  const workflowIds = new Map<string, string>();
  for (const workflow of imported) {
    const created = await n8nJson('POST', '/rest/workflows', { ...workflow, active: true }, { Cookie: session });
    const payload = created.json as { id?: string; data?: { id?: string }; message?: string };
    const workflowId = payload.id ?? payload.data?.id;
    assert.equal(created.status, 200, `${workflow.name} import returned ${created.status} ${JSON.stringify(payload).slice(0, 500)}`);
    assert.ok(workflowId, `${workflow.name} ${JSON.stringify(payload).slice(0, 500)}`);
    workflowIds.set(workflow.name, workflowId);
  }
  await stopProcess(n8n);
  n8n = undefined;
  await delay(1000);
  startN8n();
  await waitReady();
  const health = await n8nHealth();
  assert.equal(health.state, 'connected', health.message);

  async function request(path: string, status: number, method = 'GET', body?: object, cookie?: string) {
    const response = await fetch(publicOrigin + '/api' + path, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = response.status === 204 ? null : await response.json();
    assert.equal(response.status, status, `${method} ${path} => ${response.status} ${JSON.stringify(data)}`);
    return { data, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  const demo = process.env.MARKETPILOT_LIVE_DEMO === '1';
  const email = demo ? 'inventory-demo@example.com' : `live+${randomUUID()}@example.com`;
  const password = 'Live staging 2026!';
  await request('/register', 201, 'POST', { email, password });
  const login = await request('/login', 200, 'POST', { email, password });
  const cookie = login.cookie!;
  const company = (await request('/companies', 201, 'POST', {
    name: demo ? 'Laptop Inventory [SYNTHETIC]' : 'Live Outfitters [SYNTHETIC]', industry: 'Outdoor', country: 'Pakistan',
  }, cookie)).data;
  const otherEmail = `live-b+${randomUUID()}@example.com`;
  await request('/register', 201, 'POST', { email: otherEmail, password });
  const otherLogin = await request('/login', 200, 'POST', { email: otherEmail, password });
  const other = (await request('/companies', 201, 'POST', {
    name: 'Live Other [SYNTHETIC]', industry: 'Outdoor', country: 'Pakistan',
  }, otherLogin.cookie)).data;
  const root = '/companies/' + company.id;
  await request(root + '/autonomy', 200, 'PUT', {
    enabled: true, objective: 'Synthetic staging only', daily_limit: 25, stock_target: 8,
    auto_followups: false, model_reviews: false, inactive_lead_days: 7, max_open_tasks: 20, cycle_token_budget: 0,
  }, cookie);

  const installed = new Map<string, { workflow: string; action: string; path: string; kind: string; category: string }>();
  for (const [slug, webhookPath, action, kind, category] of catalog) {
    const created = (await request(root + '/workflows/bindings/from-catalog', 201, 'POST', { definition_slug: slug }, cookie)).data;
    await request(root + '/workflows/' + created.workflow.id, 200, 'PUT', {
      enabled: slug === 'inventory_low_stock_alert', n8n_workflow_ref: workflowIds.get(slug),
    }, cookie);
    await request(root + '/workflows/bindings/' + action, 200, 'PUT', {
      workflow_id: created.workflow.id, enabled: slug === 'inventory_low_stock_alert',
    }, cookie);
    installed.set(slug, { workflow: created.workflow.id, action, path: webhookPath, kind, category });
  }
  const visible = ((await request(root + '/workflows', 200, 'GET', undefined, cookie)).data.workflows) as { id: string; n8n_workflow_ref: string }[];
  for (const [slug, row] of installed) {
    const match = visible.find((item) => item.id === row.workflow);
    assert.equal(match?.n8n_workflow_ref, workflowIds.get(slug));
  }

  const bad = await fetch('http://127.0.0.1:5678/webhook/inventory-low-stock-alert', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Pilot-Timestamp': String(Math.floor(Date.now() / 1000)), 'X-Pilot-Signature': 'ab'.repeat(32) },
    body: JSON.stringify({ company: company.id, execution: randomUUID() }),
  });
  const badText = await bad.text();
  assert.equal(bad.status, 401, badText);

  async function executionRow(id: string) {
    const { rows } = await owner.query(
      `SELECT status,action_key,authorization_verdict,event_id,result_json,external_ref,error,attempt
       FROM pilot.workflow_executions WHERE company_id=$1 AND id=$2`,
      [company.id, id],
    );
    return rows[0] as {
      status: string; action_key: string; authorization_verdict: string; event_id: string;
      result_json: { outputs: { category: string; synthetic: boolean; side_effects: string; action_key: string } } | null;
      external_ref: string | null; error: string | null; attempt: number;
    };
  }
  async function dispatchQueued(id: string) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const current = await executionRow(id);
      if (current && !['queued', 'dispatching'].includes(current.status)) return current;
      await processWorkflow(pool);
    }
    const row = await executionRow(id);
    assert.ok(row, id);
    return row;
  }

  await request(root + '/agents/inventory', 200, 'PUT', {
    enabled: true, instructions: 'Use catalog counts only.', catalog_access: true, knowledge_access: false,
  }, cookie);
  const brand = (await request(root + '/brands', 201, 'POST', { name: 'Live Trail', voice: 'Practical' }, cookie)).data;
  if (demo) {
    for (let number = 1; number <= 99; number++) {
      await request(root + '/products', 201, 'POST', {
        brand_id: brand.id, sku: 'ZZ-ACC-' + number, name: 'Accessory ' + number,
        price_minor: 1000, currency: 'PKR', quantity: 20,
      }, cookie);
    }
  }
  const product=(await request(root + '/products', 201, 'POST', {
    brand_id: brand.id, sku: demo ? 'LAP-001' : 'LV-1', name: demo ? 'Laptop' : 'Live pack [SYNTHETIC]', price_minor: 1000, currency: 'PKR', quantity: 12,
  }, cookie)).data;
  if (demo) {
    const baseline = await owner.query(
      'SELECT count(*)::int AS total FROM pilot.products WHERE company_id=$1', [company.id],
    );
    assert.equal(baseline.rows[0].total, 100);
  }
  await request(root+'/products/'+product.id,200,'PATCH',{quantity:0},cookie);
  let inventory: { id: string; event_id: string } | undefined;
  for (let attempt = 0; attempt < 200 && !inventory; attempt++) {
    await pool.query('SELECT pilot.run_business_cycle(false)');
    inventory = (await owner.query(
      `SELECT id,event_id FROM pilot.workflow_executions WHERE company_id=$1 AND action_key='low_stock_notify'`,
      [company.id],
    )).rows[0];
  }
  assert.ok(inventory, 'low-stock cycle did not enqueue a workflow');
  let specialistStatus='';
  for(let iteration=0;iteration<40;iteration++){
    const activity=(await request(root+'/autonomy',200,'GET',undefined,cookie)).data;
    specialistStatus=activity.tasks.find((item:{event_id:string;agent:string})=>item.event_id===inventory!.event_id&&item.agent==='inventory')?.status;
    if(specialistStatus==='completed')break;
    await processBusinessTask(pool);
  }
  assert.equal(specialistStatus,'completed');
  const inventoryResult = await dispatchQueued(inventory.id);
  assert.equal(inventoryResult.status, 'completed', inventoryResult.error ?? '');
  assert.equal(inventoryResult.event_id, inventory.event_id);
  assert.equal(inventoryResult.authorization_verdict, 'automatic');
  assert.equal(inventoryResult.result_json?.outputs.synthetic, true);
  assert.equal(inventoryResult.result_json?.outputs.side_effects, 'none');
  assert.equal(inventoryResult.result_json?.outputs.category, 'inventory_alerts');
  assert.match(inventoryResult.external_ref ?? '', /^[0-9]+$/);
  const nonceCount = async (id: string) => (await owner.query(
    'SELECT count(*)::int AS count FROM pilot.workflow_callback_nonces WHERE company_id=$1 AND execution_id=$2',
    [company.id, id],
  )).rows[0].count as number;
  assert.equal(await nonceCount(inventory.id), 1);
  const activity=(await request(root+'/autonomy',200,'GET',undefined,cookie)).data;
  const visibleExecution=activity.workflowExecutions.find((entry:{id:string})=>entry.id===inventory!.id);
  assert.equal(visibleExecution.status,'completed');
  assert.equal(visibleExecution.event_id,inventory.event_id);
  assert.equal(visibleExecution.external_ref,inventoryResult.external_ref);
  assert.ok(visibleExecution.callback_at);
  assert.equal('nonce' in visibleExecution,false);
  if (demo) console.log(JSON.stringify({event:inventory.event_id, execution:inventory.id, provider:inventoryResult.external_ref}));
  if(process.env.MARKETPILOT_BROWSER_CHECK){
    const browserCheck=spawn(process.execPath,[process.env.MARKETPILOT_BROWSER_CHECK],{
      stdio:'inherit',env:{...process.env,MARKETPILOT_TEST_ORIGIN:publicOrigin,MARKETPILOT_TEST_COOKIE:cookie,
        MARKETPILOT_TEST_EVENT:inventory.event_id,MARKETPILOT_TEST_PROVIDER_REF:visibleExecution.external_ref},
    });
    const [exitCode]=await once(browserCheck,'exit');
    assert.equal(exitCode,0,'Chrome did not verify the same staging event');
  }
  const storedNonce = (await owner.query(
    'SELECT nonce FROM pilot.workflow_callback_nonces WHERE company_id=$1 AND execution_id=$2',
    [company.id, inventory.id],
  )).rows[0].nonce as string;
  const replayBody = JSON.stringify({
    company: company.id, execution: inventory.id, status: 'failed', nonce: storedNonce, error: 'replay',
  });
  const replayStamp = String(Math.floor(Date.now() / 1000));
  const replay = await fetch(publicOrigin + '/api/workflows/callback', {
    method: 'POST', body: replayBody,
    headers: {
      'Content-Type': 'application/json', 'X-Pilot-Timestamp': replayStamp,
      'X-Pilot-Signature': createHmac('sha256', callbackSecret).update(replayStamp + '.' + replayBody).digest('hex'),
    },
  });
  assert.equal(replay.status, 409);
  assert.equal((await executionRow(inventory.id)).status, 'completed');
  assert.equal((await executionRow(inventory.id)).result_json?.outputs.synthetic, true);

  const repeatBody = JSON.stringify({
    company: company.id,
    execution: inventory.id,
    supervisor: null,
    action_key: 'low_stock_notify',
    definition: { slug: 'inventory_low_stock_alert', version: 1 },
    authorization: { verdict: 'automatic', approval_id: null, policy_evaluation_id: null },
    context: { event_id: inventory.event_id, task_id: null, correlation_id: inventory.event_id, snapshot: {} },
    callback_url: `${publicOrigin}/api/workflows/callback`,
  });
  const repeatStamp = String(Math.floor(Date.now() / 1000));
  const repeat = await fetch('http://127.0.0.1:5678/webhook/inventory-low-stock-alert', {
    method: 'POST', body: repeatBody,
    headers: {
      'Content-Type': 'application/json', 'Idempotency-Key': inventory.id, 'X-Pilot-Timestamp': repeatStamp,
      'X-Pilot-Signature': createHmac('sha256', outbound).update(repeatStamp + '.' + repeatBody).digest('hex'),
    },
  });
  assert.equal(repeat.status, 202, await repeat.text());
  assert.equal(await nonceCount(inventory.id), 1);

  for (const [slug, , action, kind, category] of catalog) {
    if (slug === 'inventory_low_stock_alert') continue;
    const bound = installed.get(slug)!;
    await request(root + '/workflows/' + bound.workflow, 200, 'PUT', { enabled: true }, cookie);
    await request(root + '/workflows/bindings/' + action, 200, 'PUT', { workflow_id: bound.workflow, enabled: true }, cookie);
    const eventId = (await owner.query(
      `INSERT INTO pilot.business_events(company_id,kind,event_key,priority,status)
       VALUES($1,$2,$3,3,'completed') RETURNING id`,
      [company.id, kind, `live-${slug}-${randomUUID()}`],
    )).rows[0].id as string;
    await pool.query(
      `SELECT pilot.route_event_workflows($1,$2,$3,NULL,NULL,$4,'automatic','{"synthetic":true}'::jsonb)`,
      [company.id, eventId, kind, action],
    );
    const queued = (await owner.query(
      `SELECT id FROM pilot.workflow_executions WHERE company_id=$1 AND event_id=$2 AND action_key=$3`,
      [company.id, eventId, action],
    )).rows;
    assert.equal(queued.length, 1, slug);
    const result = await dispatchQueued(queued[0].id);
    assert.equal(result.status, 'completed', `${slug} ${result.error ?? ''}`);
    assert.equal(result.event_id, eventId);
    assert.equal(result.result_json?.outputs.category, category);
    assert.equal(result.result_json?.outputs.side_effects, 'none');
    assert.match(result.external_ref ?? '', /^[0-9]+$/);
    await pool.query(
      `SELECT pilot.route_event_workflows($1,$2,$3,NULL,NULL,$4,'automatic','{"synthetic":true}'::jsonb)`,
      [company.id, eventId, kind, action],
    );
    assert.equal((await owner.query(
      `SELECT count(*)::int AS count FROM pilot.workflow_executions WHERE company_id=$1 AND event_id=$2 AND action_key=$3`,
      [company.id, eventId, action],
    )).rows[0].count, 1);
  }

  const inventoryWorkflow = installed.get('inventory_low_stock_alert')!.workflow;
  await request(root + '/workflows/bindings/unapproved_spend', 200, 'PUT', {
    workflow_id: inventoryWorkflow, enabled: true,
  }, cookie);
  const forbiddenEvent = (await owner.query(
    `INSERT INTO pilot.business_events(company_id,kind,event_key,priority,status)
     VALUES($1,'manual_signal',$2,3,'completed') RETURNING id`,
    [company.id, 'live-forbidden-' + randomUUID()],
  )).rows[0].id as string;
  const forbidden = await pool.query(
    `SELECT * FROM pilot.enqueue_workflow_execution($1,$2,'unapproved_spend',$3,NULL,$4,NULL,NULL,NULL,$5,'automation','{}'::jsonb)`,
    [company.id, randomUUID(), inventoryWorkflow, forbiddenEvent, 'wf:forbidden:' + forbiddenEvent],
  );
  assert.equal(forbidden.rowCount, 0);
  await processWorkflow(pool);
  assert.equal((await owner.query(
    `SELECT count(*)::int AS count FROM pilot.workflow_executions WHERE company_id=$1 AND action_key='unapproved_spend'`,
    [company.id],
  )).rows[0].count, 0);

  const opsWorkflow = installed.get('ops_signal_alert')!.workflow;
  await request(root + '/workflows/bindings/publish', 200, 'PUT', {
    workflow_id: opsWorkflow, enabled: true,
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
  await processWorkflow(pool);
  assert.equal((await owner.query(
    `SELECT count(*)::int AS count FROM pilot.workflow_executions WHERE company_id=$1 AND action_key='publish'`,
    [company.id],
  )).rows[0].count, 0);
  await owner.query(
    `UPDATE pilot.approval_requests SET status='approved',decided_by=$3,decided_at=now(),reason='Synthetic approval' WHERE company_id=$1 AND run_id=$2`,
    [company.id, pendingRun, actor.user_id],
  );
  assert.equal((await pool.query('SELECT pilot.enqueue_approved_workflows()')).rows[0].enqueue_approved_workflows, true);
  const approvedId = (await owner.query(
    `SELECT id FROM pilot.workflow_executions WHERE company_id=$1 AND action_key='publish'`,
    [company.id],
  )).rows[0].id as string;
  const approved = await dispatchQueued(approvedId);
  assert.equal(approved.status, 'completed', approved.error ?? '');
  assert.equal(approved.authorization_verdict, 'approved');
  assert.equal(approved.result_json?.outputs.side_effects, 'none');
  assert.equal(approved.result_json?.outputs.action_key, 'publish');

  const rejectedRun = randomUUID();
  await owner.query(
    `INSERT INTO pilot.supervisor_runs(company_id,id,actor,task,action,status) VALUES($1,$2,$3,'Rejected publish [SYNTHETIC]','publish','approval_required')`,
    [company.id, rejectedRun, actor.user_id],
  );
  await owner.query(
    `INSERT INTO pilot.approval_requests(company_id,run_id,action,proposal,status) VALUES($1,$2,'publish','Do not send','pending')`,
    [company.id, rejectedRun],
  );
  const rejectedEvent = (await owner.query(
    `INSERT INTO pilot.business_events(company_id,kind,event_key,priority,status) VALUES($1,'manual_signal',$2,3,'completed') RETURNING id`,
    [company.id, 'live-reject-' + randomUUID()],
  )).rows[0].id as string;
  const rejectedExecution = randomUUID();
  await owner.query(
    `INSERT INTO pilot.workflow_executions(company_id,id,workflow_id,event_id,approval_run_id,action_key,idempotency_key,status)
     VALUES($1,$2,$3,$4,$5,'publish',$6,'queued')`,
    [company.id, rejectedExecution, opsWorkflow, rejectedEvent, rejectedRun, 'wf:reject:' + rejectedRun],
  );
  await owner.query(
    `UPDATE pilot.approval_requests SET status='rejected',decided_by=$3,decided_at=now(),reason='Synthetic rejection' WHERE company_id=$1 AND run_id=$2`,
    [company.id, rejectedRun, actor.user_id],
  );
  assert.equal((await executionRow(rejectedExecution)).status, 'failed');
  await processWorkflow(pool);
  assert.equal((await executionRow(rejectedExecution)).attempt, 0);

  const wrong = await fetch(publicOrigin + '/api/workflows/callback', {
    method: 'POST',
    body: JSON.stringify({ company: other.id, execution: inventory.id, status: 'failed', nonce: 'tenant-nonce-0001', error: 'cross tenant' }),
    headers: { 'Content-Type': 'application/json', 'X-Pilot-Timestamp': replayStamp, 'X-Pilot-Signature': 'cd'.repeat(32) },
  });
  assert.equal(wrong.status, 401);
  const wrongBody = JSON.stringify({ company: other.id, execution: inventory.id, status: 'failed', nonce: 'tenant-nonce-0001', error: 'cross tenant' });
  const wrongStamp = String(Math.floor(Date.now() / 1000));
  const wrongSigned = await fetch(publicOrigin + '/api/workflows/callback', {
    method: 'POST', body: wrongBody,
    headers: {
      'Content-Type': 'application/json', 'X-Pilot-Timestamp': wrongStamp,
      'X-Pilot-Signature': createHmac('sha256', callbackSecret).update(wrongStamp + '.' + wrongBody).digest('hex'),
    },
  });
  assert.equal(wrongSigned.status, 409);
  assert.equal((await executionRow(inventory.id)).status, 'completed');

  const retryWorkflow = (await request(root + '/workflows', 201, 'POST', {
    name: 'Retry probe', path: 'staging-retry-probe', n8n_workflow_ref: workflowIds.get('staging_retry_probe'),
  }, cookie)).data;
  await request(root + '/workflows/' + retryWorkflow.id, 200, 'PUT', { enabled: true }, cookie);
  const retryEvent = (await owner.query(
    `INSERT INTO pilot.business_events(company_id,kind,event_key,priority,status) VALUES($1,'manual_signal',$2,3,'completed') RETURNING id`,
    [company.id, 'live-retry-' + randomUUID()],
  )).rows[0].id as string;
  const retryExecution = randomUUID();
  await owner.query(
    `INSERT INTO pilot.workflow_executions(company_id,id,workflow_id,event_id,action_key,idempotency_key,status,max_attempts)
     VALUES($1,$2,$3,$4,'ops_alert_notify',$5,'queued',3)`,
    [company.id, retryExecution, retryWorkflow.id, retryEvent, 'wf:retry:' + retryExecution],
  );
  const retried = await dispatchQueued(retryExecution);
  assert.equal(retried.status, 'queued', retried.error ?? '');
  assert.equal(retried.attempt, 1);
  assert.match(retried.error ?? '', /HTTP 500/);
  await owner.query(`UPDATE pilot.workflow_executions SET next_attempt_at=now() WHERE company_id=$1 AND id=$2`, [company.id, retryExecution]);
  const retriedAgain = await dispatchQueued(retryExecution);
  assert.equal(retriedAgain.status, 'accepted', retriedAgain.error ?? '');
  assert.equal(retriedAgain.attempt, 2);

  const acceptWorkflow = (await request(root + '/workflows', 201, 'POST', {
    name: 'Accept probe', path: 'staging-accept-only', n8n_workflow_ref: workflowIds.get('staging_accept_only'),
  }, cookie)).data;
  await request(root + '/workflows/' + acceptWorkflow.id, 200, 'PUT', { enabled: true }, cookie);
  const acceptEvent = (await owner.query(
    `INSERT INTO pilot.business_events(company_id,kind,event_key,priority,status) VALUES($1,'manual_signal',$2,3,'completed') RETURNING id`,
    [company.id, 'live-accept-' + randomUUID()],
  )).rows[0].id as string;
  const acceptExecution = randomUUID();
  await owner.query(
    `INSERT INTO pilot.workflow_executions(company_id,id,workflow_id,event_id,action_key,idempotency_key,status,timeout_seconds)
     VALUES($1,$2,$3,$4,'ops_alert_notify',$5,'queued',30)`,
    [company.id, acceptExecution, acceptWorkflow.id, acceptEvent, 'wf:accept:' + acceptExecution],
  );
  const accepted = await dispatchQueued(acceptExecution);
  assert.equal(accepted.status, 'accepted', accepted.error ?? '');
  assert.equal(accepted.result_json, null);
  await owner.query(`UPDATE pilot.workflow_executions SET dispatch_timeout_at=now()-interval '1 second' WHERE company_id=$1 AND id=$2`, [company.id, acceptExecution]);
  await reapWorkflowExecutions(pool);
  assert.equal((await executionRow(acceptExecution)).status, 'uncertain');
  await owner.query(`UPDATE pilot.workflow_executions SET updated_at=now()-interval '20 minutes' WHERE company_id=$1 AND id=$2`, [company.id, acceptExecution]);
  await reapWorkflowExecutions(pool);
  assert.equal((await executionRow(acceptExecution)).status, 'dead_letter');

  await request(root + '/autonomy', 200, 'PUT', {
    enabled: false, objective: 'Synthetic staging only', daily_limit: 25, stock_target: 8,
    auto_followups: false, model_reviews: false, pause_reason: 'Restart check [SYNTHETIC]',
  }, cookie);
  async function queueInventory() {
    const eventId = (await owner.query(
      `INSERT INTO pilot.business_events(company_id,kind,event_key,priority,status) VALUES($1,'low_stock',$2,3,'completed') RETURNING id`,
      [company.id, 'live-restart-' + randomUUID()],
    )).rows[0].id as string;
    const id = randomUUID();
    await owner.query(
      `INSERT INTO pilot.workflow_executions(company_id,id,workflow_id,event_id,action_key,idempotency_key,status,authorization_verdict)
       VALUES($1,$2,$3,$4,'low_stock_notify',$5,'queued','automatic')`,
      [company.id, id, inventoryWorkflow, eventId, 'wf:restart:' + id],
    );
    return id;
  }
  function startWorker() {
    const child = spawn(process.execPath, ['src/server.ts'], {
      env: { ...process.env, PORT: '0', BIND_HOST: '127.0.0.1', ENABLE_AUTONOMOUS_MODEL_REVIEWS: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.push(child);
    let log = '';
    child.stdout?.on('data', (chunk: Buffer) => { log = (log + chunk.toString()).slice(-2000); });
    child.stderr?.on('data', (chunk: Buffer) => { log = (log + chunk.toString()).slice(-2000); });
    return { child, readLog: () => redact(log) };
  }
  async function waitStatus(id: string, status: string) {
    const started = Date.now();
    let last = '';
    while (Date.now() - started < 20000) {
      const row = await executionRow(id);
      last = `${row?.status ?? 'missing'} ${row?.error ?? ''}`;
      if (row?.status === status) return row;
      if (row && ['failed', 'uncertain', 'dead_letter'].includes(row.status) && status === 'completed') break;
      await delay(250);
    }
    assert.fail(`execution ${id} did not reach ${status} (${last})`);
  }

  const firstRestart = await queueInventory();
  const worker = startWorker();
  await waitStatus(firstRestart, 'completed');
  const noncesAfterWorker = await nonceCount(firstRestart);
  await stopProcess(worker.child);
  await delay(1500);
  assert.equal((await executionRow(firstRestart)).status, 'completed');
  assert.equal(await nonceCount(firstRestart), noncesAfterWorker);

  await stopProcess(n8n);
  n8n = undefined;
  let refused = false;
  try {
    const down = await fetch('http://127.0.0.1:5678/healthz/readiness', { signal: AbortSignal.timeout(1500) });
    await down.body?.cancel();
  } catch { refused = true; }
  assert.equal(refused, true, 'n8n still accepted connections after stop');
  startN8n();
  await waitReady();
  const secondRestart = await queueInventory();
  const restartedWorker = startWorker();
  try {
    await waitStatus(secondRestart, 'completed');
  } catch (error) {
    assert.fail(`${error instanceof Error ? error.message : 'restart failed'}\n${restartedWorker.readLog()}\n${redact(n8nLog)}`);
  }
  assert.equal((await executionRow(secondRestart)).result_json?.outputs.side_effects, 'none');
  await stopProcess(restartedWorker.child);
});

function n8nJson(method: string, path: string, body?: object, headers: Record<string, string> = {}) {
  const payload = body ? JSON.stringify(body) : '';
  return new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; cookies: string[]; json: unknown }>((resolve, reject) => {
    const req = httpRequest({
      hostname: '127.0.0.1', port: 5678, path, method,
      headers: { ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}), ...headers },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        const cookies = res.headers['set-cookie'] ?? [];
        let json: unknown = null;
        if (text) {
          try { json = JSON.parse(text); }
          catch { json = { unparsed: text.slice(0, 180) }; }
        }
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          cookies: Array.isArray(cookies) ? cookies : [cookies],
          json,
        });
      });
    });
    req.on('error', reject);
    req.end(payload);
  });
}

function stopProcess(child: ChildProcess | undefined) {
  if (!child || child.exitCode !== null) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 8000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else child.kill();
  });
}
