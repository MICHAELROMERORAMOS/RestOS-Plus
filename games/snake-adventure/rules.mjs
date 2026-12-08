import {DEFAULT_BOARD,transportAt} from "./board.mjs";
export const LADDER=DEFAULT_BOARD.ladders;
export const SNAKE=DEFAULT_BOARD.snakes;
export function advance(room,d,now){if(!Number.isInteger(d)||d<1||d>6)throw Error("Dado inválido");const i=room.turn,p=room.players[i],from=p.pos;let landed=from+d;if(landed>100&&room.rules.exact)landed=from;else landed=Math.min(100,landed);
 const board=room.board||DEFAULT_BOARD;const {kind,to}=landed===from?{kind:'walk',to:from}:transportAt(board,landed);p.moves++;p.pos=to;if(kind==='ladder')p.climbs++;if(kind==='snake')p.falls++;if(kind==='hole')p.portals=(p.portals||0)+1;room.lastDice=d;room.revision++;room.lastAction={player:i,dice:d,from,landed,to,kind,revision:room.revision};room.nextRollAt=now+3600;
 room.history.unshift(p.name+" sacó "+d+". Casilla "+from+" → "+to+(kind==="hole"?" (agujero negro)":"")+".");room.history=room.history.slice(0,50);
 if(to===100)room.ended=true;else{if(!(d===6&&room.rules.six))room.turn=nextActive(room,i);room.round++}return room;
}

export function nextActive(room,from){for(let j=1;j<=room.players.length;j++){const i=(from+j)%room.players.length;if(!room.players[i].forfeited)return i}return from}
export function abandon(room,i,now){
 if(room.phase==="lobby"){room.players.splice(i,1);room.members.splice(i,1);room.revision++;room.lastAction=null;return room.players.length===0}
 room.members[i]=null;
 if(room.ended)return room.members.every(x=>x===null);
 room.players[i].forfeited=true;room.revision++;room.lastAction=null;
 room.history.unshift(room.players[i].name+" abandonó la partida.");room.history=room.history.slice(0,50);
 const remaining=room.players.map((p,j)=>p.forfeited?-1:j).filter(j=>j>=0);
 if(!remaining.length)return true;
 if(remaining.length===1){room.ended=true;room.endReason="forfeit";room.turn=remaining[0]}
 else if(room.turn===i){room.turn=nextActive(room,i);room.round++;room.nextRollAt=Math.max(room.nextRollAt||0,now+1000)}
 return false;
}
