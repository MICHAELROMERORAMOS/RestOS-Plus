import test from 'node:test'
import assert from 'node:assert/strict'
import { reviewTarget, qrStaffError } from '../src/lib/qrRequestReview.js'

test('only new or open accounts can receive a round, including an unnumbered first order', () => {
  for (const accountState of ['new', 'open']) assert.equal(reviewTarget({ accountState }).blocked, false)
  const open = reviewTarget({ accountState: 'open', preparationNumber: 52 })
  assert.match(open.label, /pedido n.º 52/)
  for (const accountState of ['opening', 'settling', 'unavailable']) {
    const target = reviewTarget({ accountState })
    assert.equal(target.blocked, true)
    assert.ok(target.label)
  }
})

test('handle conflicts and uncertain responses without displaying database internals', () => {
  const message = 'duplicate key value violates unique constraint "one_active_order_per_table"'
  for (const code of ['23505', 'P0001', undefined]) {
    const hint = qrStaffError({ message, code }, true)
    assert.match(hint, /cuenta/)
    assert.doesNotMatch(hint, /constraint|one_active_order_per_table/)
  }
  assert.match(qrStaffError({ code: '40P01', message: 'deadlock detected' }), /Otra operación/)
  assert.match(qrStaffError({ code: '42501', message: 'permission denied' }), /permiso/)
  assert.match(qrStaffError(new Error('Failed to fetch'), true), /verificar/)
  assert.match(qrStaffError(null), /conexión/)
  const stock = 'Inventario insuficiente para confirmar esta solicitud'
  assert.equal(qrStaffError({ code: 'P0001', message: stock }, true), stock)
})
