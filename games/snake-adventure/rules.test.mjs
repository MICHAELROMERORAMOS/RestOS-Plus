import test from "node:test";import assert from "node:assert/strict";import {advance, abandon, nextActive} from "./rules.mjs";
const make=(pos=1,exact=true,six=false)=>({players:[{name:"A",pos,moves:0,climbs:0,falls:0},{name:"B",pos:1,moves:0,climbs:0,falls:0}],turn:0,rules:{exact,six},revision:0,round:1,history:[],ended:false});
test("normal, turn, revision",()=>{const r=advance(make(),5,1000);assert.equal(r.players[0].pos,6);assert.equal(r.turn,1);assert.equal(r.revision,1);assert.equal(r.lastAction.landed,6)});
test("ladder",()=>{const r=advance(make(),3,0);assert.equal(r.players[0].pos,25);assert.equal(r.players[0].climbs,1)});
test("snake",()=>{const r=advance(make(27),2,0);assert.equal(r.players[0].pos,9);assert.equal(r.players[0].falls,1)});
test("exact win and overshoot",()=>{assert.equal(advance(make(98),2,0).ended,true);assert.equal(advance(make(99),2,0).players[0].pos,99);assert.equal(advance(make(99,false),2,0).ended,true)});
test("extra turn",()=>assert.equal(advance(make(1,true,true),6,0).turn,0));

const room=(phase="playing",count=3)=>({...make(),phase,players:Array.from({length:count},(_,i)=>({name:"P"+i,pos:1,moves:0,climbs:0,falls:0})),members:Array.from({length:count},(_,i)=>"token"+i),nextRollAt:0,lastAction:null});
test("lobby host leaves and next member becomes host",()=>{const r=room("lobby");assert.equal(abandon(r,0,0),false);assert.equal(r.members[0],"token1");assert.equal(r.players.length,2)});
test("last lobby member deletes room",()=>assert.equal(abandon(room("lobby",1),0,0),true));
test("forfeit revokes membership and skips turn",()=>{const r=room();assert.equal(abandon(r,0,100),false);assert.equal(r.members[0],null);assert.equal(r.players[0].forfeited,true);assert.equal(r.turn,1);assert.equal(r.lastAction,null);advance(r,1,2000);assert.equal(r.turn,2);advance(r,1,9000);assert.equal(r.turn,1)});
test("two-player forfeit awards victory to remaining player",()=>{const r=room("playing",2);assert.equal(abandon(r,0,0),false);assert.equal(r.ended,true);assert.equal(r.turn,1);assert.equal(r.endReason,"forfeit");assert.equal(r.members[0],null)});
test("finished room departure preserves winner",()=>{const r=room("playing",2);r.ended=true;r.turn=0;abandon(r,0,0);assert.equal(r.turn,0);assert.equal(r.ended,true)});
test("move revision identifies only the corresponding animation",()=>{const r=room();advance(r,2,0);assert.equal(r.lastAction.revision,r.revision);abandon(r,2,1);assert.equal(r.lastAction,null)});
