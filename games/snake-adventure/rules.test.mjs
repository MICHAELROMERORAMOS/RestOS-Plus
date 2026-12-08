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

import {socketToken,snapshot} from "./realtime.mjs";
import {readFileSync} from "node:fs";
import {Script} from "node:vm";
import {execFileSync} from "node:child_process";
test("websocket authentication protocol validates exact token format",()=>{const token="AB".repeat(32);assert.equal(socketToken("snake-v1, "+token),token);for(const v of [null,"snake-v1","snake-v1, invalid","bad, "+token,"snake-v1, "+token+", extra"])assert.equal(socketToken(v),null)});
test("broadcast snapshot never exposes member tokens and contains recipient index",()=>{const r=room();r.code="ABCDEF123456";r.expires=100;const s=snapshot(r,1);assert.equal(s.me,1);assert.equal(s.state.revision,0);assert.equal(s.state.members,undefined);assert.equal(s.state.expires,undefined);assert.ok(!JSON.stringify(s).includes("token1"));assert.equal(typeof s.serverNow,"number")});
test("browser script parses; periodic polling removed",()=>{const html=readFileSync(new URL("./public/index.html",import.meta.url),"utf8");const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];new Script(script);assert.ok(script.includes("new WebSocket("));assert.ok(!script.includes("setInterval(poll"));assert.ok(script.includes("queuedRevision"))});
test("worker syntax parses and uses hibernation API",()=>{const url=new URL("./worker.mjs",import.meta.url);execFileSync(process.execPath,["--check",decodeURIComponent(url.pathname)]);const s=readFileSync(url,"utf8");for(const required of ["acceptWebSocket","serializeAttachment","deserializeAttachment","setWebSocketAutoResponse","getWebSockets"])assert.ok(s.includes(required));assert.ok(!s.includes("server.accept()"))});

test("encounters detect passing through an occupied square, exclude self and forfeits, and select consistent gestures",()=>{
 const html=readFileSync(new URL("./public/index.html",import.meta.url),"utf8");
 const begin=html.indexOf("const encounterGestures="),end=html.indexOf("async function playEncounter",begin);assert.ok(begin>=0&&end>begin);
 const helper=new Script(html.slice(begin,end)+"\nencounterGesture").runInNewContext();
 const players=[{pos:10},{pos:12},{pos:13,forfeited:true},{pos:12}];
 assert.equal(helper(players,0,10,1),null);assert.equal(helper(players,0,11,1),null);assert.equal(helper(players,0,13,1),null);
 const gesture=helper(players,0,12,1);assert.ok(gesture.face&&gesture.text&&gesture.notes.length);assert.equal(helper(players,0,12,1).face,gesture.face);
 assert.equal([11,12,13,14,15].filter(n=>helper(players,0,n,1)).length,1);
});
test("encounter animation is integrated into each local and online step and special transport destination",()=>{
 const html=readFileSync(new URL("./public/index.html",import.meta.url),"utf8");
 const local=html.slice(html.indexOf("async function roll()"),html.indexOf("function celebrate()"));
 const online=html.slice(html.indexOf("async function animateRemote("),html.indexOf("async function applyOnline("));
 assert.ok(local.includes("p.pos=n;placeAll();await playEncounter(i,n)"));assert.ok(online.includes("p.pos=n;placeAll();await playEncounter(i,n)"));
 assert.ok(local.includes("await playEncounter(i,to)"));assert.ok(online.includes("await playEncounter(i,a.to)"));
});

import {classicBoard,validateBoard,canEditBoard,randomScenario,transportAt} from "./board.mjs";
test("classic, empty and custom boards validate",()=>{assert.deepEqual(validateBoard(classicBoard()),classicBoard());assert.deepEqual(validateBoard({ladders:{},snakes:{}}),{ladders:{},snakes:{},holes:{}});assert.deepEqual(validateBoard({ladders:{5:22},snakes:{40:10}}),{ladders:{5:22},snakes:{40:10},holes:{}})});
test("board rejects invalid directions, duplicate starts, invalid squares and chained starts",()=>{for(const b of [{ladders:{5:2},snakes:{}},{ladders:{},snakes:{5:9}},{ladders:{5:20},snakes:{5:2}},{ladders:{1:20},snakes:{}},{ladders:{5:101},snakes:{}},{ladders:{5:20},snakes:{20:2}},{ladders:{5:"20"},snakes:{}},{ladders:{5:5},snakes:{}}])assert.throws(()=>validateBoard(b))});
test("board rejects inescapable traps",()=>assert.throws(()=>validateBoard({ladders:{},snakes:{2:1,3:1,4:1,5:1,6:1,7:1}}),/trampa/));
test("only lobby host may edit",()=>{assert.equal(canEditBoard({phase:"lobby"},0),true);assert.equal(canEditBoard({phase:"lobby"},1),false);assert.equal(canEditBoard({phase:"playing"},0),false)});
test("server uses custom layout including empty board and goal ladder",()=>{let x=make();x.board={ladders:{4:80},snakes:{}};advance(x,3,0);assert.equal(x.players[0].pos,80);let y=make();y.board={ladders:{},snakes:{}};advance(y,3,0);assert.equal(y.players[0].pos,4);let z=make();z.board={ladders:{4:100},snakes:{}};advance(z,3,0);assert.equal(z.ended,true)});
test("browser and server share exactly the same board validation",()=>{const html=readFileSync(new URL("./public/index.html",import.meta.url),"utf8");const embedded=html.split("// BOARD_RULES_START\n")[1].split("// BOARD_RULES_END")[0];const module=readFileSync(new URL("./board.mjs",import.meta.url),"utf8");assert.equal(module.split("\nexport {")[0],embedded.trimEnd()+"\n")});

test("black holes teleport either direction without changing snake or ladder statistics",()=>{for(const to of [2,80]){const x=make();x.board=validateBoard({ladders:{},snakes:{},holes:{4:to}});advance(x,3,0);assert.equal(x.players[0].pos,to);assert.equal(x.players[0].portals,1);assert.equal(x.players[0].climbs,0);assert.equal(x.players[0].falls,0);assert.equal(x.lastAction.kind,"hole")}});
test("holes reject self, start/finish destination and collisions",()=>{for(const holes of [{5:5},{5:1},{5:100},{4:20},{5:4}])assert.throws(()=>validateBoard({ladders:{4:25},snakes:{},holes}));assert.throws(()=>validateBoard({ladders:{},snakes:{},holes:Object.fromEntries(Array.from({length:11},(_,i)=>[i+2,90]))}))});
test("random scenario counts, validity and optional holes",()=>{let seed=123456;const rng=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296};for(let i=0;i<30;i++){const b=randomScenario(6,6,i%11,null,rng);assert.equal(Object.keys(b.ladders).length,6);assert.equal(Object.keys(b.snakes).length,6);assert.equal(Object.keys(b.holes).length,i%11);assert.deepEqual(validateBoard(b),b)}});
test("reroll holes preserves manually edited features",()=>{const base={ladders:{5:20},snakes:{70:30}};const b=randomScenario(1,1,3,base);assert.deepEqual(b.ladders,base.ladders);assert.deepEqual(b.snakes,base.snakes);assert.equal(Object.keys(b.holes).length,3)});
test("walking movement uses no vertical hop and both modes animate portals",()=>{const h=readFileSync(new URL("./public/index.html",import.meta.url),"utf8");const walk=h.slice(h.indexOf("async function animateStep"),h.indexOf("async function portalTravel"));assert.ok(!walk.includes("Math.sin"));assert.ok(h.includes("await portalTravel(i,to)"));assert.ok(h.includes("await portalTravel(i,a.to)"))});

test("coin tokens have front and back faces and no leg markup",()=>{const h=readFileSync(new URL("./public/index.html",import.meta.url),"utf8");const f=h.slice(h.indexOf("function makeTokens()"),h.indexOf("function positionToken("));assert.ok(f.includes("coin-rotor")&&f.includes("coin-back"));assert.ok(!f.includes("legL"));assert.ok(h.includes("@keyframes sideCoinSpin"));assert.ok(h.includes("rotateY(calc("));assert.ok(h.includes("STEP_MS=190"))});
test("all game audio routes through boosted master gain and compressor",()=>{const h=readFileSync(new URL("./public/index.html",import.meta.url),"utf8");assert.ok(h.includes("SOUND_BOOST=3.5"));assert.ok(h.includes("g.connect(masterGain)"));assert.ok(h.includes("masterGain.connect(audioLimiter)"));assert.ok(h.includes("audioLimiter.connect(audio.destination)"));assert.ok(h.includes("masterGain.gain.setTargetAtTime(0"))});
test("online cooldown supports faster coin animation",()=>{const x=make();advance(x,3,1000);assert.equal(x.nextRollAt,4600)});
