/**
 * CommandDispatcher - 按领域分发 WebSocket 命令到独立处理器
 * 每个处理器只负责自己领域的命令，未识别时返回 null 交由下一个处理器。
 */
const control = require('./handlers/control');
const entity = require('./handlers/entity');
const terrain = require('./handlers/terrain');
const ai = require('./handlers/ai');
const duel = require('./handlers/duel');
const replay = require('./handlers/replay');
const planning = require('./handlers/planning');

const HANDLERS = [control, entity, terrain, ai, duel, replay, planning];

function dispatch(ctx, data) {
  for (const handler of HANDLERS) {
    const result = handler.handle(ctx, data);
    if (result) return result;
  }
  return null;
}

module.exports = { dispatch, HANDLERS };
