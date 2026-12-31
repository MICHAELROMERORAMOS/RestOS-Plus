import test from 'node:test'
import assert from 'node:assert/strict'
import { homeBounds, homePoint, homePosition, homePreference, nearestHomeEdge } from '../src/lib/homeDock.js'

const portrait = homeBounds(360, 800, 48, 62, 735)

test('Inicio ignores corrupt preferences and respects a saved hidden state', () => {
  const defaults = { edge:'right', fraction:0.6, hidden:false }
  assert.deepEqual(homePreference(null), defaults)
  assert.deepEqual(homePreference({ edge:'x', fraction:'1', hidden:'false' }), defaults)
  assert.deepEqual(homePreference({ edge:'top', fraction:1.2, hidden:true }),
    { edge:'top', fraction:1, hidden:true })
  assert.equal(homePreference({ fraction:-0.1 }).fraction, 0)
})

test('Inicio docks on all four edges without covering the header or checkout controls', () => {
  assert.deepEqual(portrait, { left:8, right:304, top:70, bottom:679 })
  for (const [edge, x, y] of [['left',-42,400], ['right',390,600], ['top',140,-60], ['bottom',90,840]]) {
    const preference = nearestHomeEdge(portrait, { x, y })
    assert.equal(preference.edge, edge)
    assert.deepEqual(homePosition(portrait, preference), homePoint(portrait, x, y))
  }
})

test('Inicio keeps its relative position after rotating or resizing', () => {
  const preference = nearestHomeEdge(portrait, { x:300, y:374.5 })
  const landscape = homeBounds(800, 360, 48, 48, 300)
  assert.deepEqual(homePosition(landscape, preference), { x:744, y:150 })
  assert.deepEqual(homePosition(portrait, preference), { x:304, y:374.5 })
})

test('Inicio stays reachable in split screen or when a keyboard fills most of the view', () => {
  for (const [width, height] of [[320,132], [55,53], [48,48], [28,32], [0,0]]) {
    const bounds = homeBounds(width, height, 48, 60, height - 60)
    const pref = nearestHomeEdge(bounds, { x:240, y:610 })
    const point = homePosition(bounds, pref)
    assert.ok(point.x >= 0 && point.x <= Math.max(width-48, 0))
    assert.ok(point.y >= 0 && point.y <= Math.max(height-48, 0))
  }
})
