import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
export const sql = (q) => execFileSync('psql', [process.env.DB, '-qAtv', 'ON_ERROR_STOP=1', '-c', q], { encoding: 'utf8', stdio: 'pipe' }).trim();
const b = (x) => Buffer.from(JSON.stringify(x)).toString('base64url');
export const token = (role) => { const t = `${b({ alg: 'HS256', typ: 'JWT' })}.${b({ role })}`; return `${t}.${createHmac('sha256', process.env.JWT_SECRET).update(t).digest('base64url')}`; };
export const freshStore = (make) => async () => {
  sql("set session_replication_role = replica; truncate trader.orders, trader.events; update trader.control set stopped = null");
  return make({ url: process.env.TRADER_REST, key: token('service_role') });
};
