import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const templates = [
  ['customer_onboarding_notify.v1.json', 'customer_onboarding_notify', 'customer-onboarding-notify', 'customer_management'],
  ['crm_lead_followup.v1.json', 'crm_lead_followup', 'crm-lead-followup', 'crm_lead_followups'],
  ['inventory_low_stock_alert.v1.json', 'inventory_low_stock_alert', 'inventory-low-stock-alert', 'inventory_alerts'],
  ['support_inbox_triage_assist.v1.json', 'support_inbox_triage_assist', 'support-inbox-triage-assist', 'customer_support'],
  ['marketing_campaign_report.v1.json', 'marketing_campaign_report', 'marketing-campaign-report', 'marketing_social'],
  ['business_daily_report.v1.json', 'business_daily_report', 'business-daily-report', 'business_reporting'],
  ['ops_signal_alert.v1.json', 'ops_signal_alert', 'ops-signal-alert', 'operational_notifications'],
];

function code(category) {
  return `const crypto = require('crypto');
const http = require('http');
const https = require('https');
const CATEGORY = ${JSON.stringify(category)};

function header(headers, name) {
  const value = headers?.[name] ?? headers?.[name.toLowerCase()];
  if (Array.isArray(value)) return value[0] ?? '';
  return value == null ? '' : String(value);
}
function reply(statusCode, accepted, reason) {
  return [{ json: { statusCode, responseBody: { accepted, category: CATEGORY, reason: reason || null } } }];
}
function postRaw(target, headers, body) {
  const lib = target.protocol === 'https' ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request({
      hostname: target.host,
      port: target.port,
      path: target.path,
      method: 'POST',
      headers: { ...headers, 'Content-Length': Buffer.byteLength(body) },
    }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode || 0));
    });
    req.setTimeout(10000, () => req.destroy(new Error('callback timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

const item = $input.first();
const headers = item.json.headers || {};
let raw = '';
const binary = item.binary && item.binary.data;
if (binary && typeof binary.data === 'string' && binary.data.length) raw = Buffer.from(binary.data, 'base64').toString('utf8');
else if (typeof item.json.rawBody === 'string') raw = item.json.rawBody;
else if (typeof item.json.body === 'string') raw = item.json.body;
else {
  try { raw = (await helpers.getBinaryDataBuffer(0, 'data')).toString('utf8'); }
  catch { return reply(401, false, 'raw-body'); }
}
const outbound = $env.N8N_OUTBOUND_SECRET;
const callbackSecret = $env.N8N_CALLBACK_SECRET;
if (!outbound || !callbackSecret || !raw) return reply(401, false, !raw ? 'raw-body' : 'secrets');
const timestamp = header(headers, 'x-pilot-timestamp');
const signature = header(headers, 'x-pilot-signature').toLowerCase();
if (!/^\\d{10}$/.test(timestamp) || !/^[a-f0-9]{64}$/.test(signature)) return reply(401, false, 'headers');
if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) return reply(401, false, 'timestamp');
const expected = crypto.createHmac('sha256', outbound).update(timestamp + '.' + raw).digest('hex');
const provided = Buffer.from(signature, 'hex');
const computed = Buffer.from(expected, 'hex');
if (provided.length !== computed.length || !crypto.timingSafeEqual(provided, computed)) return reply(401, false, 'signature');
let parsed;
try { parsed = JSON.parse(raw); } catch { return reply(401, false, 'json'); }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
if (!parsed || typeof parsed !== 'object' || !uuid.test(String(parsed.company || '')) || !uuid.test(String(parsed.execution || ''))) return reply(401, false, 'payload');
const callbackText = String(parsed.callback_url || '');
const callbackMatch = /^(https?):\\/\\/([^\\/?#]+)(\\/[^?#]*)?/.exec(callbackText);
if (!callbackMatch) return reply(401, false, 'callback ' + callbackText.slice(0, 140));
const callbackProtocol = callbackMatch[1];
const callbackHostPort = callbackMatch[2];
const callbackPath = callbackMatch[3] || '/';
const callbackHost = callbackHostPort.replace(/:\\d+$/, '').replace(/^\\[|\\]$/g, '');
const local = callbackHost === 'localhost' || callbackHost === '127.0.0.1' || callbackHost === '::1';
if (callbackPath !== '/api/workflows/callback' || !(callbackProtocol === 'https' || (callbackProtocol === 'http' && local))) {
  return reply(401, false, 'callback ' + callbackProtocol + ' ' + callbackHost + ' ' + callbackPath);
}
const callbackPort = (callbackHostPort.match(/:(\\d+)$/) || [])[1] || (callbackProtocol === 'https' ? '443' : '80');
const staticData = $getWorkflowStaticData('global');
staticData.seen = staticData.seen || {};
if (staticData.seen[parsed.execution]) return reply(202, true);
const nonce = crypto.randomBytes(16).toString('hex');
const payload = {
  company: parsed.company,
  execution: parsed.execution,
  status: 'completed',
  nonce,
  result: {
    schema_version: 1,
    outputs: {
      category: CATEGORY,
      action_key: typeof parsed.action_key === 'string' ? parsed.action_key : null,
      synthetic: true,
      side_effects: 'none',
    },
    external_refs: { n8n_execution_id: String($execution.id) },
  },
};
const callbackBody = JSON.stringify(payload);
const callbackTimestamp = String(Math.floor(Date.now() / 1000));
const callbackSignature = crypto.createHmac('sha256', callbackSecret).update(callbackTimestamp + '.' + callbackBody).digest('hex');
let status = 0;
try {
  status = await postRaw({ protocol: callbackProtocol, host: callbackHost, port: callbackPort, path: callbackPath }, {
    'Content-Type': 'application/json',
    'X-Pilot-Timestamp': callbackTimestamp,
    'X-Pilot-Signature': callbackSignature,
  }, callbackBody);
} catch {
  return reply(500, false);
}
if (status !== 204 && status !== 409) return reply(500, false);
if (status === 204) staticData.seen[parsed.execution] = Date.now();
const keys = Object.keys(staticData.seen);
if (keys.length > 400) delete staticData.seen[keys[0]];
return reply(202, true);
`;
}

const hashes = [];
for (const [file, name, path, category] of templates) {
  const workflow = {
    name,
    active: false,
    nodes: [
      {
        id: 'mp-webhook',
        parameters: {
          httpMethod: 'POST',
          path,
          responseMode: 'responseNode',
          options: { rawBody: true },
        },
        name: 'Webhook',
        type: 'n8n-nodes-base.webhook',
        typeVersion: 2,
        position: [240, 300],
        webhookId: path,
      },
      {
        id: 'mp-prepare',
        parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: code(category) },
        name: 'Verify and callback',
        type: 'n8n-nodes-base.code',
        typeVersion: 2,
        position: [520, 300],
      },
      {
        id: 'mp-respond',
        parameters: {
          respondWith: 'json',
          responseBody: '={{ JSON.stringify($json.responseBody) }}',
          options: { responseCode: '={{ $json.statusCode }}' },
        },
        name: 'Respond',
        type: 'n8n-nodes-base.respondToWebhook',
        typeVersion: 1.1,
        position: [800, 300],
      },
    ],
    connections: {
      Webhook: { main: [[{ node: 'Verify and callback', type: 'main', index: 0 }]] },
      'Verify and callback': { main: [[{ node: 'Respond', type: 'main', index: 0 }]] },
    },
    settings: { executionOrder: 'v1' },
    meta: {
      marketpilot: {
        slug: name,
        version: 1,
        inactive: true,
        side_effects: 'none',
        callback: 'POST /api/workflows/callback after HMAC verification. No payment, purchase, publish, or customer message.',
      },
    },
  };
  const text = JSON.stringify(workflow, null, 2) + '\n';
  writeFileSync(new URL('./templates/' + file, import.meta.url), text);
  hashes.push([name, createHash('sha256').update(text).digest('hex')]);
}
console.log(hashes.map((row) => row.join(' ')).join('\n'));
