import test from 'node:test'
import assert from 'node:assert/strict'
import { CURRENCY_OPTIONS, createMoneyFormatter, formatMoneyValue, mergeCurrencyRows, withCurrency } from '../src/lib/currency.js'
import { attemptFor } from '../src/lib/qrVisit.js'
import { createInvoicePdf } from '../src/lib/invoicePdf.js'

test('COP groups thousands without inventing decimals and retains fractional amounts', () => {
  assert.equal(formatMoneyValue(92000, ' cop ').replace(/\s/g,''), '$92.000')
  assert.match(formatMoneyValue(92000.15, 'COP'), /92\.000,15/)
  assert.match(formatMoneyValue(-92000, 'COP'), /-/)
  assert.equal(formatMoneyValue(1, null), '—')
  assert.equal(formatMoneyValue('invalid', 'USD'), '—')
  for (const { code } of CURRENCY_OPTIONS) {
    const formatter = createMoneyFormatter(code)
    assert.equal(formatter.resolvedOptions().currency, code)
    assert.equal(formatter, createMoneyFormatter(code))
  }
})

test('old events and updates from another location never replace the active currency', () => {
  const branch = { id: 'A', restaurantId: 'company', currencyCode: 'COP', currencyRevision: 3 }
  const row = { location_id: 'A', currency_code: 'USD', revision: 4 }
  assert.equal(withCurrency(branch, { ...row, location_id: 'B' }), branch)
  assert.equal(withCurrency(branch, { ...row, revision: 1 }), branch)
  const updated = withCurrency(branch, row)
  assert.equal(updated.currencyCode, 'USD')
  assert.equal(withCurrency(updated, row), updated)
  assert.equal(mergeCurrencyRows([updated], [branch])[0].currencyCode, 'USD')
  assert.equal(mergeCurrencyRows([updated], [{ ...branch, restaurantId: 'another' }])[0].currencyCode, 'COP')
})

test('a change in currency invalidates an unsent cart attempt', () => {
  const item = { productId: 'a', unitPrice: 92000, currencyCode: 'COP' }
  const attempt = attemptFor(null, [item], 'receipt', () => 'first')
  assert.equal(attemptFor(attempt, [{ ...item, currencyCode: 'USD' }], 'receipt', () => 'second').id, 'second')
})

test('PDF generation requires an explicit document or branch currency', async () => {
  await assert.rejects(createInvoicePdf([{}]), /moneda/)
  const pdf = await createInvoicePdf([{ invoiceNumber: 'X', currencyCode: 'COP', total: 92000 }])
  assert.equal(pdf.blob.type, 'application/pdf')
})
