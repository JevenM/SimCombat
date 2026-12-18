/**
 * StateBroadcaster - 统一 WebSocket 广播出口
 * 当前保持全量快照兼容，后续可在此加入 seq/delta 与节流。
 */

class StateBroadcaster {
  constructor(clients, sim, WebSocketImpl) {
    this.clients = clients;
    this.sim = sim;
    this.WebSocket = WebSocketImpl;
    this.sequence = 0;
  }

  send(payload) {
    const message = JSON.stringify(payload);
    for (const client of this.clients) {
      if (client.readyState === this.WebSocket.OPEN) {
        client.send(message);
      }
    }
  }

  broadcastState() {
    this.sequence += 1;
    this.send({ type: 'state', state: this.sim.getState() });
  }

  broadcast(payload) {
    this.send(payload);
  }
}

module.exports = StateBroadcaster;
