const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const WebSocket = require('ws');

const PORT = process.env.PORT || 8080;
const DB_FILE = path.join(__dirname, 'accounts_db.json');

// 持久化存储所有注册邮箱账号（支持跨设备登录与资产同步）
let accounts = {};
try {
  if (fs.existsSync(DB_FILE)) {
    accounts = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  }
} catch (e) {
  console.error('读取账号库失败，初始化空库:', e.message);
}

function saveAccounts() {
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(accounts, null, 2), 'utf8');
  } catch (e) {
    console.error('保存账号库失败:', e.message);
  }
}

function hashPassword(pw) {
  return crypto.createHash('sha256').update('luulia_salt_' + String(pw)).digest('hex');
}

// 邮箱验证码临时表: email -> { code, expires }
const verifyCodes = new Map();

const server = http.createServer((req, res) => {
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*'
  });
  res.end(JSON.stringify({
    status: 'ok',
    game: 'Luulia Toon Sandbox 3D Cloud',
    onlinePlayers: players.size,
    registeredUsers: Object.keys(accounts).length
  }));
});

const wss = new WebSocket.Server({ server });
const players = new Map();
const worldBlocks = new Map();
const MAX_BLOCKS = 600;
let nextId = 1;

function broadcast(data, excludeWs = null) {
  const payload = JSON.stringify(data);
  for (const client of wss.clients) {
    if (client !== excludeWs && client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  }
}

function sendTo(ws, data) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

function sanitizeProfile(acc) {
  return {
    email: acc.email,
    name: acc.name,
    diamonds: acc.diamonds,
    coins: acc.coins,
    vip: acc.vip,
    firstTopupDone: acc.firstTopupDone,
    ownedItems: acc.ownedItems,
    equippedCrown: acc.equippedCrown,
    equippedTrail: acc.equippedTrail
  };
}

wss.on('connection', (ws) => {
  const playerId = 'P' + (nextId++);
  let boundEmail = null;

  const playerState = {
    id: playerId,
    name: '游客_' + playerId,
    color: '#e91d2d',
    x: 0, y: 0, z: 16, ry: 0,
    equippedCrown: false,
    equippedTrail: false,
    vip: false
  };

  players.set(playerId, playerState);

  sendTo(ws, {
    type: 'init',
    id: playerId,
    players: Array.from(players.values()).filter(p => p.id !== playerId),
    blocks: Array.from(worldBlocks.values())
  });

  broadcast({ type: 'player_join', player: playerState }, ws);

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch (e) { return; }

    // 1. 发送邮箱验证码（服务端生成并记录）
    if (msg.type === 'auth_send_code') {
      const email = String(msg.email || '').trim().toLowerCase();
      if (!email || !email.includes('@')) {
        return sendTo(ws, { type: 'auth_result', ok: false, message: '请输入有效的邮箱地址' });
      }
      if (accounts[email]) {
        return sendTo(ws, { type: 'auth_result', ok: false, message: '该邮箱已注册，请直接切换到登录！' });
      }
      const code = String(Math.floor(100000 + Math.random() * 900000));
      verifyCodes.set(email, { code, expires: Date.now() + 10 * 60 * 1000 });
      return sendTo(ws, {
        type: 'auth_code_sent',
        email,
        demoCode: code,
        message: `验证码已生成（演示服直显：${code}）`
      });
    }

    // 2. 邮箱注册
    if (msg.type === 'auth_register') {
      const email = String(msg.email || '').trim().toLowerCase();
      const code = String(msg.code || '').trim();
      const password = String(msg.password || '');
      const name = String(msg.name || '').trim().slice(0, 16) || email.split('@')[0];

      if (!email || !email.includes('@')) {
        return sendTo(ws, { type: 'auth_result', ok: false, message: '邮箱格式不正确' });
      }
      if (accounts[email]) {
        return sendTo(ws, { type: 'auth_result', ok: false, message: '该邮箱已被注册，请直接登录！' });
      }
      const record = verifyCodes.get(email);
      if (!record || record.code !== code || Date.now() > record.expires) {
        return sendTo(ws, { type: 'auth_result', ok: false, message: '验证码错误或已过期' });
      }
      if (password.length < 4) {
        return sendTo(ws, { type: 'auth_result', ok: false, message: '密码至少需要 4 位字符' });
      }

      verifyCodes.delete(email);
      accounts[email] = {
        email,
        name,
        passwordHash: hashPassword(password),
        diamonds: 120, // 新注册云端账号赠送 120 钻
        coins: 500,
        vip: false,
        firstTopupDone: false,
        ownedItems: [],
        equippedCrown: false,
        equippedTrail: false
      };
      saveAccounts();

      boundEmail = email;
      playerState.name = name;
      broadcast({ type: 'player_update', player: playerState }, ws);
      broadcast({ type: 'chat', system: true, text: `🌟 欢迎新冒险家 ${name} 注册并加入自由世界！` });

      return sendTo(ws, {
        type: 'auth_result',
        ok: true,
        message: '注册成功！账号已同步至云端，换设备可直接登录',
        profile: sanitizeProfile(accounts[email])
      });
    }

    // 3. 邮箱跨设备登录
    if (msg.type === 'auth_login') {
      const email = String(msg.email || '').trim().toLowerCase();
      const password = String(msg.password || '');
      const acc = accounts[email];
      if (!acc) {
        return sendTo(ws, { type: 'auth_result', ok: false, message: '该邮箱尚未注册，请先注册账号' });
      }
      if (acc.passwordHash !== hashPassword(password)) {
        return sendTo(ws, { type: 'auth_result', ok: false, message: '邮箱或密码错误' });
      }

      boundEmail = email;
      playerState.name = acc.name;
      playerState.vip = acc.vip;
      playerState.equippedCrown = acc.equippedCrown;
      playerState.equippedTrail = acc.equippedTrail;
      broadcast({ type: 'player_update', player: playerState }, ws);

      return sendTo(ws, {
        type: 'auth_result',
        ok: true,
        message: `欢迎回来，${acc.name}！云端资产已同步`,
        profile: sanitizeProfile(acc)
      });
    }

    // 4. 云端同步充值、钻石消费与装扮状态
    if (msg.type === 'sync_profile' && boundEmail && accounts[boundEmail]) {
      const acc = accounts[boundEmail];
      const p = msg.profile || {};
      if (typeof p.diamonds === 'number') acc.diamonds = Math.max(0, Math.floor(p.diamonds));
      if (typeof p.coins === 'number') acc.coins = Math.max(0, Math.floor(p.coins));
      if (typeof p.vip === 'boolean') acc.vip = p.vip;
      if (typeof p.firstTopupDone === 'boolean') acc.firstTopupDone = p.firstTopupDone;
      if (Array.isArray(p.ownedItems)) acc.ownedItems = p.ownedItems.slice(0, 20);
      if (typeof p.equippedCrown === 'boolean') acc.equippedCrown = p.equippedCrown;
      if (typeof p.equippedTrail === 'boolean') acc.equippedTrail = p.equippedTrail;
      saveAccounts();

      playerState.vip = acc.vip;
      playerState.equippedCrown = acc.equippedCrown;
      playerState.equippedTrail = acc.equippedTrail;
      broadcast({ type: 'player_update', player: playerState }, ws);
      return;
    }

    // 5. 常规联机游戏消息
    if (msg.type === 'join') {
      if (!boundEmail && typeof msg.name === 'string' && msg.name.trim()) {
        playerState.name = msg.name.trim().slice(0, 16);
      }
      broadcast({ type: 'player_update', player: playerState }, ws);
    } else if (msg.type === 'state') {
      playerState.x = Number(msg.x) || 0;
      playerState.y = Number(msg.y) || 0;
      playerState.z = Number(msg.z) || 0;
      playerState.ry = Number(msg.ry) || 0;
      broadcast({ type: 'player_state', player: playerState }, ws);
    } else if (msg.type === 'block_place' && msg.block && msg.block.id) {
      if (worldBlocks.size >= MAX_BLOCKS) {
        const oldestKey = worldBlocks.keys().next().value;
        worldBlocks.delete(oldestKey);
        broadcast({ type: 'block_remove', id: oldestKey });
      }
      worldBlocks.set(msg.block.id, msg.block);
      broadcast({ type: 'block_place', block: msg.block }, ws);
    } else if (msg.type === 'block_remove' && msg.id) {
      if (worldBlocks.delete(msg.id)) {
        broadcast({ type: 'block_remove', id: msg.id }, ws);
      }
    } else if (msg.type === 'firework') {
      broadcast({
        type: 'firework',
        x: Number(msg.x) || 0, y: Number(msg.y) || 10, z: Number(msg.z) || 0,
        color: Number(msg.color) || 0xff4757
      }, ws);
    } else if (msg.type === 'chat' && msg.text) {
      broadcast({
        type: 'chat',
        id: playerId,
        name: playerState.name,
        text: String(msg.text).trim().slice(0, 100)
      });
    }
  });

  ws.on('close', () => {
    players.delete(playerId);
    broadcast({ type: 'player_leave', id: playerId, name: playerState.name });
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 云端跨设备账号 & 3D 沙盒联机服务端运行在 ws://0.0.0.0:${PORT}`);
});
