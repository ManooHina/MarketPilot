import { z } from 'zod';
import type { PoolClient } from 'pg';

export const policyClassifications = ['automatic', 'limited', 'approval_required', 'forbidden'] as const;

export const objectiveInput = z.object({
 title: z.string().trim().min(1).max(200),
 metric_key: z.enum([
  'open_leads','won_leads','inventory_alerts','open_conversations','pending_approvals','customers','custom',
 ]),
 target_value: z.number().min(0).max(1_000_000_000),
 priority: z.number().int().min(1).max(5).default(3),
 notes: z.string().trim().max(1000).default(''),
 status: z.enum(['active','paused','completed','cancelled']).default('active'),
});

export const objectivePatch = objectiveInput.partial().extend({
 current_value: z.number().min(0).max(1_000_000_000).optional(),
});

export async function classifyAction(db: PoolClient, action: string) {
 const { rows: [row] } = await db.query<{ verdict: string }>(
  'SELECT pilot.classify_business_action($1) AS verdict',[action],
 );
 return row.verdict as (typeof policyClassifications)[number];
}

export async function listObjectives(db: PoolClient, company: string) {
 const { rows } = await db.query(
  `SELECT id,title,metric_key,target_value,current_value,status,priority,notes,created_at,updated_at
   FROM pilot.business_objectives WHERE company_id=$1 ORDER BY priority,created_at`,[company],
 );
 return rows;
}

export async function listPolicyEvaluations(db: PoolClient, company: string, limit = 50) {
 const { rows } = await db.query(
  `SELECT id,actor,agent,action_class,proposed_action,verdict,reason,event_id,task_id,created_at
   FROM pilot.policy_evaluations WHERE company_id=$1 ORDER BY created_at DESC,id DESC LIMIT $2`,
  [company, limit],
 );
 return rows;
}

export async function listLearningRecords(db: PoolClient, company: string, limit = 20) {
 const { rows } = await db.query(
  `SELECT id,objective_id,event_id,before_metrics,after_metrics,adjustment,effective,notes,created_at
   FROM pilot.learning_records WHERE company_id=$1 ORDER BY created_at DESC,id DESC LIMIT $2`,
  [company, limit],
 );
 return rows;
}

export async function listBusinessTasks(db: PoolClient, company: string, limit = 50) {
 const { rows } = await db.query(
  `SELECT id,cycle_id,event_id,agent,title,status,priority,depends_on,error,result,created_at,started_at,finished_at
   FROM pilot.business_tasks WHERE company_id=$1 ORDER BY created_at DESC,id DESC LIMIT $2`,
  [company, limit],
 );
 return rows;
}

export async function listOrchestrationCycles(db: PoolClient, company: string, limit = 50) {
 const { rows } = await db.query(
  `SELECT id,event_id,objective_id,stage,status,detail,created_at,finished_at
   FROM pilot.orchestration_cycles WHERE company_id=$1 ORDER BY created_at DESC,id DESC LIMIT $2`,
  [company, limit],
 );
 return rows;
}

const automaticActions = new Set([
 'inventory_check','customer_review','inbox_triage','lead_triage','daily_review',
 'analytics_report','seo_analysis','content_draft','research_summary','campaign_analyze',
 'customer_onboarding_notify','low_stock_notify','ops_alert_notify',
]);
const limitedActions = new Set([
 'internal_followup','model_daily_review','schedule_draft','template_reply_prep',
]);
const approvalActions = new Set([
 'publish','launch_ads','ad_budget','product_price','refund','sensitive_message',
 'destructive','financial','purchase_commit','price_change','data_deletion',
]);
const forbiddenActions = new Set(['bypass_policy','unauthorized_access','unapproved_spend']);

export function classifyProposedAction(proposed: string): (typeof policyClassifications)[number] {
 if (automaticActions.has(proposed)) return 'automatic';
 if (limitedActions.has(proposed)) return 'limited';
 if (approvalActions.has(proposed)) return 'approval_required';
 if (forbiddenActions.has(proposed)) return 'forbidden';
 return 'approval_required';
}

export function evaluatePolicy(input: {
 companyId: string;
 actor: string;
 agent: string | null;
 actionClass: string;
 proposedAction: string;
 triggeringEvent: string | null;
 reason?: string;
}) {
 const verdict = classifyProposedAction(input.actionClass.trim() || input.proposedAction.trim());
 const reason = input.reason?.trim()
  ? input.reason.trim().slice(0, 1000)
  : `Classified "${input.actionClass || input.proposedAction}" as ${verdict.replaceAll('_', ' ')} (company ${input.companyId}).`;
 return { verdict, reason };
}
