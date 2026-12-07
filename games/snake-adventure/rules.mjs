export const LADDER={4:25,13:46,32:53,50:69,62:81,75:94};
export const SNAKE={29:9,47:18,58:37,73:51,89:67,98:76};
export function advance(room,d,now){if(!Number.isInteger(d)||d<1||d>6)throw Error("Dado inválido");const i=room.turn,p=room.players[i],from=p.pos;let landed=from+d;if(landed>100&&room.rules.exact)landed=from;else landed=Math.min(100,landed);
 const to=landed===from?from:LADDER[landed]||SNAKE[landed]||landed;p.moves++;p.pos=to;if(to>landed)p.climbs++;if(to<landed)p.falls++;room.lastDice=d;room.lastAction={player:i,dice:d,from,landed,to};room.revision++;room.nextRollAt=now+6500;
 room.history.unshift(p.name+" sacó "+d+". Casilla "+from+" → "+to+".");room.history=room.history.slice(0,50);
 if(to===100)room.ended=true;else{if(!(d===6&&room.rules.six))room.turn=(i+1)%room.players.length;room.round++}return room;
}
