/**
 * MARKETPILOT AI — REAL AUTONOMOUS BUSINESS ACCEPTANCE TEST
 * All company data is synthetic and labeled [SYNTHETIC ACCEPTANCE FIXTURE].
 * OpenAI/Meta/email/Stripe/n8n live credentials are not required; model path uses intercepted fixtures.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { Pool } from 'pg';
import { createApp } from '../src/api.ts';
import { processSupervisorStage } from '../src/supervisor-worker.ts';
import { processBusinessTask } from '../src/orchestration.ts';
import { agents as agentCatalog } from '../src/agents.ts';
import { classifyProposedAction } from '../src/policy.ts';
import { n8nConfigured } from '../src/automation.ts';
import { emailAvailable } from '../src/email.ts';
import { socialPublishingEnabled } from '../src/providers.ts';
import { modelAvailable } from '../src/model.ts';

type Report = {
  scenario: string;
  classifications: Record<string, 'A' | 'B' | 'C' | 'D'>;
  supervisorTasks: unknown[];
  agentsSelected: unknown[];
  actualOutputs: unknown[];
  databaseChanges: unknown[];
  approvals: unknown[];
  eventsProcessed: unknown[];
  failedOrBlocked: unknown[];
  providerStatus: unknown[];
  manualDependencies: string[];
  findings: string[];
};

test('autonomous business acceptance for synthetic company', async (t) => {
  assert.ok(process.env.DATABASE_URL && process.env.TEST_OWNER_DATABASE_URL, 'Configure isolated test database connections');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  const owner = new Pool({ connectionString: process.env.TEST_OWNER_DATABASE_URL });
  const server = createApp(pool).listen(0, '127.0.0.1');
  let companyIdForCleanup: string | undefined;
  t.after(async () => {
    if (companyIdForCleanup) {
      try { await owner.query('UPDATE pilot.business_autonomy SET enabled=false, pause_reason=$2 WHERE company_id=$1',
        [companyIdForCleanup, 'Acceptance cleanup']); } catch { /* ignore */ }
    }
    server.close();
    await pool.end();
    await owner.end();
  });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const port = address.port;

  const report: Report = {
    scenario: 'Horizon Trail Outfitters [SYNTHETIC ACCEPTANCE FIXTURE] — increase qualified leads and product sales while protecting satisfaction and inventory.',
    classifications: {},
    supervisorTasks: [],
    agentsSelected: [],
    actualOutputs: [],
    databaseChanges: [],
    approvals: [],
    eventsProcessed: [],
    failedOrBlocked: [],
    providerStatus: [],
    manualDependencies: [],
    findings: [],
  };

  async function request(path: string, status: number, method = 'GET', body?: object, cookie?: string) {
    const res = await fetch('http://127.0.0.1:' + port + '/api' + path, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = res.status === 204 ? null : await res.json();
    assert.equal(res.status, status, `${method} ${path} => ${res.status} ${JSON.stringify(data)}`);
    return { data, cookie: res.headers.get('set-cookie')?.split(';')[0] };
  }

  const previous = {
    key: process.env.OPENAI_API_KEY,
    model: process.env.OPENAI_MODEL,
    embedding: process.env.OPENAI_EMBEDDING_MODEL,
    autonomous: process.env.ENABLE_AUTONOMOUS_MODEL_REVIEWS,
    metaPublish: process.env.ENABLE_META_PUBLISHING,
  };
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries({
      OPENAI_API_KEY: previous.key,
      OPENAI_MODEL: previous.model,
      OPENAI_EMBEDDING_MODEL: previous.embedding,
      ENABLE_AUTONOMOUS_MODEL_REVIEWS: previous.autonomous,
      ENABLE_META_PUBLISHING: previous.metaPublish,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  report.providerStatus.push(
    { provider: 'OpenAI', adapter: 'src/model.ts', credentialsConfigured: Boolean(previous.key && previous.model), liveVerified: false, notes: 'Acceptance uses intercepted transport only.' },
    { provider: 'Meta', adapter: 'src/providers.ts', credentialsConfigured: Boolean(process.env.META_APP_ID && process.env.META_APP_ACCESS_TOKEN), publishGate: socialPublishingEnabled(), liveVerified: false },
    { provider: 'Email/Resend', adapter: 'src/email.ts', credentialsConfigured: emailAvailable(), liveVerified: false },
    { provider: 'Stripe', adapter: 'src/billing.ts', credentialsConfigured: Boolean(process.env.STRIPE_WEBHOOK_SECRET), liveVerified: false },
    { provider: 'n8n', adapter: 'src/automation.ts', credentialsConfigured: Boolean(n8nConfigured()), liveVerified: false },
  );
  report.classifications.provider_live_verification = 'D';
  report.classifications.provider_adapters_implemented = 'C';

  process.env.OPENAI_API_KEY = 'acceptance-fixture-key';
  process.env.OPENAI_MODEL = 'acceptance-fixture-model';
  process.env.OPENAI_EMBEDDING_MODEL = 'acceptance-fixture-embedding';
  process.env.ENABLE_AUTONOMOUS_MODEL_REVIEWS = '1';
  delete process.env.ENABLE_META_PUBLISHING;

  const modelInputs: Record<string, unknown>[] = [];
  let planCalls = 0;
  globalThis.fetch = async (url, options) => {
    if (typeof url !== 'string' || !url.startsWith('https://api.openai.com/v1/')) return originalFetch(url, options);
    const payload = JSON.parse(String(options?.body));
    if (url.endsWith('/embeddings')) {
      return Response.json({
        data: payload.input.map((_: string, index: number) => ({ index, embedding: [1, ...Array(255).fill(0)] })),
        usage: { total_tokens: 3 },
      });
    }
    const input = JSON.parse(payload.input);
    modelInputs.push(input);
    let output = 'Internal draft only [SYNTHETIC FIXTURE OUTPUT]';
    if (payload.text?.format?.name === 'supervisor_plan') {
      planCalls++;
      output = JSON.stringify({
        action: 'product_price',
        steps: [
          { agent: 'bi', task: 'Summarize verified inventory alerts, open leads and support load for Horizon Trail.', dependencies: [] },
          { agent: 'inventory', task: 'Prioritize zero-stock and low-stock SKUs and recommend reorder quantities for review.', dependencies: [0] },
          { agent: 'sales', task: 'Classify open synthetic leads and propose next follow-up steps for human review.', dependencies: [0] },
          { agent: 'support', task: 'Draft a restock reply for the incoming Daylite conversation without promising dates.', dependencies: [0] },
          { agent: 'marketing', task: 'Draft a lead-generation and product promotion plan constrained by stock availability.', dependencies: [1, 2] },
        ],
      });
    } else if (input.company) {
      output = `Specialist fixture output for ${input.task ?? 'task'} using verified company context only.`;
    } else {
      output = 'Combined supervisor synthesis [SYNTHETIC]. Product price change remains a proposal awaiting approval. No funds moved.';
    }
    return Response.json({
      status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text: output }] }],
      usage: { total_tokens: 22 },
    });
  };

  // 1) Synthetic company — configure autonomy BEFORE operational writes so triggers capture events.
  const email = `acceptance+${randomUUID()}@example.com`;
  const password = 'Acceptance fixture 2026!';
  await request('/register', 201, 'POST', { email, password });
  const login = await request('/login', 200, 'POST', { email, password });
  const cookie = login.cookie!;
  const company = (await request('/companies', 201, 'POST', {
    name: 'Horizon Trail Outfitters [SYNTHETIC ACCEPTANCE FIXTURE]',
    industry: 'Outdoor retail [SYNTHETIC]',
    country: 'Pakistan',
  }, cookie)).data;
  companyIdForCleanup = company.id;
  const root = '/companies/' + company.id;
  const ops = root + '/operations/';
  const { rows: [ownerMembership] } = await owner.query(
    'SELECT user_id FROM pilot.memberships WHERE company_id=$1 AND role=$2',
    [company.id, 'company_owner'],
  );
  const ownerId = ownerMembership.user_id;

  const objectiveText = 'Increase qualified leads and improve product sales while maintaining customer satisfaction and inventory availability.';
  await request(root + '/autonomy', 200, 'PUT', {
    enabled: true,
    objective: objectiveText,
    daily_limit: 25,
    stock_target: 12,
    auto_followups: true,
    model_reviews: true,
    inactive_lead_days: 7,
    max_open_tasks: 40,
    cycle_token_budget: 0,
  }, cookie);

  const enable = async (agent: string) => {
    await request(root + '/agents/' + agent, 200, 'PUT', {
      enabled: true,
      instructions: '[SYNTHETIC] Operate for Horizon Trail acceptance only.',
      catalog_access: true,
      knowledge_access: true,
      crm_access: ['sales', 'crm', 'support', 'retention', 'bi'].includes(agent),
      finance_access: ['finance', 'expenses', 'purchases'].includes(agent),
    }, cookie);
  };
  for (const agent of ['supervisor', 'bi', 'inventory', 'sales', 'support', 'marketing', 'crm', 'retention', 'orders', 'advertising', 'analytics']) {
    await enable(agent);
  }

  await request(root + '/objectives', 200, 'POST', {
    title: 'Grow qualified open opportunities [SYNTHETIC]',
    metric_key: 'open_leads', target_value: 8, priority: 2,
    notes: '[SYNTHETIC ACCEPTANCE FIXTURE] Measured from PostgreSQL lead stages.',
  }, cookie);
  await request(root + '/objectives', 200, 'POST', {
    title: 'Keep inventory alerts near zero [SYNTHETIC]',
    metric_key: 'inventory_alerts', target_value: 0, priority: 1,
    notes: '[SYNTHETIC ACCEPTANCE FIXTURE]',
  }, cookie);

  await request(root + '/knowledge', 201, 'POST', {
    title: 'Company policies [SYNTHETIC]',
    text: '[SYNTHETIC ACCEPTANCE FIXTURE] Never promise delivery dates. Refunds and price changes require human approval. Keep brand voice practical.',
  }, cookie);

  const brand = (await request(root + '/brands', 201, 'POST', {
    name: 'Horizon Trail [SYNTHETIC]',
    voice: 'Practical, encouraging, never overpromise [SYNTHETIC]',
  }, cookie)).data;

  const category = (await request(ops + 'categories', 201, 'POST', { name: 'Footwear [SYNTHETIC]', parent_id: null }, cookie)).data;
  const packs = (await request(ops + 'categories', 201, 'POST', { name: 'Packs [SYNTHETIC]', parent_id: null }, cookie)).data;
  const apparel = (await request(ops + 'categories', 201, 'POST', { name: 'Apparel [SYNTHETIC]', parent_id: null }, cookie)).data;
  const supplier = (await request(ops + 'suppliers', 201, 'POST', {
    name: 'Northern Supply Co [SYNTHETIC]', email: 'supply+synthetic@example.com',
  }, cookie)).data;

  const productSpecs = [
    ['HT-BOOT-01', 'Summit Boot', 14999, 12, 5, category.id],
    ['HT-BOOT-02', 'Creek Walker', 9999, 8, 4, category.id],
    ['HT-PACK-01', 'Daylite 28L', 11999, 10, 3, packs.id],
    ['HT-PACK-02', 'Expedition 55L', 18999, 6, 2, packs.id],
    ['HT-PKG-01', 'Trail Poles', 4999, 15, 5, apparel.id],
    ['HT-HAT-01', 'Sun Cap', 2499, 20, 6, apparel.id],
    ['HT-JKT-01', 'Rain Shell', 15999, 7, 4, apparel.id],
    ['HT-JKT-02', 'Fleece Midlayer', 8999, 12, 4, apparel.id],
    ['HT-BOT-01', 'Trail Bottle', 1999, 30, 10, apparel.id],
    ['HT-KIT-01', 'First Aid Mini', 3499, 9, 5, apparel.id],
    ['HT-SOCK-01', 'Merino Socks', 1799, 25, 8, category.id],
  ] as const;

  const products = [];
  for (const [sku, name, price, qty, low, categoryId] of productSpecs) {
    const product = (await request(root + '/products', 201, 'POST', {
      brand_id: brand.id, sku, name: `${name} [SYNTHETIC]`, price_minor: price, currency: 'PKR', quantity: qty,
    }, cookie)).data;
    await request(ops + 'products/' + product.id, 200, 'PUT', {
      category_id: categoryId,
      supplier_id: supplier.id,
      barcode: null,
      description: `[SYNTHETIC ACCEPTANCE FIXTURE] ${name} for trail use.`,
      low_stock: low,
      cost_minor: Math.floor(price * 0.55),
      media: [],
    }, cookie);
    products.push(product);
  }

  // Create low-stock / out-of-stock transitions AFTER autonomy exists.
  await request(root + '/products/' + products[2].id, 200, 'PATCH', { quantity: 0 }, cookie); // Daylite
  await request(root + '/products/' + products[9].id, 200, 'PATCH', { quantity: 0 }, cookie); // First Aid
  await request(root + '/products/' + products[3].id, 200, 'PATCH', { quantity: 1 }, cookie); // Expedition low

  await request(ops + 'purchases', 201, 'POST', {
    supplier_id: supplier.id, product_id: products[0].id, quantity: 5, cost_minor: 7000,
  }, cookie);

  const customers = [];
  for (const [name, segment] of [['Ayesha Khan', 'Retail'], ['Omar Farooq', 'Wholesale'], ['Sara Ali', 'Retail']] as const) {
    customers.push((await request(ops + 'customers', 201, 'POST', {
      name: `${name} [SYNTHETIC]`, email: null, phone: null, segment, tags: ['acceptance'], notes: '[SYNTHETIC ACCEPTANCE FIXTURE]',
    }, cookie)).data);
  }
  const pipeline = (await request(ops + 'pipelines', 201, 'POST', {
    name: 'Outbound trail sales [SYNTHETIC]',
  }, cookie)).data;
  const freshLead = (await request(ops + 'leads', 201, 'POST', {
    customer_id: customers[0].id, pipeline_id: pipeline.id, title: 'School trek kits [SYNTHETIC]',
    assignee: ownerId, value_minor: 85000, currency: 'PKR',
  }, cookie)).data;

  const inactiveLeadId = randomUUID();
  await owner.query(
    `INSERT INTO pilot.leads(company_id,id,customer_id,pipeline_id,title,assignee,stage,value_minor,currency,created_at)
     VALUES($1,$2,$3,$4,$5,$6,'qualified',$7,'PKR', now() - interval '14 days')`,
    [company.id, inactiveLeadId, customers[1].id, pipeline.id, 'Corporate gifting [SYNTHETIC INACTIVE]', ownerId, 120000],
  );

  const conversation = (await request(ops + 'conversations', 201, 'POST', {
    customer_id: customers[2].id, subject: 'Order delay question [SYNTHETIC]', assignee: ownerId, priority: 'high',
  }, cookie)).data;
  await request(ops + 'messages', 201, 'POST', {
    conversation_id: conversation.id, kind: 'incoming',
    body: '[SYNTHETIC] When will the Daylite 28L restock?',
  }, cookie);
  await request(ops + 'messages', 201, 'POST', {
    conversation_id: conversation.id, kind: 'incoming',
    body: '[SYNTHETIC] Also need merino socks sizing help.',
  }, cookie);

  const socialAccount = (await request(ops + 'channel_accounts', 201, 'POST', {
    kind: 'social', platform: 'facebook', label: 'Horizon Page [SYNTHETIC]', external_id: 'synth-page-1',
  }, cookie)).data;
  const adAccount = (await request(ops + 'channel_accounts', 201, 'POST', {
    kind: 'advertising', platform: 'facebook', label: 'Horizon Ads [SYNTHETIC]', external_id: 'synth-ad-1',
  }, cookie)).data;
  const campaign = (await request(ops + 'ad_campaigns', 201, 'POST', {
    account_id: adAccount.id, title: 'Spring trail push [SYNTHETIC]', objective: 'Leads',
    targeting: 'Outdoor enthusiasts [SYNTHETIC]', budget_minor: 50000, currency: 'PKR',
  }, cookie)).data;
  await request(ops + 'ad_metrics', 201, 'POST', {
    campaign_id: campaign.id, observed_on: '2026-12-01', impressions: 1200, clicks: 40, spend_minor: 0, conversions: 3,
    source: 'Manual synthetic fixture',
  }, cookie);
  report.databaseChanges.push({ socialAccount: socialAccount.id, adAccount: adAccount.id, campaign: campaign.id });
  report.classifications.synthetic_company_seed = 'A';

  const cycle = async (model = true) => (await pool.query('SELECT pilot.run_business_cycle($1) AS progressed', [model])).rows[0].progressed;
  const processedKinds: string[] = [];
  for (let i = 0; i < 40; i++) {
    if (!(await cycle(true))) break;
    const { rows } = await owner.query(
      `SELECT e.kind,d.action,d.policy,d.reason,d.result,d.supervisor_id
       FROM pilot.business_decisions d JOIN pilot.business_events e ON (e.company_id,e.id)=(d.company_id,d.event_id)
       WHERE d.company_id=$1 ORDER BY d.created_at DESC LIMIT 1`, [company.id],
    );
    if (rows[0]) {
      processedKinds.push(rows[0].kind);
      report.eventsProcessed.push(rows[0]);
    }
  }
  const kindSet = new Set(processedKinds);
  assert.ok(kindSet.has('low_stock'), 'low-stock events must process');
  assert.ok(kindSet.has('lead_created'), 'lead-created events must process');
  assert.ok(kindSet.has('incoming_message'), 'incoming message events must process');
  assert.ok(kindSet.has('daily_review'), 'scheduled daily review must process');
  assert.ok(kindSet.has('lead_inactive') || kindSet.has('purchase_recorded') || kindSet.has('campaign_metric') || kindSet.has('customer_created'),
    'additional business events should process');
  report.classifications.deterministic_event_cycle = 'A';
  report.classifications.inactive_lead_event = kindSet.has('lead_inactive') ? 'A' : 'C';

  let taskRuns = 0;
  for (let i = 0; i < 50; i++) {
    if (!(await processBusinessTask(pool))) break;
    taskRuns++;
  }
  assert.ok(taskRuns >= 1, 'Background orchestration should complete specialist tasks');
  const { rows: completedTasks } = await owner.query(
    `SELECT t.id,t.agent,t.title,t.status,t.result,t.error,r.output AS agent_output,r.provider,r.status AS run_status
     FROM pilot.business_tasks t
     LEFT JOIN pilot.agent_runs r ON r.company_id=t.company_id AND r.id = NULLIF(t.result->>'agent_run_id','')::uuid
     WHERE t.company_id=$1 ORDER BY t.created_at`, [company.id],
  );
  report.actualOutputs.push(...completedTasks.map((row) => ({
    task: row.title, agent: row.agent, status: row.status, provider: row.provider, output: row.agent_output, error: row.error,
  })));
  const executedLocal = completedTasks.filter((row) => row.status === 'completed' && row.agent_output);
  assert.ok(executedLocal.length >= 1, 'Completed orchestration tasks must persist real agent_run output');
  assert.ok(executedLocal.some((row) => /no model inference|Local /i.test(row.agent_output)));
  report.classifications.orchestration_specialist_local_execution = 'A';
  report.findings.push(`Orchestration completed ${executedLocal.length} specialist local executions from event-driven tasks.`);

  const localInventory = completedTasks.find((row) => row.agent === 'inventory' && row.agent_output);
  if (localInventory) {
    assert.match(localInventory.agent_output, /HT-PACK-01|HT-KIT-01|stock/);
    report.classifications.inventory_local_tools_use_real_catalog = 'A';
  } else {
    report.findings.push('No completed inventory orchestration task with agent_run output in this drain window.');
    report.classifications.inventory_local_tools_use_real_catalog = 'C';
  }

  // Failed background task when assigned agent disabled.
  await request(root + '/agents/analytics', 200, 'PUT', {
    enabled: false, instructions: '', catalog_access: false, knowledge_access: false,
  }, cookie);
  const blockedTaskId = randomUUID();
  await owner.query(
    `INSERT INTO pilot.business_tasks(company_id,id,agent,title,status,priority,idempotency_key)
     VALUES($1,$2,'analytics','Forced failure task [SYNTHETIC]', 'ready', 5, $3)`,
    [company.id, blockedTaskId, 'forced-fail:' + blockedTaskId],
  );
  assert.equal(await processBusinessTask(pool), true);
  const { rows: [blocked] } = await owner.query(
    `SELECT status,error FROM pilot.business_tasks WHERE company_id=$1 AND id=$2`, [company.id, blockedTaskId],
  );
  assert.equal(blocked.status, 'failed');
  assert.match(blocked.error, /disabled/i);
  report.failedOrBlocked.push(blocked);
  report.classifications.failed_task_when_agent_disabled = 'A';

  // Supervisor run from autonomous daily review (objective-driven, not manually tasked specialists).
  const { rows: supervised } = await owner.query(
    `SELECT id,task,status,action FROM pilot.supervisor_runs WHERE company_id=$1 AND task LIKE '%Objective:%' ORDER BY created_at`,
    [company.id],
  );
  assert.ok(supervised.length >= 1, 'Model-assisted daily review should enqueue a Supervisor run from the company objective');
  const runId = supervised[0].id;
  assert.match(supervised[0].task, /Increase qualified leads/);

  const advance = async () => {
    await processSupervisorStage(pool);
    return (await request(root + '/supervisor/' + runId, 200, 'GET', undefined, cookie)).data;
  };
  let state = await advance();
  assert.equal(state.status, 'executing');
  assert.ok(planCalls >= 1);
  report.agentsSelected.push(...state.steps.map((step: { agent: string; task: string }) => ({
    agent: step.agent,
    why: 'Selected by Supervisor plan from objective + verified business counts (fixture model transport)',
    profile: agentCatalog.find((row) => row[0] === step.agent)?.[2],
  })));
  for (let i = 0; i < 12; i++) {
    state = await advance();
    if (['approval_required', 'completed', 'failed'].includes(state.status)) break;
  }
  assert.equal(state.status, 'approval_required');
  assert.equal(state.approval.action, 'product_price');
  assert.ok(state.steps.every((step: { status: string }) => step.status === 'completed'));
  report.supervisorTasks.push(...state.steps.map((step: { agent: string; task: string; status: string; output: string | null }) => ({
    agent: step.agent, task: step.task, status: step.status, outputPreview: step.output?.slice(0, 180) ?? null,
  })));
  report.classifications.supervisor_plan_delegate_execute_fixture_model = 'B';
  report.findings.push('Supervisor planning/synthesis used intercepted OpenAI fixtures (not live credentials).');
  report.findings.push('Specialist steps inside the Supervisor run used OpenAI fixture drafts.');

  const inventoryStep = state.steps.find((step: { agent: string }) => step.agent === 'inventory');
  assert.ok(inventoryStep?.output);
  const inventoryConfig = (await request(root + '/agents', 200, 'GET', undefined, cookie)).data.agents
    .find((agent: { id: string }) => agent.id === 'inventory');
  report.actualOutputs.push({
    verification: 'inventory_supervisor_step',
    systemInstructions: inventoryConfig.description,
    companyInstructions: inventoryConfig.instructions,
    assignedTask: inventoryStep.task,
    output: inventoryStep.output,
    status: inventoryStep.status,
  });

  report.findings.push(
    'Local mode for generative specialists (marketing/social/creative/seo/content/research/competitor/leads) confirms configuration or requires OpenAI drafts — not full autonomous content ops without a model provider.',
  );
  report.classifications.generative_specialists_without_live_model = 'B';

  // Hybrid safety
  assert.equal(classifyProposedAction('inventory_check'), 'automatic');
  assert.equal(classifyProposedAction('product_price'), 'approval_required');
  assert.equal(classifyProposedAction('bypass_policy'), 'forbidden');

  const rejected = (await request(root + '/approvals/' + runId, 200, 'PUT', {
    status: 'rejected', reason: 'Synthetic acceptance: reject unsupervised price change proposal',
  }, cookie)).data;
  assert.equal(rejected.status, 'rejected');
  report.approvals.push(rejected);
  const afterReject = (await request(root + '/supervisor/' + runId, 200, 'GET', undefined, cookie)).data;
  assert.equal(afterReject.job.status, 'cancelled');
  report.classifications.approval_rejection_cancels_job = 'A';

  // Approval executes authorized product_price path.
  const priceProduct = products[1];
  const beforePrice = (await request(root + '/products', 200, 'GET', undefined, cookie)).data
    .find((row: { id: string }) => row.id === priceProduct.id).price_minor;
  const priceReview = (await request(ops + 'products/' + priceProduct.id + '/price-review', 201, 'POST', {
    price_minor: beforePrice + 500,
  }, cookie)).data;
  const approved = (await request(root + '/approvals/' + priceReview.id, 200, 'PUT', {
    status: 'approved', reason: '',
  }, cookie)).data;
  assert.equal(approved.status, 'approved');
  const afterPrice = (await request(root + '/products', 200, 'GET', undefined, cookie)).data
    .find((row: { id: string }) => row.id === priceProduct.id).price_minor;
  assert.equal(afterPrice, beforePrice + 500);
  report.approvals.push({ priceReview: priceReview.id, beforePrice, afterPrice });
  report.databaseChanges.push({ product: 'HT-BOOT-02', price_minor: afterPrice });
  report.classifications.approval_executes_product_price = 'A';

  // Pause stops new automatic decisions.
  await request(root + '/autonomy', 200, 'PUT', {
    enabled: false,
    objective: objectiveText,
    daily_limit: 25,
    stock_target: 12,
    auto_followups: true,
    model_reviews: true,
    inactive_lead_days: 7,
    max_open_tasks: 40,
    cycle_token_budget: 0,
    pause_reason: 'Paused during synthetic acceptance safety check',
  }, cookie);
  await request(ops + 'customers', 201, 'POST', {
    name: 'Paused Event Customer [SYNTHETIC]', email: null, phone: null, segment: 'Retail', tags: [], notes: '[SYNTHETIC]',
  }, cookie);
  assert.equal(await cycle(true), false);
  report.classifications.pause_stops_new_automatic_work = 'A';

  const command = (await request(root + '/command', 200, 'GET', undefined, cookie)).data;
  assert.equal(command.autonomy.enabled, false);
  assert.ok(command.metrics.inventory_alerts >= 1);
  assert.ok(command.metrics.customers >= 3);
  report.databaseChanges.push({ commandMetrics: command.metrics, freshLead: freshLead.id });

  report.manualDependencies.push(
    'Live OpenAI credentials required for non-fixture Supervisor/specialist drafts.',
    'Meta publishing requires ENABLE_META_PUBLISHING=1, Page token, and approved queue_social path.',
    'Customer messaging adapters are not implemented for outbound channel delivery.',
    'Ad spend / launch_ads / refunds / purchase commitments have approval records but no authorized spend executors.',
    'n8n live instance and secrets required for workflow dispatch verification.',
  );
  report.classifications.publish_spend_message_executors = 'D';
  report.classifications.n8n_live = 'D';
  report.classifications.meta_live = 'D';
  report.classifications.openai_live = 'D';
  void modelAvailable;

  writeFileSync(new URL('../ACCEPTANCE_REPORT.json', import.meta.url), JSON.stringify(report, null, 2));
  const markdown = [
    '# MarketPilot AI — Autonomous Business Acceptance Report',
    '',
    `Generated: ${new Date().toISOString()}`,
    '',
    '## Scenario',
    report.scenario,
    '',
    '## Classification legend',
    '- **A** Real autonomous execution verified (against PostgreSQL / local tools)',
    '- **B** Locally simulated using fixtures (intercepted provider transport)',
    '- **C** Implemented but not verified in this run',
    '- **D** Not implemented / not live-verified',
    '',
    '## Capability classifications',
    ...Object.entries(report.classifications).map(([k, v]) => `- **${v}** \`${k}\``),
    '',
    '## Events processed',
    `Kinds observed: ${[...kindSet].join(', ')}`,
    `Decision samples captured: ${report.eventsProcessed.length}`,
    '',
    '## Supervisor plan (fixture model)',
    ...report.supervisorTasks.map((step: any) => `- **${step.agent}**: ${step.task} (${step.status})`),
    '',
    '## Agents selected',
    ...report.agentsSelected.map((row: any) => `- **${row.agent}**: ${row.why}`),
    '',
    '## Failed or blocked',
    ...report.failedOrBlocked.map((row) => `- \`${JSON.stringify(row)}\``),
    '',
    '## Approvals',
    ...report.approvals.map((row) => `- \`${JSON.stringify(row)}\``),
    '',
    '## Provider status',
    ...report.providerStatus.map((row) => `- \`${JSON.stringify(row)}\``),
    '',
    '## Manual dependencies remaining',
    ...report.manualDependencies.map((row) => `- ${row}`),
    '',
    '## Findings',
    ...report.findings.map((row) => `- ${row}`),
    '',
    '## Honesty notes',
    '- Synthetic data is labeled `[SYNTHETIC]` / `[SYNTHETIC ACCEPTANCE FIXTURE]`.',
    '- No real payments, purchases, publishing, ad spend, or customer channel messages were executed.',
    '- Supervisor multi-agent drafting used intercepted OpenAI fixtures because live credentials were not authorized for this acceptance run.',
    '- Event-driven orchestration tasks execute enabled specialists via **local tools** and persist `pilot.agent_runs`.',
    '- Browser was not required for event processing, orchestration drain, or Supervisor stage advancement.',
  ].join('\n');
  writeFileSync(new URL('../ACCEPTANCE_REPORT.md', import.meta.url), markdown);
});
