import test from 'node:test'
import assert from 'node:assert/strict'
import { cashAccounts, receivablesByService } from '../src/lib/cashAccounts.js'

function order(id, mode, fields = {}) {
  return { id, mode, status: 'open', serverTotal: 100, paidTotal: 0, rounds: [{ items: [] }], ...fields }
}

test('all three services stay visible even when there are no sales', () => {
  const { count, balance, services } = receivablesByService([])
  assert.equal(count, 0)
  assert.equal(balance, 0)
  assert.deepEqual(Object.keys(services), ['table', 'quick', 'delivery'])
  for (const service of Object.values(services)) {
    assert.deepEqual(service, { accounts: [], balance: 0 })
  }
})

test('the summary and the cashier agree on unpaid balances, including partial payments', () => {
  const orders = [
    order(1, 'table', { tableIds: ['A'] }),
    order(2, 'quick', { paidTotal: 25 }),
    order(3, 'quick', { serverTotal: 40 }),
    order(4, 'delivery', { paidTotal: 70 }),
  ]
  const { count, balance, services } = receivablesByService(orders)
  assert.equal(count, 4)
  assert.equal(balance, 245)
  assert.equal(services.table.balance, 100)
  assert.equal(services.quick.balance, 115)
  assert.equal(services.delivery.balance, 30)
  assert.deepEqual(Object.values(services).flatMap(service => service.accounts), cashAccounts(orders))
})

test('joined tables have one account and preserve the original order of table IDs', () => {
  const orders = [
    order(1, 'table', { tableIds: ['B', 'A'], created: 4, paidTotal: 30 }),
    order(2, 'table', { tableIds: ['A', 'B'], created: 2 }),
  ]
  const { count, services } = receivablesByService(orders)
  assert.equal(count, 1)
  const [account] = services.table.accounts
  assert.equal(account.balance, 170)
  assert.deepEqual(account.orders.map(o => o.id), [2, 1])
  assert.deepEqual(orders[0].tableIds, ['B', 'A'])
})

test('empty drafts, inactive accounts, settled orders and rounding residue are excluded', () => {
  const orders = [
    order(1, 'table', { rounds: [] }),
    order(2, 'quick', { status: 'closed' }),
    order(3, 'delivery', { status: 'cancelled' }),
    order(4, 'table', { status: 'merged' }),
    order(5, 'quick', { paidTotal: 100 }),
    order(6, 'delivery', { paidTotal: 99.999 }),
  ]
  assert.deepEqual(cashAccounts(orders), [])
  assert.equal(receivablesByService(orders).balance, 0)
})

test('refunds have their own total and never reduce the amount to collect', () => {
  const orders = [
    order(1, 'quick'),
    order(2, 'delivery', { status: 'closed', paidTotal: 120, refundDue: 20 }),
  ]
  const due = receivablesByService(orders)
  assert.equal(cashAccounts(orders).length, 2)
  assert.equal(due.refundCount, 1)
  assert.equal(due.refundDue, 20)
  assert.equal(due.count, 1)
  assert.equal(due.balance, 100)
  assert.equal(due.services.delivery.balance, 0)
})

test('local bills ignore voided products and subtract payments when server totals are missing', () => {
  const local = {
    id: 1, mode: 'delivery', status: 'open', payments: [{ amount: 5 }],
    rounds: [{ items: [{ price: 20, quantity: 2 }, { price: 10, quantity: 1, voided: true }] }],
  }
  assert.equal(receivablesByService([local]).balance, 35)
})
