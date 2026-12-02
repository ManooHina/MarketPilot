import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { executeAgent } from './agents.ts';

type TaskClaim = { tenant: string; task: string; agent: string; title: string; actor: string };

/** Completes a claimed specialist follow-up by running the assigned agent's local tools against verified records. */
export async function processBusinessTask(pool: Pool) {
  const { rows: [claim] } = await pool.query<TaskClaim>('SELECT * FROM pilot.claim_business_task()');
  if (!claim) return false;

  const runId = randomUUID();
  const prompt = String(claim.title).slice(0, 2000);
  try {
    const { rows: [started] } = await pool.query<{ start_business_agent_run: boolean }>(
      'SELECT pilot.start_business_agent_run($1,$2,$3,$4,$5) AS start_business_agent_run',
      [claim.tenant, claim.task, claim.agent, runId, prompt],
    );
    if (!started?.start_business_agent_run) return true;

    const db = await pool.connect();
    let discard = false;
    let output = '';
    let tokens = 0;
    try {
      await db.query('BEGIN');
      await db.query("SELECT set_config('pilot.actor',$1,true)", [claim.actor]);
      const { rows: [settings] } = await db.query(
        'SELECT * FROM pilot.agent_settings WHERE company_id=$1 AND agent=$2',
        [claim.tenant, claim.agent],
      );
      const executed = await executeAgent(
        db,
        claim.tenant,
        claim.agent,
        { id: runId, prompt, provider: 'local' },
        {
          enabled: true,
          instructions: settings?.instructions ?? '',
          catalog_access: Boolean(settings?.catalog_access),
          knowledge_access: Boolean(settings?.knowledge_access),
          crm_access: Boolean(settings?.crm_access),
          finance_access: Boolean(settings?.finance_access),
          tools: settings?.tools ?? [],
        },
      );
      output = executed.output;
      tokens = executed.tokens;
      await db.query('COMMIT');
    } catch (error) {
      try { await db.query('ROLLBACK'); } catch { discard = true; }
      throw error;
    } finally {
      db.release(discard);
    }

    await pool.query(
      'SELECT pilot.complete_business_task($1,$2,$3,$4,$5,$6::jsonb)',
      [claim.tenant, claim.task, runId, output, tokens, JSON.stringify({
        completed_by: 'orchestration_worker',
        agent: claim.agent,
        title: claim.title,
        agent_run_id: runId,
        output_preview: output.slice(0, 1200),
        note: 'Specialist local tools executed against verified PostgreSQL records. No external provider writes were performed.',
      })],
    );
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 500) : 'Task failed';
    await pool.query('SELECT pilot.fail_business_task($1,$2,$3)', [claim.tenant, claim.task, message]);
  }
  return true;
}
