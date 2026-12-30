import test from 'node:test'
import assert from 'node:assert/strict'
import {
  attemptFor, canRequest, cartSummary, catalogForVisit, confirmedTotal, createVisitId,
  requestTotal, trackingNeeded, uuid, visitTime,
} from '../src/lib/qrVisit.js'

const catalog = { products: [
  { id: 'a', name: 'Arepa', price: 3500, available: true, allergens: [{ allergenId: 'milk' }] },
  { id: 'b', name: 'Agua', price: 2500, available: false },
] }
const info = { published: true, tableEnabled: true, customerOrderingEnabled: true, actions: { enabled: true }, table: { tableName: 'Mesa 1' } }
const access = { token: createVisitId(), expiresAt: Date.now() + 60000 }

test('a visit requires a table, current code session, published menu and both switches', () => {
  assert.ok(canRequest(info, access))
  for (const key of ['published', 'tableEnabled', 'customerOrderingEnabled', 'table', 'actions']) {
    assert.equal(canRequest({ ...info, [key]: false }, access), false)
  }
  for (const auth of [null, { ...access, expiresAt: Date.now() - 1 }, { ...access, token: null }]) {
    assert.equal(canRequest(info, auth), false)
  }
})

test('reuse the catalog until publication, products or stock actually change', () => {
  assert.equal(catalogForVisit(catalog, info), catalog)
  const next = catalogForVisit(catalog, { ...info, soldOut: ['a'] })
  assert.deepEqual(next.products.map(p => p.available), [false, true])
  assert.equal(catalog.products[0].available, true)
  assert.equal(catalogForVisit(catalog, { ...info, published: false }), null)
  assert.equal(catalogForVisit(null, { ...info, catalog }), catalog)
})

test('allergy, missing product and sold-out states block submission without silently discarding lines', () => {
  const valid = cartSummary(catalog, { a: 2, b: 0 }, new Set())
  assert.equal(valid.total, 7000)
  assert.equal(valid.count, 2)
  assert.equal(valid.valid, true)
  for (const cart of [{}, { b: 1 }, { deleted: 1 }, { a: 21 }, { a: 1.5 }]) {
    assert.equal(cartSummary(catalog, cart, new Set()).valid, false)
  }
  const allergic = cartSummary(catalog, { a: 1 }, new Set(['milk']))
  assert.equal(allergic.items.length, 1)
  assert.equal(allergic.valid, false)
})

test('lost response and reload reuse one key, separate phones and later rounds get new keys', () => {
  const first = attemptFor(null, [{ quantity: 2 }], access.token)
  assert.ok(uuid(first.id))
  assert.equal(attemptFor(JSON.parse(JSON.stringify(first)), [{ quantity: 2 }], access.token).id, first.id)
  assert.notEqual(attemptFor(first, [{ quantity: 1 }], access.token).id, first.id)
  assert.notEqual(attemptFor(first, [{ quantity: 2 }], createVisitId()).id, first.id)
  assert.notEqual(attemptFor(null, [{ quantity: 2 }], access.token).id, first.id)
})

test('totals exclude pending, rejected and cancelled lines, including a partial dispatch', () => {
  const requests = [
    { status: 'pending', total: 99, items: [] },
    { status: 'rejected', total: 111, items: [] },
    { status: 'reviewed', items: [{ status: 'cancelled', amount: 5 }, { status: 'ready', unitPrice: 3, quantity: 2, servedQuantity: 1 }] },
  ]
  assert.equal(requestTotal(requests[2]), 6)
  assert.equal(confirmedTotal(requests), 6)
  assert.ok(trackingNeeded({ requests }))
  assert.equal(trackingNeeded({ requests, orderClosed: true }), false)
})

test('stop listening on a terminal receipt and keep following unserved items', () => {
  for (const status of ['sent', 'preparing', 'ready', 'served', 'cancelled']) {
    const requests = [{ status: 'reviewed', items: [{ status }] }]
    assert.equal(trackingNeeded({ requests }), ['sent', 'preparing', 'ready'].includes(status))
  }
  assert.equal(trackingNeeded({ requests: [{ status: 'rejected', items: [] }] }), false)
  assert.equal(trackingNeeded(null), false)
  assert.equal(visitTime('2026-12-29T20:10:00Z', 'America/Bogota'), '15:10')
})

test('block ordering while verifying the table or waiting for the previous handoff', () => {
  assert.equal(canRequest({ ...info, checkingTable: true }, access), false)
  assert.equal(canRequest({ ...info, orderingPaused: true }, access), false)
  assert.equal(canRequest({ ...info, orderingPaused: false }, access), true)
})
