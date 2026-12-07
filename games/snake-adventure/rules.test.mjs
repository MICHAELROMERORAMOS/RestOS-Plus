import test from "node:test";import assert from "node:assert/strict";import {advance} from "./rules.mjs";
const make=(pos=1,exact=true,six=false)=>({players:[{name:"A",pos,moves:0,climbs:0,falls:0},{name:"B",pos:1,moves:0,climbs:0,falls:0}],turn:0,rules:{exact,six},revision:0,round:1,history:[],ended:false});
test("normal, turn, revision",()=>{const r=advance(make(),5,1000);assert.equal(r.players[0].pos,6);assert.equal(r.turn,1);assert.equal(r.revision,1);assert.equal(r.lastAction.landed,6)});
test("ladder",()=>{const r=advance(make(),3,0);assert.equal(r.players[0].pos,25);assert.equal(r.players[0].climbs,1)});
test("snake",()=>{const r=advance(make(27),2,0);assert.equal(r.players[0].pos,9);assert.equal(r.players[0].falls,1)});
test("exact win and overshoot",()=>{assert.equal(advance(make(98),2,0).ended,true);assert.equal(advance(make(99),2,0).players[0].pos,99);assert.equal(advance(make(99,false),2,0).ended,true)});
test("extra turn",()=>assert.equal(advance(make(1,true,true),6,0).turn,0));
