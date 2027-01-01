/**
 * TacticalOverlay - 2D 战术标绘层（打击方案 / BDA 毁伤标记）
 * 使用 Leaflet layerGroup 单独管理，避免与实体标记/攻击动画层冲突。
 */
class TacticalOverlay {
  constructor(map2d) {
    this.map2d = map2d;
    this.planLayer = null;
    this.bdaLayer = null;
    this.planVisible = false;
    this.bdaVisible = false;
  }

  _ensure() {
    if (!this.map2d || !this.map2d.map || typeof L === 'undefined') return false;
    if (!this.planLayer) this.planLayer = L.layerGroup();
    if (!this.bdaLayer) this.bdaLayer = L.layerGroup();
    return true;
  }

  _latlng(x, y) {
    const geo = this.map2d.simToGeo(Number(x) || 0, Number(y) || 0);
    return [geo.lat, geo.lng];
  }

  _entityPos(id, entities, fallback) {
    const e = (entities || []).find(en => en.id === id);
    if (e) return { x: e.x, y: e.y };
    if (fallback) return fallback;
    return null;
  }

  clearPlan() {
    if (this.planLayer) this.planLayer.clearLayers();
    this.planVisible = false;
  }

  clearBda() {
    if (this.bdaLayer) this.bdaLayer.clearLayers();
    this.bdaVisible = false;
  }

  clear() {
    this.clearPlan();
    this.clearBda();
  }

  showPlan(plan, entities = []) {
    if (!this._ensure()) return;
    this.planLayer.clearLayers();
    const sideColor = plan.side === 'blue' ? '#4dabf7' : '#ff6b6b';
    const assignments = plan.assignments || [];
    for (let i = 0; i < assignments.length; i++) {
      const a = assignments[i];
      const targetPos = this._entityPos(a.targetId, entities);
      const shooterPos = this._entityPos(a.shooterId, entities);
      if (targetPos) {
        const tMarker = L.circleMarker(this._latlng(targetPos.x, targetPos.y), {
          radius: 9, color: sideColor, weight: 2, fillColor: sideColor, fillOpacity: 0.18, interactive: false
        });
        tMarker.bindTooltip(`目标 #${i + 1} ${a.targetName || a.targetId} · 期望失能 ${Math.round((a.expectedNeutralization || 0) * 100)}% · ${a.shots || '?'} 发`, { direction: 'top' });
        this.planLayer.addLayer(tMarker);
      }
      const from = a.recommendedPosition && a.needsMove ? a.recommendedPosition : shooterPos;
      if (from && targetPos) {
        const line = L.polyline([this._latlng(from.x, from.y), this._latlng(targetPos.x, targetPos.y)], {
          color: sideColor, weight: 2, opacity: 0.75, dashArray: a.needsMove ? '6 6' : null, interactive: false
        });
        this.planLayer.addLayer(line);
        if (typeof L.polylineDecorator === 'function') {
          try {
            const decorator = L.polylineDecorator(line, {
              patterns: [{ offset: '100%', repeat: 0, symbol: L.Symbol.arrowHead({ pixelSize: 10, polygon: false, pathOptions: { stroke: true, weight: 2, color: sideColor, opacity: 0.85 } }) }]
            });
            this.planLayer.addLayer(decorator);
          } catch (err) { /* 装饰器失败不影响主标绘 */ }
        }
      }
      if (a.recommendedPosition) {
        const pos = L.circleMarker(this._latlng(a.recommendedPosition.x, a.recommendedPosition.y), {
          radius: 6, color: '#ffd166', weight: 2, fillColor: '#ffd166', fillOpacity: 0.25, interactive: false
        });
        pos.bindTooltip(`推荐射击阵位（${a.shooterName || a.shooterId}，掩护 ${Math.round((a.recommendedPosition.cover || 0) * 100)}%）`, { direction: 'top' });
        this.planLayer.addLayer(pos);
      }
    }
    this.planLayer.addTo(this.map2d.map);
    this.planVisible = true;
  }

  showBda(report, entities = []) {
    if (!this._ensure()) return;
    this.bdaLayer.clearLayers();
    const colorMap = { destroyed: '#e5484d', disabled: '#f76b15', severe: '#ffb224', light: '#ffd166', intact: '#30a46c', unknown: '#8b949e' };
    for (const t of report.targets || []) {
      if (t.sideRelation === 'own') continue;
      const pos = this._entityPos(t.id, entities, { x: t.x, y: t.y });
      if (!pos) continue;
      const color = colorMap[t.displayState] || colorMap.unknown;
      const marker = L.circleMarker(this._latlng(pos.x, pos.y), {
        radius: 10, color, weight: 2, fillColor: color, fillOpacity: 0.22, interactive: false
      });
      marker.bindTooltip(`${t.name} · ${t.stateLabel} · 置信度 ${Math.round((t.confidence || 0) * 100)}% · ${t.recommendationReason || ''}`, { direction: 'top' });
      this.bdaLayer.addLayer(marker);
    }
    this.bdaLayer.addTo(this.map2d.map);
    this.bdaVisible = true;
  }

  toggleBda(show, report, entities) {
    if (show) {
      if (report) this.showBda(report, entities);
      else if (this.bdaLayer) this.bdaLayer.addTo(this.map2d.map);
      this.bdaVisible = true;
    } else {
      if (this.bdaLayer && this.map2d?.map) this.map2d.map.removeLayer(this.bdaLayer);
      this.bdaVisible = false;
    }
  }
}

if (typeof window !== 'undefined') window.TacticalOverlay = TacticalOverlay;
