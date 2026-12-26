import test from 'node:test';
import assert from 'node:assert/strict';
import { sql, token, freshStore } from './reset.js';
import { databaseStore } from '../../src/store.js';
const order = (key) => ({ key, ticker: 'T', currency: 'GBX', quantity: 1, limitPrice: 100, reason: 'r', quote: { price: 100, at: 1 }, sentAt: 1e12 });
const asRole = (role, q) => () => sql(`set role ${role}; ${q}`);

test('no website visitor or signed-in user can reach the records', async () => {
  await freshStore(databaseStore)();
  for (const role of ['anon', 'authenticated']) {
    const s = databaseStore({ url: process.env.TRADER_REST, key: token(role) });
    for (const f of [() => s.stopReason(), () => s.stop('x'), () => s.claim(order('a'), 0), () => s.update('a', { status: 'filled' }), () => s.orders()]) await assert.rejects(f, /Database 40[13]/);
    assert.throws(asRole(role, 'select * from trader.orders'), /permission denied/);
  }
  assert.throws(asRole('service_role', 'select * from trader.orders'), /permission denied/);
  assert.throws(asRole('service_role', "select trader.resume('me')"), /permission denied/);
});
test('20 simultaneous attempts create one order', async () => {
  const s = await freshStore(databaseStore)();
  const r = await Promise.all(Array.from({ length: 20 }, (_, i) => s.claim(order(i % 2 ? 'a' : `b${i}`), 0)));
  assert.equal(r.filter(Boolean).length, 1); assert.equal((await s.orders()).length, 1);
});
test('records cannot be deleted, rewritten or reopened, and every change is logged', async () => {
  const s = await freshStore(databaseStore)();
  await s.claim(order('a'), 0); await s.update('a', { id: 1, status: 'working' }); await s.update('a', { status: 'cancelled', fills: [] });
  for (const q of ['delete from trader.orders', 'truncate trader.orders', 'delete from trader.events', "update trader.events set what='x'", 'truncate trader.events', 'update trader.orders set quantity=2', "update trader.orders set status='working'"]) assert.throws(() => sql(q), /cannot/, q);
  await assert.rejects(s.update('a', { id: 2, status: 'working' }));
  assert.equal(sql("select string_agg(what, ',' order by id) from trader.events"), 'sending,working,cancelled');
});
test('a stop holds until the owner resumes it, and the first reason is kept', async () => {
  const s = await freshStore(databaseStore)();
  await s.stop('one'); await s.stop('two'); assert.equal(await s.stopReason(), 'one'); assert.equal(await s.claim(order('a'), 0), false);
  assert.throws(() => sql("select trader.resume('')"), /note/); sql("select trader.resume('checked')");
  assert.equal(await s.stopReason(), null); assert.equal(await s.claim(order('a'), 0), true);
  assert.equal(sql("select string_agg(what, ',' order by id) from trader.events"), 'stopped,resumed,sending');
});
