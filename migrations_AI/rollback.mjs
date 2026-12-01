// Rolls back the newest migrations that have a .down.sql here, newest first, against local or remote D1.
// Wrangler only applies migrations forward; each down file drops what its migration made and removes the migration's
// row from d1_migrations, so `npm run migrate:*` can apply it again later.
//   node migrations_AI/rollback.mjs 0016            undo 0016 on the local database
//   node migrations_AI/rollback.mjs 0015 --remote   undo 0016 then 0015 on the real database (asks wrangler to confirm nothing; be sure)
import { readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const to = process.argv[2];
const where = process.argv.includes('--remote') ? '--remote' : '--local';
if (!/^\d{4}$/.test(to || '')) { console.error('Usage: node migrations_AI/rollback.mjs <NNNN> [--remote]  (undoes NNNN and every newer one that has a down file)'); process.exit(1); }
const downs = readdirSync(here).filter((f) => /^\d{4}_.*\.down\.sql$/.test(f) && f.slice(0, 4) >= to).sort().reverse();
if (!downs.length) { console.error(`No down file at or after ${to}.`); process.exit(1); }
for (const f of downs) {
  console.log(`Rolling back ${f} (${where.slice(2)})`);
  execFileSync('npx', ['wrangler', 'd1', 'execute', 'kestrel_db', where, '--file', `${here}${f}`, '-y'], { stdio: 'inherit' });
}
