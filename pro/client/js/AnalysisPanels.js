/**
 * AnalysisPanels - 右侧「战场评估 / 打击筹划 / 战后毁伤评估」面板控制器
 * 数据由服务端 command 推送（operationalAssessment / strikePlan / bdaReport），
 * 复用 DockableModules 的浮动/收起机制与全局工业风样式。
 */
class AnalysisPanels {
  constructor(app) {
    this.app = app;
    this.assessment = null;
    this.strikePlan = null;
    this.bdaReport = null;
    this.replaySnapshots = null;
    this.overlay = (typeof TacticalOverlay !== 'undefined' && app.map2d) ? new TacticalOverlay(app.map2d) : null;
    this._lastBdaKey = '';
    this.init();
  }

  esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  $(id) { return document.getElementById(id); }

  init() {
    const sideSel = this.$('analysisSide');
    if (sideSel) sideSel.value = this.app.statusSide || 'red';
    const planSide = this.$('planSide');
    if (planSide) planSide.value = this.app.statusSide || 'red';
    const bdaSide = this.$('bdaSide');
    if (bdaSide) bdaSide.value = this.app.statusSide || 'red';

    this.$('btnRefreshAssessment')?.addEventListener('click', () => this.requestAssessment());
    this.$('btnGeneratePlan')?.addEventListener('click', () => this.requestPlan());
    this.$('btnApplyPlan')?.addEventListener('click', () => this.applyPlan(false));
    this.$('btnApplySelected')?.addEventListener('click', () => this.applyPlan(true));
    this.$('btnRefreshBda')?.addEventListener('click', () => this.requestBda());
    this.$('bdaOverlayToggle')?.addEventListener('change', () => this.toggleBdaOverlay());
    this.$('btnToggleBdaOverlay')?.addEventListener('click', () => this.toggleBdaOverlay());
    this.$('btnExportBdaJson')?.addEventListener('click', () => this.exportBda('json'));
    this.$('btnExportBdaMd')?.addEventListener('click', () => this.exportBda('md'));
    this.$('btnExportBdaCsv')?.addEventListener('click', () => this.exportBda('csv'));

    // 事件委托：方案勾选状态缓存
    this.$('planList')?.addEventListener('change', (e) => {
      if (e.target && e.target.matches('input[data-plan-key]')) {
        // 状态直接读取 DOM，无需额外缓存
      }
    });
  }

  onMessage(type, data) {
    if (type === 'operationalAssessment' && data.assessment) {
      this.assessment = data.assessment;
      this.renderAssessment();
      this.app.addLog?.(`态势评估完成：${data.assessment.side === 'red' ? '红方' : '蓝方'}（${data.assessment.perspective === 'umpire' ? '裁判视角' : '本方视角'}）`, 'info');
    } else if (type === 'strikePlan' && data.plan) {
      this.strikePlan = data.plan;
      this.renderStrikePlan();
      if (this.overlay) this.overlay.showPlan(data.plan, this.app.state?.entities || []);
      this.app.addLog?.(`已生成${data.plan.mode === 'economical' ? '经济' : '决胜'}打击方案：${data.plan.assignments?.length || 0} 个分配，预计消耗 ${data.plan.summary?.totalShots || 0} 发`, 'info');
    } else if (type === 'bdaReport' && data.report) {
      this.bdaReport = data.report;
      this.renderBda();
      if (this.$('bdaOverlayToggle')?.checked && this.overlay) this.overlay.showBda(data.report, this.app.state?.entities || []);
    }
  }

  requestAssessment() {
    const side = this.$('analysisSide')?.value || 'red';
    const perspective = this.$('analysisPerspective')?.value || 'side';
    this.setStatus('assessmentStatus', '正在计算态势评估…');
    this.app.send({ cmd: 'getOperationalAssessment', side, perspective });
  }

  requestPlan() {
    const side = this.$('planSide')?.value || 'red';
    const perspective = this.$('planPerspective')?.value || 'side';
    const mode = this.$('planMode')?.value || 'economical';
    const budgetRaw = this.$('planAmmoBudget')?.value;
    const ammoBudget = budgetRaw !== '' && budgetRaw !== null && Number(budgetRaw) > 0 ? Number(budgetRaw) : undefined;
    this.setStatus('planStatus', '正在生成打击方案…');
    this.app.send({ cmd: 'planStrike', side, perspective, mode, ammoBudget });
  }

  applyPlan(selectedOnly) {
    if (!this.strikePlan) {
      this.setStatus('planStatus', '请先生成打击方案');
      return;
    }
    const selectedKeys = [];
    if (selectedOnly) {
      this.$('planList')?.querySelectorAll('input[data-plan-key]:checked').forEach(cb => selectedKeys.push(cb.dataset.planKey));
      if (selectedKeys.length === 0) {
        this.setStatus('planStatus', '请先勾选至少一个分配');
        return;
      }
    }
    this.app.send({ cmd: 'applyStrikePlan', planId: this.strikePlan.planId, plan: this.strikePlan, selectedKeys: selectedOnly ? selectedKeys : undefined });
    this.setStatus('planStatus', `已下发 ${selectedOnly ? selectedKeys.length : (this.strikePlan.assignments?.length || 0)} 个打击分配`);
  }

  /** 回放模式使用回放文件内的毁伤快照（不依赖实时仿真状态） */
  setReplaySnapshots(snapshots) {
    this.replaySnapshots = snapshots || null;
  }

  requestBda() {
    const side = this.$('bdaSide')?.value || 'red';
    const perspective = this.$('bdaPerspective')?.value || 'side';
    if (this.app.replayActive) {
      const snap = this.replaySnapshots;
      if (snap) {
        const report = perspective === 'umpire' ? (snap.umpire || snap.red) : (snap[side] || snap.red);
        if (report) {
          this.bdaReport = report;
          this.renderBda();
          this.setStatus('bdaStatus', `已加载回放毁伤快照（${side === 'red' ? '红方' : '蓝方'} · ${perspective === 'umpire' ? '裁判' : '本方'}视角）`);
          if (this.$('bdaOverlayToggle')?.checked && this.overlay) this.overlay.showBda(report, this.app.viewEntities?.() || []);
          return;
        }
      }
      this.setStatus('bdaStatus', '该回放不包含毁伤评估快照（旧格式回放），无法在回放模式重建 BDA');
      return;
    }
    this.setStatus('bdaStatus', '正在汇总毁伤评估…');
    this.app.send({ cmd: 'getBdaReport', side, perspective });
  }

  setStatus(id, text) {
    const el = this.$(id);
    if (el) el.textContent = text;
  }

  renderAssessment() {
    const el = this.$('assessmentContent');
    if (!el || !this.assessment) return;
    const a = this.assessment;
    const own = a.own || {};
    const enemy = a.enemy || {};
    const ammoPct = Math.round((own.ammo?.ratio || 0) * 100);
    const threatsHtml = (enemy.threats || []).length ? (enemy.threats || []).map((t, i) => `
      <div class="analysis-row">
        <div class="analysis-row-head">
          <strong>${i + 1}. ${this.esc(t.name)}</strong>
          <span class="badge">${this.esc(t.equipmentType)}</span>
          <span class="analysis-score">威胁 ${t.threatScore}</span>
        </div>
        <div class="analysis-meta">位置 (${t.x}, ${t.y}) · 置信度 ${Math.round((t.confidence || 0) * 100)}%${t.staleSec ? ` · 情报滞后 ${t.staleSec}s` : ''}</div>
        <details class="analysis-explain"><summary>计算依据</summary>
          <div class="analysis-meta">火力 ${t.factors?.firepower} · 射程 ${t.factors?.range}m · 距离 ${t.factors?.distance}m · 价值 ${t.factors?.value} · 目标加成 ${t.factors?.objectiveBonus || 0}</div>
        </details>
      </div>`).join('') : '<div class="analysis-empty">暂无已知敌方接触（需由本方探测获取情报）</div>';

    el.innerHTML = `
      <div class="analysis-grid">
        <div class="analysis-stat"><span>本方有效战力</span><b>${own.effectivePower ?? '-'}</b></div>
        <div class="analysis-stat"><span>敌方估算战力</span><b>${enemy.estimatedPower ?? '-'}</b></div>
        <div class="analysis-stat"><span>战力比</span><b>${a.forceRatio ?? '-'}</b></div>
        <div class="analysis-stat"><span>态势</span><b>${a.advantage === 'own' ? '本方优势' : a.advantage === 'enemy' ? '敌方优势' : '均势'}</b></div>
        <div class="analysis-stat"><span>本方兵力</span><b>${own.aliveCount ?? 0}/${own.unitCount ?? 0}</b></div>
        <div class="analysis-stat"><span>弹药余量</span><b>${own.ammo?.total ?? 0}/${own.ammo?.max ?? 0}（${ammoPct}%）</b></div>
        <div class="analysis-stat"><span>被压制单位</span><b>${own.suppressedCount ?? 0}</b></div>
        <div class="analysis-stat"><span>环境</span><b>${this.esc(a.environment?.weather || '-')} / ${this.esc(a.environment?.timeOfDay || '-')}</b></div>
      </div>
      <div class="analysis-note">${this.esc(a.lanchester?.note || '')}</div>
      ${(own.ammo?.lowUnits || []).length ? `<div class="analysis-warn">低弹药单位：${own.ammo.lowUnits.map(u => `${this.esc(u.name)}(${u.ammo}/${u.ammoMax})`).join('、')}</div>` : ''}
      <div class="analysis-section-title">敌方威胁排序（${enemy.knownCount ?? 0}）</div>
      <div class="analysis-list">${threatsHtml}</div>
    `;
  }

  renderStrikePlan() {
    const el = this.$('planList');
    if (!el || !this.strikePlan) return;
    const p = this.strikePlan;
    const assignments = p.assignments || [];
    const rows = assignments.map((a) => {
      const key = `${a.shooterId}->${a.targetId}`;
      return `
        <tr>
          <td><input type="checkbox" data-plan-key="${this.esc(key)}" checked></td>
          <td>${this.esc(a.shooterName || a.shooterId)}</td>
          <td>${this.esc(a.targetName || a.targetId)}</td>
          <td>${this.esc(a.weapon?.name || a.weapon?.key || '-')}</td>
          <td>${a.shots}</td>
          <td>${Math.round((a.expectedNeutralization || 0) * 100)}%</td>
          <td>${a.needsMove ? '机动至阵位' : '可直射'}${a.roeBlocked ? ' · ROE停火' : ''}</td>
          <td class="analysis-reason">${this.esc(a.reason || '')}</td>
        </tr>`;
    }).join('');
    el.innerHTML = `
      <div class="analysis-note">${this.esc(p.explanation || '')}</div>
      <div class="analysis-grid">
        <div class="analysis-stat"><span>筹划模式</span><b>${p.mode === 'economical' ? '经济（省弹）' : '决胜（强杀伤）'}</b></div>
        <div class="analysis-stat"><span>预计耗弹</span><b>${p.summary?.totalShots ?? 0}</b></div>
        <div class="analysis-stat"><span>覆盖目标</span><b>${p.summary?.targetCount ?? 0}</b></div>
        <div class="analysis-stat"><span>平均期望失能</span><b>${Math.round((p.summary?.averageExpectedNeutralization || 0) * 100)}%</b></div>
        <div class="analysis-stat"><span>求解器</span><b>${this.esc(p.solver?.engine || '-')}·${this.esc(p.solver?.status || '-')}</b></div>
        <div class="analysis-stat"><span>需机动阵位</span><b>${p.summary?.needsMoveCount ?? 0}</b></div>
      </div>
      ${(p.warnings || []).map(w => `<div class="analysis-warn">${this.esc(w)}</div>`).join('')}
      ${assignments.length ? `<div class="analysis-table-wrap"><table class="analysis-table">
        <thead><tr><th>选</th><th>射手</th><th>目标</th><th>武器</th><th>弹耗</th><th>期望</th><th>状态</th><th>依据</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>` : '<div class="analysis-empty">没有生成可用分配（检查情报/射程/视线/弹药/ROE）</div>'}
    `;
  }

  renderBda() {
    const el = this.$('bdaContent');
    if (!el || !this.bdaReport) return;
    const r = this.bdaReport;
    const eff = r.summary?.efficiency || {};
    const ownSide = r.side;
    const ownEff = eff[ownSide] || {};
    const stateLabel = { intact: '完好', light: '轻度', severe: '重度', disabled: '失能', destroyed: '已摧毁', unknown: '未确认' };
    const badge = { intact: 'ok', light: 'warn', severe: 'warn2', disabled: 'warn3', destroyed: 'dead', unknown: 'unknown' };
    const targetsHtml = (r.targets || []).map(t => `
      <div class="bda-target">
        <div class="analysis-row-head">
          <strong>${this.esc(t.name)}</strong>
          <span class="bda-badge ${badge[t.displayState] || 'unknown'}">${this.esc(t.stateLabel || stateLabel[t.displayState] || t.displayState)}</span>
          <span class="analysis-meta">置信度 ${Math.round((t.confidence || 0) * 100)}% · 功能效能 ${t.functionalEffectiveness}%</span>
        </div>
        <div class="analysis-meta">${t.sideRelation === 'own' ? '本方单位' : '敌方目标'} · 位置 (${t.x}, ${t.y}) · ${this.esc(t.recommendationReason || '')}${t.recommendedShots ? ` · 建议再打击 ${t.recommendedShots} 发` : ''}</div>
        ${(t.evidence || []).length ? `<details class="analysis-explain"><summary>证据链（${t.evidence.length}）</summary>
          ${t.evidence.slice(-8).map(ev => `<div class="analysis-evidence">[${Math.round(ev.time || 0)}s] ${this.esc(ev.summary || ev.kind)}${ev.weaponName ? ` · ${this.esc(ev.weaponName)}` : ''}</div>`).join('')}
        </details>` : ''}
      </div>`).join('');
    el.innerHTML = `
      <div class="analysis-grid">
        <div class="analysis-stat"><span>统计范围</span><b>${r.side === 'red' ? '红方' : '蓝方'} · ${r.perspective === 'umpire' ? '裁判视角' : '本方视角'}</b></div>
        <div class="analysis-stat"><span>评估目标</span><b>${r.summary?.targetCounts?.total ?? 0}（未确认 ${r.summary?.targetCounts?.unconfirmed ?? 0}）</b></div>
        <div class="analysis-stat"><span>本方射击</span><b>${ownEff.shots ?? 0} 发</b></div>
        <div class="analysis-stat"><span>命中率</span><b>${ownEff.shots ? Math.round((ownEff.hitRate || 0) * 100) + '%' : '-'}</b></div>
        <div class="analysis-stat"><span>每击杀耗弹</span><b>${ownEff.ammoPerKill ?? '-'}</b></div>
        <div class="analysis-stat"><span>每发伤害</span><b>${ownEff.damagePerAmmo ?? 0}</b></div>
        <div class="analysis-stat"><span>过度击杀</span><b>${r.summary?.overkillCount ?? 0}</b></div>
      </div>
      ${(r.reStrike || []).length ? `<div class="analysis-warn">建议补充打击：${r.reStrike.map(x => `${this.esc(x.targetName)}（${this.esc(x.recommendation)}，${x.recommendedShots} 发）`).join('、')}</div>` : ''}
      <div class="analysis-section-title">目标毁伤评估</div>
      <div class="analysis-list">${targetsHtml || '<div class="analysis-empty">暂无评估目标</div>'}</div>
      <div class="analysis-section-title">关键事件时间线（${(r.timeline || []).length}）</div>
      <div class="analysis-timeline">${(r.timeline || []).slice(-12).map(ev => `
        <button type="button" class="analysis-timeline-item" data-step="${ev.step ?? ''}" title="点击跳转到回放对应帧">
          <span>[${ev.step ?? '?'}] ${Math.round(ev.time || 0)}s</span>
          <span>${this.esc(ev.summary || ev.kind)}</span>
        </button>`).join('') || '<div class="analysis-empty">暂无战斗事件</div>'}</div>
    `;
    el.querySelectorAll('.analysis-timeline-item').forEach(btn => {
      btn.addEventListener('click', () => {
        const step = Number(btn.dataset.step);
        if (Number.isFinite(step) && this.app.jumpToReplayStep) {
          const ok = this.app.jumpToReplayStep(step);
          if (!ok) this.app.addLog?.('时间线跳转仅在回放模式下可用；实时推演可用下方回放条回看', 'info');
        }
      });
    });
  }

  toggleBdaOverlay() {
    const checked = !!this.$('bdaOverlayToggle')?.checked;
    if (!this.overlay) return;
    if (checked && !this.bdaReport) this.requestBda();
    else this.overlay.toggleBda(checked, this.bdaReport, this.app.state?.entities || []);
  }

  exportBda(format) {
    if (!this.bdaReport) {
      this.setStatus('bdaStatus', '暂无毁伤评估报告，请先刷新');
      return;
    }
    const r = this.bdaReport;
    let content = '';
    let mime = 'application/json';
    let ext = 'json';
    if (format === 'json') {
      content = JSON.stringify(r, null, 2);
    } else if (format === 'csv') {
      mime = 'text/csv;charset=utf-8';
      ext = 'csv';
      const header = 'id,name,side,relation,state,confidence,operationalProb,functionalEffectiveness,recommendation,recommendedShots,evidenceCount';
      const rows = (r.targets || []).map(t => [
        t.id, t.name, t.side, t.sideRelation, t.displayState, t.confidence, t.operationalProb,
        t.functionalEffectiveness, t.recommendation, t.recommendedShots, (t.evidence || []).length
      ].map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','));
      content = '\ufeff' + [header, ...rows].join('\n');
    } else {
      mime = 'text/markdown;charset=utf-8';
      ext = 'md';
      const eff = r.summary?.efficiency?.[r.side] || {};
      const lines = [
        `# 战后毁伤评估报告（${r.side === 'red' ? '红方' : '蓝方'}视角 / ${r.perspective === 'umpire' ? '裁判视角' : '本方视角'}）`,
        `- 推演时间：${Math.round(r.time || 0)}s`,
        `- 生成时间：${r.generatedAt}`,
        `- 射击 ${eff.shots || 0} 发 / 命中率 ${Math.round((eff.hitRate || 0) * 100)}% / 每击杀耗弹 ${eff.ammoPerKill ?? '-'} / 过度击杀目标 ${r.summary?.overkillCount ?? 0}`,
        '',
        '## 目标毁伤评估',
        '| 目标 | 阵营 | 状态 | 置信度 | 功能效能 | 建议 | 建议弹量 |',
        '|---|---|---|---|---|---|---|'
      ];
      for (const t of r.targets || []) {
        lines.push(`| ${t.name} | ${t.sideRelation === 'own' ? '本方' : '敌方'} | ${t.stateLabel}（${t.unconfirmed ? '未确认' : '已评估'}） | ${Math.round((t.confidence || 0) * 100)}% | ${t.functionalEffectiveness}% | ${t.recommendationReason || t.recommendation} | ${t.recommendedShots || 0} |`);
      }
      lines.push('', '## 关键事件时间线', ...((r.timeline || []).map(ev => `- [${ev.step ?? '?'}] ${Math.round(ev.time || 0)}s ${ev.summary || ev.kind}`)));
      content = lines.join('\n');
    }
    this.downloadFile(`BDA_${r.side}_${Date.now()}.${ext}`, content, mime);
    this.setStatus('bdaStatus', `已导出 ${ext.toUpperCase()} 毁伤评估报告`);
  }

  downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  clearOverlays() {
    this.overlay?.clear();
  }
}

if (typeof window !== 'undefined') window.AnalysisPanels = AnalysisPanels;
