// Auth token is sent in the WebSocket subprotocol offer, never in the URL or snapshots.
export function socketToken(header){const values=String(header||"").split(",").map(x=>x.trim());return values.length===2&&values[0]==="snake-v1"&&/^[A-F0-9]{64}$/.test(values[1])?values[1]:null}
export function snapshot(room,me){const {members,expires,...state}=room;return {code:room.code,me,state,serverNow:Date.now()}}
