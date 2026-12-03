import type {Pool} from 'pg';

export async function checkDatabase(pool:Pool) {
 const {rows:[result]}=await pool.query<{ready:boolean}>(`SELECT
  to_regclass('pilot.companies') IS NOT NULL
  AND to_regclass('pilot.business_tasks') IS NOT NULL
  AND to_regclass('pilot.workflow_callback_nonces') IS NOT NULL
  AND has_column_privilege(to_regclass('pilot.workflow_callback_nonces'),'received_at','SELECT')
  AND EXISTS(SELECT FROM pilot.workflow_definitions WHERE slug='inventory_low_stock_alert'
   AND version=1 AND template_sha256='f0e8d3a8850a89f5d319ff15fcb98c1afd1b64cb00f1d38a60c6e0fa24833f5b') AS ready`);
 if(!result?.ready)throw new Error('Required demo schema is unavailable. Apply pending migrations through 023.');
}
