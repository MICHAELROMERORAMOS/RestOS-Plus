import test from 'node:test'
import assert from 'node:assert/strict'
import {themes,changeTheme,resolveTheme} from '../src/lib/themes.js'

test('all palettes resolve and invalid selections are rejected',()=>{
  assert.equal(new Set(themes.map(t=>t.id)).size,12)
  for(const t of themes) assert.equal(resolveTheme(changeTheme({},null,t.id)).id,t.id)
  assert.throws(()=>changeTheme({},null,'fake'))
  assert.equal(resolveTheme().id,'original')
})
test('overrides survive company changes and reset independently',()=>{
  const base={other:42}
  const a=changeTheme(base,'north','clay')
  const b=changeTheme(a,null,'ocean')
  assert.equal(resolveTheme(b,'north').id,'clay')
  assert.equal(resolveTheme(b,'south').id,'ocean')
  assert.equal(resolveTheme(changeTheme(b,'north',''),'north').id,'ocean')
  assert.equal(b.other,42)
  assert.deepEqual(base,{other:42})
})
