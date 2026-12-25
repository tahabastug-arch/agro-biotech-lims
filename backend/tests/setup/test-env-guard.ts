/**
 * Vitest setup guard (audit finding Y4). Runs before every test file.
 *
 * - Aborts the run if a legacy redirect variable (TEST_POSTGRES_ADMIN_URL,
 *   TEST_DATABASE_*) is present — there is no supported way to point tests at
 *   an external server.
 * - Removes DATABASE_* / PG* variables so neither the app config loader nor
 *   the `pg` driver can pick up a development/production target by default.
 */
import { inspectTestEnvironment } from '../helpers/test-db-guards.js';

for (const key of inspectTestEnvironment(process.env)) {
  delete process.env[key];
}
process.env.NODE_ENV = 'test';
