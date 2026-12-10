const http = require('http');
const WebSocket = require('ws');
const PORT = process.env.PORT || 8080;
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify({ status: 'ok', game: 'Luulia Toon Sandbox 3D', onlinePlayers: players.size }));
});
const wss = new WebSocket.Server({ server });
const players = new Map();
const worldBlocks = new Map();
let nextId = 1;
function broadcast(data, excludeWs = null) {
  const payload = JSON.stringify(data);
  for (const client of wss.clients) {
    if (client !== excludeWs && client.readyState === WebSocket.OPEN) client.send(payload);
  }
}
wss.on('connection', (ws) => {
  const playerId = 'P' + (nextId++);
  const playerState = { id: playerId, name: '冒险家_' + playerId, color: '#e91d2d', x: 0, y: 0, z: 16, ry: 0 };
  players.set(playerId, playerState);
  ws.send(JSON.stringify({ type: 'init', id: playerId, players: Array.from(players.values()).filter(p => p.id !== playerId), blocks: Array.from(worldBlocks.values()) }));
  broadcast({ type: 'player_join', player: playerState }, ws);
  ws.on('message', (raw) => {
    let msg; try { msg = JSON.parse(raw.toString()); } catch (e) { return; }
    if (msg.type === 'join') {
      if (msg.name) playerState.name = String(msg.name).slice(0, 16);
      broadcast({ type: 'player_update', player: playerState }, ws);
      broadcast({ type: 'chat', system: true, text: playerState.name + ' 加入了自由世界！' });
    } else if (msg.type === 'state') {
      Object.assign(playerState, { x: +msg.x || 0, y: +msg.y || 0, z: +msg.z || 0, ry: +msg.ry || 0 });
      broadcast({ type: 'player_state', player: playerState }, ws);
    } else if (msg.type === 'block_place' && msg.block && msg.block.id) {
      worldBlocks.set(msg.block.id, msg.block);
      broadcast({ type: 'block_place', block: msg.block }, ws);
    } else if (msg.type === 'block_remove' && msg.id) {
      if (worldBlocks.delete(msg.id)) broadcast({ type: 'block_remove', id: msg.id }, ws);
    } else if (msg.type === 'firework') {
      broadcast({ type: 'firework', x: +msg.x || 0, y: +msg.y || 10, z: +msg.z || 0, color: +msg.color || 0xff4757 }, ws);
    } else if (msg.type === 'chat' && msg.text) {
      broadcast({ type: 'chat', id: playerId, name: playerState.name, text: String(msg.text).slice(0, 100) });
    }
  });
  ws.on('close', () => {
    players.delete(playerId);
    broadcast({ type: 'player_leave', id: playerId, name: playerState.name });
  });
});
server.listen(PORT, '0.0.0.0', () => console.log('🚀 联机服务端运行在 ws://0.0.0.0:' + PORT));