import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { askConfirmation, askText, clearFeedback, dismissToast, feedbackSnapshot, notify, publicMessage, resolveFeedback, showMessage, subscribeFeedback } from '../src/lib/userFeedback.js'

afterEach(() => clearFeedback())

test('dangerous actions require a deliberate acceptance and duplicates fail closed', async () => {
  let commits = 0
  const flow = async () => { if (await askConfirmation('Eliminar registro', { tone: 'error' })) commits++ }
  const first = flow()
  const id = feedbackSnapshot().dialog.id
  await flow()
  assert.equal(commits, 0)
  assert.equal(feedbackSnapshot().dialog.id, id)
  resolveFeedback(id, true)
  resolveFeedback(id, true)
  await first
  assert.equal(commits, 1)
})

test('cancel, escape and context changes never allow a pending operation', async () => {
  const confirm = askConfirmation('Cobrar pedido')
  clearFeedback()
  assert.equal(await confirm, false)
  const input = askText('Motivo del rechazo', '')
  clearFeedback()
  assert.equal(await input, null)
  const next = askConfirmation('Liberar mesa')
  const id = feedbackSnapshot().dialog.id
  resolveFeedback(id - 1, true)
  assert.equal(feedbackSnapshot().dialog.id, id)
  resolveFeedback(id, false)
  assert.equal(await next, false)
})

test('text entry preserves optional blank reasons and exact copy values', async () => {
  let result = askText('Motivo', '')
  resolveFeedback(feedbackSnapshot().dialog.id, '')
  assert.equal(await result, '')
  result = askText('Copiar enlace', 'https://example.com/menu', { readOnly: true })
  assert.equal(feedbackSnapshot().dialog.initial,'https://example.com/menu')
  resolveFeedback(feedbackSnapshot().dialog.id, 'https://example.com/menu')
  assert.equal(await result, 'https://example.com/menu')
})

test('database and network failures show comprehensible messages without identifiers', () => {
  assert.match(publicMessage('duplicate key value violates unique constraint "one_active_order_per_table"'), /mesa ya tiene una cuenta/)
  assert.match(publicMessage({code:'23505',message:'duplicate key value violates unique constraint "secret"'}), /Ya existe/)
  assert.match(publicMessage({code:'42501',message:'permission denied for schema private'}), /No tienes permiso/)
  assert.match(publicMessage({code:'40P01',message:'deadlock detected'}), /actualizando/)
  assert.match(publicMessage('TypeError: Cannot read properties of undefined'), /No se pudo verificar/)
  assert.match(publicMessage('Failed to fetch'), /conexión/)
  assert.equal(publicMessage('No quedan insumos suficientes para agregar otra unidad.'), 'No quedan insumos suficientes para agregar otra unidad.')
})

test('toasts are bounded, deduplicated and never displace a pending confirmation', async () => {
  const stop = subscribeFeedback(() => {})
  const question = askConfirmation('Cerrar turno')
  const id = feedbackSnapshot().dialog.id
  showMessage('No se pudo guardar.')
  assert.equal(feedbackSnapshot().dialog.id,id)
  assert.equal(feedbackSnapshot().toasts.length,1)
  notify('Pedido guardado.')
  notify('Pedido guardado.')
  assert.equal(feedbackSnapshot().toasts.length,2)
  notify('Otro evento.')
  notify('Otro más.')
  assert.equal(feedbackSnapshot().toasts.length,3)
  dismissToast(feedbackSnapshot().toasts[0].id)
  assert.equal(feedbackSnapshot().toasts.length,2)
  clearFeedback()
  assert.equal(await question,false)
  assert.equal(feedbackSnapshot().toasts.length,0)
  stop()
})

test('all active frontend sources avoid browser-native message dialogs', () => {
  const dir = new URL('../src/', import.meta.url)
  function walk(path) {
    for (const entry of readdirSync(path,{withFileTypes:true})) {
      const file = join(path,entry.name)
      if (entry.isDirectory()) walk(file)
      else if (/\.[jt]sx?$/.test(file)) {
        const source = readFileSync(file,'utf8')
        assert.doesNotMatch(source, /(?:\bwindow\s*\.\s*|\bglobalThis\s*\.\s*)?(?:\balert|\bconfirm|\bprompt)\s*\(/,file)
      }
    }
  }
  walk(dir.pathname)
})
