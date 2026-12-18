/**
 * CoordinateMath - 共享坐标服务
 * 浏览器端挂到 window.CoordinateMath，Node 端通过 require 使用。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.CoordinateMath = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  const SIM_MIN = 0;
  const SIM_MAX = 10000;
  const DEFAULT_LAT_RANGE = 0.09;
  const DEFAULT_LNG_RANGE = 0.11;
  const MIN_AREA_SPAN = 0.0001;
  const DEFAULT_BOUNDS = [[39.4, 115.9], [40.4, 116.9]];

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function isFiniteNumber(value) {
    return Number.isFinite(Number(value));
  }

  function normalizeBounds(bounds) {
    if (!Array.isArray(bounds) || bounds.length !== 2) return null;
    const [a, b] = bounds;
    if (!Array.isArray(a) || !Array.isArray(b)) return null;
    if (!isFiniteNumber(a[0]) || !isFiniteNumber(a[1]) || !isFiniteNumber(b[0]) || !isFiniteNumber(b[1])) {
      return null;
    }
    return [
      [Math.min(a[0], b[0]), Math.min(a[1], b[1])],
      [Math.max(a[0], b[0]), Math.max(a[1], b[1])]
    ];
  }

  function isAreaValid(bounds, minSpan = MIN_AREA_SPAN) {
    const normalized = normalizeBounds(bounds);
    if (!normalized) return false;
    const latSpan = normalized[1][0] - normalized[0][0];
    const lngSpan = normalized[1][1] - normalized[0][1];
    return latSpan >= minSpan && lngSpan >= minSpan;
  }

  function resolveBounds(bounds) {
    return isAreaValid(bounds) ? normalizeBounds(bounds) : DEFAULT_BOUNDS;
  }

  function createTransform(bounds) {
    if (!isAreaValid(bounds)) return null;
    const normalized = normalizeBounds(bounds);
    return {
      latMin: normalized[0][0],
      lngMin: normalized[0][1],
      latRange: normalized[1][0] - normalized[0][0],
      lngRange: normalized[1][1] - normalized[0][1],
      simMin: SIM_MIN,
      simMax: SIM_MAX
    };
  }

  function geoToSim(lat, lng, transform, defaultOrigin) {
    if (!isFiniteNumber(lat) || !isFiniteNumber(lng)) return { x: 0, y: 0 };
    if (transform) {
      if (!transform.latRange || !transform.lngRange) return { x: 0, y: 0 };
      const x = ((lng - transform.lngMin) / transform.lngRange) * SIM_MAX;
      const y = ((lat - transform.latMin) / transform.latRange) * SIM_MAX;
      return {
        x: Math.round(clamp(x, SIM_MIN, SIM_MAX)),
        y: Math.round(clamp(y, SIM_MIN, SIM_MAX))
      };
    }
    const origin = defaultOrigin || { lat: 39.4, lng: 115.9 };
    const x = ((lng - (origin.lng - DEFAULT_LNG_RANGE / 2)) / DEFAULT_LNG_RANGE) * SIM_MAX;
    const y = ((lat - (origin.lat - DEFAULT_LAT_RANGE / 2)) / DEFAULT_LAT_RANGE) * SIM_MAX;
    return {
      x: Math.round(clamp(x, SIM_MIN, SIM_MAX)),
      y: Math.round(clamp(y, SIM_MIN, SIM_MAX))
    };
  }

  function simToGeo(x, y, transform, defaultOrigin) {
    const sx = isFiniteNumber(x) ? Number(x) : 0;
    const sy = isFiniteNumber(y) ? Number(y) : 0;
    if (transform) {
      return {
        lat: transform.latMin + (sy / SIM_MAX) * transform.latRange,
        lng: transform.lngMin + (sx / SIM_MAX) * transform.lngRange
      };
    }
    const origin = defaultOrigin || { lat: 39.4, lng: 115.9 };
    return {
      lat: origin.lat - DEFAULT_LAT_RANGE / 2 + (sy / SIM_MAX) * DEFAULT_LAT_RANGE,
      lng: origin.lng - DEFAULT_LNG_RANGE / 2 + (sx / SIM_MAX) * DEFAULT_LNG_RANGE
    };
  }

  return {
    SIM_MIN,
    SIM_MAX,
    DEFAULT_LAT_RANGE,
    DEFAULT_LNG_RANGE,
    MIN_AREA_SPAN,
    DEFAULT_BOUNDS,
    clamp,
    normalizeBounds,
    isAreaValid,
    resolveBounds,
    createTransform,
    geoToSim,
    simToGeo
  };
});
