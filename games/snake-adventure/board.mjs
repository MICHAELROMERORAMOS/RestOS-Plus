const DEFAULT_BOARD={ladders:{4:25,13:46,32:53,50:69,62:81,75:94},snakes:{29:9,47:18,58:37,73:51,89:67,98:76},holes:{}};
const MAX_FEATURES=15,MAX_HOLES=10;
function classicBoard(){return {ladders:{...DEFAULT_BOARD.ladders},snakes:{...DEFAULT_BOARD.snakes},holes:{}}}
function validateBoard(input){
 if(!input||typeof input!=="object"||Array.isArray(input))throw Error("Escenario inválido.");
 const result={ladders:{},snakes:{},holes:{}},starts=new Set(),ends=[];
 for(const type of ["ladders","snakes","holes"]){
 const map=type==='holes'?(input.holes??{}):input[type];if(!map||typeof map!=="object"||Array.isArray(map))throw Error("Elementos inválidos.");
 const entries=Object.entries(map);const max=type==="holes"?MAX_HOLES:MAX_FEATURES;if(entries.length>max)throw Error("Máximo "+max+" elementos de este tipo.");
 for(const [key,to] of entries){const from=Number(key);
 if(!/^[1-9][0-9]?$/.test(key)||!Number.isInteger(from)||from<2||from>99||!Number.isInteger(to)||to<1||to>100)throw Error("El origen debe estar entre 2 y 99 y el destino entre 1 y 100.");
 if(type==="holes"?(to===from||to===1||to===100):type==="ladders"?to<=from:to>=from)throw Error(type==="holes"?"El agujero debe llevar a otra casilla entre 2 y 99.":type==="ladders"?"Una escalera debe subir.":"Una serpiente debe bajar.");
 if(starts.has(from))throw Error("La casilla "+from+" ya es el inicio de otro elemento.");
 starts.add(from);ends.push(to);result[type][from]=to;
 }}
 for(const to of ends)if(starts.has(to))throw Error("La casilla "+to+" no puede ser destino e inicio de otro elemento.");
 // Every normal landing must have a possible path to the goal, even with exact-roll rules.
 const canWin=new Set([100]);let changed=true;
 while(changed){changed=false;for(let p=1;p<100;p++){if(canWin.has(p))continue;for(let d=1;d<=6&&p+d<=100;d++){const landed=p+d,to=result.ladders[landed]??result.snakes[landed]??result.holes[landed]??landed;if(canWin.has(to)){canWin.add(p);changed=true;break}}}}
 if(canWin.size!==100)throw Error("El escenario crea una trampa sin salida. Ajusta las serpientes o escaleras.");
 return result;
}
function boardFor(s){const b=s?.board||classicBoard();return {ladders:b.ladders,snakes:b.snakes,holes:b.holes||{}}}
function canEditBoard(room,me){return room?.phase==="lobby"&&me===0}

function transportAt(board,cell){for(const [type,kind] of [["ladders","ladder"],["snakes","snake"],["holes","hole"]]){const to=board[type]?.[cell];if(to!==undefined)return {kind,to}}return {kind:"walk",to:cell}}
function randomScenario(ladderCount=6,snakeCount=6,holeCount=0,base=null,rng=Math.random){
 for(const [n,max] of [[ladderCount,MAX_FEATURES],[snakeCount,MAX_FEATURES],[holeCount,MAX_HOLES]])if(!Number.isInteger(n)||n<0||n>max)throw Error("Cantidad de elementos inválida.");
 const fixed=base?validateBoard({ladders:base.ladders,snakes:base.snakes,holes:{}}):null;
 if(fixed&&(Object.keys(fixed.ladders).length!==ladderCount||Object.keys(fixed.snakes).length!==snakeCount))throw Error("Cantidad incompatible con el tablero.");
 for(let attempt=0;attempt<400;attempt++){
 const b=fixed?{ladders:{...fixed.ladders},snakes:{...fixed.snakes},holes:{}}:{ladders:{},snakes:{},holes:{}};
 const used=new Set([...Object.keys(b.ladders),...Object.keys(b.snakes)].map(Number));for(const to of [...Object.values(b.ladders),...Object.values(b.snakes)])used.add(to);
 const pick=arr=>arr[Math.floor(rng()*arr.length)];
 let failed=false;
 for(const [type,count] of [["ladders",fixed?0:ladderCount],["snakes",fixed?0:snakeCount],["holes",holeCount]]){
 for(let i=0;i<count;i++){
 const free=Array.from({length:98},(_,j)=>j+2).filter(n=>!used.has(n));
 const candidates=free.filter(n=>free.some(m=>type==="ladders"?m-n>=8:type==="snakes"?n-m>=8:Math.abs(m-n)>=5));
 if(!candidates.length){failed=true;break}
 const from=pick(candidates),to=pick(free.filter(m=>type==="ladders"?m-from>=8:type==="snakes"?from-m>=8:Math.abs(m-from)>=5));
 b[type][from]=to;used.add(from);used.add(to);
 }if(failed)break;
 }
 if(!failed)try{return validateBoard(b)}catch{}
 }
 throw Error("No se pudo generar un tablero válido. Reduce el número de elementos o libera casillas.");
}

export {DEFAULT_BOARD,MAX_FEATURES,MAX_HOLES,classicBoard,validateBoard,boardFor,canEditBoard,transportAt,randomScenario};
