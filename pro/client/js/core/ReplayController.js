/**
 * ReplayController - 回放时间轴控制器
 * 只负责帧索引、播放/暂停、速率与定时推进；画面渲染由外部回调完成。
 */
class ReplayController {
  constructor({ onFrame, onFinish, onStateChange } = {}) {
    this.onFrame = onFrame;
    this.onFinish = onFinish;
    this.onStateChange = onStateChange;
    this.frames = [];
    this.index = 0;
    this.active = false;
    this.playing = false;
    this.speed = 1;
    this.timer = null;
  }

  get total() {
    return this.frames.length;
  }

  load({ frames, speed = 1 } = {}) {
    this._clearTimer();
    this.frames = Array.isArray(frames) ? frames : [];
    this.index = 0;
    this.speed = speed || 1;
    this.active = this.frames.length > 0;
    this.playing = this.active;
    this._notify();
    if (!this.active) return;
    this.onFrame?.(this.index);
    this._schedule(200 / this.speed);
  }

  play() {
    if (!this.active) return;
    if (this.index >= this.frames.length - 1) this.index = 0;
    this.playing = true;
    this._notify();
    this._schedule(200 / this.speed);
  }

  pause() {
    this.playing = false;
    this._clearTimer();
    this._notify();
  }

  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }

  seek(index) {
    if (!this.active) return;
    const next = Math.max(0, Math.min(this.frames.length - 1, Number(index) || 0));
    this.index = next;
    this.onFrame?.(this.index);
    this._notify();
  }

  setSpeed(speed) {
    this.speed = Number(speed) || 1;
    if (this.playing) {
      this._clearTimer();
      this._schedule(200 / this.speed);
    }
    this._notify();
  }

  stop() {
    this.playing = false;
    this.active = false;
    this._clearTimer();
    this.frames = [];
    this.index = 0;
    this._notify();
  }

  _tick() {
    if (!this.playing) return;
    if (this.index < this.frames.length - 1) {
      this.index += 1;
      this.onFrame?.(this.index);
      this._notify();
      this._schedule(200 / this.speed);
      return;
    }
    this.playing = false;
    this._notify();
    this.onFinish?.();
  }

  _schedule(delay) {
    this._clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      this._tick();
    }, delay);
  }

  _clearTimer() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  _notify() {
    this.onStateChange?.({
      active: this.active,
      playing: this.playing,
      index: this.index,
      total: this.frames.length,
      speed: this.speed
    });
  }
}

window.ReplayController = ReplayController;
