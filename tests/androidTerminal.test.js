import test from 'node:test'
import assert from 'node:assert/strict'
import { isAndroidTerminal, orderHome, searchKey } from '../src/lib/androidClient.js'

test('Only the RestOS+ client marker selects the terminal layout', () => {
  assert.equal(isAndroidTerminal('Android Chrome Mobile'), false)
  assert.equal(isAndroidTerminal('notRestOSPlusAndroid/1.1'), false)
  assert.equal(isAndroidTerminal('Android RestOSPlusAndroid/1.1'), true)
  assert.equal(isAndroidTerminal('RestOSPlusAndroid/1.1.1 Mobile'), true)
})

test('Menu search accepts accents and whitespace', () => {
  assert.equal(searchKey(' TIRAMISÚ  '), searchKey('tiramisu'))
  assert.equal(searchKey(null), '')
})

test('Back returns to the list for the current order type', () => {
  assert.equal(orderHome('delivery'), 'deliveries')
  assert.equal(orderHome('quick'), 'quick-service')
  assert.equal(orderHome('table'), 'tables')
})
