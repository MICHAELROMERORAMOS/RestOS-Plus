import { DurableObject } from "cloudflare:workers";
import { advance, abandon } from "./rules.mjs";
import {randomScenario,validateBoard,canEditBoard} from "./board.mjs";
import { socketToken, snapshot } from "./realtime.mjs";
const DAY=86400000;
function json(v,status=200){return Response.json(v,{status,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}})}
function fail(error,status=400){return json({error},status)}
function randomHex(bytes){return Array.from(crypto.getRandomValues(new Uint8Array(bytes)),b=>b.toString(16).padStart(2,"0")).join("").toUpperCase()}
function dice(){let n;do{n=crypto.getRandomValues(new Uint8Array(1))[0]}while(n>=252);return n%6+1}
function player(p){return {name:typeof p.name==="string"?p.name.trim().slice(0,18)||"Explorador":"Explorador",avatar:Number.isInteger(p.avatar)&&p.avatar>=0&&p.avatar<12?p.avatar:0,pos:1,moves:0,climbs:0,falls:0,portals:0}}
function view(room,me,token){return {...snapshot(room,me),...(token?{token}:{})}}
export default {
 async fetch(req,env){const u=new URL(req.url);if(!u.pathname.startsWith("/api/"))return env.ASSETS.fetch(req);
 if(u.pathname==="/api/socket"){
 if(req.method!=="GET"||req.headers.get("Upgrade")?.toLowerCase()!=="websocket")return fail("WebSocket requerido",426);
 if(req.headers.get("Origin")!==u.origin)return fail("Origen no permitido",403);
 const code=u.searchParams.get("code")||"",token=socketToken(req.headers.get("Sec-WebSocket-Protocol"));
 if(!/^[A-F0-9]{12}$/.test(code)||!token)return fail("Sesión inválida",403);
 const obj=env.ROOMS.get(env.ROOMS.idFromName(code));
 return obj.fetch(new Request("https://room.internal/socket",{headers:{Upgrade:"websocket","Sec-WebSocket-Protocol":"snake-v1, "+token}}));
 }
 if(req.method!=="POST")return fail("Método no permitido",405);
 if(req.headers.get("Origin")!==u.origin)return fail("Origen no permitido",403);
 const action=u.pathname.slice(5);if(!["create","join","state","start","roll","leave","configure"].includes(action))return fail("Ruta no encontrada",404);
 if(!req.headers.get("Content-Type")?.includes("application/json"))return fail("Se requiere JSON",415);
 let body;try{const data=await req.text();if(data.length>4096)return fail("Solicitud demasiado grande",413);body=JSON.parse(data);if(!body||typeof body!=="object"||Array.isArray(body))throw Error()}catch{return fail("Solicitud inválida")}
 const code=action==="create"?randomHex(6):String(body.code||"").toUpperCase();if(!/^[A-F0-9]{12}$/.test(code))return fail("Código de sala inválido");
 const obj=env.ROOMS.get(env.ROOMS.idFromName(code));return obj.fetch(new Request("https://room.internal/"+action,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...body,code})}));
 }
};
export class GameRoom extends DurableObject {
 constructor(ctx,env){super(ctx,env);this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping","pong"))}
 async upgrade(req){
 const token=socketToken(req.headers.get("Sec-WebSocket-Protocol"));if(!token)return fail("Sesión inválida",403);
 // Serialize the short read/accept sequence with storage mutations; no in-memory state is required.
 return this.ctx.blockConcurrencyWhile(async()=>{
 const room=await this.ctx.storage.get("room");if(!room||room.expires<=Date.now())return fail("Sala no encontrada o caducada",404);
 const me=room.members.indexOf(token);if(me<0)return fail("Sesión inválida",403);
 const own=this.ctx.getWebSockets().filter(ws=>ws.deserializeAttachment()?.token===token);
 if(own.length>=3)return fail("Demasiadas conexiones para esta sesión",429);
 const [client,server]=Object.values(new WebSocketPair());this.ctx.acceptWebSocket(server);server.serializeAttachment({token});
 server.send(JSON.stringify({type:"state",...snapshot(room,me)}));
 return new Response(null,{status:101,webSocket:client,headers:{"Sec-WebSocket-Protocol":"snake-v1"}});
 });
 }
 async publish(){
 // Read authoritative state after commit. Clients also discard older revisions.
 const room=await this.ctx.storage.get("room");
 for(const ws of this.ctx.getWebSockets()){try{
 const token=ws.deserializeAttachment()?.token;
 if(!room||room.expires<=Date.now()){ws.close(4004,"Room expired");continue}
 const me=typeof token==="string"?room.members.indexOf(token):-1;
 if(me<0){ws.close(4003,"Membership ended");continue}
 ws.send(JSON.stringify({type:"state",...snapshot(room,me)}));
 }catch{}}
 }
 async webSocketMessage(ws,message){
 // Heartbeats are handled by the runtime. No game mutations are accepted through the socket.
 if(message!=="ping")try{ws.close(1008,"Unsupported message")}catch{}
 }
 async webSocketClose(ws,code,reason){/* Runtime auto-replies on this compatibility date. */}
 async webSocketError(ws,error){try{ws.close(1011,"Connection error")}catch{}}
 async fetch(req){const action=new URL(req.url).pathname.slice(1);if(action==="socket")return this.upgrade(req);const p=await req.json(),now=Date.now();
 const result=await this.ctx.storage.transaction(async tx=>{
 let room=await tx.get("room");if(room&&room.expires<=now){await tx.delete("room");room=null}
 if(action==="create"){if(room)return {error:"Código ocupado. Intenta crear otra sala.",status:409};const token=randomHex(32);
 room={code:p.code,version:1,revision:0,phase:"lobby",board:randomScenario(),boardRevision:0,players:[player(p)],members:[token],rules:{exact:p.exact!==false,six:p.six===true},turn:0,round:1,lastDice:1,history:[],ended:false,lastAction:null,nextRollAt:0,expires:now+DAY};
 await tx.put("room",room);return {value:view(room,0,token),expires:room.expires}}
 if(!room)return {error:"Sala no encontrada o caducada",status:404};
 if(action==="join"){if(room.phase!=="lobby"||room.players.length>=6)return {error:"La sala está llena o ya comenzó",status:409};const token=randomHex(32);room.members.push(token);room.players.push(player(p));room.revision++;room.expires=now+DAY;await tx.put("room",room);return {value:view(room,room.players.length-1,token),expires:room.expires}}
 const me=typeof p.token==="string"?room.members.indexOf(p.token):-1;if(me<0)return {error:"Sesión inválida",status:403};
 if(action==="state")return {value:view(room,me)};
 if(action==="leave"){const empty=abandon(room,me,now);if(empty){await tx.delete("room");return {value:{left:true}}}room.expires=now+DAY;await tx.put("room",room);return {value:{left:true},expires:room.expires}}
 if(action==="configure"){
 if(!canEditBoard(room,me))return {error:"Solo el anfitrión puede configurar el escenario antes de comenzar.",status:403};
 if(p.boardRevision!==(room.boardRevision||0))return {error:"El escenario cambió. Vuelve a abrir el editor.",status:409};
 let board;try{board=validateBoard(p.board)}catch(e){return {error:e.message,status:400}}
 room.board=board;room.boardRevision=(room.boardRevision||0)+1;room.revision++;room.lastAction=null;
 }
 else if(action==="start"){if(me!==0||room.phase!=="lobby"||room.players.length<2)return {error:"Solo el anfitrión puede iniciar con 2 o más jugadores",status:409};room.phase="playing";room.revision++}
 else if(action==="roll"){if(room.phase!=="playing"||room.ended||room.players[me].forfeited||room.turn!==me||p.revision!==room.revision||now<room.nextRollAt)return {error:"Espera tu turno o actualiza la partida",status:409};const d=dice();advance(room,d,now)}
 else return {error:"Acción inválida",status:400};
 room.expires=now+DAY;await tx.put("room",room);return {value:view(room,me),expires:room.expires};
 });if(result.expires)await this.ctx.storage.setAlarm(result.expires);if(!result.error&&action!=="state")await this.publish();return result.error?fail(result.error,result.status):json(result.value)}
 async alarm(){const r=await this.ctx.storage.get("room");if(!r||r.expires<=Date.now()){await this.ctx.storage.deleteAll();await this.publish()}else await this.ctx.storage.setAlarm(r.expires)}
}
