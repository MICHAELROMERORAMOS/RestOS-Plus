const DEFAULT_BOARD={ladders:{4:25,13:46,32:53,50:69,62:81,75:94},snakes:{29:9,47:18,58:37,73:51,89:67,98:76}};
const MAX_FEATURES=15;
function classicBoard(){return {ladders:{...DEFAULT_BOARD.ladders},snakes:{...DEFAULT_BOARD.snakes}}}
function validateBoard(input){
 if(!input||typeof input!=="object"||Array.isArray(input))throw Error("Escenario inválido.");
 const result={ladders:{},snakes:{}},starts=new Set(),ends=[];
 for(const type of ["ladders","snakes"]){
 const map=input[type];if(!map||typeof map!=="object"||Array.isArray(map))throw Error("Elementos inválidos.");
 const entries=Object.entries(map);if(entries.length>MAX_FEATURES)throw Error("Máximo "+MAX_FEATURES+" elementos de cada tipo.");
 for(const [key,to] of entries){const from=Number(key);
 if(!/^[1-9][0-9]?$/.test(key)||!Number.isInteger(from)||from<2||from>99||!Number.isInteger(to)||to<1||to>100)throw Error("El origen debe estar entre 2 y 99 y el destino entre 1 y 100.");
 if(type==="ladders"?to<=from:to>=from)throw Error(type==="ladders"?"Una escalera debe subir.":"Una serpiente debe bajar.");
 if(starts.has(from))throw Error("La casilla "+from+" ya es el inicio de otro elemento.");
 starts.add(from);ends.push(to);result[type][from]=to;
 }}
 for(const to of ends)if(starts.has(to))throw Error("La casilla "+to+" no puede ser destino e inicio de otro elemento.");
 // Every normal landing must have a possible path to the goal, even with exact-roll rules.
 const canWin=new Set([100]);let changed=true;
 while(changed){changed=false;for(let p=1;p<100;p++){if(canWin.has(p))continue;for(let d=1;d<=6&&p+d<=100;d++){const landed=p+d,to=result.ladders[landed]??result.snakes[landed]??landed;if(canWin.has(to)){canWin.add(p);changed=true;break}}}}
 if(canWin.size!==100)throw Error("El escenario crea una trampa sin salida. Ajusta las serpientes o escaleras.");
 return result;
}
function boardFor(s){return s?.board||classicBoard()}
function canEditBoard(room,me){return room?.phase==="lobby"&&me===0}

export {DEFAULT_BOARD,MAX_FEATURES,classicBoard,validateBoard,boardFor,canEditBoard};
