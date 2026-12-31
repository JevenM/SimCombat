/**
 * WorkflowGuide - 真实步骤状态机与上下文引导卡
 * 由 AppState 驱动：第 1 步选想定 → 第 2 步看地形 → 第 3 步部署 → 第 4 步推演 → 第 5 步复盘。
 * 每步给出下一步动作说明与可点击的主操作。
 */
class WorkflowGuide {
  constructor(app, store) {
    this.app = app;
    this.store = store;
    this.stepsEl = document.getElementById('workflowSteps');
    this.cardEl = document.getElementById('guideCard');
    this.collapsed = false;
    try {
      this.collapsed = localStorage.getItem('simcombat_guide_collapsed') === '1';
    } catch { /* ignore */ }

    this.steps = [
      { id: 'template', label: '1 模板', title: '选择想定模板' },
      { id: 'terrain', label: '2 地形', title: '确认地形叠加' },
      { id: 'deploy', label: '3 部署', title: '部署作战兵力' },
      { id: 'run', label: '4 推演', title: '开始推演' },
      { id: 'replay', label: '5 复盘', title: '回放与复盘' }
    ];

    this._bindEvents();
    this._lastRenderKey = '';
    this.store.subscribe(() => {
      const { activeId, done, isAirDuel } = this.computeProgress();
      const key = [
        activeId,
        done.join(','),
        isAirDuel ? 'air' : 'normal',
        this.store.get('scenarioTemplate')
      ].join('|');
      if (key === this._lastRenderKey) return;
      this._lastRenderKey = key;
      this.render();
    });
    this.render();
  }

  _bindEvents() {
    this.cardEl?.addEventListener('click', (e) => {
      const actionBtn = e.target.closest('[data-guide-action]');
      if (actionBtn) {
        this.app.handleGuideAction?.(actionBtn.dataset.guideAction);
        return;
      }
      if (e.target.closest('[data-guide-toggle]')) {
        this.collapsed = !this.collapsed;
        try {
          localStorage.setItem('simcombat_guide_collapsed', this.collapsed ? '1' : '0');
        } catch { /* ignore */ }
        this.render();
      }
    });
  }

  computeProgress() {
    const s = this.store.getAll();
    const phase = s.phase;
    const hasEntities = (s.entities?.length || 0) > 0;
    const isAirDuel = s.scenarioTemplate === 'airduel';

    if (phase === 'replay' || s.replayActive) {
      return { activeId: 'replay', done: ['template', 'terrain', 'deploy', 'run'] };
    }
    if (phase === 'running') {
      return { activeId: 'run', done: ['template', 'terrain', 'deploy'] };
    }
    if (phase === 'finished') {
      return { activeId: 'replay', done: ['template', 'terrain', 'deploy', 'run'] };
    }

    const done = [];
    if (s.templateApplied) done.push('template');
    if (s.terrainApplied) done.push('terrain');
    if (hasEntities) done.push('deploy');

    let activeId = 'template';
    if (!s.templateApplied) activeId = 'template';
    else if (!s.terrainApplied) activeId = 'terrain';
    else if (!hasEntities && !isAirDuel) activeId = 'deploy';
    else activeId = 'run';

    return { activeId, done, isAirDuel };
  }

  getGuideContent(activeId, progress) {
    const s = this.store.getAll();
    const hasEntities = (s.entities?.length || 0) > 0;
    const templateName = this.app.getTemplateName?.(s.scenarioTemplate) || s.scenarioTemplate;

    switch (activeId) {
      case 'template':
        return {
          title: '第 1 步：选择想定模板',
          desc: '在「想定模板」下拉选择一个预设想定，系统会自动生成对应地形、按地形适配部署兵力并显示地形叠加。不想用预设可选「空白想定」从零添加。',
          action: { label: '载入示例：遭遇战', run: 'applyRecommendedTemplate' }
        };
      case 'terrain':
        return {
          title: '第 2 步：确认地形',
          desc: '地形决定单位能否通行（建筑/水域不可通行，公路/草地可通行）。切换想定会自动显示地形，也可随时用顶部「地形」勾选框开关。',
          action: { label: '显示地形叠加', run: 'showTerrain' }
        };
      case 'deploy':
        if (progress.isAirDuel) {
          return {
            title: '第 3 步：布置空战对决',
            desc: '已进入空战对决。点击「对称自动布置」即可生成红蓝起飞点，再点「开始格斗」观看双机对抗。',
            action: { label: '对称自动布置', run: 'airDuelAutoDeploy' }
          };
        }
        return {
          title: `第 3 步：部署兵力（当前模板：${templateName}）`,
          desc: '可直接使用预设兵力开始推演；也可设置「编辑模式」为添加红军/蓝军，再点击地图放置单位。地面单位会自动避开建筑与水域。',
          action: { label: '进入添加红军模式', run: 'focusEditor' }
        };
      case 'run':
        if (progress.isAirDuel) {
          return {
            title: '第 4 步：开始空战格斗',
            desc: '红蓝位置已就绪，点击「开始格斗」即可开始；也可在「空战」页切换机型、高度与决策策略。',
            action: { label: '⚔️ 开始格斗', run: 'startDuel' }
          };
        }
        return {
          title: '第 4 步：开始推演',
          desc: hasEntities
            ? '兵力已部署完成。点击「▶ 开始」启动推演；推演中地面单位会沿路网绕开建筑机动，可随时暂停或单步观察。'
            : '请先部署至少一个单位，或切换到预设想定。',
          action: hasEntities
            ? { label: '▶ 开始推演', run: 'startSimulation' }
            : { label: '载入示例：遭遇战', run: 'applyRecommendedTemplate' }
        };
      case 'replay':
      default: {
        const finished = s.phase === 'finished';
        return {
          title: finished ? '第 5 步：推演结束，回放复盘' : '第 5 步：回放与复盘',
          desc: finished
            ? '推演已结束并自动归档回放。可在底部回放条选择记录并播放，或点击「留在战场」查看最终态势。'
            : '使用底部回放条读取已保存的回放，支持播放/暂停、拖动进度与倍速；关闭回放即返回编辑。',
          action: { label: '载入最近回放', run: 'loadLatestReplay' }
        };
      }
    }
  }

  render() {
    const { activeId, done, isAirDuel } = this.computeProgress();
    const activeIndex = this.steps.findIndex(step => step.id === activeId);

    if (this.stepsEl) {
      this.stepsEl.innerHTML = this.steps.map((step, index) => {
        const classes = ['workflow-step'];
        if (step.id === activeId) classes.push('active');
        else if (done.includes(step.id) || index < activeIndex) classes.push('done');
        const status = step.id === activeId ? '进行中' : (classes.includes('done') ? '已完成' : '未开始');
        return `<span class="${classes.join(' ')}" data-step="${step.id}" title="${step.title}（${status}）">${step.label}</span>`;
      }).join('');
    }

    if (!this.cardEl) return;
    const content = this.getGuideContent(activeId, { isAirDuel });
    const stepNum = activeIndex + 1;

    if (this.collapsed) {
      this.cardEl.innerHTML = `
        <div class="guide-collapsed">
          <span class="guide-badge">步骤 ${stepNum}/5</span>
          <span class="guide-collapsed-title">${content.title}</span>
          <button class="guide-toggle" data-guide-toggle title="展开引导" aria-label="展开新手引导">展开 ▾</button>
        </div>`;
      return;
    }

    this.cardEl.innerHTML = `
      <div class="guide-header">
        <span class="guide-badge">步骤 ${stepNum}/5</span>
        <strong class="guide-title">${content.title}</strong>
        <button class="guide-toggle" data-guide-toggle title="收起引导" aria-label="收起新手引导">收起 ▴</button>
      </div>
      <p class="guide-desc">${content.desc}</p>
      <div class="guide-actions">
        <button class="btn btn-primary btn-small" data-guide-action="${content.action.run}" title="执行推荐动作">${content.action.label}</button>
      </div>
    `;
  }
}

window.WorkflowGuide = WorkflowGuide;
