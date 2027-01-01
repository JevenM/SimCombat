/**
 * Prng - 可选的确定性伪随机数生成器（Mulberry32）。
 * 未传 seed 时回退 Math.random()，以兼容既有测试与随机行为；
 * 想定设置 seed 后，战斗/筹划/BDA 随机序列可完全复现。
 */
class Prng {
  constructor(seed = null) {
    this.seed = null;
    this.state = 1;
    this.reset(seed);
  }

  reset(seed = null) {
    if (seed === null || seed === undefined || seed === '' || !Number.isFinite(Number(seed))) {
      this.seed = null;
      return;
    }
    this.seed = Number(seed) >>> 0;
    this.state = (this.seed || 1) >>> 0;
  }

  /** 返回 [0,1) */
  next() {
    if (this.seed === null) return Math.random();
    let t = this.state += 0x6d2b79f5;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  range(min, max) {
    return min + (max - min) * this.next();
  }

  /** 返回 -1..1 */
  signed() {
    return this.next() * 2 - 1;
  }
}

module.exports = Prng;
