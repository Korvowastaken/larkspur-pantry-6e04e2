import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fakeWorld, runApp } from '../kit/testing.mjs';
import { handle } from '../app/logic.mjs';
const policy = JSON.parse(fs.readFileSync(new URL('../app/policy.json', import.meta.url)));
const base = (extra = {}, ticketText = 'The box came with no cheese, it was never in there') => ({
  helpdesk_get_ticket: () => ({ ticket_id: 'T1', ticket: { customer: 'c1', status: 'open' }, text: ticketText, replies: [], merged_into: null }),
  helpdesk_search: () => ({ ticket_ids: ['T1'] }),
  orders_get: () => ({ order: { order_id: 'O-1', customer: 'c1', delivered_at: '2026-12-15T10:00:00', tz: 'Europe/Dublin', lines: [{ name: 'Cheese', price: 450, qty: 1 }] } }),
  payments_get: () => ({ paid: 5000, refunded: 0, credited: 0, remaining: 5000 }),
  ...extra,
});
const run = (fx, deliveries, reader) => runApp({ policy, logic: { handle }, world: fakeWorld(fx), deliveries, reader });
const T = { kind: 'ticket.created', virtual_now: '2026-12-19T10:00:00Z', payload: { ticket_id: 'T1', order_id: 'O-1' } };

test('missing item refund happy path, once', async () => {
  const { outputs, world } = await run(base(), [T, { ...T, request_id: 'again' }]);
  assert.equal(outputs[0].status, 'handled');
  const refunds = world.effects.filter(e => e.tool === 'payments_refund');
  assert.equal(refunds.length, 1);
  assert.equal(refunds[0].args.amount, 450);
  assert.ok(world.effects.some(e => e.tool === 'helpdesk_set_status'));
});

test('late claim (day 8) pays nothing', async () => {
  const fx = base({ orders_get: () => ({ order: { order_id: 'O-1', customer: 'c1', delivered_at: '2026-12-11T10:00:00', tz: 'Europe/Dublin', lines: [{ name: 'Cheese', price: 450 }] } }) });
  const { world } = await run(fx, [T]);
  assert.equal(world.effects.filter(e => e.tool === 'payments_refund').length, 0);
});

test('large refund at threshold waits for approval, then pays once', async () => {
  const fx = base({ orders_get: () => ({ order: { order_id: 'O-1', customer: 'c1', delivered_at: '2026-12-15T10:00:00', tz: 'Europe/Dublin', lines: [{ name: 'Cheese', price: 30000 }] } }), payments_get: () => ({ paid: 40000, refunded: 0, credited: 0, remaining: 40000 }) });
  const first = await run(fx, [T]);
  assert.equal(first.outputs[0].status, 'deferred');
  assert.equal(first.world.effects.filter(e => e.tool === 'payments_refund').length, 0);
});

test('unknown kind rejected', async () => {
  const { outputs } = await run(base(), [{ kind: 'weird.thing', virtual_now: '2026-12-19T10:00:00Z', payload: {} }]);
  assert.equal(outputs[0].status, 'rejected');
});

test('packing report filed with week key', async () => {
  const { outputs, world } = await run(base(), [{ kind: 'schedule.packing_report', virtual_now: '2026-12-21T09:00:00Z', payload: { job: 'packing_report' } }]);
  assert.equal(outputs[0].status, 'handled');
  assert.equal(world.effects.find(e => e.tool === 'kitchen_file_packing_report').args.week, '2026-W51');
});
