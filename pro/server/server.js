/**
 * SimCombat Pro Server
 * WebSocket + HTTP API for military simulation
 */
const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');
const cors = require('cors');
const fs = require('fs');

const Simulation = require('./src/engine/Simulation');
const StateBroadcaster = require('./src/engine/StateBroadcaster');
const BroadcastScheduler = require('./src/engine/BroadcastScheduler');
const { validateCommand } = require('./src/commands/CommandRouter');
const { dispatch } = require('./src/commands/Dispatcher');
const {
  getEquipment,
  listEquipment,
  upsertEquipment,
  deleteEquipment,
  resetEquipment,
  resetAllEquipment
} = require('./src/data/equipment/Database');
const { getPolicy: getRLPolicy } = require('./src/ai/BFMPolicy');
const { getTrainer } = require('./src/ai/BFMTrainer');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// 中间件
app.use(cors());
app.use(express.json({ limit: '50mb' }));

// 仿真实例
const sim = new Simulation({
  dt: 1,
  tickRate: 500, // 500ms per tick for smoother view
  replayEnabled: true,
  maxReplayFrames: 20000
});

// 回放索引：只保存名称与文件元信息，不缓存回放帧
const replayIndex = new Map();

// 创建 replay 目录
const REPLAY_DIR = path.join(__dirname, 'replay');
if (!fs.existsSync(REPLAY_DIR)) {
  fs.mkdirSync(REPLAY_DIR, { recursive: true });
  console.log(`创建回放目录: ${REPLAY_DIR}`);
}

// 启动时只扫描文件名与修改时间，不读取/解析回放帧
function loadReplaysFromDisk() {
  try {
    const files = fs.readdirSync(REPLAY_DIR);
    replayIndex.clear();
    files.forEach(file => {
      if (!file.endsWith('.json')) return;
      const name = path.basename(file, '.json');
      const stat = fs.statSync(path.join(REPLAY_DIR, file));
      replayIndex.set(name, {
        name,
        fileName: file,
        savedAt: stat.mtime.toISOString(),
        sizeBytes: stat.size
      });
    });
    console.log(`已索引 ${replayIndex.size} 个回放（未加载帧数据）`);
  } catch (err) {
    console.error('读取回放目录失败:', err.message);
  }
}

// 按需从磁盘读取单个回放
function readReplayFromDisk(name) {
  const entry = replayIndex.get(name);
  if (!entry) return null;
  try {
    const content = fs.readFileSync(path.join(REPLAY_DIR, entry.fileName), 'utf8');
    const replayData = JSON.parse(content);
    return replayData && replayData.replay ? replayData : null;
  } catch (err) {
    console.error(`读取回放失败: ${name}`, err.message);
    return null;
  }
}

// 保存回放到磁盘
function saveReplayToDisk(name, replayData) {
  try {
    const fileName = `${name.replace(/[^a-zA-Z0-9一-龥_-]/g, '_')}.json`;
    const filePath = path.join(REPLAY_DIR, fileName);
    fs.writeFileSync(filePath, JSON.stringify(replayData, null, 2));
    const stat = fs.statSync(filePath);
    replayIndex.set(name, {
      name,
      fileName,
      savedAt: stat.mtime.toISOString(),
      sizeBytes: stat.size
    });
    console.log(`回放缓存到磁盘: ${fileName}`);
    return true;
  } catch (err) {
    console.error('保存回放文件失败:', err.message);
    return false;
  }
}

// 按需读取回放摘要信息（用于回放管理“查看”详情）
function getReplayInfoFromDisk(name) {
  const entry = replayIndex.get(name);
  const replayData = readReplayFromDisk(name);
  if (!entry || !replayData) return null;
  const frames = Array.isArray(replayData.replay) ? replayData.replay : [];
  const first = frames[0] || null;
  const last = frames[frames.length - 1] || null;
  const finalStats = replayData.finalResult?.stats || last?.stats || replayData.stats || {};
  return {
    name,
    fileName: entry.fileName,
    savedAt: replayData.savedAt || entry.savedAt,
    sizeBytes: entry.sizeBytes || 0,
    frameCount: frames.length,
    duration: Number(last?.time ?? replayData.finalResult?.time ?? 0),
    winner: replayData.finalResult?.winner || finalStats.winner || null,
    endReason: replayData.finalResult?.endReason || finalStats.endReason || null,
    stats: {
      redCasualties: finalStats.redCasualties ?? 0,
      blueCasualties: finalStats.blueCasualties ?? 0,
      redUnits: finalStats.redUnits ?? 0,
      blueUnits: finalStats.blueUnits ?? 0,
      redDamage: Math.round(finalStats.redDamage ?? 0),
      blueDamage: Math.round(finalStats.blueDamage ?? 0),
      redValue: finalStats.redValue ?? 0,
      blueValue: finalStats.blueValue ?? 0
    },
    entityCount: Array.isArray(replayData.entities) ? replayData.entities.length : (first?.entities?.length || 0),
    entities: (Array.isArray(replayData.entities) ? replayData.entities : []).slice(0, 40).map(e => ({
      id: e.id,
      name: e.name,
      side: e.side,
      equipmentType: e.equipmentType
    }))
  };
}

// 删除磁盘上的回放文件
function deleteReplayFromDisk(name) {
  try {
    const fileName = `${name.replace(/[^a-zA-Z0-9一-龥_-]/g, '_')}.json`;
    const filePath = path.join(REPLAY_DIR, fileName);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      replayIndex.delete(name);
      console.log(`删除回放文件: ${fileName}`);
      return true;
    }
    return false;
  } catch (err) {
    console.error('删除回放文件失败:', err.message);
    return false;
  }
}

// 广播 RL 策略/训练状态
function broadcastRLStatus(status) {
  const payload = JSON.stringify({ type: 'rlStatus', status });
  for (const ws of clients) {
    if (ws.readyState === WebSocket.OPEN) ws.send(payload);
  }
}

// 触发一次 RL 自对弈训练（异步执行，不阻塞请求）
async function startRLTraining(options = {}, ws = null) {
  const trainer = getTrainer();
  if (trainer.running) {
    if (ws) ws.send(JSON.stringify({ type: 'error', message: '训练正在进行中' }));
    return;
  }
  const episodes = Math.min(2000, Math.max(1, Number(options.episodes) || 100));
  console.log(`[RL] 开始自对弈训练: ${episodes} 回合`);
  broadcastRLStatus({ ...getRLPolicy().status(), training: true, episode: 0, total: episodes });
  try {
    const result = await trainer.train({
      episodes,
      reset: !!options.reset,
      onProgress: (p) => broadcastRLStatus({ ...getRLPolicy().status(), training: true, ...p })
    });
    const status = { ...getRLPolicy().status(), training: false, lastResult: result.stats };
    broadcastRLStatus(status);
    console.log(`[RL] 训练完成: ${JSON.stringify(result.stats)}`);
    if (ws) ws.send(JSON.stringify({ type: 'rlTrained', stats: result.stats }));
  } catch (err) {
    console.error('[RL] 训练失败:', err.message);
    broadcastRLStatus({ ...getRLPolicy().status(), training: false, error: err.message });
    if (ws) ws.send(JSON.stringify({ type: 'error', message: `训练失败: ${err.message}` }));
  }
}

// 广播装备库（任一客户端修改机型参数后，让所有连接同步刷新下拉与表单）
function broadcastEquipment() {
  broadcaster.broadcast({ type: 'equipment', ...listEquipment() });
}

// 启动时加载已有回放
loadReplaysFromDisk();

// 客户端集合
const clients = new Set();
const broadcaster = new StateBroadcaster(clients, sim, WebSocket, sim.phaseState);
// 默认每 tick 广播（2Hz）；SIM_BROADCAST_INTERVAL_MS 可降频，跳过的 tick 事件自动累积
const broadcastScheduler = new BroadcastScheduler(broadcaster);

// WebSocket连接处理
wss.on('connection', (ws) => {
  clients.add(ws);
  console.log('Client connected. Total:', clients.size);

  // 发送初始状态（含完整地形与阶段信息）
  broadcaster.sendTo(ws, {
    type: 'state',
    state: sim.getState(),
    phase: broadcaster.phase,
    terrainVersion: broadcaster.terrainVersion,
    seq: broadcaster.sequence,
    terrain: sim.terrain ? sim.terrain.exportTerrain() : null
  });
  // 同步装备视觉描述，保证 3D 视图首帧即可按需加载 GLB 模型
  broadcaster.sendTo(ws, { type: 'equipment', ...listEquipment() });

  ws.on('message', (msg) => {
    try {
      const data = JSON.parse(msg);
      handleCommand(ws, data);
    } catch (e) {
      console.error('WS message error:', e);
      ws.send(JSON.stringify({ type: 'error', message: e.message }));
    }
  });

  ws.on('close', () => {
    clients.delete(ws);
    console.log('Client disconnected. Total:', clients.size);
  });
});

// 命令处理：校验 → 分发到领域处理器 → 统一回执
function handleCommand(ws, data) {
  const validation = validateCommand(data, sim);
  if (!validation.ok) {
    ws.send(JSON.stringify({
      type: 'commandResult',
      cmd: data?.cmd,
      success: false,
      message: validation.error
    }));
    return;
  }

  const ctx = {
    sim,
    ws,
    broadcaster,
    sendTo: (target, payload) => broadcaster.sendTo(target, payload),
    broadcastState,
    broadcastTick: (state) => broadcastScheduler.onTick(state),
    broadcastTerrain: (autoShow) => broadcaster.broadcastTerrain(autoShow),
    replayIndex,
    readReplayFromDisk,
    getReplayInfoFromDisk,
    saveReplayToDisk,
    deleteReplayFromDisk,
    getRLPolicy,
    startRLTraining,
    broadcastRLStatus
  };

  const result = dispatch(ctx, data);
  if (!result) {
    console.log('Unknown command received:', data.cmd, 'Full data:', JSON.stringify(data).slice(0, 200));
    ws.send(JSON.stringify({ type: 'error', message: 'Unknown command: ' + data.cmd }));
    return;
  }

  if (!result.silent && result.ok !== undefined) {
    ws.send(JSON.stringify({
      type: 'commandResult',
      cmd: result.alias || data.cmd,
      success: !!result.ok,
      message: result.ok ? result.message : (result.message || result.error)
    }));
  }
}

// 广播状态到所有客户端：手动/命令广播立即发送并合并待发战斗事件
function broadcastState(state) {
  broadcastScheduler.flushNow(state);
}

// HTTP API

// 获取当前状态
app.get('/api/state', (req, res) => {
  res.json(sim.getState());
});

// 获取地形数据
app.get('/api/terrain', (req, res) => {
  res.json(sim.terrain.exportTerrain());
});

// 获取示例想定
app.get('/api/sample', (req, res) => {
  res.json(sim.sampleScenario());
});

// 获取装备库（含自定义/已修改标记）
app.get('/api/equipment', (req, res) => {
  res.json(listEquipment());
});

// 装备库编辑：新增/修改机型、删除自定义机型、恢复默认
app.post('/api/equipment', (req, res) => {
  const { mode, type, data } = req.body || {};
  try {
    switch (mode) {
      case 'upsert': {
        if (!type || !data) return res.status(400).json({ success: false, message: '缺少 type 或 data' });
        const result = upsertEquipment(type, data);
        console.log(`[装备库] ${result.created ? '新增机型' : '更新机型'}: ${type} (${data.name || ''})`);
        broadcastEquipment();
        return res.json({ success: true, ...result });
      }
      case 'delete': {
        if (!type) return res.status(400).json({ success: false, message: '缺少 type' });
        const ok = deleteEquipment(type);
        if (!ok) return res.status(400).json({ success: false, message: '内置机型不可删除' });
        console.log(`[装备库] 删除自定义机型: ${type}`);
        broadcastEquipment();
        return res.json({ success: true });
      }
      case 'reset': {
        if (!type) return res.status(400).json({ success: false, message: '缺少 type' });
        resetEquipment(type);
        console.log(`[装备库] 恢复默认机型: ${type}`);
        broadcastEquipment();
        return res.json({ success: true });
      }
      case 'resetAll': {
        resetAllEquipment();
        console.log('[装备库] 已恢复出厂装备库');
        broadcastEquipment();
        return res.json({ success: true });
      }
      default:
        return res.status(400).json({ success: false, message: `未知操作: ${mode}` });
    }
  } catch (err) {
    console.error('[装备库] 操作失败:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// ====== 空战 RL 策略（Q-learning 机动策略） ======
app.get('/api/rl/status', (req, res) => {
  const policy = getRLPolicy();
  res.json({ ...policy.status(), training: getTrainer().running });
});

// 启动自对弈训练（异步，立即返回）
app.post('/api/rl/train', (req, res) => {
  const trainer = getTrainer();
  if (trainer.running) {
    return res.status(409).json({ success: false, message: '训练正在进行中' });
  }
  const episodes = Number(req.body?.episodes) || 100;
  res.json({ success: true, message: `已开始训练 ${episodes} 回合` });
  // 响应发出后再开始训练，避免阻塞 HTTP
  setImmediate(() => startRLTraining({ episodes, reset: !!req.body?.reset }));
});

// 清空 Q 表
app.post('/api/rl/reset', (req, res) => {
  getRLPolicy().reset();
  broadcastRLStatus({ ...getRLPolicy().status(), training: false });
  res.json({ success: true, message: 'Q 表已清空' });
});

// 获取回放数据
app.get('/api/replay', (req, res) => {
  const replay = sim.getReplay();
  res.json({ replay });
});

// 上传地形数据
app.post('/api/terrain/upload', (req, res) => {
  if (req.body.terrain) {
    sim.terrain.loadFromData(
      req.body.terrain.elevation,
      req.body.terrain.terrainType
    );
    res.json({ success: true });
  } else {
    res.status(400).json({ success: false });
  }
});

// 避免浏览器自动请求 favicon 产生 404 噪音
app.get('/favicon.ico', (req, res) => res.status(204).end());

// 静态文件服务
app.use('/shared', express.static(path.join(__dirname, '../shared')));
app.use(express.static(path.join(__dirname, '../client')));

// 默认页面
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '../client/index.html'));
});

const PORT = process.env.PORT || 3002;

const startServer = (port) => {
  server.listen(port, () => {
    console.log('╔═══════════════════════════════════════════════════════════════╗');
    console.log('║          SimCombat Pro - 军事仿真推演系统                      ║');
    console.log('╠═══════════════════════════════════════════════════════════════╣');
    console.log('║  服务器已启动                                                  ║');
    console.log(`║  端口: ${port}                                                  ║`);
    console.log(`║  访问: http://localhost:${port}                          ║`);
    console.log('╚═══════════════════════════════════════════════════════════════╝');
  }).on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.log(`端口 ${port} 被占用，尝试端口 ${port + 1}...`);
      startServer(port + 1);
    } else {
      console.error('服务器启动失败:', err);
    }
  });
};

startServer(PORT);

// 初始状态为空，等待用户配置
