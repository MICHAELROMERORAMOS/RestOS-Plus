import test from 'node:test'
import assert from 'node:assert/strict'
import { terminalHome, terminalGroups } from '../src/lib/androidClient.js'
import { supportsAndroidAlerts } from '../src/lib/androidBridge.js'
import { alertRoutes, createShiftTracker } from '../src/lib/shiftAlerts.js'
import { subscribeQrSignal } from '../src/lib/qrChanges.js'
import { NAV_ITEMS } from '../src/config/navigation.js'

const links = (...ids) => NAV_ITEMS.filter(item => ids.includes(item.id))
const tracker = (...ids) => createShiftTracker(alertRoutes(links(...ids)))
const tableName = id => id === 't' ? 'Terraza · 3' : ''
const order = (states, extras = {}) => ({
  serverId:'id', mode:'table', id:81, displayOrderNumber:12, tableIds:['t'], status:'open',
  pager:'private', customer:'private', rounds:[{items:states.map((prepStatus,i) => ({
    lineId:'line'+i, prepStatus, station:i === 1 ? 'bar' : 'kitchen', note:'private', name:'private',
  }))}], ...extras,
})

test('Inicio resolves only to the highest available non-hidden staff destination', () => {
  assert.equal(terminalHome(links('central','dashboard','tables')), 'dashboard')
  assert.equal(terminalHome(links('tables','order','quick-service','deliveries')), 'tables')
  assert.equal(terminalHome(links('order','bar')), 'bar')
  assert.equal(terminalHome(links('order')), null)
  assert.equal(terminalHome(links('central')), 'central')
  const ids = terminalGroups(NAV_ITEMS).flatMap(g => g.links.map(i=>i.id))
  assert.deepEqual(ids.sort(), NAV_ITEMS.filter(i=>!i.hidden).map(i=>i.id).sort())
  assert.equal(supportsAndroidAlerts('Android RestOSPlusAndroid/1.1'), false)
  assert.equal(supportsAndroidAlerts('Android RestOSPlusAndroid/1.2.0'), true)
  assert.equal(supportsAndroidAlerts('Chrome Mobile'), false)
})

test('Initial or repeated snapshots are silent and ready items are grouped by order', () => {
  const events = tracker('tables','qr-orders')
  assert.deepEqual(events.update([order(['ready','new','preparing'])],tableName),[])
  const served = order(['ready','ready','ready'])
  const notices = events.update([served],tableName)
  assert.deepEqual(notices,[{kind:'ready',title:'Pedido listo para entregar',body:'Terraza · 3 · Pedido 12',target:'tables'}])
  assert.deepEqual(events.update([served],tableName),[])
  events.update([order(['ready','preparing','new'])],tableName)
  assert.deepEqual(events.update([served],tableName),[])
  assert.deepEqual(events.update([order(['delivered','delivered','delivered'])],tableName),[])
  assert.deepEqual(tracker('tables').update([served],tableName),[])
})

test('Quick, delivery and partial readiness route to authorized modules without customer data', () => {
  for (const [mode, target] of [['quick','quick-service'],['delivery','deliveries']]) {
    const events = tracker(target)
    events.update([],tableName)
    const notices = events.update([order(['ready','preparing'],{mode})],tableName)
    assert.equal(notices[0].target,target)
    assert.equal(notices[0].title,'Productos listos para entregar')
    assert.doesNotMatch(JSON.stringify(notices),/private|Terraza/)
  }
  const station = tracker('kitchen')
  station.update([],tableName)
  assert.deepEqual(station.update([order(['ready'])],tableName),[])
  assert.equal(station.qr({created:true},tableName),null)
})

test('New station tickets omit other stations, own work, voided lines and stale orders', () => {
  const events = tracker('bar')
  events.update([],tableName)
  assert.deepEqual(events.update([order(['new'])],tableName),[])
  const notices = events.update([order(['new','new'])],tableName)
  assert.deepEqual(notices.map(e=>e.target),['bar'])
  assert.deepEqual(events.update([order(['new','new'])],tableName),[])
  for (const extra of [{openedByMe:true},{status:'cancelled'},{status:'closed'}]) {
    const events = tracker('kitchen')
    events.update([],tableName)
    assert.deepEqual(events.update([order(['new'],extra)],tableName),[])
  }
  const voided = order(['ready'])
  voided.rounds[0].items[0].voided = true
  const waiter = tracker('tables')
  waiter.update([],tableName)
  assert.deepEqual(waiter.update([voided],tableName),[])
})

test('Table calls and QR inserts are scoped, deduplicated and safe for older payloads', () => {
  const events = tracker('qr-orders','tables')
  const payload = {created:true,tableId:'t',eventId:'request',service:true,action:'request_bill'}
  const note = events.qr(payload,tableName)
  assert.equal(note.title,'Solicita la cuenta')
  assert.equal(note.body,'Terraza · 3')
  assert.equal(note.target,'qr-orders')
  assert.equal(events.qr(payload,tableName),null)
  assert.equal(events.qr({created:false},tableName),null)
  assert.equal(events.qr({created:true},tableName).kind,'qr')
  assert.equal(tracker('tables').qr(payload,tableName).target,'tables')
  assert.equal(tracker('dashboard').qr(payload,tableName),null)
})

test('Staff screens share one private channel, including hide/show and last unmount', async () => {
  let subscribed = 0, closed = 0, rendered = 0, background = 0, send, status
  const client = {
    channel(topic,options) {
      assert.equal(topic,'qr:staff:branch')
      assert.equal(options.config.private,true)
      return {
        on(_,filter,handler) { assert.equal(filter.event,'changed'); send = handler; return this },
        subscribe(callback) { subscribed++; status = callback; return this },
      }
    },
    removeChannel(){ closed++ },
  }
  const listen = fn => subscribeQrSignal(client,'qr:staff:branch',fn)
  const screen = listen(()=>rendered++)
  status('SUBSCRIBED')
  const shift = listen(()=>background++)
  send({}); screen(); send({})
  assert.deepEqual([subscribed,rendered,background,closed],[1,1,2,0])
  shift()
  const reopen = listen(()=>rendered++)
  await Promise.resolve()
  assert.equal(closed,0)
  reopen()
  await Promise.resolve()
  send({})
  assert.deepEqual([subscribed,rendered,background,closed],[1,1,2,1])
})
