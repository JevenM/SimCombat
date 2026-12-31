/**
 * CommandClient - WebSocket 命令客户端
 * 统一负责连接、断线重连、离线队列与请求/回执配对（Promise）。
 */
class CommandClient {
  constructor({ url, onMessage, onStatus, onOpen }) {
    this.url = url;
    this.onMessage = onMessage;
    this.onStatus = onStatus;
    this.onOpen = onOpen;
    this.ws = null;
    this.pending = new Map();
    this.queue = [];
    this.reconnectTimer = null;
    this.reconnectDelay = 3000;
    this.manualClose = false;
  }

  get connected() {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  connect() {
    this.manualClose = false;
    this._clearReconnect();
    this.onStatus?.('connecting');

    try {
      this.ws = new WebSocket(this.url);
    } catch (err) {
      this.onStatus?.('disconnected');
      this._scheduleReconnect();
      return;
    }

    this.ws.onopen = () => {
      this.onStatus?.('connected');
      this._flushQueue();
      this.onOpen?.();
    };

    this.ws.onmessage = (event) => {
      let data;
      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }
      this._resolvePending(data);
      this.onMessage?.(data);
    };

    this.ws.onclose = () => {
      this.onStatus?.('disconnected');
      this._rejectAllPending('连接已断开');
      if (!this.manualClose) this._scheduleReconnect();
    };

    this.ws.onerror = () => {
      this.onStatus?.('disconnected');
    };
  }

  send(data) {
    if (this.connected) {
      this.ws.send(JSON.stringify(data));
      return true;
    }
    // 断线时暂存，重连后按顺序补发（最多保留最近 50 条）
    this.queue.push(data);
    if (this.queue.length > 50) this.queue.shift();
    return false;
  }

  /**
   * 发送命令并等待服务端统一 commandResult 回执
   */
  request(data, { timeout = 8000 } = {}) {
    return new Promise((resolve) => {
      const key = data.cmd;
      const entry = { resolve, timer: setTimeout(() => this._resolveOne(key, entry, { success: false, message: '命令响应超时' }), timeout) };
      if (!this.pending.has(key)) this.pending.set(key, []);
      this.pending.get(key).push(entry);
      this.send(data);
    });
  }

  _resolvePending(data) {
    if (data?.type !== 'commandResult') return;
    const list = this.pending.get(data.cmd);
    if (!list || list.length === 0) return;
    const entry = list.shift();
    this._resolveOne(data.cmd, entry, data);
  }

  _resolveOne(key, entry, data) {
    const list = this.pending.get(key);
    if (list) {
      const idx = list.indexOf(entry);
      if (idx >= 0) list.splice(idx, 1);
      if (list.length === 0) this.pending.delete(key);
    }
    if (entry.timer) clearTimeout(entry.timer);
    entry.resolve(data);
  }

  _rejectAllPending(reason) {
    for (const [key, list] of this.pending) {
      for (const entry of list) {
        if (entry.timer) clearTimeout(entry.timer);
        entry.resolve({ success: false, message: reason });
      }
      this.pending.delete(key);
    }
  }

  _flushQueue() {
    while (this.queue.length > 0 && this.connected) {
      const data = this.queue.shift();
      this.ws.send(JSON.stringify(data));
    }
  }

  _scheduleReconnect() {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.manualClose) this.connect();
    }, this.reconnectDelay);
  }

  _clearReconnect() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  close() {
    this.manualClose = true;
    this._clearReconnect();
    this._rejectAllPending('连接已关闭');
    this.ws?.close();
  }
}

window.CommandClient = CommandClient;
