/**
 * Toast - 页面级非阻塞反馈
 * 关键命令成功/失败、流程状态变化通过它反馈，不遮挡态势画布。
 */
class Toast {
  static ensureContainer() {
    let container = document.getElementById('toastContainer');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toastContainer';
      container.className = 'toast-container';
      container.setAttribute('role', 'status');
      container.setAttribute('aria-live', 'polite');
      document.body.appendChild(container);
    }
    return container;
  }

  static show(message, type = 'info', options = {}) {
    if (!message) return null;
    const duration = typeof options === 'number' ? options : (options.duration ?? 3200);
    const container = Toast.ensureContainer();
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    const icons = { info: 'ℹ️', success: '✅', warning: '⚠️', error: '❌' };
    el.innerHTML = `<span class="toast-icon" aria-hidden="true">${icons[type] || icons.info}</span><span class="toast-text"></span>`;
    el.querySelector('.toast-text').textContent = message;

    if (options.action && options.action.label) {
      const btn = document.createElement('button');
      btn.className = 'toast-action';
      btn.textContent = options.action.label;
      btn.addEventListener('click', () => {
        options.action.onClick?.();
        dismiss();
      });
      el.appendChild(btn);
    }

    const dismiss = () => {
      if (!el.isConnected) return;
      el.classList.add('toast-leaving');
      setTimeout(() => el.remove(), 180);
    };

    if (options.closable !== false) {
      const close = document.createElement('button');
      close.className = 'toast-close';
      close.setAttribute('aria-label', '关闭提示');
      close.textContent = '×';
      close.addEventListener('click', dismiss);
      el.appendChild(close);
    }

    container.appendChild(el);
    while (container.children.length > 4) container.removeChild(container.firstChild);
    if (duration > 0) setTimeout(dismiss, duration);
    return el;
  }

  static info(msg, options) { return Toast.show(msg, 'info', options); }
  static success(msg, options) { return Toast.show(msg, 'success', options); }
  static warning(msg, options) { return Toast.show(msg, 'warning', options); }
  static error(msg, options) { return Toast.show(msg, 'error', options); }
}

window.Toast = Toast;
