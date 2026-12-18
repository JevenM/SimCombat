const test = require('node:test');
const assert = require('node:assert');
const { validateCommand } = require('../src/commands/CommandRouter');

test('拒绝未知命令', () => {
  const result = validateCommand({ cmd: 'notExist' }, { isRunning: false });
  assert.equal(result.ok, false);
  assert.match(result.error, /未知命令/);
});

test('推演运行中拒绝编辑命令', () => {
  const result = validateCommand(
    { cmd: 'createEntity', config: { side: 'red', equipmentType: 'tank', x: 1, y: 2 } },
    { isRunning: true }
  );
  assert.equal(result.ok, false);
  assert.match(result.error, /禁止编辑/);
});

test('接受合法的运行命令', () => {
  const result = validateCommand(
    { cmd: 'commandMove', entityId: 'e1', targetX: 100, targetY: 200 },
    { isRunning: true }
  );
  assert.equal(result.ok, true);
});

test('拒绝非法坐标', () => {
  const result = validateCommand(
    { cmd: 'commandMove', entityId: 'e1', targetX: 'abc', targetY: 200 },
    { isRunning: false }
  );
  assert.equal(result.ok, false);
  assert.match(result.error, /坐标/);
});
