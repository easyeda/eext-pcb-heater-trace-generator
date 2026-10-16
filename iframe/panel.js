"use strict";
var edaEsbuildExportName = (() => {
  // src/defaults.ts
  var MATERIALS = {
    cu: {
      preset: "cu",
      labelKey: "heater.material.cu",
      thicknessMm: 0.03,
      resistivity: 0.067,
      specLabel: "250/360/500",
      recommendedProducts: ["pi", "silicone"],
      readonly: true
    },
    sus304: {
      preset: "sus304",
      labelKey: "heater.material.sus304",
      thicknessMm: 0.03,
      resistivity: 0.768,
      specLabel: "250/360/500",
      recommendedProducts: ["pi", "silicone"],
      readonly: true
    },
    fecral: {
      preset: "fecral",
      labelKey: "heater.material.fecral",
      thicknessMm: 0.03,
      resistivity: 1.36,
      specLabel: "378",
      recommendedProducts: ["pi"],
      readonly: true
    },
    brass: {
      preset: "brass",
      labelKey: "heater.material.brass",
      thicknessMm: 0.03,
      resistivity: 0.07,
      specLabel: "250/360/500",
      recommendedProducts: ["pi", "silicone"],
      readonly: true
    },
    constantan: {
      preset: "constantan",
      labelKey: "heater.material.constantan",
      thicknessMm: 0.03,
      resistivity: 0.49,
      specLabel: "-",
      recommendedProducts: ["pi", "silicone"],
      readonly: true
    },
    custom: {
      preset: "custom",
      labelKey: "heater.material.custom",
      thicknessMm: 0.03,
      resistivity: 0.768,
      specLabel: "-",
      recommendedProducts: ["custom"],
      readonly: false
    }
  };
  var DEFAULT_PARAMS = {
    area: {
      x1: 0,
      y1: 0,
      x2: 80,
      y2: 40
    },
    areaShape: {
      kind: "polygon",
      source: "default",
      bounds: {
        left: 0,
        right: 80,
        top: 0,
        bottom: 40,
        width: 80,
        height: 40,
        centerX: 40,
        centerY: 20
      },
      rings: [[
        { x: 0, y: 0 },
        { x: 80, y: 0 },
        { x: 80, y: 40 },
        { x: 0, y: 40 },
        { x: 0, y: 0 }
      ]]
    },
    startPoint: {
      x: -5,
      y: 0
    },
    endPoint: {
      x: -5,
      y: 40
    },
    spacingMode: "auto",
    lineWidthMode: "auto",
    optimizationMode: "resistance",
    traceShapeMode: "gridExpansion",
    lineWidthMm: 1.5,
    manualSpacingMm: 0.8,
    minSpacingMm: 0.5,
    marginMm: 1,
    voltageV: 50,
    targetPowerW: 50,
    productType: "pi",
    materialPreset: "sus304",
    materialThicknessMm: MATERIALS.sus304.thicknessMm,
    materialResistivity: MATERIALS.sus304.resistivity,
    groupCount: 1,
    doubleLayer: false,
    cornerStyle: "arc",
    ambientTemperatureC: 25,
    coolingScene: "natural",
    netName: "30V"
  };
  var FR4_WARNING_TEMPERATURE_C = 105;

  // src/electrical.ts
  var COPPER_TEMPERATURE_COEFFICIENT = 393e-5;
  function resistanceFromPower(voltage, power) {
    return voltage * voltage / power;
  }
  function lineLengthRatio(resistance, thicknessMm, materialResistivity) {
    return resistance * thicknessMm * 1e3 / materialResistivity;
  }
  function targetLineLength(ratio, lineWidthMm, groupCount) {
    return groupCount * groupCount * ratio * lineWidthMm;
  }
  function targetLineLengthFromResistance(params, resistanceOhm) {
    return targetLineLength(
      lineLengthRatio(resistanceOhm, params.materialThicknessMm, params.materialResistivity),
      params.lineWidthMm,
      params.groupCount
    );
  }
  function resistanceFromGeometry(lengthMm, lineWidthMm, thicknessMm, materialResistivity, groupCount) {
    const divisor = 1e3 * lineWidthMm * thicknessMm * Math.max(1, groupCount);
    return materialResistivity * lengthMm / divisor;
  }
  function calculateElectrical(params, route, estimatedTemperatureC) {
    const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
    const generatedLineWidthMm = route.metrics.actualLineWidthMm || params.lineWidthMm;
    const singleLayerResistanceOhm = resistanceFromGeometry(
      route.metrics.singleLayerLengthMm,
      generatedLineWidthMm,
      params.materialThicknessMm,
      params.materialResistivity,
      params.groupCount
    );
    const equivalentResistanceOhm = params.doubleLayer ? singleLayerResistanceOhm / 2 : singleLayerResistanceOhm;
    const temperatureCompensatedResistanceOhm = equivalentResistanceOhm * (1 + COPPER_TEMPERATURE_COEFFICIENT * (estimatedTemperatureC - 25));
    const totalCurrentA = params.voltageV / equivalentResistanceOhm;
    const layerCurrentA = params.doubleLayer ? totalCurrentA / 2 : totalCurrentA;
    const powerW = params.voltageV * totalCurrentA;
    const voltageDropV = totalCurrentA * equivalentResistanceOhm;
    const currentDensityAmm2 = layerCurrentA / (generatedLineWidthMm * params.materialThicknessMm);
    return {
      targetResistanceOhm,
      singleLayerResistanceOhm,
      equivalentResistanceOhm,
      temperatureCompensatedResistanceOhm,
      totalCurrentA,
      layerCurrentA,
      powerW,
      voltageDropV,
      currentDensityAmm2,
      powerErrorRatio: (powerW - params.targetPowerW) / params.targetPowerW
    };
  }
  function heatTransferCoefficient(scene) {
    switch (scene) {
      case "sealed":
        return 5;
      case "forced-air":
        return 25;
      case "natural":
      default:
        return 10;
    }
  }
  function calculateThermal(params, route, powerW) {
    const areaM2 = Math.max(route.metrics.heatingAreaMm2 / 1e6, 1e-6);
    const h = heatTransferCoefficient(params.coolingScene);
    const deltaTemperatureC = powerW / (h * areaM2);
    const workingTemperatureC = params.ambientTemperatureC + deltaTemperatureC;
    return {
      heatTransferCoefficient: h,
      deltaTemperatureC,
      workingTemperatureC,
      temperatureWarning: workingTemperatureC >= FR4_WARNING_TEMPERATURE_C
    };
  }

  // src/minHeap.ts
  var MinHeap = class {
    constructor(compare) {
      this.compare = compare;
    }
    entries = [];
    push(value) {
      let index = this.entries.length;
      this.entries.push(value);
      while (index > 0) {
        const parent = index - 1 >> 1;
        if (this.compare(this.entries[parent], value) <= 0)
          break;
        this.entries[index] = this.entries[parent];
        index = parent;
      }
      this.entries[index] = value;
    }
    pop() {
      const first = this.entries[0];
      const last = this.entries.pop();
      if (this.entries.length > 0 && last !== void 0) {
        let index = 0;
        while (index * 2 + 1 < this.entries.length) {
          let child = index * 2 + 1;
          if (child + 1 < this.entries.length && this.compare(this.entries[child + 1], this.entries[child]) < 0)
            child += 1;
          if (this.compare(last, this.entries[child]) <= 0)
            break;
          this.entries[index] = this.entries[child];
          index = child;
        }
        this.entries[index] = last;
      }
      return first;
    }
  };

  // src/placement.ts
  function withoutInactiveNtcKeepouts(params) {
    return !params.useNtcKeepouts && params.ntcKeepouts?.length ? { ...params, ntcKeepouts: void 0 } : params;
  }
  function pointInsideRing(point, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i];
      const b = ring[j];
      if (a.y > point.y !== b.y > point.y && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) {
        inside = !inside;
      }
    }
    return inside;
  }
  function placementIssues(params) {
    const errors = [];
    const shape = params.areaShape;
    const contains = (point) => Number.isFinite(point.x) && Number.isFinite(point.y) && pointInsideRing(point, shape.rings[0]) && !shape.rings.slice(1).some((ring) => pointInsideRing(point, ring));
    if (params.customPadPositions) {
      if (!params.startPad?.isExisting || !params.endPad?.isExisting)
        errors.push("heater.error.placeTwoPads");
      for (const pad of [params.startPad, params.endPad]) {
        if (pad && !contains(pad.point))
          errors.push("heater.error.customPadOutside");
      }
    }
    if (params.useNtcKeepouts && !params.ntcKeepouts?.length)
      errors.push("heater.error.placeNtcKeepout");
    for (const ntc of params.useNtcKeepouts ? params.ntcKeepouts ?? [] : []) {
      if (![ntc.center.x, ntc.center.y, ntc.widthMm, ntc.heightMm, ntc.clearanceMm].every(Number.isFinite) || ntc.widthMm <= 0 || ntc.heightMm <= 0 || ntc.clearanceMm < 0) {
        errors.push("heater.error.readKeepoutFailed");
        continue;
      }
      const box = ntcBounds(ntc, ntc.clearanceMm);
      for (const pad of [params.startPad, params.endPad]) {
        if (!pad)
          continue;
        const dx = Math.max(box.left - pad.point.x, 0, pad.point.x - box.right);
        const dy = Math.max(box.top - pad.point.y, 0, pad.point.y - box.bottom);
        if (Math.hypot(dx, dy) < padOuterRadius(pad)) {
          errors.push("heater.error.ntcPadOverlap");
          break;
        }
      }
    }
    return [...new Set(errors)];
  }
  function ntcBounds(ntc, expansionMm = 0) {
    return { left: ntc.center.x - ntc.widthMm / 2 - expansionMm, right: ntc.center.x + ntc.widthMm / 2 + expansionMm, top: ntc.center.y - ntc.heightMm / 2 - expansionMm, bottom: ntc.center.y + ntc.heightMm / 2 + expansionMm };
  }
  function withNtcRoutingHole(params, lineWidthMm = params.lineWidthMm, extraClearanceMm = 0) {
    if (!params.useNtcKeepouts || !params.ntcKeepouts?.length)
      return params;
    const boxes = params.ntcKeepouts.map((ntc) => ntcBounds(ntc, ntc.clearanceMm + lineWidthMm / 2 + params.minSpacingMm + extraClearanceMm));
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i];
        const b = boxes[j];
        if (a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top) {
          boxes[i] = { left: Math.min(a.left, b.left), right: Math.max(a.right, b.right), top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom) };
          boxes.splice(j, 1);
          i = -1;
          break;
        }
      }
    }
    const rings = boxes.map((box) => [{ x: box.left, y: box.top }, { x: box.left, y: box.bottom }, { x: box.right, y: box.bottom }, { x: box.right, y: box.top }, { x: box.left, y: box.top }]);
    const areaShape = { ...params.areaShape, rings: [...params.areaShape.rings, ...rings] };
    return { ...params, areaShape };
  }
  function segmentCrossesBox(start, end, box) {
    let low = 0;
    let high = 1;
    for (const [origin, delta, min, max] of [
      [start.x, end.x - start.x, box.left, box.right],
      [start.y, end.y - start.y, box.top, box.bottom]
    ]) {
      if (Math.abs(delta) < 1e-10) {
        if (origin < min || origin > max) {
          return false;
        }
        continue;
      }
      const first = (min - origin) / delta;
      const last = (max - origin) / delta;
      low = Math.max(low, Math.min(first, last));
      high = Math.min(high, Math.max(first, last));
      if (low > high) {
        return false;
      }
    }
    return true;
  }
  function assertNtcClearance(params, route) {
    if (!params.useNtcKeepouts)
      return;
    for (const ntc of params.ntcKeepouts ?? []) {
      const box = ntcBounds(ntc, ntc.clearanceMm + params.minSpacingMm + route.metrics.actualLineWidthMm / 2 - 1e-6);
      if (route.segments.some((segment) => segmentCrossesBox(segment.start, segment.end, box)))
        throw new Error("heater.error.ntcRouteCollision");
    }
  }
  function padOuterRadius(pad) {
    const diameter = pad.keepoutDiameterMm ?? pad.diameterMm ?? 3;
    return diameter / 2 + (pad.isExisting ? 0 : diameter < 2 ? 0.25 : 0.5);
  }
  function gridPlacementMeasurements(params, route) {
    const width = route.metrics.actualLineWidthMm;
    const points = route.segments.flatMap((segment) => [segment.start, segment.end]);
    const bounds = params.areaShape.bounds;
    const edges = [
      Math.min(...points.map((point) => point.x)) - bounds.left - width / 2,
      bounds.right - Math.max(...points.map((point) => point.x)) - width / 2,
      Math.min(...points.map((point) => point.y)) - bounds.top - width / 2,
      bounds.bottom - Math.max(...points.map((point) => point.y)) - width / 2
    ];
    for (const pad of [params.startPad, params.endPad]) {
      if (!pad) {
        continue;
      }
      const radius = padOuterRadius(pad);
      const padEdges = [pad.point.x - bounds.left - radius, bounds.right - pad.point.x - radius, pad.point.y - bounds.top - radius, bounds.bottom - pad.point.y - radius];
      padEdges.forEach((edge, index) => {
        edges[index] = Math.min(edges[index], edge);
      });
    }
    let spacingMm = Number.POSITIVE_INFINITY;
    for (let i = 0; i < route.segments.length; i += 1) {
      for (let j = i + 2; j < route.segments.length; j += 1) {
        const a = route.segments[i];
        const b = route.segments[j];
        if (a.layer !== b.layer) {
          continue;
        }
        for (const [axis, cross2] of [["x", "y"], ["y", "x"]]) {
          if (Math.abs(a.start[cross2] - a.end[cross2]) > 1e-6 || Math.abs(b.start[cross2] - b.end[cross2]) > 1e-6) {
            continue;
          }
          const overlap = Math.min(Math.max(a.start[axis], a.end[axis]), Math.max(b.start[axis], b.end[axis])) - Math.max(Math.min(a.start[axis], a.end[axis]), Math.min(b.start[axis], b.end[axis]));
          const separation = Math.abs(a.start[cross2] - b.start[cross2]);
          if (overlap > 1e-6 && separation > 1e-6) {
            spacingMm = Math.min(spacingMm, separation - width);
          }
        }
      }
    }
    return { edges, spacingMm };
  }
  function assertGridPlacementInvariants(params, route) {
    if (params.traceShapeMode !== "gridExpansion" || !params.customPadPositions && !params.useNtcKeepouts) {
      return;
    }
    const { edges, spacingMm } = gridPlacementMeasurements(params, route);
    if (Math.max(...edges) - Math.min(...edges) > 1e-3 || spacingMm + 1e-3 < route.metrics.wireSpacingMm) {
      throw new Error("heater.error.gridPlacementConflict");
    }
  }

  // src/padClearance.ts
  var distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  function pointSegmentDistance(point, a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length2 = dx * dx + dy * dy;
    const t2 = length2 > 1e-12 ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length2)) : 0;
    return Math.hypot(point.x - a.x - t2 * dx, point.y - a.y - t2 * dy);
  }
  function connectionSegments(segments, pad, atStart, width, spacing) {
    const allowed = /* @__PURE__ */ new Set();
    const first = atStart ? segments[0]?.start : segments[segments.length - 1]?.end;
    const copperRadius = padOuterRadius(pad) + width / 2;
    if (!first || distance(first, pad.point) > copperRadius + 1e-3)
      return allowed;
    for (let offset = 0; offset < segments.length; offset += 1) {
      const index = atStart ? offset : segments.length - 1 - offset;
      const segment = segments[index];
      const start = atStart ? segment.start : segment.end;
      const end = atStart ? segment.end : segment.start;
      if (distance(end, pad.point) + 1e-6 < distance(start, pad.point))
        break;
      allowed.add(index);
      if (distance(end, pad.point) >= copperRadius + spacing - 1e-6)
        break;
    }
    return allowed;
  }
  function segmentsFromPoints(points) {
    return points.slice(1).map((end, index) => ({ start: points[index], end, layer: "top", role: "heater" }));
  }
  function separateSerpentinePadCopper(points, params) {
    if (params.traceShapeMode !== "serpentine" && params.traceShapeMode !== "auto")
      return points;
    const result = points.map((point) => ({ ...point }));
    const bounds = params.areaShape.bounds;
    for (const [pad, atStart] of [[params.startPad, true], [params.endPad, false]]) {
      if (!pad)
        continue;
      const segments = segmentsFromPoints(result);
      const allowed = connectionSegments(segments, pad, atStart, params.lineWidthMm, params.minSpacingMm);
      const radius = padOuterRadius(pad) + params.lineWidthMm / 2 + params.minSpacingMm;
      const sides = [
        { axis: "x", increasing: true, edgeDistance: pad.point.x - bounds.left },
        { axis: "x", increasing: false, edgeDistance: bounds.right - pad.point.x },
        { axis: "y", increasing: true, edgeDistance: pad.point.y - bounds.top },
        { axis: "y", increasing: false, edgeDistance: bounds.bottom - pad.point.y }
      ];
      const side = sides.sort((a, b) => a.edgeDistance - b.edgeDistance)[0];
      const boundary = pad.point[side.axis] + (side.increasing ? radius : -radius);
      for (let index = 0; index < segments.length; index += 1) {
        if (allowed.has(index) || pointSegmentDistance(pad.point, result[index], result[index + 1]) >= radius - 1e-6)
          continue;
        for (const pointIndex of [index, index + 1]) {
          if (pointIndex === 0 || pointIndex === result.length - 1)
            continue;
          result[pointIndex][side.axis] = side.increasing ? Math.max(result[pointIndex][side.axis], boundary) : Math.min(result[pointIndex][side.axis], boundary);
        }
      }
    }
    return result;
  }
  function serpentinePadCopperSpacing(params, route) {
    let minimum = Infinity;
    for (const [pad, atStart] of [[params.startPad, true], [params.endPad, false]]) {
      if (!pad)
        continue;
      const allowed = connectionSegments(route.segments, pad, atStart, route.metrics.actualLineWidthMm, params.minSpacingMm);
      for (const [index, segment] of route.segments.entries()) {
        if (!allowed.has(index))
          minimum = Math.min(minimum, pointSegmentDistance(pad.point, segment.start, segment.end) - padOuterRadius(pad) - route.metrics.actualLineWidthMm / 2);
      }
    }
    return minimum;
  }
  function assertSerpentinePadClearance(params, route) {
    if ((params.traceShapeMode === "serpentine" || params.traceShapeMode === "auto") && serpentinePadCopperSpacing(params, route) + 1e-3 < params.minSpacingMm) {
      throw new Error("heater.error.padRouteCollision");
    }
  }

  // src/routeClearance.ts
  var EPS = 1e-6;
  var distance2 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  var cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  var spacingCache = /* @__PURE__ */ new WeakMap();
  function matchesSnapshot(segments, snapshot) {
    if (snapshot.length !== segments.length * 5)
      return false;
    for (let i = 0; i < segments.length; i += 1) {
      const segment = segments[i];
      const offset = i * 5;
      if (snapshot[offset] !== segment.start.x || snapshot[offset + 1] !== segment.start.y || snapshot[offset + 2] !== segment.end.x || snapshot[offset + 3] !== segment.end.y || snapshot[offset + 4] !== (segment.layer === "top" ? 0 : 1)) {
        return false;
      }
    }
    return true;
  }
  function pointSegmentDistance2(p, a, b) {
    const length2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
    const t2 = length2 > EPS ** 2 ? Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / length2)) : 0;
    return distance2(p, { x: a.x + t2 * (b.x - a.x), y: a.y + t2 * (b.y - a.y) });
  }
  function segmentDistance(a, b) {
    if (cross(a.start, a.end, b.start) * cross(a.start, a.end, b.end) < 0 && cross(b.start, b.end, a.start) * cross(b.start, b.end, a.end) < 0) {
      return 0;
    }
    return Math.min(pointSegmentDistance2(a.start, b.start, b.end), pointSegmentDistance2(a.end, b.start, b.end), pointSegmentDistance2(b.start, a.start, a.end), pointSegmentDistance2(b.end, a.start, a.end));
  }
  function inspectRouteSpacing(segments, widthMm, requiredSpacingMm) {
    const cached = spacingCache.get(segments);
    if (cached && cached.widthMm === widthMm && cached.requiredSpacingMm === requiredSpacingMm && matchesSnapshot(segments, cached.snapshot))
      return { ...cached.result, pair: cached.result.pair?.slice() };
    const turns = [0];
    const breaks = [0];
    for (let i = 1; i < segments.length; i += 1) {
      const a = segments[i - 1];
      const b = segments[i];
      const connected = a.layer === b.layer && distance2(a.end, b.start) < EPS;
      const angle = Math.atan2(a.end.y - a.start.y, a.end.x - a.start.x) - Math.atan2(b.end.y - b.start.y, b.end.x - b.start.x);
      turns[i] = turns[i - 1] + Math.abs(Math.atan2(Math.sin(angle), Math.cos(angle)));
      breaks[i] = breaks[i - 1] + (connected ? 0 : 1);
    }
    let minimum = Number.POSITIVE_INFINITY;
    let pair;
    const clearance = Math.max(EPS, widthMm + requiredSpacingMm);
    const boxes = segments.map((segment) => ({ minX: Math.min(segment.start.x, segment.end.x), maxX: Math.max(segment.start.x, segment.end.x), minY: Math.min(segment.start.y, segment.end.y), maxY: Math.max(segment.start.y, segment.end.y) }));
    const compare = (i, j) => {
      if (segments[i].layer !== segments[j].layer || breaks[j] === breaks[i] && turns[j] - turns[i] < Math.PI - EPS) {
        return;
      }
      const a = boxes[i];
      const b = boxes[j];
      const dx = Math.max(0, a.minX - b.maxX, b.minX - a.maxX);
      const dy = Math.max(0, a.minY - b.maxY, b.minY - a.maxY);
      if (dx * dx + dy * dy > (clearance + EPS) ** 2)
        return;
      const spacing = segmentDistance(segments[i], segments[j]) - widthMm;
      if (spacing < minimum) {
        minimum = spacing;
        pair = [i, j];
      }
    };
    if (segments.length < 256) {
      for (let i = 0; i < segments.length; i += 1) {
        for (let j = i + 1; j < segments.length; j += 1)
          compare(i, j);
      }
    } else {
      const buckets = /* @__PURE__ */ new Map();
      const longSegments = [];
      for (let j = 0; j < segments.length; j += 1) {
        const box = boxes[j];
        const left = Math.floor((box.minX - clearance - EPS) / clearance);
        const right = Math.floor((box.maxX + clearance + EPS) / clearance);
        const top = Math.floor((box.minY - clearance - EPS) / clearance);
        const bottom = Math.floor((box.maxY + clearance + EPS) / clearance);
        const large = (right - left + 1) * (bottom - top + 1) > 256;
        if (large) {
          for (let i = 0; i < j; i += 1)
            compare(i, j);
        } else {
          const seen = /* @__PURE__ */ new Set();
          for (let x = left; x <= right; x += 1) {
            for (let y = top; y <= bottom; y += 1) {
              for (const i of buckets.get(`${segments[j].layer}:${x},${y}`) ?? []) {
                if (!seen.has(i)) {
                  seen.add(i);
                  compare(i, j);
                }
              }
            }
          }
          for (const i of longSegments)
            compare(i, j);
        }
        if (large) {
          longSegments.push(j);
          continue;
        }
        for (let x = Math.floor(box.minX / clearance); x <= Math.floor(box.maxX / clearance); x += 1) {
          for (let y = Math.floor(box.minY / clearance); y <= Math.floor(box.maxY / clearance); y += 1) {
            const key = `${segments[j].layer}:${x},${y}`;
            const bucket = buckets.get(key);
            if (bucket)
              bucket.push(j);
            else
              buckets.set(key, [j]);
          }
        }
      }
    }
    const result = { spacingMm: minimum, pair };
    const snapshot = new Float64Array(segments.length * 5);
    segments.forEach((segment, index) => {
      snapshot.set([segment.start.x, segment.start.y, segment.end.x, segment.end.y, segment.layer === "top" ? 0 : 1], index * 5);
    });
    spacingCache.set(segments, { widthMm, requiredSpacingMm, snapshot, result });
    return { ...result, pair: pair?.slice() };
  }
  function routeCopperSpacing(segments, widthMm, requiredSpacingMm) {
    return inspectRouteSpacing(segments, widthMm, requiredSpacingMm).spacingMm;
  }
  function assertRouteClearance(segments, widthMm, spacingMm) {
    const result = inspectRouteSpacing(segments, widthMm, spacingMm);
    if (result.spacingMm + 1e-3 < spacingMm) {
      console.error("[Heater]", "Route copper clearance failed", JSON.stringify({ ...result, widthMm, requiredSpacingMm: spacingMm, segments: result.pair?.map((index) => segments[index]) }));
      throw new Error("heater.error.routeOverlap");
    }
  }

  // src/geometry.ts
  var EPS2 = 1e-6;
  var BOUNDARY_EPS = 0.01;
  var AREA_PRIORITY_LINE_WIDTHS_MM = [1, 1.5, 2, 2.5, 3];
  var DEFAULT_PAD_DIAMETER_MM = 3;
  var PAD_RING_LINE_WIDTH_MM = 0.5;
  var NARROW_PAD_RING_LINE_WIDTH_MM = 0.25;
  var NARROW_PAD_DIAMETER_THRESHOLD_MM = 2;
  var PREFERRED_WIDTH_TO_SPACING_RATIO = 1.1;
  var FALLBACK_WIDTH_TO_SPACING_RATIO = 1.2;
  var ASTAR_CONNECTOR_ENABLED = true;
  var ASTAR_PROFILE_ENABLED = true;
  var SERPENTINE_ARC_MAX_STEP_RAD = Math.PI / 14;
  var SERPENTINE_ARC_MIN_RADIUS_MM = 0.15;
  var astarProfileStats = {
    calls: 0,
    success: 0,
    fail: 0,
    skipped: 0,
    ms: 0
  };
  function resetAStarProfileStats() {
    astarProfileStats.calls = 0;
    astarProfileStats.success = 0;
    astarProfileStats.fail = 0;
    astarProfileStats.skipped = 0;
    astarProfileStats.ms = 0;
  }
  function logAStarProfileStats(context) {
    if (!ASTAR_PROFILE_ENABLED) {
      return;
    }
    console.warn("[heater-profile]", "geometry.astar:summary", {
      context,
      enabled: ASTAR_CONNECTOR_ENABLED,
      calls: astarProfileStats.calls,
      success: astarProfileStats.success,
      fail: astarProfileStats.fail,
      skipped: astarProfileStats.skipped,
      ms: Math.round(astarProfileStats.ms)
    });
  }
  function normalizeBounds(area) {
    return boundsFromPoints([
      { x: area.x1, y: area.y1 },
      { x: area.x2, y: area.y2 }
    ]);
  }
  function boundsFromPoints(points) {
    const xs = points.map((point) => point.x);
    const ys = points.map((point) => point.y);
    const left = Math.min(...xs);
    const right = Math.max(...xs);
    const top = Math.min(...ys);
    const bottom = Math.max(...ys);
    const width = right - left;
    const height = bottom - top;
    return {
      left,
      right,
      top,
      bottom,
      width,
      height,
      centerX: left + width / 2,
      centerY: top + height / 2
    };
  }
  function rectToAreaShape(area, source = "manual") {
    const bounds = normalizeBounds(area);
    return {
      kind: "polygon",
      source,
      bounds,
      rings: [[
        { x: bounds.left, y: bounds.top },
        { x: bounds.right, y: bounds.top },
        { x: bounds.right, y: bounds.bottom },
        { x: bounds.left, y: bounds.bottom },
        { x: bounds.left, y: bounds.top }
      ]]
    };
  }
  function areaShapeFromRing(ring, source = "selected") {
    const closed = closeRing(cleanRing(ring));
    return {
      kind: "polygon",
      source,
      bounds: boundsFromPoints(closed),
      rings: [closed]
    };
  }
  function effectiveBounds(params) {
    const bounds = params.areaShape?.bounds ?? normalizeBounds(params.area);
    const inset = routingInset(params);
    const left = bounds.left + inset;
    const right = bounds.right - inset;
    const top = bounds.top + inset;
    const bottom = bounds.bottom - inset;
    const width = right - left;
    const height = bottom - top;
    return {
      left,
      right,
      top,
      bottom,
      width,
      height,
      centerX: left + width / 2,
      centerY: top + height / 2
    };
  }
  function distance3(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }
  function segmentLength(segment) {
    return distance3(segment.start, segment.end);
  }
  function polygonArea(points) {
    let sum = 0;
    for (let index = 0; index < points.length; index += 1) {
      const current = points[index];
      const next = points[(index + 1) % points.length];
      sum += current.x * next.y - next.x * current.y;
    }
    return sum / 2;
  }
  function heatingAreaMm2(shape) {
    if (shape.rings.length === 0) {
      return 0;
    }
    const [outer, ...holes] = shape.rings;
    const outerArea = Math.abs(polygonArea(outer));
    const holeArea = holes.reduce((sum, ring) => sum + Math.abs(polygonArea(ring)), 0);
    return Math.max(0, outerArea - holeArea);
  }
  function cleanRing(points) {
    const cleaned = [];
    for (const point of points) {
      const last = cleaned[cleaned.length - 1];
      if (!last || distance3(last, point) > EPS2) {
        cleaned.push({ ...point });
      }
    }
    return cleaned;
  }
  function closeRing(points) {
    if (points.length === 0) {
      return points;
    }
    const first = points[0];
    const last = points[points.length - 1];
    if (distance3(first, last) <= EPS2) {
      return points;
    }
    return [...points, { ...first }];
  }
  function toScanPoint(point, orientation2) {
    return orientation2 === "horizontal" ? { ...point } : { x: point.y, y: point.x };
  }
  function fromScanPoint(point, orientation2) {
    return orientation2 === "horizontal" ? { ...point } : { x: point.y, y: point.x };
  }
  function toScanShape(shape, orientation2) {
    const rings = shape.rings.map((ring) => ring.map((point) => toScanPoint(point, orientation2)));
    const points = rings.flat();
    return {
      kind: "polygon",
      source: shape.source,
      rings,
      bounds: boundsFromPoints(points)
    };
  }
  function pointInRing(point, ring) {
    let inside = false;
    for (let index = 0, previousIndex = ring.length - 1; index < ring.length; previousIndex = index, index += 1) {
      const current = ring[index];
      const previous = ring[previousIndex];
      const intersects = current.y > point.y !== previous.y > point.y && point.x < (previous.x - current.x) * (point.y - current.y) / (previous.y - current.y + EPS2) + current.x;
      if (intersects) {
        inside = !inside;
      }
    }
    return inside;
  }
  function pointInShape(shape, point) {
    let inside = false;
    for (const ring of shape.rings) {
      if (pointInRing(point, ring)) {
        inside = !inside;
      }
    }
    return inside;
  }
  function pointOnShapeBoundary(shape, point) {
    return shape.rings.some(
      (ring) => ring.slice(1).some((ringPoint, index) => pointToSegmentDistance(point, ring[index], ringPoint) <= BOUNDARY_EPS)
    );
  }
  function pointInShapeOrBoundary(shape, point) {
    return pointInShape(shape, point) || pointOnShapeBoundary(shape, point);
  }
  function segmentInsideShape(shape, start, end) {
    const steps = Math.max(4, Math.ceil(distance3(start, end) / 1.5));
    for (let index = 0; index <= steps; index += 1) {
      const ratio = index / steps;
      const point = {
        x: start.x + (end.x - start.x) * ratio,
        y: start.y + (end.y - start.y) * ratio
      };
      if (!pointInShapeOrBoundary(shape, point)) {
        return false;
      }
    }
    return true;
  }
  function pointToSegmentDistance(point, start, end) {
    const lengthSquared = (end.x - start.x) ** 2 + (end.y - start.y) ** 2;
    if (lengthSquared <= EPS2) {
      return distance3(point, start);
    }
    const t2 = Math.max(0, Math.min(1, ((point.x - start.x) * (end.x - start.x) + (point.y - start.y) * (end.y - start.y)) / lengthSquared));
    return distance3(point, {
      x: start.x + t2 * (end.x - start.x),
      y: start.y + t2 * (end.y - start.y)
    });
  }
  function closestPointOnSegment(point, start, end) {
    const lengthSquared = (end.x - start.x) ** 2 + (end.y - start.y) ** 2;
    if (lengthSquared <= EPS2) {
      return { ...start };
    }
    const t2 = Math.max(0, Math.min(1, ((point.x - start.x) * (end.x - start.x) + (point.y - start.y) * (end.y - start.y)) / lengthSquared));
    return {
      x: start.x + t2 * (end.x - start.x),
      y: start.y + t2 * (end.y - start.y)
    };
  }
  function nearestPointOnShapeBoundary(shape, point) {
    let nearest = { ...point };
    let nearestDistance = Number.POSITIVE_INFINITY;
    for (const ring of shape.rings) {
      for (let index = 0; index < ring.length - 1; index += 1) {
        const candidate = closestPointOnSegment(point, ring[index], ring[index + 1]);
        const candidateDistance = distance3(point, candidate);
        if (candidateDistance < nearestDistance) {
          nearest = candidate;
          nearestDistance = candidateDistance;
        }
      }
    }
    return { point: nearest, distanceMm: nearestDistance };
  }
  function normalizeRoutingPoint(shape, params, point) {
    if (pointInShapeOrBoundary(shape, point)) {
      return point;
    }
    const nearest = nearestPointOnShapeBoundary(shape, point);
    const toleranceMm = Math.max(leadChannelWidth(params) * 2, params.lineWidthMm * 8 + params.minSpacingMm * 2);
    return nearest.distanceMm <= toleranceMm ? nearest.point : point;
  }
  function normalizeRoutingParams(params) {
    const shape = params.areaShape ?? rectToAreaShape(params.area);
    const lineWidthParams = {
      ...params,
      lineWidthMode: "fixed",
      lineWidthMm: selectedLineWidthMm(params)
    };
    return {
      ...lineWidthParams,
      startPoint: normalizeRoutingPoint(shape, lineWidthParams, params.startPoint),
      endPoint: normalizeRoutingPoint(shape, lineWidthParams, params.endPoint)
    };
  }
  function orientation(a, b, c) {
    const value = (b.y - a.y) * (c.x - b.x) - (b.x - a.x) * (c.y - b.y);
    if (Math.abs(value) <= EPS2) {
      return 0;
    }
    return value > 0 ? 1 : 2;
  }
  function onSegment(a, b, c) {
    return b.x <= Math.max(a.x, c.x) + EPS2 && b.x + EPS2 >= Math.min(a.x, c.x) && b.y <= Math.max(a.y, c.y) + EPS2 && b.y + EPS2 >= Math.min(a.y, c.y);
  }
  function segmentsIntersect(aStart, aEnd, bStart, bEnd) {
    const o1 = orientation(aStart, aEnd, bStart);
    const o2 = orientation(aStart, aEnd, bEnd);
    const o3 = orientation(bStart, bEnd, aStart);
    const o4 = orientation(bStart, bEnd, aEnd);
    if (o1 !== o2 && o3 !== o4) {
      return true;
    }
    return o1 === 0 && onSegment(aStart, bStart, aEnd) || o2 === 0 && onSegment(aStart, bEnd, aEnd) || o3 === 0 && onSegment(bStart, aStart, bEnd) || o4 === 0 && onSegment(bStart, aEnd, bEnd);
  }
  function segmentToSegmentDistance(aStart, aEnd, bStart, bEnd) {
    if (segmentsIntersect(aStart, aEnd, bStart, bEnd)) {
      return 0;
    }
    return Math.min(
      pointToSegmentDistance(aStart, bStart, bEnd),
      pointToSegmentDistance(aEnd, bStart, bEnd),
      pointToSegmentDistance(bStart, aStart, aEnd),
      pointToSegmentDistance(bEnd, aStart, aEnd)
    );
  }
  function occupiedSegments(points) {
    const segments = [];
    for (let index = 1; index < points.length; index += 1) {
      if (distance3(points[index - 1], points[index]) > EPS2) {
        segments.push({ start: points[index - 1], end: points[index], layer: "top", role: "heater" });
      }
    }
    return segments;
  }
  function padKeepouts(params, shape, projectionDepthMm = 0) {
    return [];
  }
  function padProjectionInwardDistanceMm(keepout, y) {
    if (keepout.projectionSide === "top") {
      return y - keepout.center.y;
    }
    if (keepout.projectionSide === "bottom") {
      return keepout.center.y - y;
    }
    return void 0;
  }
  function padKeepoutBlockedHalfWidthMm(keepout, y) {
    const dy = Math.abs(y - keepout.center.y);
    if (dy < keepout.radiusMm) {
      return Math.sqrt(Math.max(0, keepout.radiusMm ** 2 - dy ** 2)) + (keepout.endCapMarginMm ?? 0);
    }
    const inwardDistance = padProjectionInwardDistanceMm(keepout, y);
    if (inwardDistance !== void 0 && inwardDistance >= -EPS2 && inwardDistance <= (keepout.projectionDepthMm ?? 0) + EPS2) {
      return keepout.radiusMm + (keepout.endCapMarginMm ?? 0);
    }
    return void 0;
  }
  function pointInsidePadKeepout(point, keepout, allowedTouchPoints = []) {
    if (allowedTouchPoints.some((allowed) => distance3(point, allowed) <= EPS2)) {
      return false;
    }
    const halfWidth = padKeepoutBlockedHalfWidthMm(keepout, point.y);
    return halfWidth !== void 0 && Math.abs(point.x - keepout.center.x) < halfWidth - EPS2;
  }
  function segmentIntersectsPadKeepout(start, end, keepout, allowedTouchPoints = []) {
    const touchesAllowedPad = allowedTouchPoints.some(
      (allowed) => distance3(allowed, keepout.center) <= EPS2 && (distance3(start, allowed) <= EPS2 || distance3(end, allowed) <= EPS2)
    );
    if (touchesAllowedPad) {
      return false;
    }
    if (segmentParallelToSide(start, end, "top")) {
      const halfWidth = padKeepoutBlockedHalfWidthMm(keepout, start.y);
      if (halfWidth !== void 0) {
        const minX = Math.min(start.x, end.x);
        const maxX = Math.max(start.x, end.x);
        return maxX > keepout.center.x - halfWidth + EPS2 && minX < keepout.center.x + halfWidth - EPS2;
      }
    }
    if (segmentParallelToSide(start, end, "left")) {
      const minY = Math.min(start.y, end.y);
      const maxY = Math.max(start.y, end.y);
      const xDistance = Math.abs(start.x - keepout.center.x);
      if (xDistance < keepout.radiusMm - EPS2) {
        const circleDy = Math.sqrt(Math.max(0, keepout.radiusMm ** 2 - xDistance ** 2));
        if (maxY > keepout.center.y - circleDy + EPS2 && minY < keepout.center.y + circleDy - EPS2) {
          return true;
        }
      }
      if (keepout.projectionSide === "top" || keepout.projectionSide === "bottom") {
        const projectionDepthMm = keepout.projectionDepthMm ?? 0;
        const projectionMinY = keepout.projectionSide === "top" ? keepout.center.y : keepout.center.y - projectionDepthMm;
        const projectionMaxY = keepout.projectionSide === "top" ? keepout.center.y + projectionDepthMm : keepout.center.y;
        if (xDistance < keepout.radiusMm - EPS2 && maxY > projectionMinY + EPS2 && minY < projectionMaxY - EPS2) {
          return true;
        }
      }
    }
    return pointToSegmentDistance(keepout.center, start, end) < keepout.radiusMm - EPS2;
  }
  function pathBlockedByPadKeepouts(path, keepouts, allowedTouchPoints = []) {
    for (let index = 1; index < path.length; index += 1) {
      const start = path[index - 1];
      const end = path[index];
      if (keepouts.some(
        (keepout) => pointInsidePadKeepout(start, keepout, allowedTouchPoints) || pointInsidePadKeepout(end, keepout, allowedTouchPoints) || segmentIntersectsPadKeepout(start, end, keepout, allowedTouchPoints)
      )) {
        return true;
      }
    }
    return false;
  }
  function pointBlockedByOccupied(point, occupied, params, start, end) {
    if (distance3(point, start) <= params.lineWidthMm || distance3(point, end) <= params.lineWidthMm) {
      return false;
    }
    const clearance = centerlineClearanceMm(params);
    return occupied.some((segment) => pointToSegmentDistance(point, segment.start, segment.end) < clearance);
  }
  function occupiedSegmentsNearPoint(occupied, clearance) {
    if (occupied.length < 16)
      return () => occupied;
    const buckets = /* @__PURE__ */ new Map();
    const longSegments = [];
    for (const segment of occupied) {
      const left = Math.floor((Math.min(segment.start.x, segment.end.x) - clearance) / clearance);
      const right = Math.floor((Math.max(segment.start.x, segment.end.x) + clearance) / clearance);
      const top = Math.floor((Math.min(segment.start.y, segment.end.y) - clearance) / clearance);
      const bottom = Math.floor((Math.max(segment.start.y, segment.end.y) + clearance) / clearance);
      if ((right - left + 1) * (bottom - top + 1) > 256) {
        longSegments.push(segment);
        continue;
      }
      for (let x = left; x <= right; x += 1) {
        for (let y = top; y <= bottom; y += 1) {
          const key = `${x},${y}`;
          const bucket = buckets.get(key);
          if (bucket)
            bucket.push(segment);
          else
            buckets.set(key, [segment]);
        }
      }
    }
    return (point) => {
      const nearby = buckets.get(`${Math.floor(point.x / clearance)},${Math.floor(point.y / clearance)}`) ?? [];
      return longSegments.length ? [...nearby, ...longSegments] : nearby;
    };
  }
  function segmentTouchesPoint(segment, point) {
    return distance3(segment.start, point) <= EPS2 || distance3(segment.end, point) <= EPS2;
  }
  function pathBlockedByOccupied(path, occupied, params, allowedTouchPoints = []) {
    const clearance = centerlineClearanceMm(params);
    for (let index = 1; index < path.length; index += 1) {
      const start = path[index - 1];
      const end = path[index];
      if (occupied.some((segment) => {
        const touchesAllowedPoint = allowedTouchPoints.some(
          (point) => segmentTouchesPoint(segment, point) && (distance3(start, point) <= EPS2 || distance3(end, point) <= EPS2)
        );
        return !touchesAllowedPoint && segmentToSegmentDistance(start, end, segment.start, segment.end) < clearance;
      })) {
        return true;
      }
    }
    return false;
  }
  function subtractBlockedRange(intervals, blockStartX, blockEndX) {
    const next = [];
    for (const interval of intervals) {
      if (blockEndX <= interval.startX + EPS2 || blockStartX >= interval.endX - EPS2) {
        next.push(interval);
        continue;
      }
      if (blockStartX - interval.startX > EPS2) {
        next.push({ ...interval, endX: Math.min(blockStartX, interval.endX) });
      }
      if (interval.endX - blockEndX > EPS2) {
        next.push({ ...interval, startX: Math.max(blockEndX, interval.startX) });
      }
    }
    return next;
  }
  function applyPadKeepoutsToIntervals(intervals, y, keepouts = []) {
    let next = intervals;
    for (const keepout of keepouts) {
      const dx = padKeepoutBlockedHalfWidthMm(keepout, y);
      if (dx === void 0) {
        continue;
      }
      next = subtractBlockedRange(next, keepout.center.x - dx, keepout.center.x + dx);
    }
    return next;
  }
  function applyEdgePadKeepoutsToIntervals(intervals, y, side, keepouts = []) {
    let next = intervals;
    for (const keepout of keepouts) {
      const dx = padKeepoutBlockedHalfWidthMm(keepout, y);
      if (dx === void 0) {
        continue;
      }
      const blockStartX = keepout.center.x - dx;
      const blockEndX = keepout.center.x + dx;
      next = next.map((interval) => {
        if (blockEndX <= interval.startX + EPS2 || blockStartX >= interval.endX - EPS2) {
          return interval;
        }
        return side === "left" ? { ...interval, startX: Math.max(interval.startX, blockEndX) } : { ...interval, endX: Math.min(interval.endX, blockStartX) };
      }).filter((interval) => interval.endX - interval.startX > EPS2);
    }
    return next;
  }
  function scanIntervalsAtY(shape, y, inset, reserve, pitchOverrideMm, keepouts, edgeKeepoutSide, _centerWithinUsableWidth = false) {
    const xs = [];
    for (const ring of shape.rings) {
      for (let index = 0; index < ring.length - 1; index += 1) {
        const start = ring[index];
        const end = ring[index + 1];
        if (start.y > y === end.y > y) {
          continue;
        }
        const x = start.x + (y - start.y) * (end.x - start.x) / (end.y - start.y);
        xs.push(x);
      }
    }
    xs.sort((a, b) => a - b);
    const intervals = [];
    const fixedStep = pitchOverrideMm && pitchOverrideMm > EPS2 ? pitchOverrideMm : void 0;
    for (let index = 0; index + 1 < xs.length; index += 2) {
      const baseStartX = xs[index] + inset;
      const baseEndX = xs[index + 1] - inset;
      const startX = reserve?.intervalSide === "left" ? Math.max(baseStartX, fixedStep && reserve.lineMm !== void 0 ? reserve.lineMm + fixedStep : baseStartX + reserve.widthMm) : baseStartX;
      const endX = reserve?.intervalSide === "right" ? Math.min(baseEndX, fixedStep && reserve.lineMm !== void 0 ? reserve.lineMm - fixedStep : baseEndX - reserve.widthMm) : baseEndX;
      if (endX - startX > EPS2) {
        intervals.push({ y, startX, endX });
      }
    }
    if (edgeKeepoutSide) {
      return applyEdgePadKeepoutsToIntervals(intervals, y, edgeKeepoutSide, keepouts);
    }
    return applyPadKeepoutsToIntervals(intervals, y, keepouts);
  }
  function scanRows(shape, count, inset, reserve, pitchOverrideMm, keepouts, edgeKeepoutSide) {
    const baseCrossMin = shape.bounds.top + inset;
    const baseCrossMax = shape.bounds.bottom - inset;
    const fixedStep = pitchOverrideMm && pitchOverrideMm > EPS2 ? pitchOverrideMm : void 0;
    const reservedLineMm = reserve?.lineMm;
    const crossMin = reserve?.crossSide === "top" ? Math.max(baseCrossMin, fixedStep && reservedLineMm !== void 0 ? reservedLineMm + fixedStep : baseCrossMin + reserve.widthMm) : baseCrossMin;
    const crossMax = reserve?.crossSide === "bottom" ? Math.min(baseCrossMax, fixedStep && reservedLineMm !== void 0 ? reservedLineMm - fixedStep : baseCrossMax - reserve.widthMm) : baseCrossMax;
    const crossLength = crossMax - crossMin;
    if (crossLength <= EPS2 || count < 2) {
      return [];
    }
    const rows = [];
    const step = fixedStep ?? crossLength / (count - 1);
    const rowCount = fixedStep ? Math.max(2, Math.floor((crossLength + EPS2) / step) + 1) : count;
    const usedCrossLength = step * (rowCount - 1);
    const firstY = crossMin + (crossLength - usedCrossLength) / 2;
    const centerWithinUsableWidth = Boolean(fixedStep);
    for (let index = 0; index < rowCount; index += 1) {
      const y = firstY + index * step;
      const intervals = scanIntervalsAtY(shape, y, inset, reserve, fixedStep, keepouts, edgeKeepoutSide, centerWithinUsableWidth).filter((interval) => interval.endX - interval.startX > inset);
      if (intervals.length > 0) {
        rows.push(intervals);
      }
    }
    return rows;
  }
  function targetSingleLayerResistance(params) {
    const totalResistance = resistanceFromPower(params.voltageV, params.targetPowerW);
    return params.doubleLayer ? totalResistance * 2 : totalResistance;
  }
  function recommendedMarginMm(params) {
    const bounds = params.areaShape?.bounds ?? normalizeBounds(params.area);
    const base = Math.max(params.marginMm, Math.max(bounds.width, bounds.height) / 100);
    if (params.productType === "silicone") {
      return Math.min(5, Math.max(2.5, base));
    }
    if (params.productType === "pi") {
      return Math.min(5, Math.max(1, base));
    }
    return Math.max(0, base);
  }
  function routingInset(params) {
    return recommendedMarginMm(params) + params.lineWidthMm / 2;
  }
  function edgeBalancedInset(params, pitchMm) {
    return Math.max(params.lineWidthMm / 2, pitchMm - params.lineWidthMm / 2);
  }
  function edgeBalancedPitch(params, crossLengthMm, count) {
    if (count < 2) {
      return crossLengthMm;
    }
    return (crossLengthMm + params.lineWidthMm) / (count + 1);
  }
  function edgeBalancedCount(params, crossLengthMm, targetPitchMm) {
    const count = Math.floor((crossLengthMm + params.lineWidthMm) / Math.max(targetPitchMm, EPS2)) - 1;
    return Math.max(2, count);
  }
  function leadChannelWidth(params) {
    return params.lineWidthMm * 5 + minimumWireSpacingMm(params) * 4 + 0.5;
  }
  function sameSideLeadChannel(params, shape) {
    if (params.ignorePadLeadChannel || params.freeRouteEndpoints) {
      return void 0;
    }
    const startSide = nearestSide(shape.bounds, params.startPoint);
    const endSide = nearestSide(shape.bounds, params.endPoint);
    const baseChannelWidth = leadChannelWidth(params);
    const horizontallyAligned = Math.abs(params.startPoint.y - params.endPoint.y) <= baseChannelWidth * 2;
    const verticallyAligned = Math.abs(params.startPoint.x - params.endPoint.x) <= baseChannelWidth * 2;
    if (startSide !== endSide && !horizontallyAligned && !verticallyAligned && distance3(params.startPoint, params.endPoint) > baseChannelWidth * 2) {
      return void 0;
    }
    const side = startSide === endSide ? startSide : pairedPadEntrySide(params, shape.bounds);
    const padDepths = [params.startPoint, params.endPoint].map((point) => {
      if (side === "left") {
        return point.x - shape.bounds.left;
      }
      if (side === "right") {
        return shape.bounds.right - point.x;
      }
      if (side === "top") {
        return point.y - shape.bounds.top;
      }
      return shape.bounds.bottom - point.y;
    });
    const clearance = params.lineWidthMm + params.minSpacingMm;
    const channelWidth = Math.max(baseChannelWidth, Math.max(...padDepths) + clearance);
    if (startSide !== endSide) {
      const crossSize = side === "left" || side === "right" ? shape.bounds.width : shape.bounds.height;
      const maxInferredChannelWidth = Math.max(baseChannelWidth * 1.1, crossSize * 0.35);
      if (channelWidth > maxInferredChannelWidth) {
        return void 0;
      }
    }
    return {
      side,
      widthMm: channelWidth,
      lineMm: [params.startPoint, params.endPoint].reduce((sum, point) => {
        if (side === "left" || side === "right") {
          return sum + point.x;
        }
        return sum + point.y;
      }, 0) / 2
    };
  }
  function pairedPadEntrySide(params, bounds) {
    const points = [params.startPoint, params.endPoint];
    const sideScores = {
      left: Math.max(...points.map((point) => Math.abs(point.x - bounds.left))),
      right: Math.max(...points.map((point) => Math.abs(point.x - bounds.right))),
      top: Math.max(...points.map((point) => Math.abs(point.y - bounds.top))),
      bottom: Math.max(...points.map((point) => Math.abs(point.y - bounds.bottom)))
    };
    const entries = Object.entries(sideScores);
    entries.sort((a, b) => a[1] - b[1]);
    return entries[0][0];
  }
  function reserveForOrientation(channel, orientation2) {
    if (!channel) {
      return void 0;
    }
    const scanSide = orientation2 === "horizontal" ? channel.side : {
      left: "top",
      right: "bottom",
      top: "left",
      bottom: "right"
    }[channel.side];
    return {
      intervalSide: scanSide === "left" || scanSide === "right" ? scanSide : void 0,
      crossSide: scanSide === "top" || scanSide === "bottom" ? scanSide : void 0,
      widthMm: channel.widthMm,
      lineMm: channel.lineMm
    };
  }
  function estimatePowerForLength(params, lengthMm) {
    const single = resistanceFromGeometry(
      lengthMm,
      params.lineWidthMm,
      params.materialThicknessMm,
      params.materialResistivity,
      params.groupCount
    );
    const equivalent = params.doubleLayer ? single / 2 : single;
    return {
      resistance: equivalent,
      power: params.voltageV * params.voltageV / equivalent
    };
  }
  function estimatePowerForWidth(params, lengthMm, lineWidthMm) {
    const single = resistanceFromGeometry(
      lengthMm,
      lineWidthMm,
      params.materialThicknessMm,
      params.materialResistivity,
      params.groupCount
    );
    const equivalent = params.doubleLayer ? single / 2 : single;
    return {
      resistance: equivalent,
      power: params.voltageV * params.voltageV / equivalent
    };
  }
  function scanParamsForOrientation(params, shape, orientation2) {
    return {
      ...params,
      areaShape: shape,
      startPoint: toScanPoint(params.startPoint, orientation2),
      endPoint: toScanPoint(params.endPoint, orientation2),
      startPad: params.startPad ? {
        ...params.startPad,
        point: toScanPoint(params.startPad.point, orientation2)
      } : void 0,
      endPad: params.endPad ? {
        ...params.endPad,
        point: toScanPoint(params.endPad.point, orientation2)
      } : void 0
    };
  }
  function estimateCoverage(params, orientation2, count, pitchOverrideMm) {
    const originalShape = params.areaShape ?? rectToAreaShape(params.area);
    const shape = toScanShape(originalShape, orientation2);
    const scanParams = scanParamsForOrientation(params, shape, orientation2);
    const pitchMm = pitchOverrideMm && pitchOverrideMm > EPS2 ? pitchOverrideMm : edgeBalancedPitch(params, shape.bounds.height, count);
    const inset = pitchOverrideMm && pitchOverrideMm > EPS2 ? edgeBalancedInset(params, pitchMm) : edgeBalancedInset(params, pitchMm);
    const channel = sameSideLeadChannel(params, originalShape);
    const reserve = reserveForOrientation(channel, orientation2);
    const keepouts = scanParams.startPad || scanParams.endPad ? padKeepouts(scanParams, shape, pitchMm + centerlineClearanceMm(scanParams)) : [];
    const rows = scanRows(shape, count, inset, reserve, channel ? pitchMm : pitchOverrideMm, keepouts);
    if (rows.length === 0) {
      return void 0;
    }
    const spacingMm = pitchMm - params.lineWidthMm;
    const heaterLengthMm = rows.reduce(
      (sum, row) => sum + row.reduce((rowSum, interval) => rowSum + interval.endX - interval.startX, 0),
      0
    );
    return {
      orientation: orientation2,
      count,
      pitchMm,
      spacingMm,
      heaterLengthMm,
      rowCount: rows.length,
      valid: spacingMm + EPS2 >= minimumWireSpacingMm(params)
    };
  }
  function maxSpacingMm(params) {
    return Math.max(3, params.lineWidthMm * 2);
  }
  function preferredWireSpacingMm(params, lineWidthMm = params.lineWidthMm) {
    return Math.max(params.minSpacingMm, lineWidthMm / PREFERRED_WIDTH_TO_SPACING_RATIO);
  }
  function minimumWireSpacingMm(params, lineWidthMm = params.lineWidthMm) {
    return Math.max(params.minSpacingMm, lineWidthMm / FALLBACK_WIDTH_TO_SPACING_RATIO);
  }
  function centerlineClearanceMm(params, lineWidthMm = params.lineWidthMm) {
    return lineWidthMm + minimumWireSpacingMm(params, lineWidthMm);
  }
  function spacingPreferencePenalty(params, spacingMm, lineWidthMm = params.lineWidthMm) {
    const preferredSpacing = preferredWireSpacingMm(params, lineWidthMm);
    const minimumSpacing = minimumWireSpacingMm(params, lineWidthMm);
    if (spacingMm + EPS2 < minimumSpacing) {
      return 100 + (minimumSpacing - spacingMm) / Math.max(minimumSpacing, EPS2);
    }
    const ratioPenalty = Math.abs(spacingMm - preferredSpacing) / Math.max(preferredSpacing, EPS2);
    const largerThanWidthPenalty = spacingMm >= lineWidthMm ? (spacingMm - lineWidthMm) / Math.max(lineWidthMm, EPS2) + 2 : 0;
    return ratioPenalty + largerThanWidthPenalty;
  }
  function analyzeRouteCoverage(shape, segments, lineWidthMm, spacingMm) {
    const area = Math.max(heatingAreaMm2(shape), EPS2);
    const targetCellCount = 1600;
    const rawCellSize = Math.sqrt(area / targetCellCount);
    const cellSize = Math.min(Math.max(rawCellSize, 0.5), 2);
    const thermalRadius = Math.max(lineWidthMm / 2, spacingMm * 0.45);
    const heatSigma = Math.max(lineWidthMm / 2 + spacingMm * 0.35, 0.5);
    const edgeBandMm = Math.max(spacingMm, lineWidthMm) * 1.5;
    let total = 0;
    let covered = 0;
    let edgeTotal = 0;
    let edgeCovered = 0;
    let heatSum = 0;
    let heatSquareSum = 0;
    let maxBlankDistance = 0;
    for (let y = shape.bounds.top + cellSize / 2; y <= shape.bounds.bottom; y += cellSize) {
      for (let x = shape.bounds.left + cellSize / 2; x <= shape.bounds.right; x += cellSize) {
        const point = { x, y };
        if (!pointInShapeOrBoundary(shape, point)) {
          continue;
        }
        total += 1;
        const nearestTraceDistance = segments.reduce(
          (nearest, segment) => Math.min(nearest, pointToSegmentDistance(point, segment.start, segment.end)),
          Number.POSITIVE_INFINITY
        );
        const isCovered = nearestTraceDistance <= thermalRadius;
        const heat = Math.exp(-(nearestTraceDistance ** 2) / (2 * heatSigma ** 2));
        heatSum += heat;
        heatSquareSum += heat ** 2;
        if (isCovered) {
          covered += 1;
        } else {
          maxBlankDistance = Math.max(maxBlankDistance, nearestTraceDistance);
        }
        const edgeDistance = nearestPointOnShapeBoundary(shape, point).distanceMm;
        if (edgeDistance <= edgeBandMm) {
          edgeTotal += 1;
          if (isCovered) {
            edgeCovered += 1;
          }
        }
      }
    }
    if (total === 0) {
      return { coverage: 0, edgeCoverage: 0, blankRatio: 1, uniformity: 0 };
    }
    const meanHeat = heatSum / total;
    const heatVariance = Math.max(0, heatSquareSum / total - meanHeat ** 2);
    const heatCv = Math.sqrt(heatVariance) / Math.max(meanHeat, EPS2);
    const allowedBlankDistance = Math.max(spacingMm, lineWidthMm) * 2;
    return {
      coverage: covered / total,
      edgeCoverage: edgeTotal > 0 ? edgeCovered / edgeTotal : covered / total,
      blankRatio: Math.min(1, maxBlankDistance / Math.max(allowedBlankDistance, EPS2)),
      uniformity: Math.max(0, 1 - heatCv)
    };
  }
  function startFromRightSide(params, shape, orientation2) {
    const start = toScanPoint(params.startPoint, orientation2);
    return Math.abs(start.x - shape.bounds.right) < Math.abs(start.x - shape.bounds.left);
  }
  function orderedRow(row, rowIndex, startFromRight) {
    const forward = startFromRight ? rowIndex % 2 !== 0 : rowIndex % 2 === 0;
    return {
      forward,
      ordered: forward ? row : [...row].reverse()
    };
  }
  function shouldStartFromLastRow(params, shape, orientation2) {
    const start = toScanPoint(params.startPoint, orientation2);
    return Math.abs(start.y - shape.bounds.bottom) < Math.abs(start.y - shape.bounds.top);
  }
  function orderedRowsForStart(rows, params, shape, orientation2) {
    if (!shouldStartFromLastRow(params, shape, orientation2)) {
      return rows;
    }
    return [...rows].reverse();
  }
  function rowSegmentPoints(interval, forward) {
    return {
      start: { x: forward ? interval.startX : interval.endX, y: interval.y },
      end: { x: forward ? interval.endX : interval.startX, y: interval.y }
    };
  }
  function estimateEndpointCost(params, orientation2, count) {
    if (params.freeRouteEndpoints) {
      return 0;
    }
    const originalShape = params.areaShape ?? rectToAreaShape(params.area);
    const shape = toScanShape(originalShape, orientation2);
    const scanParams = scanParamsForOrientation(params, shape, orientation2);
    const pitchMm = edgeBalancedPitch(params, shape.bounds.height, count);
    const inset = edgeBalancedInset(params, pitchMm);
    const channel = sameSideLeadChannel(params, originalShape);
    const reserve = reserveForOrientation(channel, orientation2);
    const keepouts = scanParams.startPad || scanParams.endPad ? padKeepouts(scanParams, shape, pitchMm + centerlineClearanceMm(scanParams)) : [];
    const rows = scanRows(shape, count, inset, reserve, channel ? pitchMm : void 0, keepouts);
    if (rows.length === 0) {
      return Number.POSITIVE_INFINITY;
    }
    const orderedRows = orderedRowsForStart(rows, params, shape, orientation2);
    const fromRight = startFromRightSide(params, shape, orientation2);
    const first = orderedRow(orderedRows[0], 0, fromRight);
    const firstPoints = rowSegmentPoints(first.ordered[0], first.forward);
    const lastRowIndex = orderedRows.length - 1;
    const last = orderedRow(orderedRows[lastRowIndex], lastRowIndex, fromRight);
    const lastPoints = rowSegmentPoints(last.ordered[last.ordered.length - 1], last.forward);
    const routeStart = fromScanPoint(firstPoints.start, orientation2);
    const routeEnd = fromScanPoint(lastPoints.end, orientation2);
    return distance3(params.startPoint, routeStart) + distance3(routeEnd, params.endPoint);
  }
  function recommendedLineWidthRange(params) {
    if (params.productType === "silicone") {
      return { min: 1.3, max: 3 };
    }
    if (params.productType === "pi") {
      return { min: 0.25, max: 3 };
    }
    return { min: 0.01, max: Number.POSITIVE_INFINITY };
  }
  function selectedLineWidthMm(params) {
    const fixedWidth = Number.isFinite(params.lineWidthMm) && params.lineWidthMm > 0 ? params.lineWidthMm : 1.5;
    if ((params.lineWidthMode ?? "auto") === "fixed") {
      return fixedWidth;
    }
    const range = recommendedLineWidthRange(params);
    const preferred = params.productType === "pi" ? 1.5 : Math.max(1.5, range.min);
    if (isResistancePriority(params)) {
      return Math.min(Math.max(preferred, range.min), range.max);
    }
    return areaPriorityLineWidthFromFill(params, Math.min(Math.max(preferred, range.min), range.max));
  }
  function clampRecommendedLineWidth(params, lineWidthMm) {
    const range = recommendedLineWidthRange(params);
    return Math.min(Math.max(lineWidthMm, range.min), range.max);
  }
  function clampAutoAreaLineWidth(params, lineWidthMm) {
    const range = recommendedLineWidthRange(params);
    return Math.max(lineWidthMm, range.min);
  }
  function areaPriorityLineWidthFromFill(params, initialLineWidthMm) {
    const range = recommendedLineWidthRange(params);
    const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
    let best;
    const evaluate = (lineWidthMm) => {
      const candidateParams = {
        ...params,
        lineWidthMode: "fixed",
        lineWidthMm
      };
      const option = estimateFillSpacingOptions(candidateParams)[0];
      if (!option) {
        return void 0;
      }
      const estimated = estimatePowerForWidth(candidateParams, option.estimatedLengthMm, lineWidthMm);
      const resistanceError = Math.abs(estimated.resistance - targetResistanceOhm) / Math.max(targetResistanceOhm, EPS2);
      const spacingPenalty = option.spacingMm <= EPS2 ? 100 : 0;
      const score = resistanceError + spacingPenalty;
      if (!best || score < best.score) {
        best = { lineWidthMm, score, resistanceOhm: estimated.resistance };
      }
      return estimated.resistance;
    };
    for (const lineWidthMm of AREA_PRIORITY_LINE_WIDTHS_MM) {
      if (lineWidthMm >= range.min && lineWidthMm <= range.max) {
        evaluate(lineWidthMm);
      }
    }
    evaluate(clampRecommendedLineWidth(params, initialLineWidthMm));
    return best?.lineWidthMm ?? clampAutoAreaLineWidth(params, initialLineWidthMm);
  }
  function nearestSide(bounds, point) {
    const distances = [
      { side: "left", value: Math.abs(point.x - bounds.left) },
      { side: "right", value: Math.abs(point.x - bounds.right) },
      { side: "top", value: Math.abs(point.y - bounds.top) },
      { side: "bottom", value: Math.abs(point.y - bounds.bottom) }
    ];
    distances.sort((a, b) => a.value - b.value);
    return distances[0].side;
  }
  function preferredOrientation(params, bounds) {
    if (params.forcedOrientation) {
      return params.forcedOrientation;
    }
    const startSide = nearestSide(bounds, params.startPoint);
    const endSide = nearestSide(bounds, params.endPoint);
    if ((startSide === "top" || startSide === "bottom") && (endSide === "top" || endSide === "bottom")) {
      return "vertical";
    }
    return bounds.width >= bounds.height ? "horizontal" : "vertical";
  }
  function fillCountCandidates(params, orientation2) {
    const shape = toScanShape(params.areaShape ?? rectToAreaShape(params.area), orientation2);
    const crossLength = shape.bounds.height;
    if (crossLength <= params.lineWidthMm) {
      return [];
    }
    const preferredPitch = params.lineWidthMm + preferredWireSpacingMm(params);
    const fallbackPitch = params.lineWidthMm + minimumWireSpacingMm(params);
    const preferredBase = Math.min(700, edgeBalancedCount(params, crossLength, preferredPitch));
    const fallbackBase = Math.min(700, edgeBalancedCount(params, crossLength, fallbackPitch));
    const candidates = /* @__PURE__ */ new Set();
    for (const base of [preferredBase, fallbackBase]) {
      for (let offset = -8; offset <= 8; offset += 1) {
        const count = base + offset;
        if (count >= 2 && count <= 700) {
          candidates.add(count);
        }
      }
    }
    return [...candidates].sort((a, b) => Math.abs(a - preferredBase) - Math.abs(b - preferredBase) || b - a);
  }
  function fillOptionScore(params, option, preferred) {
    const spacingPenalty = spacingPreferencePenalty(params, option.spacingMm);
    const orientationPenalty = option.orientation === preferred ? 0 : 0.1;
    const endpointPenalty = estimateEndpointCost(params, option.orientation, option.count) / Math.max(params.areaShape.bounds.width, params.areaShape.bounds.height, 1);
    const densityReward = option.estimatedLengthMm / Math.max(heatingAreaMm2(params.areaShape ?? rectToAreaShape(params.area)), EPS2);
    return spacingPenalty + orientationPenalty + endpointPenalty - densityReward * 0.01;
  }
  function estimateFillSpacingOptions(params) {
    const shape = params.areaShape ?? rectToAreaShape(params.area);
    const preferred = preferredOrientation(params, shape.bounds);
    const targetResistance = targetSingleLayerResistance(params);
    const targetLengthMm = targetLineLengthFromResistance(params, targetResistance);
    const options = [];
    const orientations = params.forcedOrientation ? [params.forcedOrientation] : ["horizontal", "vertical"];
    for (const orientation2 of orientations) {
      for (const count of fillCountCandidates(params, orientation2)) {
        const estimate = estimateCoverage(params, orientation2, count);
        if (!estimate || !estimate.valid) {
          continue;
        }
        const estimated = estimatePowerForLength(params, estimate.heaterLengthMm);
        const warnings = [];
        if (params.cornerStyle === "arc") {
          warnings.push("heater.warning.arcApproximation");
        }
        options.push({
          orientation: orientation2,
          count,
          pitchMm: estimate.pitchMm,
          spacingMm: estimate.spacingMm,
          targetLengthMm,
          estimatedLengthMm: estimate.heaterLengthMm,
          estimatedResistanceOhm: estimated.resistance,
          estimatedPowerW: estimated.power,
          powerErrorRatio: (estimated.power - params.targetPowerW) / params.targetPowerW,
          leadLengthMm: distanceToBoundsCenter(params.startPoint, shape.bounds) + distanceToBoundsCenter(params.endPoint, shape.bounds),
          valid: estimate.valid,
          warnings
        });
      }
    }
    return options.sort((a, b) => fillOptionScore(params, a, preferred) - fillOptionScore(params, b, preferred));
  }
  function estimateCircularAreaOption(params, validateConnections = false) {
    const shape = params.areaShape ?? rectToAreaShape(params.area);
    const pitchMm = params.lineWidthMm + preferredWireSpacingMm(params);
    const spacingMm = pitchMm - params.lineWidthMm;
    const targetLengthMm = targetLineLengthFromResistance(params, targetSingleLayerResistance(params));
    const draft = {
      orientation: "horizontal",
      count: 2,
      pitchMm,
      spacingMm,
      targetLengthMm,
      estimatedLengthMm: 0,
      estimatedResistanceOhm: 0,
      estimatedPowerW: 0,
      powerErrorRatio: 0,
      leadLengthMm: 0,
      valid: spacingMm + EPS2 >= minimumWireSpacingMm(params),
      warnings: ["heater.warning.arcApproximation"]
    };
    try {
      const path = buildCircularAreaPath(params, draft);
      if (params.customPadPositions && validateConnections)
        assertRouteClearance(pointsToSegments(path.points, "top", "heater"), params.lineWidthMm, spacingMm);
      const center = { x: shape.bounds.centerX, y: shape.bounds.centerY };
      const lengthMm = pathLength(path.points);
      const estimated = estimatePowerForLength(params, lengthMm);
      return {
        ...draft,
        count: path.rowCount,
        warnings: params.customPadPositions ? [...draft.warnings, "heater.warning.circularPadCoverage"] : draft.warnings,
        pitchMm: path.pitchMm,
        spacingMm: path.spacingMm,
        estimatedLengthMm: lengthMm,
        estimatedResistanceOhm: estimated.resistance,
        estimatedPowerW: estimated.power,
        powerErrorRatio: (estimated.power - params.targetPowerW) / params.targetPowerW,
        leadLengthMm: distance3(params.startPoint, polarPoint(center, path.outerRadiusMm, pointAngle(center, params.startPoint))) + distance3(params.endPoint, polarPoint(center, path.innerRadiusMm, pointAngle(center, params.endPoint))),
        valid: path.spacingMm + EPS2 >= minimumWireSpacingMm(params)
      };
    } catch {
      return void 0;
    }
  }
  function distanceToBoundsCenter(point, bounds) {
    return Math.hypot(point.x - bounds.centerX, point.y - bounds.centerY);
  }
  function simplifyPath(points) {
    if (points.length <= 2) {
      return points;
    }
    const simplified = [points[0]];
    for (let index = 1; index < points.length - 1; index += 1) {
      const previous = simplified[simplified.length - 1];
      const current = points[index];
      const next = points[index + 1];
      const cross2 = (current.x - previous.x) * (next.y - current.y) - (current.y - previous.y) * (next.x - current.x);
      if (Math.abs(cross2) > EPS2) {
        simplified.push(current);
      }
    }
    simplified.push(points[points.length - 1]);
    return simplified;
  }
  function normalizedVector(from, to) {
    const length = distance3(from, to);
    if (length <= EPS2) {
      return void 0;
    }
    return {
      x: (to.x - from.x) / length,
      y: (to.y - from.y) / length
    };
  }
  function signedMinorAngleDelta(startAngleRad, endAngleRad) {
    let delta = endAngleRad - startAngleRad;
    while (delta > Math.PI) {
      delta -= Math.PI * 2;
    }
    while (delta < -Math.PI) {
      delta += Math.PI * 2;
    }
    return delta;
  }
  function serpentineCornerRadiusMm(params, pitchMm) {
    if (params.traceShapeMode === "gridExpansion") {
      return Math.max(SERPENTINE_ARC_MIN_RADIUS_MM, pitchMm * 0.5 - 1e-3);
    }
    const spacingMm = Math.max(0, pitchMm - params.lineWidthMm);
    const visibleRadiusMm = Math.max(params.lineWidthMm * 1.5, spacingMm * 0.45);
    const clearanceRadiusMm = Math.max(SERPENTINE_ARC_MIN_RADIUS_MM, pitchMm * 0.32);
    return Math.max(SERPENTINE_ARC_MIN_RADIUS_MM, Math.min(visibleRadiusMm, clearanceRadiusMm));
  }
  function roundedSerpentinePath(points, params, shape, pitchMm) {
    if (params.cornerStyle !== "arc" || points.length <= 2) {
      return points;
    }
    const requestedRadiusMm = serpentineCornerRadiusMm(params, pitchMm);
    const rounded = [{ ...points[0] }];
    for (let index = 1; index < points.length - 1; index += 1) {
      const prev = points[index - 1];
      const corner = points[index];
      const next = points[index + 1];
      const inLength = distance3(prev, corner);
      const outLength = distance3(corner, next);
      const towardPrev = normalizedVector(corner, prev);
      const towardNext = normalizedVector(corner, next);
      if (!towardPrev || !towardNext || inLength <= EPS2 || outLength <= EPS2) {
        addPathPoint(rounded, corner);
        continue;
      }
      const dot = Math.max(-1, Math.min(1, towardPrev.x * towardNext.x + towardPrev.y * towardNext.y));
      const turnAngle = Math.acos(dot);
      if (turnAngle <= Math.PI / 18 || Math.abs(Math.PI - turnAngle) <= Math.PI / 18) {
        addPathPoint(rounded, corner);
        continue;
      }
      const maxTangentMm = Math.min(inLength, outLength) * 0.42;
      const radiusMm = Math.min(requestedRadiusMm, maxTangentMm * Math.tan(turnAngle / 2));
      const unsafeWideTraceArc = params.traceShapeMode === "gridExpansion" && radiusMm <= params.lineWidthMm / 2 + 1e-3;
      if (radiusMm < SERPENTINE_ARC_MIN_RADIUS_MM || unsafeWideTraceArc) {
        addPathPoint(rounded, corner);
        continue;
      }
      const tangentMm = radiusMm / Math.tan(turnAngle / 2);
      const entry = {
        x: corner.x + towardPrev.x * tangentMm,
        y: corner.y + towardPrev.y * tangentMm
      };
      const exit = {
        x: corner.x + towardNext.x * tangentMm,
        y: corner.y + towardNext.y * tangentMm
      };
      const bisectorLength = Math.hypot(towardPrev.x + towardNext.x, towardPrev.y + towardNext.y);
      if (bisectorLength <= EPS2) {
        addPathPoint(rounded, corner);
        continue;
      }
      const centerDistanceMm = radiusMm / Math.sin(turnAngle / 2);
      const center = {
        x: corner.x + (towardPrev.x + towardNext.x) / bisectorLength * centerDistanceMm,
        y: corner.y + (towardPrev.y + towardNext.y) / bisectorLength * centerDistanceMm
      };
      const startAngle = Math.atan2(entry.y - center.y, entry.x - center.x);
      const delta = signedMinorAngleDelta(startAngle, Math.atan2(exit.y - center.y, exit.x - center.x));
      const steps = Math.max(3, Math.ceil(Math.abs(delta) / SERPENTINE_ARC_MAX_STEP_RAD));
      const arcPoints = [entry];
      for (let step = 1; step < steps; step += 1) {
        const angle = startAngle + delta * step / steps;
        arcPoints.push(polarPoint(center, radiusMm, angle));
      }
      arcPoints.push(exit);
      if (!arcPoints.every((point) => pointInShapeOrBoundary(shape, point))) {
        addPathPoint(rounded, corner);
        continue;
      }
      for (const point of arcPoints) {
        addPathPoint(rounded, point);
      }
    }
    addPathPoint(rounded, points[points.length - 1]);
    return rounded;
  }
  function gridKey(x, y) {
    return `${x},${y}`;
  }
  function reconstructPath(nodes, endKey, step, bounds, start, end) {
    const points = [];
    let key = endKey;
    while (key) {
      const node = nodes.get(key);
      if (!node) {
        break;
      }
      points.push({
        x: bounds.left + node.x * step,
        y: bounds.top + node.y * step
      });
      key = node.parent;
    }
    points.reverse();
    return simplifyPath([start, ...points, end]);
  }
  function findAStarConnector(shape, start, end, params, occupied, keepouts = []) {
    const span = Math.max(shape.bounds.width, shape.bounds.height);
    const step = Math.max(0.5, params.lineWidthMm / 2, span / 180);
    const bounds = {
      left: shape.bounds.left,
      right: shape.bounds.right,
      top: shape.bounds.top,
      bottom: shape.bounds.bottom,
      width: shape.bounds.width,
      height: shape.bounds.height,
      centerX: shape.bounds.centerX,
      centerY: shape.bounds.centerY
    };
    const maxX = Math.ceil(bounds.width / step);
    const maxY = Math.ceil(bounds.height / step);
    const toGrid = (point) => ({
      x: Math.max(0, Math.min(maxX, Math.round((point.x - bounds.left) / step))),
      y: Math.max(0, Math.min(maxY, Math.round((point.y - bounds.top) / step)))
    });
    const startGrid = toGrid(start);
    const endGrid = toGrid(end);
    const startKey = gridKey(startGrid.x, startGrid.y);
    const endKey = gridKey(endGrid.x, endGrid.y);
    const open = /* @__PURE__ */ new Map();
    const frontier = new MinHeap((a, b) => a.f - b.f || a.order - b.order);
    let insertionOrder = 0;
    const blocked = new Uint8Array((maxX + 1) * (maxY + 1));
    const nearbyOccupied = occupiedSegmentsNearPoint(occupied, centerlineClearanceMm(params));
    const seen = /* @__PURE__ */ new Map();
    const closed = /* @__PURE__ */ new Set();
    const directions = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    const heuristic = (x, y) => Math.hypot(x - endGrid.x, y - endGrid.y);
    open.set(startKey, { ...startGrid, g: 0, f: heuristic(startGrid.x, startGrid.y), key: startKey, order: insertionOrder++ });
    seen.set(startKey, open.get(startKey));
    frontier.push(open.get(startKey));
    for (let iterations = 0; open.size > 0 && iterations < 3e4; iterations += 1) {
      let current;
      do {
        current = frontier.pop();
      } while (current && open.get(current.key) !== current);
      if (!current) {
        break;
      }
      if (current.key === endKey) {
        return reconstructPath(seen, endKey, step, bounds, start, end);
      }
      open.delete(current.key);
      closed.add(current.key);
      for (const [dx, dy] of directions) {
        const nextX = current.x + dx;
        const nextY = current.y + dy;
        if (nextX < 0 || nextY < 0 || nextX > maxX || nextY > maxY) {
          continue;
        }
        const nextKey = gridKey(nextX, nextY);
        if (closed.has(nextKey)) {
          continue;
        }
        const moveCost = Math.hypot(dx, dy);
        const g = current.g + moveCost;
        const existing = seen.get(nextKey);
        if (existing && g >= existing.g) {
          continue;
        }
        const point = {
          x: bounds.left + nextX * step,
          y: bounds.top + nextY * step
        };
        const cellIndex = nextY * (maxX + 1) + nextX;
        if (blocked[cellIndex] === 0) {
          blocked[cellIndex] = nextKey !== endKey && (!pointInShapeOrBoundary(shape, point) || keepouts.some((keepout) => pointInsidePadKeepout(point, keepout, [start, end])) || pointBlockedByOccupied(point, nearbyOccupied(point), params, start, end)) ? 2 : 1;
        }
        if (blocked[cellIndex] === 2) {
          continue;
        }
        const node = {
          x: nextX,
          y: nextY,
          g,
          f: g + heuristic(nextX, nextY),
          key: nextKey,
          parent: current.key,
          order: existing?.order ?? insertionOrder++
        };
        seen.set(nextKey, node);
        open.set(nextKey, node);
        frontier.push(node);
      }
    }
    return void 0;
  }
  function safeConnectorPath(shape, start, end, params, occupied, keepouts = []) {
    if (distance3(start, end) <= EPS2) {
      return [start];
    }
    const directPath = directConnectorPoints(start, end);
    const directInside = directPath.slice(1).every((point, index) => segmentInsideShape(shape, directPath[index], point));
    if (directInside && !pathBlockedByOccupied(directPath, occupied, params, [start, end]) && !pathBlockedByPadKeepouts(directPath, keepouts, [start, end])) {
      return directPath;
    }
    if (!ASTAR_CONNECTOR_ENABLED) {
      astarProfileStats.skipped += 1;
      return void 0;
    }
    astarProfileStats.calls += 1;
    const astarStartedAt = performance.now();
    const routed = findAStarConnector(shape, start, end, params, occupied, keepouts);
    astarProfileStats.ms += performance.now() - astarStartedAt;
    if (routed && !pathBlockedByOccupied(routed, occupied, params, [start, end]) && !pathBlockedByPadKeepouts(routed, keepouts, [start, end])) {
      astarProfileStats.success += 1;
      return routed;
    }
    astarProfileStats.fail += 1;
    return void 0;
  }
  function safePadChannelConnectorPath(shape, start, end, params, occupied, padAtStart, keepouts = []) {
    const via = padAtStart ? { x: start.x, y: end.y } : { x: end.x, y: start.y };
    let path = distance3(via, start) <= EPS2 || distance3(via, end) <= EPS2 ? [start, end] : [start, via, end];
    if (params.traceShapeMode === "serpentine" && params.useNtcKeepouts) {
      const padPoint = padAtStart ? start : end;
      const routePoint = padAtStart ? end : start;
      const side = nearestSide(shape.bounds, padPoint);
      const otherPad = padAtStart ? params.endPoint : params.startPoint;
      const tangent = (point) => side === "left" || side === "right" ? point.y : point.x;
      const otherAxis = tangent(otherPad);
      const crossesOtherPad = otherAxis > Math.min(tangent(padPoint), tangent(routePoint)) + EPS2 && otherAxis < Math.max(tangent(padPoint), tangent(routePoint)) - EPS2;
      const pitch = params.lineWidthMm + Math.max(params.minSpacingMm, preferredWireSpacingMm(params));
      const offset = (ntcPadChannelOffsetMm(params) + (crossesOtherPad ? pitch : 0)) * (side === "left" || side === "top" ? 1 : -1);
      const stub = side === "left" || side === "right" ? { x: padPoint.x + offset, y: padPoint.y } : { x: padPoint.x, y: padPoint.y + offset };
      const rail = side === "left" || side === "right" ? { x: stub.x, y: routePoint.y } : { x: routePoint.x, y: stub.y };
      path = padAtStart ? [start, stub, rail, end] : [start, rail, stub, end];
      path = path.filter((point, index) => !index || distance3(point, path[index - 1]) > EPS2);
    }
    const allowedPadConnectionPoints = path;
    const blockedKeepouts = keepouts.filter((keepout) => distance3(keepout.center, padAtStart ? start : end) > EPS2);
    const inside = path.slice(1).every((point, index) => segmentInsideShape(shape, path[index], point));
    if (inside && !pathBlockedByOccupied(path, occupied, params, [start, end]) && !pathBlockedByPadKeepouts(path, blockedKeepouts, allowedPadConnectionPoints)) {
      return path;
    }
    return safeConnectorPath(shape, start, end, params, occupied, blockedKeepouts);
  }
  function ntcPadChannelOffsetMm(params) {
    const padRadius = Math.max(0, ...[params.startPad, params.endPad].map((pad) => pad ? padOuterRadius(pad) : 0));
    return padRadius + params.lineWidthMm / 2 + Math.max(params.minSpacingMm, preferredWireSpacingMm(params)) + 0.01;
  }
  function addPathPoint(points, point) {
    const last = points[points.length - 1];
    if (!last || distance3(last, point) > EPS2) {
      points.push(point);
    }
  }
  function appendConnector(points, connector) {
    for (const point of connector.slice(1)) {
      addPathPoint(points, point);
    }
  }
  function pathLength(points) {
    return points.reduce((sum, point, index) => {
      if (index === 0) {
        return sum;
      }
      return sum + distance3(points[index - 1], point);
    }, 0);
  }
  function chooseRowCandidate(shape, current, row, rowIndex, fromRight, scanPath, params, forcePadChannelConnector, keepouts = [], strictDirection = false) {
    const occupied = occupiedSegments(scanPath.slice(0, -1));
    const candidates = [];
    const { forward, ordered } = orderedRow(row, rowIndex, fromRight);
    for (const interval of ordered) {
      const primary = rowSegmentPoints(interval, forward);
      const variants = strictDirection ? [primary] : [primary, { start: primary.end, end: primary.start }];
      for (const variant of variants) {
        const connector = forcePadChannelConnector ? safePadChannelConnectorPath(shape, current, variant.start, params, occupied, true, keepouts) : safeConnectorPath(shape, current, variant.start, params, occupied, keepouts);
        if (!connector || pathBlockedByOccupied([variant.start, variant.end], occupied, params, [variant.start]) || pathBlockedByPadKeepouts([variant.start, variant.end], keepouts, [variant.start, variant.end])) {
          continue;
        }
        const connectorLength = connector.reduce((sum, point, index) => {
          if (index === 0) {
            return sum;
          }
          return sum + distance3(connector[index - 1], point);
        }, 0);
        candidates.push({
          entry: variant.start,
          exit: variant.end,
          connector,
          score: connectorLength - distance3(variant.start, variant.end) * 0.02
        });
      }
    }
    candidates.sort((a, b) => a.score - b.score);
    return candidates[0];
  }
  function buildContinuousSerpentinePath(rows, fromRight, shape, params, orientation2, usePadChannelConnectors, keepouts = [], forceFirstDirection = false) {
    const start = toScanPoint(params.startPoint, orientation2);
    const end = toScanPoint(params.endPoint, orientation2);
    const points = [start];
    let current = start;
    let bestCompleted;
    const sameSideEndSide = nearestSide(shape.bounds, end);
    const sameSideStartSide = nearestSide(shape.bounds, start);
    const maxEndPadAxisDistance = (params.lineWidthMm + preferredWireSpacingMm(params)) * 1.5 + (params.traceShapeMode === "serpentine" && params.useNtcKeepouts ? ntcPadChannelOffsetMm(params) + params.lineWidthMm + params.minSpacingMm : 0);
    const rememberCompletion = (completedRows) => {
      if (usePadChannelConnectors && sameSideStartSide === sameSideEndSide && Math.abs(pointAxis(current, sameSideEndSide) - pointAxis(end, sameSideEndSide)) > maxEndPadAxisDistance) {
        return;
      }
      const occupied = occupiedSegments(points.slice(0, -1));
      const connector = usePadChannelConnectors ? safePadChannelConnectorPath(shape, current, end, params, occupied, false, keepouts) : safeConnectorPath(shape, current, end, params, occupied, keepouts);
      if (connector) {
        const completed = [...points];
        for (const point of connector.slice(1)) {
          const last = completed[completed.length - 1];
          if (!last || distance3(last, point) > EPS2) {
            completed.push(point);
          }
        }
        const connectorLength = pathLength(connector);
        const routeScore = isResistancePriority(params) ? scanPathScore(params, completed) : scanPathScore(params, points) - connectorLength * 2;
        const score = routeScore + completed.length * 1e-3;
        if (!bestCompleted || score > bestCompleted.score) {
          bestCompleted = { points: completed, score, completedRows };
        }
      }
    };
    for (const [rowIndex, row] of rows.entries()) {
      const candidate = chooseRowCandidate(
        shape,
        current,
        row,
        rowIndex,
        fromRight,
        points,
        params,
        usePadChannelConnectors && points.length === 1,
        keepouts,
        forceFirstDirection && points.length === 1
      );
      if (!candidate) {
        throw new Error("heater.error.noSpacingSolution");
      }
      appendConnector(points, candidate.connector);
      addPathPoint(points, candidate.exit);
      current = candidate.exit;
      rememberCompletion(rowIndex + 1);
    }
    if (!bestCompleted || bestCompleted.completedRows !== rows.length) {
      throw new Error("heater.error.noSpacingSolution");
    }
    return bestCompleted.points;
  }
  function scanPathScore(params, points) {
    const lengthMm = pathLength(points);
    if (isResistancePriority(params)) {
      return lengthMm;
    }
    return lengthMm;
  }
  function splitScanCut(rows) {
    const cuts = rows.filter((row) => row.length > 1).flatMap((row) => row.slice(1).map((interval, index) => (row[index].endX + interval.startX) / 2));
    return cuts.sort((a, b) => a - b)[Math.floor(cuts.length / 2)];
  }
  function buildBestContinuousSerpentinePath(rows, shape, params, orientation2, usePadChannelConnectors, keepouts = []) {
    const cut = splitScanCut(rows);
    if (cut !== void 0) {
      const pitch = Math.min(...rows.slice(1).map((row, index) => Math.abs(row[0].y - rows[index][0].y)).filter((step) => step > EPS2));
      const halfPitch = pitch / 2;
      params = { ...params, minSpacingMm: Math.max(params.minSpacingMm, pitch - params.lineWidthMm) };
      const strips = [-1, 1].map((side) => rows.map((row) => row.flatMap((interval) => {
        const startX = side < 0 ? interval.startX : Math.max(interval.startX, cut + halfPitch);
        const endX = side < 0 ? Math.min(interval.endX, cut - halfPitch) : interval.endX;
        return endX - startX > params.lineWidthMm ? [{ ...interval, startX, endX }] : [];
      })).filter((row) => row.length));
      if (strips.every((strip) => strip.every((row) => row.length === 1))) {
        for (const stripOrder of [strips, [...strips].reverse()]) {
          for (const reverse of [false, true]) {
            const first = reverse ? [...stripOrder[0]].reverse() : stripOrder[0];
            const second = reverse ? stripOrder[1] : [...stripOrder[1]].reverse();
            for (const startRight of [false, true]) {
              try {
                const points = buildContinuousSerpentinePath([...first, ...second], startRight, shape, params, orientation2, usePadChannelConnectors, keepouts, true);
                if (routeCopperSpacing(occupiedSegments(points), params.lineWidthMm, params.minSpacingMm) + 1e-3 < params.minSpacingMm)
                  continue;
                return points;
              } catch {
              }
            }
          }
        }
      }
      throw new Error("heater.error.noSpacingSolution");
    }
    const startBiasedRows = orderedRowsForStart(rows, params, shape, orientation2);
    const fromRight = startFromRightSide(params, shape, orientation2);
    const rowOrders = [
      startBiasedRows,
      [...startBiasedRows].reverse(),
      rows,
      [...rows].reverse()
    ];
    const paths = [];
    const seen = /* @__PURE__ */ new Set();
    for (const rowOrder of rowOrders) {
      for (const startRight of [fromRight, !fromRight]) {
        const key = `${startRight}:${rowOrder.map((row) => row[0]?.y.toFixed(6) ?? "").join("|")}`;
        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        try {
          const points = buildContinuousSerpentinePath(
            rowOrder,
            startRight,
            shape,
            params,
            orientation2,
            usePadChannelConnectors,
            keepouts
          );
          paths.push({
            points,
            score: scanPathScore(params, points)
          });
        } catch {
        }
      }
    }
    paths.sort((a, b) => b.score - a.score);
    if (!paths[0]) {
      throw new Error("heater.error.noSpacingSolution");
    }
    return paths[0].points;
  }
  function buildFreeEndpointSerpentinePath(rows, fromRight) {
    const points = [];
    for (const [rowIndex, row] of rows.entries()) {
      const { forward, ordered } = orderedRow(row, rowIndex, fromRight);
      for (const interval of ordered) {
        const segment = rowSegmentPoints(interval, forward);
        addPathPoint(points, segment.start);
        addPathPoint(points, segment.end);
      }
    }
    return points;
  }
  function pointAxis(point, side) {
    return side === "left" || side === "right" ? point.x : point.y;
  }
  function segmentParallelToSide(start, end, side) {
    return side === "left" || side === "right" ? Math.abs(start.x - end.x) <= EPS2 : Math.abs(start.y - end.y) <= EPS2;
  }
  function directConnectorPoints(start, end) {
    if (distance3(start, end) <= EPS2) {
      return [start];
    }
    if (Math.abs(start.x - end.x) <= EPS2 || Math.abs(start.y - end.y) <= EPS2) {
      return [start, end];
    }
    return [start, { x: start.x, y: end.y }, end];
  }
  function padDiameterMm(pad) {
    return Number.isFinite(pad.diameterMm) && pad.diameterMm && pad.diameterMm > 0 ? pad.diameterMm : DEFAULT_PAD_DIAMETER_MM;
  }
  function padRingLineWidthMm(pad) {
    return padDiameterMm(pad) < NARROW_PAD_DIAMETER_THRESHOLD_MM ? NARROW_PAD_RING_LINE_WIDTH_MM : PAD_RING_LINE_WIDTH_MM;
  }
  function padRingContactRadiusMm(params, pad, currentDistanceMm) {
    const padRadiusMm = padDiameterMm(pad) / 2;
    if (pad.isExisting) {
      return Math.max(0, padRadiusMm - Math.min(params.lineWidthMm / 2, padRadiusMm / 2));
    }
    const ringLineWidthMm = padRingLineWidthMm(pad);
    const ringInnerRadiusMm = padRadiusMm;
    const ringOuterRadiusMm = padRadiusMm + ringLineWidthMm;
    const minOverlapMm = Math.min(ringLineWidthMm * 0.75, Math.max(params.lineWidthMm / 2, 0.05));
    const contactMinRadiusMm = ringInnerRadiusMm + minOverlapMm;
    const contactMaxRadiusMm = ringOuterRadiusMm - Math.min(ringLineWidthMm * 0.25, 0.05);
    const preferredRadiusMm = Math.max(contactMinRadiusMm, Math.min(contactMaxRadiusMm, currentDistanceMm));
    return Math.max(ringInnerRadiusMm, Math.min(ringOuterRadiusMm, preferredRadiusMm));
  }
  function padConnectionSearchRadiusMm(params, pad) {
    return padDiameterMm(pad) / 2 + padRingLineWidthMm(pad) + Math.max(params.lineWidthMm, params.minSpacingMm, 0.5);
  }
  function padConnectionTrimRadiusMm(params, pad, currentDistanceMm) {
    return padRingContactRadiusMm(params, pad, currentDistanceMm);
  }
  function padTraceEndpointAtRadius(params, pad, target, radiusMm) {
    const legLength = distance3(pad.point, target);
    if (legLength <= EPS2) {
      return pad.point;
    }
    const trimMm = Math.min(radiusMm, legLength);
    const ratio = trimMm / legLength;
    return {
      x: pad.point.x + (target.x - pad.point.x) * ratio,
      y: pad.point.y + (target.y - pad.point.y) * ratio
    };
  }
  function padTraceConnectionPoint(params, pad, current, neighbor) {
    const target = distance3(current, pad.point) > EPS2 ? current : neighbor;
    const currentDistanceMm = distance3(current, pad.point);
    return padTraceEndpointAtRadius(params, pad, target, padConnectionTrimRadiusMm(params, pad, currentDistanceMm));
  }
  function pointNearPadConnectionArea(params, point, pad) {
    return distance3(point, pad.point) <= padConnectionSearchRadiusMm(params, pad);
  }
  function trimPadEndpointOverlap(points, params) {
    if (points.length < 2) {
      return points;
    }
    const trimmed = [...points];
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if (params.startPad && pointNearPadConnectionArea(params, first, params.startPad)) {
      trimmed[0] = padTraceConnectionPoint(params, params.startPad, first, trimmed[1]);
    }
    if (params.endPad && pointNearPadConnectionArea(params, last, params.endPad)) {
      trimmed[trimmed.length - 1] = padTraceConnectionPoint(params, params.endPad, last, trimmed[trimmed.length - 2]);
    }
    return simplifyPath(trimmed);
  }
  function buildScanPath(params, orientation2, count, pitchOverrideMm) {
    const originalShape = params.areaShape ?? rectToAreaShape(params.area);
    const shape = toScanShape(originalShape, orientation2);
    const scanParams = scanParamsForOrientation(params, shape, orientation2);
    const sameSideChannel = sameSideLeadChannel(params, originalShape);
    const reserve = reserveForOrientation(sameSideChannel, orientation2);
    const pitchMm = pitchOverrideMm && pitchOverrideMm > EPS2 ? pitchOverrideMm : edgeBalancedPitch(params, shape.bounds.height, count);
    if (reserve && params.traceShapeMode === "serpentine" && params.useNtcKeepouts && reserve.lineMm !== void 0) {
      const side = reserve.crossSide ?? reserve.intervalSide;
      const offset = ntcPadChannelOffsetMm({ ...scanParams, minSpacingMm: Math.max(scanParams.minSpacingMm, pitchMm - params.lineWidthMm) });
      reserve.lineMm += (side === "top" || side === "left" ? 1 : -1) * offset;
      reserve.widthMm += offset;
    }
    const inset = edgeBalancedInset(params, pitchMm);
    const keepouts = scanParams.startPad || scanParams.endPad ? padKeepouts(scanParams, shape, pitchMm + centerlineClearanceMm(scanParams)) : [];
    let rows = scanRows(shape, count, inset, reserve, pitchOverrideMm, keepouts);
    const cut = splitScanCut(rows);
    if (reserve?.crossSide && params.traceShapeMode === "serpentine" && params.useNtcKeepouts && reserve.lineMm !== void 0 && cut !== void 0 && (cut < Math.min(scanParams.startPoint.x, scanParams.endPoint.x) || cut > Math.max(scanParams.startPoint.x, scanParams.endPoint.x))) {
      reserve.lineMm += reserve.crossSide === "top" ? pitchMm : -pitchMm;
      reserve.widthMm += pitchMm;
      rows = scanRows(shape, count, inset, reserve, pitchOverrideMm, keepouts);
    }
    if (rows.length === 0) {
      throw new Error("heater.error.noSpacingSolution");
    }
    const spacingMm = pitchMm - params.lineWidthMm;
    const scanPath = [];
    const continuousPath = params.freeRouteEndpoints ? buildFreeEndpointSerpentinePath(rows, startFromRightSide(params, shape, "horizontal")) : buildBestContinuousSerpentinePath(rows, shape, scanParams, "horizontal", Boolean(sameSideChannel), keepouts);
    scanPath.push(...continuousPath);
    const routedPoints = clampPathToShape(simplifyPath(scanPath).map((point) => fromScanPoint(point, orientation2)), originalShape);
    const padTrimmedPoints = params.freeRouteEndpoints ? routedPoints : trimPadEndpointOverlap(routedPoints, params);
    const separatedPoints = separateSerpentinePadCopper(padTrimmedPoints, params);
    const roundedPoints = roundedSerpentinePath(simplifyPath(separatedPoints), params, originalShape, pitchMm);
    return {
      points: clampPathToShape(roundedPoints, originalShape),
      rowCount: rows.length,
      pitchMm,
      spacingMm
    };
  }
  function clampPointToBounds(point, bounds) {
    return {
      x: Math.min(Math.max(point.x, bounds.left), bounds.right),
      y: Math.min(Math.max(point.y, bounds.top), bounds.bottom)
    };
  }
  function clampPointToInsetBounds(point, bounds, insetMm) {
    const inset = Math.max(0, insetMm);
    if (bounds.width <= inset * 2 || bounds.height <= inset * 2) {
      return clampPointToBounds(point, bounds);
    }
    return clampPointToBounds(point, {
      left: bounds.left + inset,
      right: bounds.right - inset,
      top: bounds.top + inset,
      bottom: bounds.bottom - inset,
      width: bounds.width - inset * 2,
      height: bounds.height - inset * 2,
      centerX: bounds.centerX,
      centerY: bounds.centerY
    });
  }
  function clampPathToShape(points, shape) {
    return points.map((point) => pointInShapeOrBoundary(shape, point) ? point : clampPointToBounds(point, shape.bounds));
  }
  function pointsToSegments(points, layer, role) {
    const segments = [];
    for (let index = 1; index < points.length; index += 1) {
      const start = points[index - 1];
      const end = points[index];
      if (distance3(start, end) > EPS2) {
        segments.push({ start, end, layer, role });
      }
    }
    return segments;
  }
  function polarPoint(center, radiusMm, angleRad) {
    return {
      x: center.x + Math.cos(angleRad) * radiusMm,
      y: center.y + Math.sin(angleRad) * radiusMm
    };
  }
  function pointAngle(center, point) {
    const angle = Math.atan2(point.y - center.y, point.x - center.x);
    return angle >= 0 ? angle : angle + Math.PI * 2;
  }
  function halfAngleForChord(chordMm, radiusMm) {
    return Math.asin(Math.min(0.95, chordMm / Math.max(radiusMm * 2, EPS2)));
  }
  function clockwiseDeltaRad(from, to) {
    return (to - from + Math.PI * 2) % (Math.PI * 2);
  }
  function counterClockwiseDeltaRad(from, to) {
    return (from - to + Math.PI * 2) % (Math.PI * 2);
  }
  function appendArcPoints(points, center, radiusMm, startAngleRad, endAngleRad, clockwise) {
    const delta = clockwise ? clockwiseDeltaRad(startAngleRad, endAngleRad) : counterClockwiseDeltaRad(startAngleRad, endAngleRad);
    const maxStepRad = Math.min(Math.PI / 40, 2 * Math.acos(Math.max(-1, 1 - 1e-4 / Math.max(radiusMm, 1e-4))));
    const steps = Math.max(8, Math.ceil(delta / maxStepRad));
    for (let step = 1; step <= steps; step += 1) {
      const ratio = step / steps;
      const angle = clockwise ? startAngleRad + delta * ratio : startAngleRad - delta * ratio;
      addPathPoint(points, polarPoint(center, radiusMm, angle));
    }
  }
  function appendChordSemicircleBridge(points, start, end, bulgeToward) {
    const chordLengthMm = distance3(start, end);
    if (chordLengthMm <= 1e-3) {
      addPathPoint(points, end);
      return;
    }
    const bridgeCenter = {
      x: (start.x + end.x) / 2,
      y: (start.y + end.y) / 2
    };
    const radiusMm = chordLengthMm / 2;
    const axis = {
      x: (end.x - start.x) / chordLengthMm,
      y: (end.y - start.y) / chordLengthMm
    };
    let normal = { x: -axis.y, y: axis.x };
    if ((bulgeToward.x - bridgeCenter.x) * normal.x + (bulgeToward.y - bridgeCenter.y) * normal.y < 0) {
      normal = { x: -normal.x, y: -normal.y };
    }
    const maxStepRad = Math.min(Math.PI / 40, 2 * Math.acos(Math.max(-1, 1 - 1e-4 / Math.max(radiusMm, 1e-4))));
    const steps = Math.max(8, Math.ceil(Math.PI / maxStepRad));
    for (let step = 1; step <= steps; step += 1) {
      const angle = Math.PI - Math.PI * (step / steps);
      addPathPoint(points, {
        x: bridgeCenter.x + radiusMm * (Math.cos(angle) * axis.x + Math.sin(angle) * normal.x),
        y: bridgeCenter.y + radiusMm * (Math.cos(angle) * axis.y + Math.sin(angle) * normal.y)
      });
    }
  }
  function circularRadiusInsideShape(shape, center, angleRad, insetMm) {
    const rayEnd = {
      x: center.x + Math.cos(angleRad) * Math.max(shape.bounds.width, shape.bounds.height) * 2,
      y: center.y + Math.sin(angleRad) * Math.max(shape.bounds.width, shape.bounds.height) * 2
    };
    let nearest = Number.POSITIVE_INFINITY;
    for (const ring of shape.rings) {
      for (let index = 1; index < ring.length; index += 1) {
        const start = ring[index - 1];
        const end = ring[index];
        const dx = rayEnd.x - center.x;
        const dy = rayEnd.y - center.y;
        const ex = end.x - start.x;
        const ey = end.y - start.y;
        const denominator = dx * ey - dy * ex;
        if (Math.abs(denominator) <= EPS2) {
          continue;
        }
        const qx = start.x - center.x;
        const qy = start.y - center.y;
        const t2 = (qx * ey - qy * ex) / denominator;
        const u = (qx * dy - qy * dx) / denominator;
        if (t2 > EPS2 && u >= -EPS2 && u <= 1 + EPS2) {
          nearest = Math.min(nearest, t2 * Math.hypot(dx, dy));
        }
      }
    }
    return Math.max(0, nearest - insetMm);
  }
  function circularOuterRadius(shape, center, insetMm) {
    let radius = Number.POSITIVE_INFINITY;
    const samples = 96;
    for (let index = 0; index < samples; index += 1) {
      radius = Math.min(radius, circularRadiusInsideShape(shape, center, Math.PI * 2 * index / samples, insetMm));
    }
    return Number.isFinite(radius) ? radius : 0;
  }
  function circularEntrySide(params, shape) {
    const startSide = nearestSide(shape.bounds, params.startPoint);
    const endSide = nearestSide(shape.bounds, params.endPoint);
    return startSide === endSide ? startSide : pairedPadEntrySide(params, shape.bounds);
  }
  function circularLocalFrame(center, entrySide, normal) {
    const toLocal = (point) => {
      const dx = point.x - center.x;
      const dy = point.y - center.y;
      if (normal)
        return { x: dx * normal.y - dy * normal.x, y: dx * normal.x + dy * normal.y };
      switch (entrySide) {
        case "top":
          return { x: -dx, y: -dy };
        case "left":
          return { x: dy, y: -dx };
        case "right":
          return { x: -dy, y: dx };
        case "bottom":
        default:
          return { x: dx, y: dy };
      }
    };
    const fromLocal = (point) => {
      if (normal)
        return { x: center.x + point.x * normal.y + point.y * normal.x, y: center.y - point.x * normal.x + point.y * normal.y };
      switch (entrySide) {
        case "top":
          return { x: center.x - point.x, y: center.y - point.y };
        case "left":
          return { x: center.x - point.y, y: center.y + point.x };
        case "right":
          return { x: center.x + point.y, y: center.y - point.x };
        case "bottom":
        default:
          return { x: center.x + point.x, y: center.y + point.y };
      }
    };
    return { toLocal, fromLocal };
  }
  function circularLocalEndpoint(sideSign, vertical, radiusMm, halfGapMm) {
    return circularLocalEndpointAtGap(sideSign, vertical, radiusMm, halfGapMm);
  }
  function circularLocalEndpointAtGap(sideSign, vertical, radiusMm, halfGapMm) {
    const safeHalfGapMm = Math.min(Math.max(0, halfGapMm), Math.max(0, radiusMm - EPS2));
    const y = Math.sqrt(Math.max(0, radiusMm * radiusMm - safeHalfGapMm * safeHalfGapMm));
    return {
      x: sideSign * safeHalfGapMm,
      y: vertical === "bottom" ? y : -y
    };
  }
  function appendCircularSideArcWithGaps(points, radiusMm, sideSign, fromVertical, toVertical, fromHalfGapMm, toHalfGapMm) {
    const center = { x: 0, y: 0 };
    const start = circularLocalEndpointAtGap(sideSign, fromVertical, radiusMm, fromHalfGapMm);
    const end = circularLocalEndpointAtGap(sideSign, toVertical, radiusMm, toHalfGapMm);
    addPathPoint(points, start);
    const clockwise = sideSign < 0 && fromVertical === "bottom" || sideSign > 0 && fromVertical === "top";
    appendArcPoints(points, center, radiusMm, pointAngle(center, start), pointAngle(center, end), clockwise);
  }
  function appendCircularCenterTurn(points, sideSign, vertical, radiusMm) {
    const start = { x: sideSign * radiusMm, y: 0 };
    const end = { x: -sideSign * radiusMm, y: 0 };
    const bulgeToward = { x: 0, y: vertical === "top" ? radiusMm : -radiusMm };
    addPathPoint(points, start);
    appendChordSemicircleBridge(points, start, end, bulgeToward);
  }
  function buildCircularAreaPath(params, option) {
    const shape = params.areaShape ?? rectToAreaShape(params.area);
    const inset = routingInset(params);
    const center = { x: shape.bounds.centerX, y: shape.bounds.centerY };
    let outerRadiusMm = circularOuterRadius(shape, center, inset);
    const pitchMm = option.pitchMm;
    const spacingMm = option.spacingMm;
    if (outerRadiusMm <= params.lineWidthMm || pitchMm <= params.lineWidthMm) {
      throw new Error("heater.error.noSpacingSolution");
    }
    let entryNormal;
    if (params.customPadPositions && nearestSide(shape.bounds, params.startPoint) === nearestSide(shape.bounds, params.endPoint)) {
      const startDirection = normalizedVector(center, params.startPoint);
      const endDirection = normalizedVector(center, params.endPoint);
      if (startDirection && endDirection)
        entryNormal = normalizedVector({ x: 0, y: 0 }, { x: startDirection.x + endDirection.x, y: startDirection.y + endDirection.y });
    }
    const frame = circularLocalFrame(center, circularEntrySide(params, shape), entryNormal);
    const localStart = frame.toLocal(params.startPoint);
    const localEnd = frame.toLocal(params.endPoint);
    if (params.customPadPositions && Math.abs(localStart.x) + Math.abs(localEnd.x) < EPS2)
      throw new Error("heater.error.noSpacingSolution");
    if (params.customPadPositions) {
      for (const pad of [params.startPad, params.endPad]) {
        if (pad)
          outerRadiusMm = Math.min(outerRadiusMm, distance3(center, pad.point) - padOuterRadius(pad) - params.minSpacingMm - params.lineWidthMm / 2);
      }
    }
    const centerlineGapMm = Math.max(pitchMm, params.lineWidthMm);
    const localBoxes = (params.ntcKeepouts ?? []).map((ntc) => {
      const expansion = ntc.clearanceMm + params.minSpacingMm + params.lineWidthMm / 2 + 0.05;
      const corners = [-1, 1].flatMap((x) => [-1, 1].map((y) => frame.toLocal({
        x: ntc.center.x + x * (ntc.widthMm / 2 + expansion),
        y: ntc.center.y + y * (ntc.heightMm / 2 + expansion)
      })));
      const box = { left: Math.min(...corners.map((p) => p.x)), right: Math.max(...corners.map((p) => p.x)), top: Math.min(...corners.map((p) => p.y)), bottom: Math.max(...corners.map((p) => p.y)) };
      return box;
    });
    const automaticLeadBoxes = params.customPadPositions ? [] : [params.startPad, params.endPad].flatMap((pad) => {
      if (!pad)
        return [];
      const point = frame.toLocal(pad.point);
      const clearance = padOuterRadius(pad) + Math.max(params.minSpacingMm, spacingMm) + params.lineWidthMm / 2 + 0.05;
      if (point.y <= 0 || distance3(center, pad.point) - clearance > outerRadiusMm)
        return [];
      return [{ left: point.x - clearance, right: point.x + clearance, top: point.y - clearance, bottom: outerRadiusMm + clearance }];
    });
    const routingBoxes = [...localBoxes, ...automaticLeadBoxes];
    let centerTurnRadiusMm = centerlineGapMm / 2;
    for (const box of localBoxes) {
      const nearestRadius = Math.hypot(Math.max(box.left, 0, -box.right), Math.max(box.top, 0, -box.bottom));
      if (nearestRadius <= centerTurnRadiusMm) {
        centerTurnRadiusMm = Math.max(centerTurnRadiusMm, Math.hypot(Math.max(Math.abs(box.left), Math.abs(box.right)), Math.max(Math.abs(box.top), Math.abs(box.bottom))));
      }
    }
    const innerBodyRadiusMm = centerTurnRadiusMm;
    const sideRingCount = Math.floor((outerRadiusMm - innerBodyRadiusMm) / pitchMm);
    const radiusCount = sideRingCount;
    if (radiusCount < 2) {
      throw new Error("heater.error.noSpacingSolution");
    }
    const radii = Array.from(
      { length: radiusCount },
      (_, index) => localBoxes.length ? outerRadiusMm - pitchMm * index : innerBodyRadiusMm + pitchMm * (radiusCount - index)
    );
    const ringGap = (index, end) => {
      if (!routingBoxes.length)
        return centerlineGapMm / 2;
      const pair = end === "top" ? index - index % 2 : index % 2 ? index : index - 1;
      if (pair < 0)
        return centerlineGapMm / 2;
      if (pair + 1 >= radii.length)
        return centerTurnRadiusMm;
      const inner = radii[pair + 1];
      const outer = radii[pair];
      let angle = Math.asin(Math.min(1, centerlineGapMm / 2 / inner));
      for (const box of routingBoxes) {
        const near = Math.max(0, end === "top" ? -box.bottom : box.top);
        const far = end === "top" ? -box.top : box.bottom;
        const maxX = Math.max(Math.abs(box.left), Math.abs(box.right));
        const minX = Math.max(0, box.left, -box.right);
        if (far <= 0 || Math.hypot(minX, near) > outer || Math.hypot(maxX, far) < inner)
          continue;
        const radius = Math.min(outer, Math.max(inner, Math.hypot(maxX, near)));
        const x = Math.min(maxX, Math.sqrt(Math.max(0, radius * radius - near * near)));
        angle = Math.max(angle, Math.asin(Math.min(1, x / radius)));
      }
      return radii[index] * Math.sin(angle);
    };
    const innerSideRadius = radii[radii.length - 1];
    if (innerSideRadius - centerTurnRadiusMm < pitchMm - EPS2) {
      throw new Error("heater.error.noSpacingSolution");
    }
    const startSide = localStart.x <= localEnd.x ? -1 : 1;
    const outerStartHalfGapMm = Math.min(Math.abs(localStart.x), Math.max(0, radii[0] - EPS2));
    const outerEndHalfGapMm = Math.min(Math.abs(localEnd.x), Math.max(0, radii[0] - EPS2));
    const localPoints = [];
    let side = startSide;
    let vertical = "bottom";
    addPathPoint(localPoints, localStart);
    addPathPoint(localPoints, circularLocalEndpointAtGap(side, "bottom", radii[0], outerStartHalfGapMm));
    appendCircularSideArcWithGaps(localPoints, radii[0], side, "bottom", "top", outerStartHalfGapMm, ringGap(0, "top"));
    vertical = "top";
    if (radii.length > 1) {
      addPathPoint(localPoints, circularLocalEndpoint(side, vertical, radii[1], ringGap(1, vertical)));
    }
    for (let index = 1; index < radii.length; index += 1) {
      const radiusMm = radii[index];
      const nextVertical = vertical === "bottom" ? "top" : "bottom";
      appendCircularSideArcWithGaps(localPoints, radiusMm, side, vertical, nextVertical, ringGap(index, vertical), ringGap(index, nextVertical));
      vertical = nextVertical;
      if (index < radii.length - 1) {
        addPathPoint(localPoints, circularLocalEndpoint(side, vertical, radii[index + 1], ringGap(index + 1, vertical)));
      }
    }
    side = -side;
    appendCircularCenterTurn(localPoints, -side, vertical, centerTurnRadiusMm);
    addPathPoint(localPoints, circularLocalEndpoint(side, vertical, innerSideRadius, ringGap(radii.length - 1, vertical)));
    for (let index = radii.length - 1; index >= 1; index -= 1) {
      const radiusMm = radii[index];
      const nextVertical = vertical === "bottom" ? "top" : "bottom";
      appendCircularSideArcWithGaps(localPoints, radiusMm, side, vertical, nextVertical, ringGap(index, vertical), ringGap(index, nextVertical));
      vertical = nextVertical;
      if (index > 1) {
        addPathPoint(localPoints, circularLocalEndpoint(side, vertical, radii[index - 1], ringGap(index - 1, vertical)));
      }
    }
    addPathPoint(localPoints, circularLocalEndpoint(side, vertical, radii[0], ringGap(0, vertical)));
    appendCircularSideArcWithGaps(localPoints, radii[0], side, vertical, "bottom", ringGap(0, vertical), outerEndHalfGapMm);
    addPathPoint(localPoints, localEnd);
    const points = localPoints.map((point) => frame.fromLocal(point));
    if (!segmentInsideShape(shape, points[0], points[1]) || !segmentInsideShape(shape, points[points.length - 2], points[points.length - 1])) {
      throw new Error("heater.error.noSpacingSolution");
    }
    if (points.length < 4) {
      throw new Error("heater.error.noSpacingSolution");
    }
    return {
      points,
      rowCount: radii.length,
      pitchMm,
      spacingMm,
      gapAngleRad: 2 * halfAngleForChord(centerlineGapMm, outerRadiusMm),
      outerRadiusMm,
      innerRadiusMm: centerTurnRadiusMm
    };
  }
  function buildMetrics(params, shape, path, option, topLayerSegments, heaterSegments, leadSegmentsForMetrics) {
    const singleLayerHeaterLengthMm = heaterSegments.reduce((sum, segment) => sum + segmentLength(segment), 0);
    const singleLayerLeadLengthMm = leadSegmentsForMetrics.reduce((sum, segment) => sum + segmentLength(segment), 0);
    const singleLayerLengthMm = singleLayerHeaterLengthMm + singleLayerLeadLengthMm;
    const totalLengthMm = singleLayerLengthMm * (params.doubleLayer ? 2 : 1);
    const areaMm2 = Math.max(heatingAreaMm2(shape), EPS2);
    const targetResistanceOhm = targetSingleLayerResistance(params);
    const sopRatio = lineLengthRatio(targetResistanceOhm, params.materialThicknessMm, params.materialResistivity);
    const theoreticalLengthMm = targetLineLength(sopRatio, params.lineWidthMm, params.groupCount);
    const actualLineWidthMm = params.lineWidthMm;
    const longestSegmentMm = topLayerSegments.reduce((longest, segment) => Math.max(longest, segmentLength(segment)), 0);
    const fillRate = Math.min(1, singleLayerHeaterLengthMm * actualLineWidthMm / areaMm2);
    return {
      areaWidthMm: shape.bounds.width,
      areaHeightMm: shape.bounds.height,
      usableWidthMm: effectiveBounds(params).width,
      usableHeightMm: effectiveBounds(params).height,
      heatingAreaMm2: areaMm2,
      rowCount: path.rowCount,
      orientation: option.orientation,
      pitchMm: path.pitchMm,
      spacingMm: path.spacingMm,
      centerLineSpacingMm: path.pitchMm,
      wireSpacingMm: path.spacingMm,
      safeMarginMm: recommendedMarginMm(params),
      targetResistanceOhm,
      sopRatio,
      theoreticalLengthMm,
      actualLineWidthMm,
      longestSegmentMm,
      singleLayerHeaterLengthMm,
      singleLayerLeadLengthMm,
      singleLayerLengthMm,
      totalLengthMm,
      fillRate,
      targetLengthMm: theoreticalLengthMm
    };
  }
  function buildRouteForPlan(params, option) {
    const shape = params.areaShape ?? rectToAreaShape(params.area);
    const path = buildScanPath(params, option.orientation, option.count, option.pitchMm);
    if (path.spacingMm + EPS2 < minimumWireSpacingMm(params)) {
      throw new Error("heater.error.noSpacingSolution");
    }
    const heaterTop = pointsToSegments(path.points, "top", "heater");
    const topLayerSegments = heaterTop;
    const bottomLayerSegments = [];
    const segments = [...topLayerSegments, ...bottomLayerSegments];
    const metrics = buildMetrics(params, shape, path, option, topLayerSegments, heaterTop, []);
    const estimated = estimatePowerForWidth(params, metrics.singleLayerLengthMm, metrics.actualLineWidthMm);
    const spacingOption = {
      ...option,
      pitchMm: path.pitchMm,
      spacingMm: path.spacingMm,
      estimatedLengthMm: metrics.singleLayerLengthMm,
      estimatedResistanceOhm: estimated.resistance,
      estimatedPowerW: estimated.power,
      powerErrorRatio: (estimated.power - params.targetPowerW) / params.targetPowerW,
      leadLengthMm: 0,
      valid: path.spacingMm > EPS2
    };
    const route = {
      segments,
      topLayerSegments,
      bottomLayerSegments,
      metrics,
      spacingOption,
      warnings: params.cornerStyle === "arc" ? ["heater.warning.arcApproximation"] : []
    };
    assertSerpentinePadClearance(params, route);
    if (params.useNtcKeepouts) {
      assertRouteClearance(route.segments, route.metrics.actualLineWidthMm, route.metrics.wireSpacingMm);
      assertNtcClearance(params, route);
    }
    return route;
  }
  function buildCircularAreaRoute(params, option) {
    const shape = params.areaShape ?? rectToAreaShape(params.area);
    const path = buildCircularAreaPath(params, option);
    if (path.spacingMm + EPS2 < minimumWireSpacingMm(params)) {
      throw new Error("heater.error.noSpacingSolution");
    }
    const heaterTop = pointsToSegments(path.points, "top", "heater").map((segment) => ({
      ...segment,
      allowArcInPolyline: true
    }));
    const topLayerSegments = heaterTop;
    const bottomLayerSegments = [];
    const segments = [...topLayerSegments, ...bottomLayerSegments];
    const metrics = buildMetrics(params, shape, path, option, topLayerSegments, heaterTop, []);
    const estimated = estimatePowerForWidth(params, metrics.singleLayerLengthMm, metrics.actualLineWidthMm);
    const spacingOption = {
      ...option,
      count: path.rowCount,
      pitchMm: path.pitchMm,
      spacingMm: path.spacingMm,
      estimatedLengthMm: metrics.singleLayerLengthMm,
      estimatedResistanceOhm: estimated.resistance,
      estimatedPowerW: estimated.power,
      powerErrorRatio: (estimated.power - params.targetPowerW) / params.targetPowerW,
      leadLengthMm: 0,
      valid: path.spacingMm > EPS2
    };
    return {
      segments,
      topLayerSegments,
      bottomLayerSegments,
      metrics,
      spacingOption,
      warnings: ["heater.warning.arcApproximation"]
    };
  }
  function gridExpansionDirectionForPad(shape, point) {
    const side = nearestSide(shape.bounds, point);
    if (side === "left") {
      return { x: 1, y: 0 };
    }
    if (side === "right") {
      return { x: -1, y: 0 };
    }
    if (side === "top") {
      return { x: 0, y: 1 };
    }
    return { x: 0, y: -1 };
  }
  function gridExpansionPadDiameter(pad) {
    return Number.isFinite(pad?.diameterMm) && pad?.diameterMm && pad.diameterMm > 0 ? pad.diameterMm : DEFAULT_PAD_DIAMETER_MM;
  }
  function gridExpansionRoutingPadDiameter() {
    return 2;
  }
  function gridExpansionPadOuterRadius(pad) {
    if (pad?.isExisting) {
      return (pad.keepoutDiameterMm ?? gridExpansionPadDiameter(pad)) / 2;
    }
    const diameterMm = gridExpansionPadDiameter(pad);
    const ringLineWidthMm = diameterMm < NARROW_PAD_DIAMETER_THRESHOLD_MM ? NARROW_PAD_RING_LINE_WIDTH_MM : PAD_RING_LINE_WIDTH_MM;
    return Math.max(gridExpansionRoutingPadDiameter() / 2, diameterMm / 2 + ringLineWidthMm);
  }
  function gridExpansionPadKeepoutRadius(pad, params) {
    const padRadiusMm = gridExpansionPadOuterRadius(pad);
    return padRadiusMm + params.lineWidthMm / 2 + Math.max(params.minSpacingMm, 0.2);
  }
  function gridExpansionPadContactOffset(pad, params) {
    return Math.max(0, gridExpansionPadDiameter(pad) / 2 - params.lineWidthMm / 2);
  }
  function gridExpansionPadSizeMm(_params) {
    return Math.max(
      gridExpansionRoutingPadDiameter(),
      gridExpansionRoutingPadDiameter()
    );
  }
  function edgeBalancedGridExpansionLayout(bounds, lineWidthMm, spacingMm, minEdgeClearanceMm, lockSpacing) {
    const desiredPitchMm = lineWidthMm + spacingMm;
    const minPitchMm = Math.max(0.2, desiredPitchMm * 0.5);
    const maxCols = Math.max(2, Math.floor((bounds.width - lineWidthMm - minEdgeClearanceMm * 2) / minPitchMm) + 1);
    const maxRows = Math.max(2, Math.floor((bounds.height - lineWidthMm - minEdgeClearanceMm * 2) / minPitchMm) + 1);
    let best;
    const addCandidate = (cols, rows, pitchMm) => {
      if (!Number.isFinite(pitchMm) || pitchMm < 0.2) {
        return;
      }
      const candidateLineWidthMm = lockSpacing ? pitchMm - spacingMm : lineWidthMm;
      const candidateSpacingMm = lockSpacing ? spacingMm : pitchMm - lineWidthMm;
      if (candidateLineWidthMm < 0.25 || candidateSpacingMm < 0.25) {
        return;
      }
      const edgeX = (bounds.width - (cols - 1) * pitchMm - candidateLineWidthMm) / 2;
      const edgeY = (bounds.height - (rows - 1) * pitchMm - candidateLineWidthMm) / 2;
      if (edgeX + EPS2 < minEdgeClearanceMm || edgeY + EPS2 < minEdgeClearanceMm || Math.abs(edgeX - edgeY) > 1e-3) {
        return;
      }
      const score = Math.abs(pitchMm - desiredPitchMm) / Math.max(desiredPitchMm, EPS2) + Math.abs(candidateLineWidthMm - lineWidthMm) / Math.max(lineWidthMm, EPS2) * 0.25 - cols * rows * 1e-6;
      const candidateHasEvenRows = rows % 2 === 0;
      const bestHasEvenRows = best ? best.rows % 2 === 0 : false;
      if (!best || candidateHasEvenRows && !bestHasEvenRows || candidateHasEvenRows === bestHasEvenRows && score < best.score) {
        best = {
          cols,
          rows,
          pitchMm,
          lineWidthMm: candidateLineWidthMm,
          spacingMm: candidateSpacingMm,
          edgeClearanceMm: (edgeX + edgeY) / 2,
          offsetX: bounds.left + edgeX + candidateLineWidthMm / 2,
          offsetY: bounds.top + edgeY + candidateLineWidthMm / 2,
          score
        };
      }
    };
    if (Math.abs(bounds.width - bounds.height) <= 1e-3) {
      const maxCount = Math.max(2, Math.min(maxCols, maxRows));
      for (let count = 2; count <= maxCount; count += 1) {
        addCandidate(count, count, desiredPitchMm);
      }
    }
    for (let cols = 2; cols <= maxCols; cols += 1) {
      for (let rows = 2; rows <= maxRows; rows += 1) {
        const countDelta = cols - rows;
        if (countDelta === 0) {
          continue;
        }
        addCandidate(cols, rows, (bounds.width - bounds.height) / countDelta);
      }
    }
    return best;
  }
  function gridExpansionSizing(params, fixedSpacingMm) {
    const shape = params.areaShape ?? rectToAreaShape(params.area);
    const marginMm = Math.max(0, params.marginMm);
    const usableWidthMm = shape.bounds.width - 2 * marginMm;
    const usableHeightMm = shape.bounds.height - 2 * marginMm;
    const padSizeMm = gridExpansionPadSizeMm(params);
    const usableAreaMm2 = Math.max(0, usableWidthMm * usableHeightMm - 2 * padSizeMm * padSizeMm);
    const targetResistanceOhm = targetSingleLayerResistance(params);
    const thicknessMm = params.materialThicknessMm;
    const groupCount = Math.max(1, params.groupCount);
    if (usableAreaMm2 <= EPS2 || targetResistanceOhm <= EPS2 || thicknessMm <= EPS2 || params.materialResistivity <= EPS2) {
      throw new Error("heater.error.noSpacingSolution");
    }
    const k = usableAreaMm2 * params.materialResistivity / (1e3 * targetResistanceOhm * thicknessMm * groupCount);
    let traceWidthMm;
    let spacingMm;
    const resolvedFixedSpacingMm = fixedSpacingMm ?? ((params.lineWidthMode ?? "auto") === "fixed" && params.spacingMode !== "manual" ? void 0 : params.manualSpacingMm);
    if (resolvedFixedSpacingMm !== void 0 && resolvedFixedSpacingMm > EPS2) {
      spacingMm = resolvedFixedSpacingMm;
      const discriminant = spacingMm * spacingMm + 4 * k;
      if (discriminant < 0) {
        throw new Error("heater.error.noSpacingSolution");
      }
      traceWidthMm = (-spacingMm + Math.sqrt(discriminant)) / 2;
    } else {
      traceWidthMm = selectedLineWidthMm(params);
      spacingMm = k / Math.max(traceWidthMm, EPS2) - traceWidthMm;
    }
    let pitchMm = traceWidthMm + spacingMm;
    const balancedLayout = edgeBalancedGridExpansionLayout(
      shape.bounds,
      traceWidthMm,
      spacingMm,
      marginMm,
      resolvedFixedSpacingMm !== void 0 && resolvedFixedSpacingMm > EPS2
    );
    if (!balancedLayout) {
      throw new Error("heater.error.noSpacingSolution");
    }
    traceWidthMm = balancedLayout.lineWidthMm;
    spacingMm = balancedLayout.spacingMm;
    pitchMm = balancedLayout.pitchMm;
    const theoreticalLengthMm = usableAreaMm2 / Math.max(pitchMm, EPS2);
    if (traceWidthMm < 0.25 || spacingMm < 0.25 || theoreticalLengthMm > 5e4 || pitchMm < 0.2 || !Number.isFinite(traceWidthMm) || !Number.isFinite(spacingMm) || !Number.isFinite(theoreticalLengthMm)) {
      throw new Error("heater.error.noSpacingSolution");
    }
    return {
      traceWidthMm,
      spacingMm,
      pitchMm,
      theoreticalLengthMm,
      edgeClearanceMm: balancedLayout.edgeClearanceMm
    };
  }
  function gridCellKey(cell) {
    return `${cell.c},${cell.r}`;
  }
  function gridLogNumber(value) {
    return Number.isFinite(value) ? Number(value.toFixed(4)) : value;
  }
  function sameGridCell(a, b) {
    return a.c === b.c && a.r === b.r;
  }
  function adjacentGridCells(a, b) {
    return Math.abs(a.c - b.c) + Math.abs(a.r - b.r) === 1;
  }
  function findGridConnector(start, end, blocked, occupied, allowOccupiedEnd = true) {
    if (sameGridCell(start, end)) {
      return [start];
    }
    const rows = blocked.length;
    const cols = blocked[0]?.length ?? 0;
    const dirs = [
      { c: 0, r: 1 },
      { c: 0, r: -1 },
      { c: 1, r: 0 },
      { c: -1, r: 0 }
    ];
    const queue = [[start]];
    const visited = /* @__PURE__ */ new Set([gridCellKey(start)]);
    const endKey = gridCellKey(end);
    for (let index = 0; index < queue.length; index += 1) {
      const currentPath = queue[index];
      const current = currentPath[currentPath.length - 1];
      if (sameGridCell(current, end)) {
        return currentPath;
      }
      for (const dir of dirs) {
        const next = { c: current.c + dir.c, r: current.r + dir.r };
        if (next.c < 0 || next.c >= cols || next.r < 0 || next.r >= rows || blocked[next.r][next.c]) {
          continue;
        }
        const nextKey = gridCellKey(next);
        if (visited.has(nextKey)) {
          continue;
        }
        if (occupied.has(nextKey) && (!allowOccupiedEnd || nextKey !== endKey)) {
          continue;
        }
        visited.add(nextKey);
        queue.push([...currentPath, next]);
      }
    }
    return void 0;
  }
  function appendGridCells(path, cells, occupied) {
    for (const cell of cells) {
      const last = path[path.length - 1];
      if (last && sameGridCell(last, cell)) {
        continue;
      }
      path.push(cell);
      occupied.add(gridCellKey(cell));
    }
  }
  function buildBandComb(columns, rowStart, rowEnd, blocked, startDownward) {
    const path = [];
    const occupied = /* @__PURE__ */ new Set();
    const minRow = Math.min(rowStart, rowEnd);
    const maxRow = Math.max(rowStart, rowEnd);
    let downward = startDownward;
    for (const c of columns) {
      const column = Array.from({ length: maxRow - minRow + 1 }, (_, index) => ({
        c,
        r: downward ? minRow + index : maxRow - index
      })).filter((cell) => !blocked[cell.r][cell.c]);
      if (column.length === 0) {
        downward = !downward;
        continue;
      }
      const current = path[path.length - 1];
      if (current && !adjacentGridCells(current, column[0])) {
        const connector = findGridConnector(current, column[0], blocked, occupied);
        if (!connector) {
          return void 0;
        }
        appendGridCells(path, connector.slice(1), occupied);
      }
      appendGridCells(path, column, occupied);
      downward = !downward;
    }
    return path.length > 1 ? path : void 0;
  }
  function gridCellDistanceSq(a, b) {
    const dc = a.c - b.c;
    const dr = a.r - b.r;
    return dc * dc + dr * dr;
  }
  function orientGridPathStart(path, anchor) {
    const firstDistance = gridCellDistanceSq(path[0], anchor);
    const lastDistance = gridCellDistanceSq(path[path.length - 1], anchor);
    return lastDistance < firstDistance ? [...path].reverse() : path;
  }
  function buildAnchoredBandComb(columns, rowStart, rowEnd, blocked, anchor, exitAnchor) {
    const candidates = [true, false].map((startDownward) => buildBandComb(columns, rowStart, rowEnd, blocked, startDownward)).filter((path) => Boolean(path)).map((path) => orientGridPathStart(path, anchor));
    if (candidates.length === 0) {
      return void 0;
    }
    candidates.sort((a, b) => {
      const startScore = gridCellDistanceSq(a[0], anchor) - gridCellDistanceSq(b[0], anchor);
      if (startScore !== 0) {
        return startScore;
      }
      return gridCellDistanceSq(a[a.length - 1], exitAnchor) - gridCellDistanceSq(b[b.length - 1], exitAnchor);
    });
    return candidates[0];
  }
  function buildInflatedGridPathInRows(blocked, start, end, rowMin, rowMax) {
    const rows = blocked.length;
    const cols = blocked[0]?.length ?? 0;
    const minRow = Math.max(0, Math.min(rowMin, rowMax));
    const maxRow = Math.min(rows - 1, Math.max(rowMin, rowMax));
    if (start.r < minRow || start.r > maxRow || end.r < minRow || end.r > maxRow) {
      return void 0;
    }
    const isAvailable = (cell) => cell.c >= 0 && cell.c < cols && cell.r >= minRow && cell.r <= maxRow && !blocked[cell.r][cell.c];
    const dirs = [
      { c: 0, r: 1 },
      { c: 0, r: -1 },
      { c: 1, r: 0 },
      { c: -1, r: 0 }
    ];
    const queue = [[start]];
    const visited = /* @__PURE__ */ new Set([gridCellKey(start)]);
    let path;
    for (let index = 0; index < queue.length; index += 1) {
      const currentPath = queue[index];
      const current = currentPath[currentPath.length - 1];
      if (sameGridCell(current, end)) {
        path = currentPath;
        break;
      }
      for (const dir of dirs) {
        const next = { c: current.c + dir.c, r: current.r + dir.r };
        if (!isAvailable(next)) {
          continue;
        }
        const key = gridCellKey(next);
        if (visited.has(key)) {
          continue;
        }
        visited.add(key);
        queue.push([...currentPath, next]);
      }
    }
    if (!path) {
      return void 0;
    }
    const occupied = blocked.map((row) => [...row]);
    for (const cell of path) {
      occupied[cell.r][cell.c] = true;
    }
    let changed = true;
    for (let loop = 0; changed && loop < 5e3; loop += 1) {
      changed = false;
      for (let index = 0; index < path.length - 1; index += 1) {
        const a = path[index];
        const b = path[index + 1];
        if (a.r === b.r) {
          for (const dr of [-1, 1]) {
            const na = { c: a.c, r: a.r + dr };
            const nb = { c: b.c, r: b.r + dr };
            if (isAvailable(na) && isAvailable(nb) && !occupied[na.r][na.c] && !occupied[nb.r][nb.c]) {
              path.splice(index + 1, 0, na, nb);
              occupied[na.r][na.c] = true;
              occupied[nb.r][nb.c] = true;
              changed = true;
              break;
            }
          }
        }
        if (changed) {
          break;
        }
      }
      if (changed) {
        continue;
      }
      for (let index = 0; index < path.length - 1; index += 1) {
        const a = path[index];
        const b = path[index + 1];
        if (a.c === b.c) {
          for (const dc of [-1, 1]) {
            const na = { c: a.c + dc, r: a.r };
            const nb = { c: b.c + dc, r: b.r };
            if (isAvailable(na) && isAvailable(nb) && !occupied[na.r][na.c] && !occupied[nb.r][nb.c]) {
              path.splice(index + 1, 0, na, nb);
              occupied[na.r][na.c] = true;
              occupied[nb.r][nb.c] = true;
              changed = true;
              break;
            }
          }
        }
        if (changed) {
          break;
        }
      }
    }
    return path;
  }
  function buildInflatedGridPathInCols(blocked, start, end, colMin, colMax) {
    const rows = blocked.length;
    const cols = blocked[0]?.length ?? 0;
    const minCol = Math.max(0, Math.min(colMin, colMax));
    const maxCol = Math.min(cols - 1, Math.max(colMin, colMax));
    if (start.c < minCol || start.c > maxCol || end.c < minCol || end.c > maxCol) {
      return void 0;
    }
    const isAvailable = (cell) => cell.c >= minCol && cell.c <= maxCol && cell.r >= 0 && cell.r < rows && !blocked[cell.r][cell.c];
    const dirs = [
      { c: 0, r: 1 },
      { c: 0, r: -1 },
      { c: 1, r: 0 },
      { c: -1, r: 0 }
    ];
    const queue = [[start]];
    const visited = /* @__PURE__ */ new Set([gridCellKey(start)]);
    let path;
    for (let index = 0; index < queue.length; index += 1) {
      const currentPath = queue[index];
      const current = currentPath[currentPath.length - 1];
      if (sameGridCell(current, end)) {
        path = currentPath;
        break;
      }
      for (const dir of dirs) {
        const next = { c: current.c + dir.c, r: current.r + dir.r };
        if (!isAvailable(next)) {
          continue;
        }
        const key = gridCellKey(next);
        if (visited.has(key)) {
          continue;
        }
        visited.add(key);
        queue.push([...currentPath, next]);
      }
    }
    if (!path) {
      return void 0;
    }
    const occupied = blocked.map((row) => [...row]);
    for (const cell of path) {
      occupied[cell.r][cell.c] = true;
    }
    let changed = true;
    for (let loop = 0; changed && loop < 5e3; loop += 1) {
      changed = false;
      for (let index = 0; index < path.length - 1; index += 1) {
        const a = path[index];
        const b = path[index + 1];
        if (a.r === b.r) {
          for (const dr of [-1, 1]) {
            const na = { c: a.c, r: a.r + dr };
            const nb = { c: b.c, r: b.r + dr };
            if (isAvailable(na) && isAvailable(nb) && !occupied[na.r][na.c] && !occupied[nb.r][nb.c]) {
              path.splice(index + 1, 0, na, nb);
              occupied[na.r][na.c] = true;
              occupied[nb.r][nb.c] = true;
              changed = true;
              break;
            }
          }
        }
        if (changed) {
          break;
        }
      }
      if (changed) {
        continue;
      }
      for (let index = 0; index < path.length - 1; index += 1) {
        const a = path[index];
        const b = path[index + 1];
        if (a.c === b.c) {
          for (const dc of [-1, 1]) {
            const na = { c: a.c + dc, r: a.r };
            const nb = { c: b.c + dc, r: b.r };
            if (isAvailable(na) && isAvailable(nb) && !occupied[na.r][na.c] && !occupied[nb.r][nb.c]) {
              path.splice(index + 1, 0, na, nb);
              occupied[na.r][na.c] = true;
              occupied[nb.r][nb.c] = true;
              changed = true;
              break;
            }
          }
        }
        if (changed) {
          break;
        }
      }
    }
    return path;
  }
  function buildDualBandCombGridPath(blocked, start, end) {
    const rows = blocked.length;
    const cols = blocked[0]?.length ?? 0;
    if (cols < 6 || rows < 6) {
      return void 0;
    }
    const horizontalPadPair = Math.abs(start.c - end.c) >= Math.abs(start.r - end.r);
    if (horizontalPadPair) {
      const split = Math.max(1, Math.min(cols - 2, Math.floor((cols - 2) / 2)));
      const leftEnd = split;
      const rightStart = split + 1;
      const bridgeRow = (start.r + end.r) / 2 < rows / 2 ? rows - 1 : 0;
      const startIsLeft = start.c <= end.c;
      const leftStart = startIsLeft ? start : end;
      const rightEnd = startIsLeft ? end : start;
      const leftBridge = { c: leftEnd, r: bridgeRow };
      const rightBridge = { c: rightStart, r: bridgeRow };
      const leftPath = buildInflatedGridPathInCols(blocked, leftStart, leftBridge, 0, leftEnd);
      const rightPath = buildInflatedGridPathInCols(blocked, rightBridge, rightEnd, rightStart, cols - 1);
      if (leftPath && rightPath) {
        const combined = [
          ...leftPath,
          ...rightPath
        ].filter((cell, index, cells) => index === 0 || !sameGridCell(cell, cells[index - 1]));
        return startIsLeft ? combined : [...combined].reverse();
      }
    }
    const bandRows = Math.max(1, Math.floor(rows / 2));
    const upperStartRow = 0;
    const upperEnd = upperStartRow + bandRows - 1;
    const lowerStart = upperEnd + 1;
    const lowerEndRow = rows - 1;
    const bandsAreMirrored = upperEnd - upperStartRow === lowerEndRow - lowerStart;
    const padsOnLeft = (start.c + end.c) / 2 < cols / 2;
    const bridgeColumn = padsOnLeft ? cols - 1 : 0;
    const startIsUpper = start.r <= end.r;
    const upperStart = startIsUpper ? start : end;
    const lowerEnd = startIsUpper ? end : start;
    const upperBridge = { c: bridgeColumn, r: upperEnd };
    const lowerBridge = { c: bridgeColumn, r: lowerStart };
    const upperPathStart = upperStart.r >= upperStartRow && upperStart.r <= upperEnd ? upperStart : { c: Math.max(0, Math.min(cols - 1, upperStart.c)), r: Math.max(upperStartRow, Math.min(upperEnd, upperStart.r)) };
    const upperPath = buildInflatedGridPathInRows(blocked, upperPathStart, upperBridge, upperStartRow, upperEnd);
    if (upperPath && bandsAreMirrored) {
      const mirrorRowSum = upperStartRow + lowerEndRow;
      const mirroredLowerPath = [...upperPath].reverse().map((cell) => ({ c: cell.c, r: mirrorRowSum - cell.r })).filter((cell, index, cells) => index === 0 || !sameGridCell(cell, cells[index - 1]));
      const mirroredLowerPathValid = mirroredLowerPath.length > 1 && mirroredLowerPath.every((cell) => cell.c >= 0 && cell.c < cols && cell.r >= lowerStart && cell.r <= lowerEndRow && !blocked[cell.r][cell.c]);
      if (mirroredLowerPathValid) {
        const mirrorStartOccupied = /* @__PURE__ */ new Set([
          ...upperPath.map(gridCellKey),
          ...mirroredLowerPath.map(gridCellKey)
        ]);
        mirrorStartOccupied.delete(gridCellKey(upperPath[0]));
        const mirrorStartConnector = sameGridCell(upperStart, upperPath[0]) ? [upperStart] : findGridConnector(upperStart, upperPath[0], blocked, mirrorStartOccupied);
        if (!mirrorStartConnector) {
          return void 0;
        }
        const mirrorBridgeOccupied = /* @__PURE__ */ new Set([
          ...upperPath.map(gridCellKey),
          ...mirroredLowerPath.map(gridCellKey),
          ...mirrorStartConnector.map(gridCellKey)
        ]);
        mirrorBridgeOccupied.delete(gridCellKey(upperPath[upperPath.length - 1]));
        mirrorBridgeOccupied.delete(gridCellKey(mirroredLowerPath[0]));
        const mirrorBridge = findGridConnector(upperPath[upperPath.length - 1], mirroredLowerPath[0], blocked, mirrorBridgeOccupied);
        if (mirrorBridge) {
          const mirrorEndOccupied = /* @__PURE__ */ new Set([
            ...mirrorStartConnector.map(gridCellKey),
            ...upperPath.map(gridCellKey),
            ...mirroredLowerPath.map(gridCellKey),
            ...mirrorBridge.map(gridCellKey)
          ]);
          mirrorEndOccupied.delete(gridCellKey(mirroredLowerPath[mirroredLowerPath.length - 1]));
          const mirrorEndConnector = findGridConnector(mirroredLowerPath[mirroredLowerPath.length - 1], lowerEnd, blocked, mirrorEndOccupied);
          if (mirrorEndConnector) {
            const combined = [
              ...mirrorStartConnector,
              ...upperPath.slice(1),
              ...mirrorBridge.slice(1),
              ...mirroredLowerPath.slice(1),
              ...mirrorEndConnector.slice(1)
            ].filter((cell, index, cells) => index === 0 || !sameGridCell(cell, cells[index - 1]));
            return startIsUpper ? combined : [...combined].reverse();
          }
        }
      }
    }
    const lowerPath = buildInflatedGridPathInRows(blocked, lowerBridge, lowerEnd, lowerStart, lowerEndRow);
    if (upperPath && lowerPath) {
      const combined = [
        ...upperPath,
        ...lowerPath
      ].filter((cell, index, cells) => index === 0 || !sameGridCell(cell, cells[index - 1]));
      return startIsUpper ? combined : [...combined].reverse();
    }
    const columns = Array.from({ length: cols }, (_, index) => padsOnLeft ? index : cols - 1 - index);
    const padEdgeColumn = padsOnLeft ? 0 : cols - 1;
    const padChannelColumn = Math.max(0, Math.min(cols - 1, Math.round((start.c + end.c) / 2)));
    const reservedColumns = /* @__PURE__ */ new Set([bridgeColumn, padEdgeColumn, padChannelColumn]);
    const bandColumns = columns.filter((c) => !reservedColumns.has(c));
    const bandExitColumn = padsOnLeft ? bridgeColumn - 1 : bridgeColumn + 1;
    const upperExit = { c: bandExitColumn, r: upperEnd };
    const lowerExit = { c: bandExitColumn, r: lowerStart };
    const startBand = startIsUpper ? buildAnchoredBandComb(bandColumns, upperStartRow, upperEnd, blocked, start, upperExit) : buildAnchoredBandComb(bandColumns, lowerStart, lowerEndRow, blocked, start, lowerExit);
    const endBand = startIsUpper ? buildAnchoredBandComb(bandColumns, lowerStart, lowerEndRow, blocked, end, lowerExit) : buildAnchoredBandComb(bandColumns, upperStartRow, upperEnd, blocked, end, upperExit);
    if (!startBand || !endBand) {
      console.warn("[heater-grid-expansion]", "dualComb:bandFailed", {
        rows,
        cols,
        bandRows,
        upperEnd,
        lowerStart,
        bridgeColumn,
        padEdgeColumn,
        padChannelColumn,
        bandExitColumn,
        padsOnLeft,
        startIsUpper,
        startBand: startBand?.length ?? 0,
        endBand: endBand?.length ?? 0
      });
      return void 0;
    }
    const startOccupied = /* @__PURE__ */ new Set([
      ...startBand.map(gridCellKey),
      ...endBand.map(gridCellKey)
    ]);
    startOccupied.delete(gridCellKey(startBand[0]));
    const startConnector = findGridConnector(start, startBand[0], blocked, startOccupied);
    if (!startConnector) {
      console.warn("[heater-grid-expansion]", "dualComb:startConnectorFailed", { start, first: startBand[0], bandRows, upperEnd, lowerStart, bridgeColumn, padEdgeColumn, padChannelColumn, bandExitColumn, padsOnLeft, startIsUpper });
      return void 0;
    }
    const bridgeOccupied = /* @__PURE__ */ new Set([
      ...startBand.map(gridCellKey),
      ...endBand.map(gridCellKey),
      ...startConnector.map(gridCellKey)
    ]);
    bridgeOccupied.delete(gridCellKey(startBand[startBand.length - 1]));
    bridgeOccupied.delete(gridCellKey(endBand[endBand.length - 1]));
    const bridgeStart = startBand[startBand.length - 1];
    const bridgeEnd = endBand[endBand.length - 1];
    const bridgeViaStart = { c: bridgeColumn, r: bridgeStart.r };
    const bridgeViaEnd = { c: bridgeColumn, r: bridgeEnd.r };
    const directBridge = [
      bridgeStart,
      bridgeViaStart,
      ...Array.from({ length: Math.abs(bridgeViaEnd.r - bridgeViaStart.r) }, (_, index) => ({
        c: bridgeColumn,
        r: bridgeViaStart.r + Math.sign(bridgeViaEnd.r - bridgeViaStart.r) * (index + 1)
      })),
      bridgeEnd
    ].filter((cell, index, cells) => index === 0 || !sameGridCell(cell, cells[index - 1]));
    const directBridgeValid = directBridge.every((cell, index) => {
      if (cell.c < 0 || cell.c >= cols || cell.r < 0 || cell.r >= rows || blocked[cell.r][cell.c]) {
        return false;
      }
      const key = gridCellKey(cell);
      return !bridgeOccupied.has(key) || index === 0 || index === directBridge.length - 1;
    });
    const bridge = directBridgeValid ? directBridge : findGridConnector(bridgeStart, bridgeEnd, blocked, bridgeOccupied);
    if (!bridge) {
      console.warn("[heater-grid-expansion]", "dualComb:bridgeFailed", {
        from: bridgeStart,
        to: bridgeEnd,
        bandRows,
        upperEnd,
        lowerStart,
        bridgeColumn,
        padEdgeColumn,
        padChannelColumn,
        bandExitColumn,
        padsOnLeft,
        startIsUpper
      });
      return void 0;
    }
    const endOccupied = /* @__PURE__ */ new Set([
      ...startBand.map(gridCellKey),
      ...endBand.map(gridCellKey),
      ...startConnector.map(gridCellKey),
      ...bridge.map(gridCellKey)
    ]);
    endOccupied.delete(gridCellKey(endBand[0]));
    const endConnector = findGridConnector(endBand[0], end, blocked, endOccupied);
    if (!endConnector) {
      console.warn("[heater-grid-expansion]", "dualComb:endConnectorFailed", { from: endBand[0], end, bandRows, upperEnd, lowerStart, bridgeColumn, padEdgeColumn, padChannelColumn, bandExitColumn, padsOnLeft, startIsUpper });
      return void 0;
    }
    return [
      ...startConnector,
      ...startBand.slice(1),
      ...bridge.slice(1),
      ...endBand.slice(0, -1).reverse(),
      ...endConnector.slice(1)
    ];
  }
  function buildColumnCombGridPath(blocked, start, end) {
    return buildDualBandCombGridPath(blocked, start, end);
  }
  function buildGridExpansionPath(params, pitchMm) {
    const shape = params.areaShape ?? rectToAreaShape(params.area);
    const bounds = shape.bounds;
    const marginMm = Math.max(0, params.marginMm);
    const padSizeMm = gridExpansionPadSizeMm(params);
    const layout = edgeBalancedGridExpansionLayout(
      bounds,
      params.lineWidthMm,
      Math.max(0, pitchMm - params.lineWidthMm),
      marginMm,
      true
    );
    if (!layout) {
      throw new Error("heater.error.noSpacingSolution");
    }
    pitchMm = layout.pitchMm;
    const { cols, rows, offsetX, offsetY } = layout;
    if (cols < 2 || rows < 2) {
      throw new Error("heater.error.noSpacingSolution");
    }
    if (Math.abs(params.startPoint.x - params.endPoint.x) < padSizeMm + 1 && Math.abs(params.startPoint.y - params.endPoint.y) < padSizeMm + 1) {
      throw new Error("heater.error.noSpacingSolution");
    }
    const gridToPoint = (cell) => ({
      x: offsetX + cell.c * layout.pitchMm,
      y: offsetY + cell.r * layout.pitchMm
    });
    const pointToGrid = (point) => ({
      c: Math.max(0, Math.min(cols - 1, Math.round((point.x - offsetX) / layout.pitchMm))),
      r: Math.max(0, Math.min(rows - 1, Math.round((point.y - offsetY) / layout.pitchMm)))
    });
    const blocked = Array.from({ length: rows }, () => Array.from({ length: cols }, () => false));
    const startDir = gridExpansionDirectionForPad(shape, params.startPoint);
    const endDir = gridExpansionDirectionForPad(shape, params.endPoint);
    const markPadKeepout = (padPoint, pad, dir) => {
      const padRadiusMm = gridExpansionPadOuterRadius(pad);
      const clearanceMm = padRadiusMm + pitchMm * 0.8;
      const channelHalfWidthMm = pitchMm * 0.9;
      for (let r = 0; r < rows; r += 1) {
        for (let c = 0; c < cols; c += 1) {
          const point = gridToPoint({ c, r });
          if (!pointInShapeOrBoundary(shape, point)) {
            blocked[r][c] = true;
            continue;
          }
          if (distance3(point, padPoint) >= clearanceMm) {
            continue;
          }
          const relX = point.x - padPoint.x;
          const relY = point.y - padPoint.y;
          const projection = relX * dir.x + relY * dir.y;
          const perpendicular = Math.abs(relX * -dir.y + relY * dir.x);
          if (projection >= padRadiusMm - 0.1 && perpendicular <= channelHalfWidthMm) {
            continue;
          }
          blocked[r][c] = true;
        }
      }
    };
    markPadKeepout(params.startPoint, params.startPad, startDir);
    markPadKeepout(params.endPoint, params.endPad, endDir);
    const findExitGridPoint = (padPoint, pad, dir) => {
      const padRadiusMm = gridExpansionPadOuterRadius(pad);
      const target = {
        x: padPoint.x + dir.x * (padRadiusMm + pitchMm * 0.5),
        y: padPoint.y + dir.y * (padRadiusMm + pitchMm * 0.5)
      };
      const preferred = pointToGrid(target);
      if (!blocked[preferred.r]?.[preferred.c]) {
        const preferredPoint = gridToPoint(preferred);
        const relX = preferredPoint.x - padPoint.x;
        const relY = preferredPoint.y - padPoint.y;
        const projection = relX * dir.x + relY * dir.y;
        if (projection >= padRadiusMm * 0.5) {
          return preferred;
        }
      }
      let best;
      for (let r = 0; r < rows; r += 1) {
        for (let c = 0; c < cols; c += 1) {
          if (blocked[r][c]) {
            continue;
          }
          const point = gridToPoint({ c, r });
          const relX = point.x - padPoint.x;
          const relY = point.y - padPoint.y;
          const projection = relX * dir.x + relY * dir.y;
          if (projection < padRadiusMm * 0.5) {
            continue;
          }
          const perpendicular = Math.abs(relX * -dir.y + relY * dir.x);
          if (perpendicular > pitchMm * 1.5) {
            continue;
          }
          const distanceMm = distance3(point, target);
          if (!best || distanceMm < best.distanceMm) {
            best = { cell: { c, r }, distanceMm };
          }
        }
      }
      return best?.cell;
    };
    const start = findExitGridPoint(params.startPoint, params.startPad, startDir);
    const end = findExitGridPoint(params.endPoint, params.endPad, endDir);
    if (!start || !end) {
      throw new Error("heater.error.noSpacingSolution");
    }
    for (const [padPoint, cell, pad, dir] of [
      [params.startPoint, start, params.startPad, startDir],
      [params.endPoint, end, params.endPad, endDir]
    ]) {
      const contact = { x: padPoint.x + dir.x * gridExpansionPadContactOffset(pad, params), y: padPoint.y + dir.y * gridExpansionPadContactOffset(pad, params) };
      for (let r = 0; r < rows; r += 1) {
        for (let c = 0; c < cols; c += 1) {
          if (pointToSegmentDistance(gridToPoint({ c, r }), contact, gridToPoint(cell)) < pitchMm - EPS2)
            blocked[r][c] = true;
        }
      }
    }
    blocked[start.r][start.c] = false;
    blocked[end.r][end.c] = false;
    const dirs = [
      { c: 0, r: 1 },
      { c: 0, r: -1 },
      { c: 1, r: 0 },
      { c: -1, r: 0 }
    ];
    const queue = [[start]];
    const visited = /* @__PURE__ */ new Set([gridCellKey(start)]);
    let path;
    let pathStrategy = "bfs-inflation";
    const candidateCombPath = buildColumnCombGridPath(blocked, start, end);
    const combPath = candidateCombPath && new Set(candidateCombPath.map(gridCellKey)).size === candidateCombPath.length && candidateCombPath.every((cell, index) => !blocked[cell.r][cell.c] && (index === 0 || adjacentGridCells(candidateCombPath[index - 1], cell))) ? candidateCombPath : void 0;
    if (combPath) {
      path = combPath;
      pathStrategy = "dual-band-grid-inflation";
    }
    console.warn("[heater-grid-expansion]", "route:start", {
      cols,
      rows,
      pitchMm: gridLogNumber(pitchMm),
      lineWidthMm: gridLogNumber(params.lineWidthMm),
      spacingMm: gridLogNumber(Math.max(0, pitchMm - params.lineWidthMm)),
      start,
      end,
      strategy: pathStrategy,
      combCells: combPath?.length ?? 0
    });
    if (!path) {
      for (let index = 0; index < queue.length; index += 1) {
        const currentPath = queue[index];
        const current = currentPath[currentPath.length - 1];
        if (current.c === end.c && current.r === end.r) {
          path = currentPath;
          break;
        }
        for (const dir of dirs) {
          const next = { c: current.c + dir.c, r: current.r + dir.r };
          if (next.c < 0 || next.c >= cols || next.r < 0 || next.r >= rows || blocked[next.r][next.c]) {
            continue;
          }
          const nextKey = gridCellKey(next);
          if (visited.has(nextKey)) {
            continue;
          }
          visited.add(nextKey);
          queue.push([...currentPath, next]);
        }
      }
    }
    if (!path) {
      console.warn("[heater-grid-expansion]", "route:failed", {
        cols,
        rows,
        combTried: true,
        bfsVisited: visited.size
      });
      throw new Error("heater.error.noSpacingSolution");
    }
    for (const cell of path) {
      blocked[cell.r][cell.c] = true;
    }
    let inflationLoops = 0;
    if (pathStrategy === "bfs-inflation") {
      let changed = true;
      for (let loop = 0; changed && loop < 5e3; loop += 1) {
        inflationLoops = loop + 1;
        changed = false;
        for (let index = 0; index < path.length - 1; index += 1) {
          const a = path[index];
          const b = path[index + 1];
          if (a.r === b.r) {
            for (const dr of [-1, 1]) {
              const na = { c: a.c, r: a.r + dr };
              const nb = { c: b.c, r: b.r + dr };
              if (na.r >= 0 && na.r < rows && nb.r >= 0 && nb.r < rows && !blocked[na.r][na.c] && !blocked[nb.r][nb.c]) {
                path.splice(index + 1, 0, na, nb);
                blocked[na.r][na.c] = true;
                blocked[nb.r][nb.c] = true;
                changed = true;
                break;
              }
            }
          }
          if (changed) {
            break;
          }
        }
        if (changed) {
          continue;
        }
        for (let index = 0; index < path.length - 1; index += 1) {
          const a = path[index];
          const b = path[index + 1];
          if (a.c === b.c) {
            for (const dc of [-1, 1]) {
              const na = { c: a.c + dc, r: a.r };
              const nb = { c: b.c + dc, r: b.r };
              if (na.c >= 0 && na.c < cols && nb.c >= 0 && nb.c < cols && !blocked[na.r][na.c] && !blocked[nb.r][nb.c]) {
                path.splice(index + 1, 0, na, nb);
                blocked[na.r][na.c] = true;
                blocked[nb.r][nb.c] = true;
                changed = true;
                break;
              }
            }
          }
          if (changed) {
            break;
          }
        }
      }
    }
    console.warn("[heater-grid-expansion]", "route:selected", {
      strategy: pathStrategy,
      cells: path.length,
      inflationLoops
    });
    const exitPoint = (padPoint, pad, dir) => {
      const offsetMm = gridExpansionPadContactOffset(pad, params);
      return clampPointToInsetBounds({
        x: padPoint.x + dir.x * offsetMm,
        y: padPoint.y + dir.y * offsetMm
      }, shape.bounds, params.lineWidthMm / 2);
    };
    const attachPadToNearestSerpentine = (exit, padPoint, pad, dir, pathPoints2, side) => {
      if (pathPoints2.length < 3) {
        return side === "start" ? [exit, ...pathPoints2] : [...pathPoints2, exit];
      }
      const firstSegmentIndex = side === "start" ? 1 : Math.max(0, pathPoints2.length - 3);
      const lastSegmentIndex = side === "start" ? Math.min(pathPoints2.length - 2, 10) : Math.max(0, pathPoints2.length - 11);
      const maxAttachDistanceMm = Math.max(pitchMm * 3, gridExpansionPadKeepoutRadius(pad, params) + pitchMm);
      let best;
      const scanSegment = (segmentIndex) => {
        const candidate = closestPointOnSegment(exit, pathPoints2[segmentIndex], pathPoints2[segmentIndex + 1]);
        if (!pointInShapeOrBoundary(shape, candidate)) {
          return;
        }
        const relX = candidate.x - padPoint.x;
        const relY = candidate.y - padPoint.y;
        const projection = relX * dir.x + relY * dir.y;
        if (projection < gridExpansionPadContactOffset(pad, params)) {
          return;
        }
        const attachDistanceMm = distance3(exit, candidate);
        if (attachDistanceMm > maxAttachDistanceMm) {
          return;
        }
        const retained = side === "start" ? [candidate, ...pathPoints2.slice(segmentIndex + 1)] : [...pathPoints2.slice(0, segmentIndex + 1), candidate];
        if (!segmentInsideShape(shape, exit, candidate) || pathBlockedByOccupied([exit, candidate], occupiedSegments(retained), params, [candidate])) {
          return;
        }
        const orderPenalty = side === "start" ? segmentIndex * pitchMm * 0.05 : (pathPoints2.length - segmentIndex) * pitchMm * 0.05;
        const score = attachDistanceMm + orderPenalty;
        if (!best || score < best.score) {
          best = { point: candidate, segmentIndex, score };
        }
      };
      if (side === "start") {
        for (let index = firstSegmentIndex; index <= lastSegmentIndex; index += 1) {
          scanSegment(index);
        }
        return best ? [exit, best.point, ...pathPoints2.slice(best.segmentIndex + 1)] : [exit, ...pathPoints2];
      }
      for (let index = firstSegmentIndex; index >= lastSegmentIndex; index -= 1) {
        scanSegment(index);
      }
      return best ? [...pathPoints2.slice(0, best.segmentIndex + 1), best.point, exit] : [...pathPoints2, exit];
    };
    const pathPoints = path.map(gridToPoint);
    const startExit = exitPoint(params.startPoint, params.startPad, startDir);
    const endExit = exitPoint(params.endPoint, params.endPad, endDir);
    const centerPoints = attachPadToNearestSerpentine(
      startExit,
      params.startPoint,
      params.startPad,
      startDir,
      attachPadToNearestSerpentine(
        endExit,
        params.endPoint,
        params.endPad,
        endDir,
        pathPoints,
        "end"
      ),
      "start"
    );
    const simplifiedPoints = simplifyPath(centerPoints);
    const roundedPoints = roundedSerpentinePath(simplifiedPoints, params, shape, pitchMm);
    return {
      points: clampPathToShape(roundedPoints, shape),
      rowCount: path.length,
      pitchMm,
      spacingMm: Math.max(0, pitchMm - params.lineWidthMm)
    };
  }
  function buildGridExpansionRouteForSizing(params, sizing) {
    const routingParams = normalizeRoutingParams(withNtcRoutingHole({
      ...params,
      marginMm: sizing.routingMarginMm ?? params.marginMm,
      lineWidthMode: "fixed",
      lineWidthMm: sizing.traceWidthMm,
      manualSpacingMm: sizing.spacingMm,
      spacingMode: "manual"
    }, sizing.traceWidthMm, sizing.pitchMm / 2));
    const targetPitchMm = sizing.pitchMm;
    const path = buildGridExpansionPath(routingParams, targetPitchMm);
    if (path.spacingMm + EPS2 < 0.25) {
      throw new Error("heater.error.noSpacingSolution");
    }
    const shape = routingParams.areaShape ?? rectToAreaShape(routingParams.area);
    const heaterTop = pointsToSegments(path.points, "top", "heater");
    const topLayerSegments = heaterTop;
    const segments = [...topLayerSegments];
    const targetLengthMm = targetLineLengthFromResistance(routingParams, targetSingleLayerResistance(routingParams));
    const estimated = estimatePowerForWidth(routingParams, pathLength(path.points), routingParams.lineWidthMm);
    const option = {
      orientation: preferredOrientation(routingParams, shape.bounds),
      count: path.rowCount,
      pitchMm: path.pitchMm,
      spacingMm: path.spacingMm,
      targetLengthMm,
      estimatedLengthMm: pathLength(path.points),
      estimatedResistanceOhm: estimated.resistance,
      estimatedPowerW: estimated.power,
      powerErrorRatio: (estimated.power - routingParams.targetPowerW) / routingParams.targetPowerW,
      leadLengthMm: 0,
      valid: true,
      warnings: ["heater.warning.resistanceBestEffort"]
    };
    return {
      segments,
      topLayerSegments,
      bottomLayerSegments: [],
      metrics: buildMetrics(routingParams, shape, path, option, topLayerSegments, heaterTop, []),
      spacingOption: option,
      warnings: option.warnings
    };
  }
  function buildGridExpansionRoute(params, fixedSpacingMm) {
    const spacing = fixedSpacingMm ?? (params.spacingMode === "manual" ? params.manualSpacingMm : void 0);
    const initialSizing = gridExpansionSizing(params, spacing);
    const initial = buildGridExpansionRouteForSizing(params, initialSizing);
    if (!params.customPadPositions && !params.useNtcKeepouts) {
      return initial;
    }
    let initialValid = true;
    try {
      assertRouteClearance(initial.segments, initial.metrics.actualLineWidthMm, initial.metrics.wireSpacingMm);
      assertNtcClearance(params, initial);
      assertGridPlacementInvariants(params, initial);
    } catch {
      initialValid = false;
    }
    if (params.lineWidthMode === "fixed" && spacing !== void 0 || initialValid && Math.abs(initial.spacingOption.powerErrorRatio) <= 0.01) {
      return initial;
    }
    const key = (sizing) => `${sizing.traceWidthMm.toFixed(8)}:${sizing.pitchMm.toFixed(8)}:${sizing.edgeClearanceMm.toFixed(8)}`;
    const candidates = /* @__PURE__ */ new Map();
    const boardBounds = params.areaShape.bounds;
    const maxExtraMargin = Math.min(boardBounds.width, boardBounds.height) / 8;
    for (let index = -32; index <= 32; index += 1) {
      for (let marginStep = 0; marginStep <= 6; marginStep += 1) {
        try {
          const routingMarginMm = params.marginMm + maxExtraMargin * marginStep / 6;
          const sizing = gridExpansionSizing({ ...params, marginMm: routingMarginMm, targetPowerW: params.targetPowerW * 2 ** (index / 16) }, spacing);
          sizing.routingMarginMm = routingMarginMm;
          candidates.set(key(sizing), sizing);
        } catch {
        }
      }
    }
    candidates.delete(key(initialSizing));
    const measured = [{ sizing: initialSizing, route: initial }];
    const evaluated = /* @__PURE__ */ new Set([key(initialSizing)]);
    const shape = params.areaShape ?? rectToAreaShape(params.area);
    const padSize = gridExpansionPadSizeMm(params);
    const usableArea = (shape.bounds.width - 2 * params.marginMm) * (shape.bounds.height - 2 * params.marginMm) - 2 * padSize ** 2;
    const initialK = usableArea * params.materialResistivity / (1e3 * targetSingleLayerResistance(params) * params.materialThicknessMm * Math.max(1, params.groupCount));
    const refine = (sizing, route) => {
      try {
        const correctedK = sizing.traceWidthMm * sizing.pitchMm * params.targetPowerW / route.spacingOption.estimatedPowerW;
        const next = gridExpansionSizing({ ...params, targetPowerW: params.targetPowerW * correctedK / initialK }, spacing);
        if (!evaluated.has(key(next)))
          candidates.set(key(next), next);
      } catch {
      }
    };
    refine(initialSizing, initial);
    let best = initialValid ? initial : void 0;
    for (let attempt = 0; attempt < 8 && candidates.size > 0; attempt += 1) {
      const prediction = (sizing2) => {
        const nearest = measured.reduce((a, b) => Math.abs(Math.log(a.sizing.pitchMm / sizing2.pitchMm)) < Math.abs(Math.log(b.sizing.pitchMm / sizing2.pitchMm)) ? a : b);
        return nearest.route.spacingOption.estimatedPowerW * sizing2.traceWidthMm / nearest.sizing.traceWidthMm * sizing2.pitchMm / nearest.sizing.pitchMm * ((boardBounds.width - 2 * nearest.sizing.edgeClearanceMm) * (boardBounds.height - 2 * nearest.sizing.edgeClearanceMm)) / ((boardBounds.width - 2 * sizing2.edgeClearanceMm) * (boardBounds.height - 2 * sizing2.edgeClearanceMm));
      };
      const sizing = [...candidates.values()].sort((a, b) => Math.abs(prediction(a) - params.targetPowerW) - Math.abs(prediction(b) - params.targetPowerW))[0];
      candidates.delete(key(sizing));
      evaluated.add(key(sizing));
      try {
        const route = buildGridExpansionRouteForSizing(params, sizing);
        assertRouteClearance(route.segments, route.metrics.actualLineWidthMm, route.metrics.wireSpacingMm);
        assertNtcClearance(params, route);
        assertGridPlacementInvariants(params, route);
        measured.push({ sizing, route });
        refine(sizing, route);
        if (!best || Math.abs(route.spacingOption.powerErrorRatio) < Math.abs(best.spacingOption.powerErrorRatio)) {
          best = route;
        }
        if (Math.abs(best.spacingOption.powerErrorRatio) <= 0.01) {
          break;
        }
      } catch {
      }
    }
    if (!best) {
      throw new Error("heater.error.noSpacingSolution");
    }
    return best;
  }
  function resistancePriorityRouteScore(params, route, materialIndex = 0) {
    const shape = params.areaShape ?? rectToAreaShape(params.area);
    const coverage = analyzeRouteCoverage(shape, route.topLayerSegments, route.metrics.actualLineWidthMm, route.metrics.wireSpacingMm);
    const errorRatio = Math.abs(route.spacingOption.powerErrorRatio);
    const coverageScore = Math.min(coverage.coverage / 0.92, 1);
    const edgeCoverageScore = Math.min(coverage.edgeCoverage / 0.88, 1);
    const resistanceScore = Math.max(0, 1 - errorRatio / 0.15);
    const blankScore = Math.max(0, 1 - coverage.blankRatio);
    const spacingLimit = maxSpacingMm(params);
    const spacingScore = route.metrics.wireSpacingMm <= spacingLimit ? 1 : Math.max(0, 1 - (route.metrics.wireSpacingMm - spacingLimit) / Math.max(spacingLimit, EPS2));
    const currentDensity = params.voltageV / Math.max(route.spacingOption.estimatedResistanceOhm, EPS2) / Math.max(route.metrics.actualLineWidthMm * params.materialThicknessMm, EPS2);
    const currentDensityScore = Math.max(0, 1 - Math.max(0, currentDensity - 20) / 20);
    const materialScore = Math.max(0, 1 - materialIndex * 0.03);
    const score = coverageScore * 0.28 + edgeCoverageScore * 0.16 + resistanceScore * 0.22 + coverage.uniformity * 0.14 + blankScore * 0.1 + spacingScore * 0.06 + currentDensityScore * 0.03 + materialScore * 0.01;
    return { coverage, errorRatio, score };
  }
  function buildResistancePriorityRoute(params) {
    const allOptions = estimateFillSpacingOptions(params);
    const options = allOptions.filter((option) => option.spacingMm <= maxSpacingMm(params));
    const fallbackOptions = (options.length > 0 ? options : allOptions).slice(0, 6);
    let best;
    for (const option of fallbackOptions) {
      try {
        const route = buildRouteForPlan(params, option);
        const evaluated = resistancePriorityRouteScore(params, route);
        if (!best || evaluated.score > best.score) {
          best = { route, score: evaluated.score };
        }
        if (evaluated.score >= 0.92 && evaluated.errorRatio <= 0.06 && evaluated.coverage.coverage >= 0.9) {
          break;
        }
      } catch {
      }
    }
    if (!best) {
      return void 0;
    }
    return best.route;
  }
  function isResistancePriority(params) {
    const mode = params.optimizationMode ?? "resistance";
    return mode === "resistance" || mode === "power" || mode === "area";
  }
  function evaluateTraceShapeMode(input2, mode) {
    const params = withoutInactiveNtcKeepouts(input2);
    if (mode === "circular") {
      const option = estimateCircularAreaOption(normalizeRoutingParams({ ...params, traceShapeMode: mode }), true);
      return {
        mode,
        available: Boolean(option),
        reasonKey: option ? void 0 : "heater.shape.unavailable.noRoute",
        estimatedPowerW: option?.estimatedPowerW,
        powerErrorRatio: option?.powerErrorRatio
      };
    }
    if (mode === "gridExpansion") {
      try {
        const route = buildGridExpansionRoute({ ...params, traceShapeMode: mode });
        return {
          mode,
          available: true,
          estimatedPowerW: route.spacingOption.estimatedPowerW,
          powerErrorRatio: route.spacingOption.powerErrorRatio
        };
      } catch {
        return {
          mode,
          available: false,
          reasonKey: "heater.shape.unavailable.noRoute"
        };
      }
    }
    const available = mode === "auto" || mode === "serpentine";
    return {
      mode,
      available,
      reasonKey: available ? void 0 : isResistancePriority(params) ? "heater.shape.unavailable.noRoute" : "heater.shape.unavailable.areaMode"
    };
  }
  function generateManualRoute(params) {
    const routingParams = normalizeRoutingParams(params);
    const manualSpacingMm = Math.max(routingParams.manualSpacingMm, minimumWireSpacingMm(routingParams));
    if (routingParams.traceShapeMode === "circular") {
      const option2 = estimateCircularAreaOption(routingParams);
      if (!option2) {
        throw new Error("heater.error.noSpacingSolution");
      }
      const route2 = buildCircularAreaRoute(routingParams, {
        ...option2,
        spacingMm: manualSpacingMm,
        pitchMm: routingParams.lineWidthMm + manualSpacingMm,
        valid: true,
        warnings: option2.warnings
      });
      route2.warnings = [.../* @__PURE__ */ new Set([...route2.warnings, ...route2.spacingOption.warnings])];
      return route2;
    }
    if (routingParams.traceShapeMode === "gridExpansion") {
      const route2 = buildGridExpansionRoute(routingParams, Math.max(routingParams.manualSpacingMm, 0.25));
      route2.warnings = [.../* @__PURE__ */ new Set([...route2.warnings, ...route2.spacingOption.warnings])];
      return route2;
    }
    const shape = routingParams.areaShape ?? rectToAreaShape(routingParams.area);
    const preferred = preferredOrientation(routingParams, shape.bounds);
    const scanShape = toScanShape(shape, preferred);
    const crossLength = scanShape.bounds.height;
    const targetPitchMm = routingParams.lineWidthMm + manualSpacingMm;
    const count = edgeBalancedCount(routingParams, crossLength, targetPitchMm);
    const pitchMm = edgeBalancedPitch(routingParams, crossLength, count);
    const spacingMm = pitchMm - routingParams.lineWidthMm;
    const estimate = estimateCoverage(routingParams, preferred, count, pitchMm);
    if (!estimate) {
      throw new Error("heater.error.noSpacingSolution");
    }
    const estimated = estimatePowerForLength(routingParams, estimate.heaterLengthMm);
    const option = {
      orientation: preferred,
      count,
      pitchMm,
      spacingMm,
      targetLengthMm: targetLineLengthFromResistance(routingParams, targetSingleLayerResistance(routingParams)),
      estimatedLengthMm: estimate.heaterLengthMm,
      estimatedResistanceOhm: estimated.resistance,
      estimatedPowerW: estimated.power,
      powerErrorRatio: (estimated.power - routingParams.targetPowerW) / routingParams.targetPowerW,
      leadLengthMm: 0,
      valid: true,
      warnings: []
    };
    const route = buildRouteForPlan(routingParams, option);
    route.warnings = [.../* @__PURE__ */ new Set([...route.warnings, ...option.warnings])];
    return route;
  }
  function prepareHeaterRouteParams(input2) {
    const params = withoutInactiveNtcKeepouts(input2);
    if (params.traceShapeMode === "gridExpansion") {
      const shape = params.areaShape ?? rectToAreaShape(params.area);
      return {
        ...params,
        startPoint: normalizeRoutingPoint(shape, params, params.startPoint),
        endPoint: normalizeRoutingPoint(shape, params, params.endPoint)
      };
    }
    return normalizeRoutingParams(params);
  }
  function generateHeaterRouteCore(params) {
    resetAStarProfileStats();
    try {
      if (params.traceShapeMode === "gridExpansion") {
        const route2 = buildGridExpansionRoute(params, params.spacingMode === "manual" ? Math.max(params.manualSpacingMm, 0.25) : void 0);
        route2.warnings = [.../* @__PURE__ */ new Set([...route2.warnings, ...route2.spacingOption.warnings])];
        return route2;
      }
      const routingParams = prepareHeaterRouteParams(params);
      if (routingParams.spacingMode === "manual") {
        return generateManualRoute(routingParams);
      }
      const areaPriority = !isResistancePriority(routingParams);
      if (routingParams.traceShapeMode === "circular") {
        const option = estimateCircularAreaOption(routingParams);
        if (!option) {
          throw new Error("heater.error.noSpacingSolution");
        }
        const route2 = buildCircularAreaRoute(routingParams, option);
        route2.warnings = [.../* @__PURE__ */ new Set([...route2.warnings, ...option.warnings])];
        return route2;
      }
      if (routingParams.traceShapeMode === "gridExpansion") {
        const route2 = buildGridExpansionRoute(routingParams);
        route2.warnings = [.../* @__PURE__ */ new Set([...route2.warnings, ...route2.spacingOption.warnings])];
        return route2;
      }
      if (!areaPriority) {
        const resistanceRoute = buildResistancePriorityRoute(routingParams);
        if (resistanceRoute) {
          resistanceRoute.warnings = [.../* @__PURE__ */ new Set([...resistanceRoute.warnings, "heater.warning.resistanceBestEffort"])];
          return resistanceRoute;
        }
      }
      const options = estimateFillSpacingOptions(routingParams);
      if (options.length === 0) {
        throw new Error("heater.error.noSpacingSolution");
      }
      let route;
      let selectedOption;
      for (const option of options) {
        try {
          route = buildRouteForPlan(routingParams, option);
          selectedOption = option;
          break;
        } catch {
        }
      }
      if (!route && !areaPriority) {
        for (const option of options) {
          try {
            route = buildRouteForPlan(routingParams, option);
            selectedOption = option;
            break;
          } catch {
          }
        }
      }
      if (!route || !selectedOption) {
        throw new Error("heater.error.noSpacingSolution");
      }
      route.spacingOption = {
        ...route.spacingOption,
        warnings: selectedOption.warnings
      };
      route.warnings = [.../* @__PURE__ */ new Set([...route.warnings, ...selectedOption.warnings])];
      return route;
    } finally {
      logAStarProfileStats("generateHeaterRoute");
    }
  }
  function generateHeaterRoute(input2) {
    const params = withoutInactiveNtcKeepouts(input2);
    const errors = placementIssues(params);
    if (errors.length > 0) {
      throw new Error(errors[0]);
    }
    let routingParams = params.traceShapeMode === "gridExpansion" || params.traceShapeMode === "circular" ? params : withNtcRoutingHole(params);
    if (params.traceShapeMode === "serpentine" && params.useNtcKeepouts && !params.forcedOrientation) {
      const side = nearestSide(params.areaShape.bounds, params.startPoint);
      if (side === nearestSide(params.areaShape.bounds, params.endPoint)) {
        routingParams = { ...routingParams, forcedOrientation: side === "left" || side === "right" ? "vertical" : "horizontal" };
      }
    }
    const route = generateHeaterRouteCore(routingParams);
    assertRouteClearance(route.segments, route.metrics.actualLineWidthMm, route.metrics.wireSpacingMm);
    assertSerpentinePadClearance(params, route);
    assertNtcClearance(params, route);
    assertGridPlacementInvariants(params, route);
    return route;
  }

  // src/autoBoard.ts
  var DEFAULT_AUTO_LINE_WIDTH_MM = 1.5;
  var DEFAULT_BOARD_EDGE_CLEARANCE_MM = 2;
  var DEFAULT_PAD_DIAMETER_MM2 = 2.5;
  var NARROW_LINE_PAD_DIAMETER_MM = 2;
  var NARROW_LINE_PAD_THRESHOLD_MM = 1;
  var PAD_RING_LINE_WIDTH_MM2 = 0.5;
  var NARROW_PAD_RING_LINE_WIDTH_MM2 = 0.25;
  var NARROW_PAD_DIAMETER_THRESHOLD_MM2 = 2;
  var DEFAULT_PAD_DRILL_MM = 1;
  var DEFAULT_TERMINAL_SIDE = "left";
  var DEFAULT_RECTANGULAR_ASPECT_RATIO = 1.5;
  var DEFAULT_CIRCULAR_ASPECT_RATIO = 1;
  var MAX_SCALE_EXPANSIONS = 8;
  var SCALE_SEARCH_STEPS = 10;
  var CIRCLE_OUTLINE_SEGMENTS = 96;
  var PREFERRED_WIDTH_TO_SPACING_RATIO2 = 1.1;
  function positiveNumber(value, fallback) {
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
  }
  function defaultPadDiameterMm(lineWidthMm) {
    return lineWidthMm < NARROW_LINE_PAD_THRESHOLD_MM ? NARROW_LINE_PAD_DIAMETER_MM : DEFAULT_PAD_DIAMETER_MM2;
  }
  function preferredWireSpacingMm2(params, lineWidthMm) {
    return Math.max(params.minSpacingMm, lineWidthMm / PREFERRED_WIDTH_TO_SPACING_RATIO2);
  }
  function edgeBalancedPitch2(lineWidthMm, crossLengthMm, targetPitchMm) {
    const count = Math.max(2, Math.floor((crossLengthMm + lineWidthMm) / Math.max(targetPitchMm, 1e-3)) - 1);
    return (crossLengthMm + lineWidthMm) / (count + 1);
  }
  function edgeBalancedCenterInsetMm(lineWidthMm, crossLengthMm, targetPitchMm) {
    const pitchMm = edgeBalancedPitch2(lineWidthMm, crossLengthMm, targetPitchMm);
    return Math.max(lineWidthMm / 2, pitchMm - lineWidthMm / 2);
  }
  function targetAutoBoardLineLength(params, resistanceOhm) {
    return Math.max(1, params.groupCount) * lineLengthRatio(resistanceOhm, params.materialThicknessMm, params.materialResistivity) * params.lineWidthMm;
  }
  function autoBoardBaseParams(base, lineWidthMm, boardEdgeClearanceMm) {
    if (base.traceShapeMode === "gridExpansion") {
      return {
        ...structuredClone(base),
        optimizationMode: "resistance",
        traceShapeMode: base.traceShapeMode,
        lineWidthMm: base.lineWidthMode === "fixed" ? lineWidthMm : base.lineWidthMm,
        marginMm: boardEdgeClearanceMm
      };
    }
    return {
      ...structuredClone(base),
      spacingMode: "auto",
      lineWidthMode: "fixed",
      optimizationMode: "resistance",
      traceShapeMode: base.traceShapeMode,
      lineWidthMm,
      marginMm: boardEdgeClearanceMm
    };
  }
  function autoBoardRouteMarginMm(params, area) {
    const widthMm = Math.abs(area.x2 - area.x1);
    const heightMm = Math.abs(area.y2 - area.y1);
    const base = Math.max(params.marginMm, Math.max(widthMm, heightMm) / 100);
    if (params.productType === "silicone") {
      return Math.min(5, Math.max(2.5, base));
    }
    if (params.productType === "pi") {
      return Math.min(5, Math.max(1, base));
    }
    return Math.max(0, base);
  }
  function rectFromSize(originX, originY, widthMm, heightMm) {
    return {
      x1: originX,
      y1: originY,
      x2: originX + widthMm,
      y2: originY + heightMm
    };
  }
  function circleRing(center, radiusMm, segments = CIRCLE_OUTLINE_SEGMENTS) {
    const points = [];
    for (let index = 0; index < segments; index += 1) {
      const angle = Math.PI * 2 * index / segments;
      points.push({
        x: center.x + Math.cos(angle) * radiusMm,
        y: center.y + Math.sin(angle) * radiusMm
      });
    }
    points.push(points[0]);
    return points;
  }
  function circleAreaShape(center, radiusMm, source = "selected") {
    return areaShapeFromRing(circleRing(center, radiusMm), source);
  }
  function plannedPad(pointX, pointY, padNumber, netName, diameterMm, drillMm) {
    const anchor = {
      point: {
        x: pointX,
        y: pointY
      },
      primitiveId: `auto-${padNumber}`,
      padNumber,
      netName,
      diameterMm,
      isRound: true
    };
    return {
      anchor,
      diameterMm,
      drillMm
    };
  }
  function terminalSide(value) {
    return value === "left" || value === "right" || value === "top" || value === "bottom" || value === "diagonal" || value === "sameSide" ? value : DEFAULT_TERMINAL_SIDE;
  }
  function plannedPadCenters(side, originX, originY, boardWidthMm, boardHeightMm, padCenterInsetMm, padCenterGapMm) {
    const centerX = originX + boardWidthMm / 2;
    const centerY = originY + boardHeightMm / 2;
    const halfGap = padCenterGapMm / 2;
    switch (side) {
      case "diagonal":
        return {
          start: { x: originX + padCenterInsetMm, y: originY + padCenterInsetMm },
          end: { x: originX + boardWidthMm - padCenterInsetMm, y: originY + boardHeightMm - padCenterInsetMm }
        };
      case "sameSide":
        return {
          start: { x: originX + padCenterInsetMm, y: originY + padCenterInsetMm },
          end: { x: originX + boardWidthMm - padCenterInsetMm, y: originY + padCenterInsetMm }
        };
      case "right":
        return {
          start: { x: originX + boardWidthMm - padCenterInsetMm, y: centerY - halfGap },
          end: { x: originX + boardWidthMm - padCenterInsetMm, y: centerY + halfGap }
        };
      case "top":
        return {
          start: { x: centerX - halfGap, y: originY + boardHeightMm - padCenterInsetMm },
          end: { x: centerX + halfGap, y: originY + boardHeightMm - padCenterInsetMm }
        };
      case "bottom":
        return {
          start: { x: centerX - halfGap, y: originY + padCenterInsetMm },
          end: { x: centerX + halfGap, y: originY + padCenterInsetMm }
        };
      case "left":
      default:
        return {
          start: { x: originX + padCenterInsetMm, y: centerY - halfGap },
          end: { x: originX + padCenterInsetMm, y: centerY + halfGap }
        };
    }
  }
  function clampPadCenterToRectBoard(point, area, padDiameterMm4) {
    const radiusMm = padOuterRadiusMm(padDiameterMm4);
    const left = Math.min(area.x1, area.x2) + radiusMm;
    const right = Math.max(area.x1, area.x2) - radiusMm;
    const top = Math.min(area.y1, area.y2) + radiusMm;
    const bottom = Math.max(area.y1, area.y2) - radiusMm;
    if (left > right || top > bottom) {
      return point;
    }
    return {
      x: Math.min(Math.max(point.x, left), right),
      y: Math.min(Math.max(point.y, top), bottom)
    };
  }
  function padRingLineWidthMm2(padDiameterMm4) {
    return padDiameterMm4 < NARROW_PAD_DIAMETER_THRESHOLD_MM2 ? NARROW_PAD_RING_LINE_WIDTH_MM2 : PAD_RING_LINE_WIDTH_MM2;
  }
  function padOuterRadiusMm(padDiameterMm4) {
    return Math.max(0, padDiameterMm4 / 2 + padRingLineWidthMm2(padDiameterMm4));
  }
  function plannedCircularPadCenters(side, centerX, centerY, radiusMm, padCenterInsetMm, padCenterGapMm) {
    const halfGap = padCenterGapMm / 2;
    const innerRadius = Math.max(0, radiusMm - padCenterInsetMm);
    const axisOffset = Math.sqrt(Math.max(0, innerRadius * innerRadius - halfGap * halfGap));
    switch (side) {
      case "diagonal":
        return {
          start: { x: centerX - axisOffset, y: centerY - halfGap },
          end: { x: centerX + axisOffset, y: centerY + halfGap }
        };
      case "sameSide":
        return {
          start: { x: centerX - axisOffset, y: centerY - halfGap },
          end: { x: centerX + axisOffset, y: centerY - halfGap }
        };
      case "right":
        return {
          start: { x: centerX + axisOffset, y: centerY - halfGap },
          end: { x: centerX + axisOffset, y: centerY + halfGap }
        };
      case "top":
        return {
          start: { x: centerX - halfGap, y: centerY + axisOffset },
          end: { x: centerX + halfGap, y: centerY + axisOffset }
        };
      case "bottom":
        return {
          start: { x: centerX - halfGap, y: centerY - axisOffset },
          end: { x: centerX + halfGap, y: centerY - axisOffset }
        };
      case "left":
      default:
        return {
          start: { x: centerX - axisOffset, y: centerY - halfGap },
          end: { x: centerX - axisOffset, y: centerY + halfGap }
        };
    }
  }
  function distance4(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }
  function routePointsFromSegments(segments) {
    const first = segments[0];
    if (!first) {
      return [];
    }
    const points = [{ ...first.start }, { ...first.end }];
    for (const segment of segments.slice(1)) {
      points.push({ ...segment.end });
    }
    return points;
  }
  function pathLength2(points) {
    let total = 0;
    for (let index = 1; index < points.length; index += 1) {
      total += distance4(points[index - 1], points[index]);
    }
    return total;
  }
  function interpolatePointAtDistance(points, targetDistanceMm) {
    let travelledMm = 0;
    for (let index = 1; index < points.length; index += 1) {
      const start = points[index - 1];
      const end = points[index];
      const segmentLengthMm = distance4(start, end);
      if (segmentLengthMm <= 1e-3) {
        continue;
      }
      if (travelledMm + segmentLengthMm >= targetDistanceMm) {
        const ratio = Math.max(0, Math.min(1, (targetDistanceMm - travelledMm) / segmentLengthMm));
        return {
          x: start.x + (end.x - start.x) * ratio,
          y: start.y + (end.y - start.y) * ratio
        };
      }
      travelledMm += segmentLengthMm;
    }
    return points[points.length - 1] ?? { x: 0, y: 0 };
  }
  function pointFitsInternalPad(point, bounds, padDiameterMm4, lineWidthMm) {
    const clearanceMm = padDiameterMm4 / 2 + lineWidthMm / 2;
    return point.x >= bounds.left + clearanceMm && point.x <= bounds.right - clearanceMm && point.y >= bounds.top + clearanceMm && point.y <= bounds.bottom - clearanceMm;
  }
  function findInternalPadDistanceFromStart(points, bounds, padDiameterMm4, lineWidthMm, fromEnd = false) {
    const totalLengthMm = pathLength2(points);
    const stepMm = Math.max(0.25, lineWidthMm / 2);
    for (let offsetMm = 0; offsetMm <= totalLengthMm; offsetMm += stepMm) {
      const distanceMm = fromEnd ? totalLengthMm - offsetMm : offsetMm;
      const point = interpolatePointAtDistance(points, distanceMm);
      if (pointFitsInternalPad(point, bounds, padDiameterMm4, lineWidthMm)) {
        return distanceMm;
      }
    }
    return void 0;
  }
  function slicePathBetweenDistances(points, startDistanceMm, endDistanceMm) {
    const startMm = Math.max(0, Math.min(startDistanceMm, endDistanceMm));
    const endMm = Math.max(startMm, Math.max(startDistanceMm, endDistanceMm));
    const sliced = [interpolatePointAtDistance(points, startMm)];
    let travelledMm = 0;
    for (let index = 1; index < points.length; index += 1) {
      const start = points[index - 1];
      const end = points[index];
      const segmentLengthMm = distance4(start, end);
      const segmentStartMm = travelledMm;
      const segmentEndMm = travelledMm + segmentLengthMm;
      travelledMm = segmentEndMm;
      if (segmentLengthMm <= 1e-3 || segmentEndMm <= startMm || segmentStartMm >= endMm) {
        continue;
      }
      if (segmentEndMm < endMm) {
        sliced.push({ ...end });
      }
    }
    sliced.push(interpolatePointAtDistance(points, endMm));
    return sliced;
  }
  function pathSamples(points, stepMm) {
    const totalLengthMm = pathLength2(points);
    const samples = [];
    for (let distanceMm = 0; distanceMm <= totalLengthMm; distanceMm += stepMm) {
      samples.push({
        point: interpolatePointAtDistance(points, distanceMm),
        distanceMm
      });
    }
    if (!samples.length || samples[samples.length - 1].distanceMm < totalLengthMm) {
      samples.push({
        point: interpolatePointAtDistance(points, totalLengthMm),
        distanceMm: totalLengthMm
      });
    }
    return samples;
  }
  function bestConnectorDistancesForPads(points, params, startPad, endPad) {
    const totalLengthMm = pathLength2(points);
    if (totalLengthMm <= 1e-3) {
      return void 0;
    }
    const stepMm = Math.max(0.5, params.lineWidthMm / 2);
    const minSeparationMm = Math.max(totalLengthMm * 0.35, (startPad.diameterMm + endPad.diameterMm) * 2);
    const padDiameterMm4 = Math.max(startPad.diameterMm, endPad.diameterMm);
    const samples = pathSamples(points, stepMm).filter((sample) => pointFitsInternalPad(sample.point, params.areaShape.bounds, padDiameterMm4, params.lineWidthMm));
    let best;
    for (const start of samples) {
      for (const end of samples) {
        if (end.distanceMm - start.distanceMm < minSeparationMm) {
          continue;
        }
        const score = distance4(start.point, startPad.anchor.point) + distance4(end.point, endPad.anchor.point) + Math.abs(start.distanceMm / totalLengthMm - 0.18) * params.lineWidthMm * 2 + Math.abs(end.distanceMm / totalLengthMm - 0.82) * params.lineWidthMm * 2;
        if (!best || score < best.score) {
          best = {
            startDistanceMm: start.distanceMm,
            endDistanceMm: end.distanceMm,
            score
          };
        }
      }
    }
    return best;
  }
  function segmentsFromPoints2(points, template) {
    const layer = template[0]?.layer ?? "top";
    const role = template[0]?.role ?? "heater";
    const segments = [];
    for (let index = 1; index < points.length; index += 1) {
      if (distance4(points[index - 1], points[index]) > 1e-3) {
        segments.push({
          start: points[index - 1],
          end: points[index],
          layer,
          role
        });
      }
    }
    return segments;
  }
  function routeWithFreeEndpointPads(route, params, startPad, endPad) {
    const points = routePointsFromSegments(route.topLayerSegments);
    if (points.length >= 2) {
      startPad.anchor.point = points[0];
      endPad.anchor.point = points[points.length - 1];
    }
    return route;
  }
  function routeWithSameSideInternalPads(route, params, startPad, endPad) {
    const points = routePointsFromSegments(route.topLayerSegments);
    const totalLengthMm = pathLength2(points);
    if (points.length < 2 || totalLengthMm <= 1e-3) {
      return route;
    }
    const connectorDistances = bestConnectorDistancesForPads(points, params, startPad, endPad);
    const startDistanceMm = connectorDistances?.startDistanceMm ?? findInternalPadDistanceFromStart(points, params.areaShape.bounds, startPad.diameterMm, params.lineWidthMm, false) ?? totalLengthMm * 0.08;
    const endDistanceMm = connectorDistances?.endDistanceMm ?? findInternalPadDistanceFromStart(points, params.areaShape.bounds, endPad.diameterMm, params.lineWidthMm, true) ?? totalLengthMm * 0.92;
    if (endDistanceMm - startDistanceMm <= Math.max(startPad.diameterMm, endPad.diameterMm, params.lineWidthMm * 4)) {
      return route;
    }
    const slicedPoints = slicePathBetweenDistances(points, startDistanceMm, endDistanceMm);
    const segments = segmentsFromPoints2(slicedPoints, route.topLayerSegments);
    const trimmedLengthMm = pathLength2(slicedPoints);
    startPad.anchor.point = slicedPoints[0];
    endPad.anchor.point = slicedPoints[slicedPoints.length - 1];
    const metrics = {
      ...route.metrics,
      singleLayerHeaterLengthMm: trimmedLengthMm,
      singleLayerLengthMm: trimmedLengthMm,
      totalLengthMm: params.doubleLayer ? trimmedLengthMm * 2 : trimmedLengthMm
    };
    const estimatedResistanceOhm = resistanceFromGeometry(
      trimmedLengthMm,
      params.lineWidthMm,
      params.materialThicknessMm,
      params.materialResistivity,
      params.groupCount
    );
    const equivalentResistanceOhm = params.doubleLayer ? estimatedResistanceOhm / 2 : estimatedResistanceOhm;
    const estimatedPowerW = params.voltageV * params.voltageV / Math.max(equivalentResistanceOhm, 1e-3);
    return {
      ...route,
      segments,
      topLayerSegments: segments,
      bottomLayerSegments: [],
      metrics,
      spacingOption: {
        ...route.spacingOption,
        estimatedLengthMm: trimmedLengthMm,
        estimatedResistanceOhm: equivalentResistanceOhm,
        estimatedPowerW,
        powerErrorRatio: (estimatedPowerW - params.targetPowerW) / params.targetPowerW
      }
    };
  }
  function buildPlanForSize(baseParams, options, originX, originY, heatingWidthMm, heatingHeightMm, targetResistanceOhm, targetLineLengthMm, padCentersOverride, ignorePadLeadChannel = false, freeRouteEndpoints = false) {
    const circularBoard = baseParams.traceShapeMode === "circular";
    const circularTraceDiameterMm = Math.max(heatingWidthMm, heatingHeightMm);
    const boardWidthMm = circularBoard ? circularTraceDiameterMm + (options.boardEdgeClearanceMm + options.lineWidthMm / 2) * 2 : heatingWidthMm + options.boardEdgeClearanceMm * 2;
    const boardHeightMm = circularBoard ? boardWidthMm : heatingHeightMm + options.boardEdgeClearanceMm * 2;
    const boardArea = rectFromSize(originX, originY, boardWidthMm, boardHeightMm);
    const heatingArea = rectFromSize(
      originX + options.boardEdgeClearanceMm,
      originY + options.boardEdgeClearanceMm,
      heatingWidthMm,
      heatingHeightMm
    );
    const routeMarginMm = autoBoardRouteMarginMm(baseParams, boardArea);
    const targetPitchMm = options.lineWidthMm + preferredWireSpacingMm2(baseParams, options.lineWidthMm);
    const terminalCrossLengthMm = options.terminalSide === "top" || options.terminalSide === "bottom" ? boardWidthMm : boardHeightMm;
    const balancedPadCenterInsetMm = edgeBalancedCenterInsetMm(options.lineWidthMm, terminalCrossLengthMm, targetPitchMm);
    const safePadCenterInsetMm = padOuterRadiusMm(options.padDiameterMm) + options.lineWidthMm + options.boardEdgeClearanceMm;
    let padCenterInsetMm = circularBoard ? Math.max(routeMarginMm + options.lineWidthMm / 2, safePadCenterInsetMm) : Math.max(balancedPadCenterInsetMm, safePadCenterInsetMm);
    const padCenterGapMm = circularBoard ? Math.max(options.padDiameterMm + options.lineWidthMm + preferredWireSpacingMm2(baseParams, options.lineWidthMm), options.padDiameterMm * 2) : Math.max(options.padToPadMinGapMm, options.padDiameterMm + options.boardEdgeClearanceMm);
    const center = { x: originX + boardWidthMm / 2, y: originY + boardHeightMm / 2 };
    const boardRadiusMm = boardWidthMm / 2;
    const boardOutlineShape = circularBoard ? circleAreaShape(center, boardRadiusMm, "selected") : rectToAreaShape(boardArea, "selected");
    const buildPads = (centerInsetMm) => {
      const padCenters = padCentersOverride ?? (circularBoard ? plannedCircularPadCenters(
        options.terminalSide,
        center.x,
        center.y,
        boardRadiusMm,
        centerInsetMm,
        padCenterGapMm
      ) : plannedPadCenters(
        options.terminalSide,
        originX,
        originY,
        boardWidthMm,
        boardHeightMm,
        centerInsetMm,
        padCenterGapMm
      ));
      const safePadCenters = {
        start: clampPadCenterToRectBoard(padCenters.start, boardArea, options.padDiameterMm),
        end: clampPadCenterToRectBoard(padCenters.end, boardArea, options.padDiameterMm)
      };
      return {
        startPad: plannedPad(
          safePadCenters.start.x,
          safePadCenters.start.y,
          "1",
          baseParams.netName,
          options.padDiameterMm,
          options.padDrillMm
        ),
        endPad: plannedPad(
          safePadCenters.end.x,
          safePadCenters.end.y,
          "2",
          baseParams.netName,
          options.padDiameterMm,
          options.padDrillMm
        )
      };
    };
    let { startPad, endPad } = buildPads(padCenterInsetMm);
    const buildParams = () => {
      const routeStartPoint = freeRouteEndpoints ? { x: boardOutlineShape.bounds.left, y: boardOutlineShape.bounds.top } : startPad.anchor.point;
      const routeEndPoint = freeRouteEndpoints ? { x: boardOutlineShape.bounds.right, y: boardOutlineShape.bounds.bottom } : endPad.anchor.point;
      return {
        ...baseParams,
        area: boardArea,
        areaShape: boardOutlineShape,
        startPoint: routeStartPoint,
        endPoint: routeEndPoint,
        startPad: freeRouteEndpoints ? void 0 : startPad.anchor,
        endPad: freeRouteEndpoints ? void 0 : endPad.anchor,
        ignorePadLeadChannel,
        freeRouteEndpoints
      };
    };
    const buildRoute = (routeParams) => {
      const routingParams = {
        ...routeParams,
        forcedOrientation: freeRouteEndpoints ? options.terminalSide === "diagonal" ? "horizontal" : "vertical" : void 0
      };
      const generatedRoute = generateHeaterRoute(routingParams);
      return freeRouteEndpoints ? routeWithFreeEndpointPads(generatedRoute, routeParams, startPad, endPad) : ignorePadLeadChannel && options.terminalSide === "sameSide" ? routeWithSameSideInternalPads(generatedRoute, routeParams, startPad, endPad) : generatedRoute;
    };
    let params = buildParams();
    let route = buildRoute(params);
    if (!padCentersOverride && !circularBoard && !freeRouteEndpoints) {
      const balancedInsetMm = Math.max(options.lineWidthMm / 2, route.metrics.pitchMm - options.lineWidthMm / 2);
      const protectedInsetMm = Math.max(
        balancedInsetMm,
        padOuterRadiusMm(options.padDiameterMm) + options.lineWidthMm + options.boardEdgeClearanceMm
      );
      if (Math.abs(protectedInsetMm - padCenterInsetMm) > 1e-3) {
        padCenterInsetMm = protectedInsetMm;
        ({ startPad, endPad } = buildPads(padCenterInsetMm));
        params = buildParams();
        route = buildRoute(params);
      }
    }
    if (freeRouteEndpoints) {
      params.startPoint = startPad.anchor.point;
      params.endPoint = endPad.anchor.point;
      params.startPad = startPad.anchor;
      params.endPad = endPad.anchor;
    }
    assertSerpentinePadClearance(params, route);
    const actualLineLengthMm = route.metrics.singleLayerLengthMm;
    const singleLayerResistanceOhm = resistanceFromGeometry(
      actualLineLengthMm,
      params.lineWidthMm,
      params.materialThicknessMm,
      params.materialResistivity,
      params.groupCount
    );
    const equivalentResistanceOhm = params.doubleLayer ? singleLayerResistanceOhm / 2 : singleLayerResistanceOhm;
    const estimatedPowerW = params.voltageV * params.voltageV / Math.max(equivalentResistanceOhm, 1e-3);
    const padAxisLengthMm = options.terminalSide === "top" || options.terminalSide === "bottom" ? boardWidthMm : boardHeightMm;
    const warnings = [
      ...route.warnings,
      ...padAxisLengthMm - padCenterInsetMm * 2 < padCenterGapMm ? ["heater.warning.autoBoardPadsClose"] : []
    ];
    return {
      params,
      boardArea,
      heatingArea,
      boardShape: circularBoard ? "circular" : "rectangular",
      boardOutlineShape,
      startPad,
      endPad,
      targetResistanceOhm,
      targetLineLengthMm,
      actualLineLengthMm,
      estimatedPowerW,
      powerErrorRatio: (estimatedPowerW - params.targetPowerW) / params.targetPowerW,
      boardEdgeClearanceMm: options.boardEdgeClearanceMm,
      route,
      warnings: [...new Set(warnings)]
    };
  }
  function evaluateCandidate(baseParams, options, originX, originY, ratio, scale, areaEstimateMm2, targetResistanceOhm, targetLineLengthMm) {
    const rawWidthMm = Math.sqrt(areaEstimateMm2 * ratio) * scale;
    const rawHeightMm = Math.sqrt(areaEstimateMm2 / ratio) * scale;
    const pitchMm = options.lineWidthMm + preferredWireSpacingMm2(baseParams, options.lineWidthMm);
    const minPadAxisBoardLengthMm = options.boardEdgeClearanceMm * 2 + (options.boardEdgeClearanceMm + options.padDiameterMm / 2) * 2 + Math.max(options.padToPadMinGapMm, options.padDiameterMm + options.boardEdgeClearanceMm);
    const minHeatingWidthMm = Math.max(pitchMm * 6, options.lineWidthMm * 8);
    const minHeatingHeightMm = Math.max(pitchMm * 3, options.lineWidthMm * 8);
    const terminalOnHorizontalEdge = options.terminalSide === "top" || options.terminalSide === "bottom";
    const heatingWidthMm = Math.max(rawWidthMm, minHeatingWidthMm);
    const heatingHeightMm = Math.max(rawHeightMm, minHeatingHeightMm);
    const constrainedHeatingWidthMm = terminalOnHorizontalEdge ? Math.max(heatingWidthMm, minPadAxisBoardLengthMm - options.boardEdgeClearanceMm * 2) : heatingWidthMm;
    const constrainedHeatingHeightMm = terminalOnHorizontalEdge ? heatingHeightMm : Math.max(heatingHeightMm, minPadAxisBoardLengthMm - options.boardEdgeClearanceMm * 2);
    try {
      const plan = buildPlanForSize(
        baseParams,
        options,
        originX,
        originY,
        constrainedHeatingWidthMm,
        constrainedHeatingHeightMm,
        targetResistanceOhm,
        targetLineLengthMm
      );
      const lineLengthError = Math.abs(plan.actualLineLengthMm - targetLineLengthMm) / Math.max(targetLineLengthMm, 1e-3);
      const aspectPenalty = Math.abs(Math.log(ratio)) * 0.015;
      return {
        plan,
        score: Math.abs(plan.powerErrorRatio) + lineLengthError * 0.25 + aspectPenalty
      };
    } catch {
      return void 0;
    }
  }
  function fixedRectangularBoardPlan(baseParams, options, originX, originY, boardWidthMm, boardHeightMm, targetResistanceOhm, targetLineLengthMm) {
    const edgeClearanceMm = baseParams.traceShapeMode === "circular" ? (options.boardEdgeClearanceMm + options.lineWidthMm / 2) * 2 : options.boardEdgeClearanceMm * 2;
    const heatingWidthMm = Math.max(
      options.lineWidthMm,
      boardWidthMm - edgeClearanceMm
    );
    const heatingHeightMm = Math.max(
      options.lineWidthMm,
      boardHeightMm - edgeClearanceMm
    );
    const padCentersOverride = baseParams.traceShapeMode === "circular" ? {
      start: baseParams.startPad?.point ?? baseParams.startPoint,
      end: baseParams.endPad?.point ?? baseParams.endPoint
    } : void 0;
    const useFreeEndpointPads = !padCentersOverride && (options.terminalSide === "diagonal" || options.terminalSide === "sameSide");
    const useInternalPads = false;
    return buildPlanForSize(
      baseParams,
      options,
      originX,
      originY,
      heatingWidthMm,
      heatingHeightMm,
      targetResistanceOhm,
      targetLineLengthMm,
      padCentersOverride,
      useFreeEndpointPads || useInternalPads,
      useFreeEndpointPads
    );
  }
  function planAutoBoardSetup(base = DEFAULT_PARAMS, options = {}) {
    const lineWidthMm = positiveNumber(options.lineWidthMm, DEFAULT_AUTO_LINE_WIDTH_MM);
    const boardEdgeClearanceMm = positiveNumber(options.boardEdgeClearanceMm, DEFAULT_BOARD_EDGE_CLEARANCE_MM);
    const padDiameterMm4 = positiveNumber(options.padDiameterMm, defaultPadDiameterMm(lineWidthMm));
    const padDrillMm = positiveNumber(options.padDrillMm, DEFAULT_PAD_DRILL_MM);
    const padToPadMinGapMm = positiveNumber(options.padToPadMinGapMm, Math.max(padDiameterMm4 * 2, lineWidthMm * 4));
    const selectedTerminalSide = terminalSide(options.terminalSide);
    const defaultAspectRatio = base.traceShapeMode === "circular" ? DEFAULT_CIRCULAR_ASPECT_RATIO : DEFAULT_RECTANGULAR_ASPECT_RATIO;
    const aspectRatios = (options.aspectRatios?.length ? options.aspectRatios : [defaultAspectRatio]).map((ratio) => positiveNumber(ratio, 1));
    const originX = options.origin?.x ?? 0;
    const originY = options.origin?.y ?? 0;
    const baseParams = autoBoardBaseParams(base, lineWidthMm, boardEdgeClearanceMm);
    const targetResistanceOhm = resistanceFromPower(baseParams.voltageV, baseParams.targetPowerW);
    const targetSingleLayerResistanceOhm = baseParams.doubleLayer ? targetResistanceOhm * 2 : targetResistanceOhm;
    const targetLineLengthMm = targetAutoBoardLineLength(baseParams, targetSingleLayerResistanceOhm);
    const pitchMm = lineWidthMm + preferredWireSpacingMm2(baseParams, lineWidthMm);
    const areaEstimateMm2 = Math.max(targetLineLengthMm * pitchMm, lineWidthMm * lineWidthMm * 64);
    const normalizedOptions = { lineWidthMm, boardEdgeClearanceMm, padDiameterMm: padDiameterMm4, padDrillMm, padToPadMinGapMm, terminalSide: selectedTerminalSide };
    const fixedBoardWidthMm = positiveNumber(options.boardWidthMm, 0);
    const fixedBoardHeightMm = positiveNumber(options.boardHeightMm, 0);
    if ((options.fixedBoardSize || baseParams.traceShapeMode !== "circular") && fixedBoardWidthMm > 0 && fixedBoardHeightMm > 0) {
      return fixedRectangularBoardPlan(
        baseParams,
        normalizedOptions,
        originX,
        originY,
        fixedBoardWidthMm,
        fixedBoardHeightMm,
        targetResistanceOhm,
        targetLineLengthMm
      );
    }
    let best;
    for (const ratio of aspectRatios) {
      let lowScale = 0.25;
      let highScale = 1;
      let highCandidate = evaluateCandidate(
        baseParams,
        normalizedOptions,
        originX,
        originY,
        ratio,
        highScale,
        areaEstimateMm2,
        targetResistanceOhm,
        targetLineLengthMm
      );
      for (let expansion = 0; expansion < MAX_SCALE_EXPANSIONS && (!highCandidate || highCandidate.plan.actualLineLengthMm < targetLineLengthMm); expansion += 1) {
        lowScale = highScale;
        highScale *= 1.5;
        highCandidate = evaluateCandidate(
          baseParams,
          normalizedOptions,
          originX,
          originY,
          ratio,
          highScale,
          areaEstimateMm2,
          targetResistanceOhm,
          targetLineLengthMm
        );
      }
      for (let step = 0; step < SCALE_SEARCH_STEPS; step += 1) {
        const scale = (lowScale + highScale) / 2;
        const candidate = evaluateCandidate(
          baseParams,
          normalizedOptions,
          originX,
          originY,
          ratio,
          scale,
          areaEstimateMm2,
          targetResistanceOhm,
          targetLineLengthMm
        );
        if (!candidate) {
          lowScale = scale;
          continue;
        }
        if (!best || candidate.score < best.score) {
          best = candidate;
        }
        if (candidate.plan.actualLineLengthMm < targetLineLengthMm) {
          lowScale = scale;
        } else {
          highScale = scale;
        }
      }
    }
    if (!best) {
      throw new Error("heater.error.noSpacingSolution");
    }
    return best.plan;
  }

  // src/existingPadPower.ts
  function fitExistingPadPower(input2, minWidth, maxWidth, initialWidth) {
    const constrainedTrace = input2.useNtcKeepouts && input2.ntcKeepouts?.length;
    if (!input2.customPadPositions && !constrainedTrace || input2.traceShapeMode === "gridExpansion")
      return void 0;
    const evaluated = /* @__PURE__ */ new Set();
    const samples = [];
    let best;
    let width = initialWidth;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      width = Math.round(Math.max(minWidth, Math.min(maxWidth, width)) * 1e4) / 1e4;
      if (evaluated.has(width)) {
        const seed = [minWidth, maxWidth, (minWidth + maxWidth) / 2, initialWidth / 2, initialWidth * 2].map((value) => Math.round(Math.max(minWidth, Math.min(maxWidth, value)) * 1e4) / 1e4).find((value) => !evaluated.has(value));
        if (seed === void 0)
          break;
        width = seed;
      }
      evaluated.add(width);
      try {
        const params = { ...input2, lineWidthMode: "fixed", lineWidthMm: width, spacingMode: "auto", optimizationMode: "resistance" };
        const route = generateHeaterRoute(params);
        const powerError = calculateElectrical(params, route, params.ambientTemperatureC).powerErrorRatio;
        const sample = { params, route, powerError };
        samples.push(sample);
        if (!best || Math.abs(powerError) < Math.abs(best.powerError))
          best = sample;
        if (Math.abs(powerError) <= 0.01)
          return sample;
        width /= params.traceShapeMode === "circular" ? Math.sqrt(1 + powerError) : 1 + powerError;
        const below = samples.filter((value) => value.powerError < 0).sort((a, b) => b.powerError - a.powerError)[0];
        const above = samples.filter((value) => value.powerError > 0).sort((a, b) => a.powerError - b.powerError)[0];
        if (below && above) {
          const low = Math.min(below.params.lineWidthMm, above.params.lineWidthMm);
          const high = Math.max(below.params.lineWidthMm, above.params.lineWidthMm);
          const secant = (below.params.lineWidthMm * above.powerError - above.params.lineWidthMm * below.powerError) / (above.powerError - below.powerError);
          width = Math.max(low + (high - low) * 0.1, Math.min(high - (high - low) * 0.1, secant));
        }
      } catch {
        const prediction = best ? best.params.lineWidthMm / (1 + best.powerError) : initialWidth;
        const nearby = best ? [1.005, 0.995, 1.01, 0.99, 1.02, 0.98].map((scale) => prediction * scale) : [Math.floor(initialWidth * 10) / 10, Math.ceil(initialWidth * 10) / 10, input2.lineWidthMm];
        width = [...nearby, ...[0.95, 1.05, 0.9, 1.1, 0.8, 1.2, 0.65, 0.5].map((scale) => initialWidth * scale)].map((value) => Math.round(Math.max(minWidth, Math.min(maxWidth, value)) * 1e4) / 1e4).find((value) => !evaluated.has(value)) ?? minWidth;
      }
    }
    return best;
  }

  // src/units.ts
  var MM_PER_MIL = 0.0254;
  var MIL_PER_MM = 1 / MM_PER_MIL;
  function mmToPcbUnit(mm) {
    return mm * MIL_PER_MM;
  }
  function pcbUnitToMm(unit) {
    return unit * MM_PER_MIL;
  }
  function round(value, digits = 3) {
    const factor = 10 ** digits;
    return Math.round(value * factor) / factor;
  }
  function formatNumber(value, digits = 2) {
    if (!Number.isFinite(value)) {
      return "--";
    }
    const roundedValue = round(value, digits);
    const displayValue = Object.is(roundedValue, -0) ? 0 : roundedValue;
    return displayValue.toLocaleString(void 0, {
      maximumFractionDigits: digits,
      minimumFractionDigits: 0
    });
  }

  // src/pcb/constants.ts
  var PREVIEW_IDS_KEY = "heater.previewPrimitiveIds";
  var GENERATED_IDS_KEY = "heater.generatedPrimitiveIds";
  var PARAMS_KEY = "heater.lastParams";
  var BOARD_OUTLINE_LINE_LAYER = EPCB_LayerId.BOARD_OUTLINE;
  var BOARD_OUTLINE_REGION_LAYER = EPCB_LayerId.BOARD_OUTLINE;

  // src/pcb/document.ts
  async function assertPcbDocument() {
    const project = await eda.dmt_Project.getCurrentProjectInfo();
    if (!project) {
      throw new Error(eda.sys_I18n.text("heater.error.noProject"));
    }
    const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
    if (!doc || doc.documentType !== EDMT_EditorDocumentType.PCB) {
      throw new Error(eda.sys_I18n.text("heater.error.noPcbDocument"));
    }
  }
  async function getMousePositionMm() {
    const position = await eda.pcb_SelectControl.getCurrentMousePosition();
    if (!position) {
      return void 0;
    }
    return {
      x: pcbUnitToMm(position.x),
      y: pcbUnitToMm(position.y)
    };
  }

  // src/pcb/primitives.ts
  function toLayer(layer) {
    return layer === "bottom" ? EPCB_LayerId.BOTTOM : EPCB_LayerId.TOP;
  }
  function extractPrimitiveId(primitive) {
    if (!primitive || typeof primitive !== "object") {
      return void 0;
    }
    const maybe = primitive;
    if (typeof maybe.getState_PrimitiveId === "function") {
      return maybe.getState_PrimitiveId();
    }
    if (typeof maybe.primitiveId === "string") {
      return maybe.primitiveId;
    }
    if (typeof maybe.id === "string") {
      return maybe.id;
    }
    if (typeof maybe.uuid === "string") {
      return maybe.uuid;
    }
    return void 0;
  }
  function samePoint(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y) < 0.01;
  }
  function sourcePoint(x, y) {
    return {
      x: pcbUnitToMm(x),
      y: pcbUnitToMm(y)
    };
  }
  function lineSegmentFromPrimitive(primitive) {
    return {
      start: sourcePoint(primitive.getState_StartX(), primitive.getState_StartY()),
      end: sourcePoint(primitive.getState_EndX(), primitive.getState_EndY())
    };
  }

  // src/pcb/padRings.ts
  var DEFAULT_PAD_DIAMETER_MM3 = 3;
  var PAD_RING_LINE_WIDTH_MM3 = 0.5;
  var NARROW_PAD_RING_LINE_WIDTH_MM3 = 0.25;
  var NARROW_PAD_DIAMETER_THRESHOLD_MM3 = 2;
  var PAD_RING_SEGMENTS = 64;
  function padDiameterMm2(pad) {
    return Number.isFinite(pad.diameterMm) && pad.diameterMm && pad.diameterMm > 0 ? pad.diameterMm : DEFAULT_PAD_DIAMETER_MM3;
  }
  function padRingLineWidthMm3(pad) {
    return padDiameterMm2(pad) < NARROW_PAD_DIAMETER_THRESHOLD_MM3 ? NARROW_PAD_RING_LINE_WIDTH_MM3 : PAD_RING_LINE_WIDTH_MM3;
  }
  function padRingRadiusMm(pad) {
    return padDiameterMm2(pad) / 2 + padRingLineWidthMm3(pad) / 2;
  }
  function padRingPolylineSource(pad) {
    const radiusMm = padRingRadiusMm(pad);
    const source = [
      mmToPcbUnit(pad.point.x + radiusMm),
      mmToPcbUnit(pad.point.y),
      "L"
    ];
    for (let index = 1; index <= PAD_RING_SEGMENTS; index += 1) {
      const angle = Math.PI * 2 * index / PAD_RING_SEGMENTS;
      source.push(
        mmToPcbUnit(pad.point.x + Math.cos(angle) * radiusMm),
        mmToPcbUnit(pad.point.y + Math.sin(angle) * radiusMm)
      );
    }
    return source;
  }
  async function createPadRingPolyline(pad, netName) {
    const lineWidthMm = padRingLineWidthMm3(pad);
    const polygon = eda.pcb_MathPolygon.createPolygon(padRingPolylineSource(pad));
    if (!polygon) {
      return void 0;
    }
    const primitive = await eda.pcb_PrimitivePolyline.create(
      netName,
      EPCB_LayerId.TOP,
      polygon,
      mmToPcbUnit(lineWidthMm),
      false
    );
    return extractPrimitiveId(primitive);
  }
  async function createPadRingSegments(pad, netName) {
    const ids = [];
    const radiusMm = padRingRadiusMm(pad);
    const lineWidthMm = padRingLineWidthMm3(pad);
    try {
      for (let index = 0; index < PAD_RING_SEGMENTS; index += 1) {
        const startAngle = Math.PI * 2 * index / PAD_RING_SEGMENTS;
        const endAngle = Math.PI * 2 * (index + 1) / PAD_RING_SEGMENTS;
        const primitive = await eda.pcb_PrimitiveLine.create(
          netName,
          EPCB_LayerId.TOP,
          mmToPcbUnit(pad.point.x + Math.cos(startAngle) * radiusMm),
          mmToPcbUnit(pad.point.y + Math.sin(startAngle) * radiusMm),
          mmToPcbUnit(pad.point.x + Math.cos(endAngle) * radiusMm),
          mmToPcbUnit(pad.point.y + Math.sin(endAngle) * radiusMm),
          mmToPcbUnit(lineWidthMm),
          false
        );
        const id = extractPrimitiveId(primitive);
        if (id) {
          ids.push(id);
        }
      }
      return ids;
    } catch {
      if (ids.length > 0) {
        await eda.pcb_PrimitiveLine.delete(ids);
      }
      return [];
    }
  }
  async function createPadRing(pad, netName) {
    if (pad.isRound === false) {
      return [];
    }
    try {
      const id = await createPadRingPolyline(pad, netName);
      if (id) {
        return [id];
      }
    } catch {
    }
    return createPadRingSegments(pad, netName);
  }
  async function createPadRings(pads, netName) {
    return (await Promise.all(pads.map((pad) => createPadRing(pad, netName)))).flat();
  }

  // src/pcb/autoBoard.ts
  var BOARD_OUTLINE_LINE_WIDTH_MM = 0.15;
  var PROFILE_PREFIX = "[heater-profile]";
  function profileLog(message, data) {
    if (data === void 0) {
      console.warn(PROFILE_PREFIX, message);
      return;
    }
    console.warn(PROFILE_PREFIX, message, data);
  }
  function profileDone(message, startedAt, data) {
    profileLog(message, {
      ms: Math.round(performance.now() - startedAt),
      ...data ?? {}
    });
  }
  function boardOutlinePolygonSource(area) {
    const left = mmToPcbUnit(Math.min(area.x1, area.x2));
    const right = mmToPcbUnit(Math.max(area.x1, area.x2));
    const top = mmToPcbUnit(Math.min(area.y1, area.y2));
    const bottom = mmToPcbUnit(Math.max(area.y1, area.y2));
    return [
      left,
      top,
      "L",
      right,
      top,
      right,
      bottom,
      left,
      bottom,
      left,
      top
    ];
  }
  async function createPolylineBoardOutline(source) {
    const polygon = eda.pcb_MathPolygon.createPolygon(source);
    if (!polygon) {
      return void 0;
    }
    const startedAt = performance.now();
    profileLog("autoBoard.polylineOutline:create:start");
    const primitive = await eda.pcb_PrimitivePolyline.create(
      "",
      BOARD_OUTLINE_LINE_LAYER,
      polygon,
      mmToPcbUnit(BOARD_OUTLINE_LINE_WIDTH_MM),
      false
    );
    const id = extractPrimitiveId(primitive);
    profileDone("autoBoard.polylineOutline:create:done", startedAt, { hasId: Boolean(id) });
    return id;
  }
  async function createBoardOutline(area) {
    const startedAt = performance.now();
    profileLog("autoBoard.boardOutline:start", {
      widthMm: Math.abs(area.x2 - area.x1),
      heightMm: Math.abs(area.y2 - area.y1)
    });
    const id = await createPolylineBoardOutline(boardOutlinePolygonSource(area));
    if (id) {
      profileDone("autoBoard.boardOutline:done", startedAt, { ids: 1, mode: "polyline" });
      return [id];
    }
    const ids = await createBoardOutlineShape({
      kind: "polygon",
      source: "selected",
      bounds: {
        left: Math.min(area.x1, area.x2),
        right: Math.max(area.x1, area.x2),
        top: Math.min(area.y1, area.y2),
        bottom: Math.max(area.y1, area.y2),
        width: Math.abs(area.x2 - area.x1),
        height: Math.abs(area.y2 - area.y1),
        centerX: (area.x1 + area.x2) / 2,
        centerY: (area.y1 + area.y2) / 2
      },
      rings: [[
        { x: Math.min(area.x1, area.x2), y: Math.min(area.y1, area.y2) },
        { x: Math.max(area.x1, area.x2), y: Math.min(area.y1, area.y2) },
        { x: Math.max(area.x1, area.x2), y: Math.max(area.y1, area.y2) },
        { x: Math.min(area.x1, area.x2), y: Math.max(area.y1, area.y2) },
        { x: Math.min(area.x1, area.x2), y: Math.min(area.y1, area.y2) }
      ]]
    });
    profileDone("autoBoard.boardOutline:done", startedAt, { ids: ids.length, mode: "lineFallback" });
    return ids;
  }
  function shapeOutlineSegments(shape) {
    const ring = shape.rings[0] ?? [];
    const segments = [];
    for (let index = 1; index < ring.length; index += 1) {
      segments.push({
        startX: mmToPcbUnit(ring[index - 1].x),
        startY: mmToPcbUnit(ring[index - 1].y),
        endX: mmToPcbUnit(ring[index].x),
        endY: mmToPcbUnit(ring[index].y)
      });
    }
    return segments;
  }
  async function createBoardOutlineShape(shape) {
    const ids = [];
    const segments = shapeOutlineSegments(shape);
    for (const [index, segment] of segments.entries()) {
      const startedAt = performance.now();
      profileLog("autoBoard.boardOutlineLine:create:start", { index, total: segments.length });
      const primitive = await eda.pcb_PrimitiveLine.create(
        "",
        BOARD_OUTLINE_LINE_LAYER,
        segment.startX,
        segment.startY,
        segment.endX,
        segment.endY,
        mmToPcbUnit(BOARD_OUTLINE_LINE_WIDTH_MM),
        false
      );
      const id = extractPrimitiveId(primitive);
      if (id) {
        ids.push(id);
      }
      profileDone("autoBoard.boardOutlineLine:create:done", startedAt, { index, hasId: Boolean(id) });
    }
    return ids;
  }
  async function createCircularBoardOutline(plan) {
    const centerX = (plan.boardArea.x1 + plan.boardArea.x2) / 2;
    const centerY = (plan.boardArea.y1 + plan.boardArea.y2) / 2;
    const radiusMm = Math.abs(plan.boardArea.x2 - plan.boardArea.x1) / 2;
    try {
      const id = await createPolylineBoardOutline([
        "CIRCLE",
        mmToPcbUnit(centerX),
        mmToPcbUnit(centerY),
        mmToPcbUnit(radiusMm)
      ]);
      if (id) {
        return [id];
      }
      throw new Error("create circle board outline failed");
    } catch {
    }
    return createBoardOutlineShape(plan.boardOutlineShape);
  }
  function padBoardOutlinePolygonSource(pad) {
    const radiusMm = pad.diameterMm / 2 + BOARD_OUTLINE_LINE_WIDTH_MM / 2;
    return [
      "CIRCLE",
      mmToPcbUnit(pad.anchor.point.x),
      mmToPcbUnit(pad.anchor.point.y),
      mmToPcbUnit(radiusMm)
    ];
  }
  async function createPadBoardOutline(pad) {
    return createPolylineBoardOutline(padBoardOutlinePolygonSource(pad));
  }
  async function createPad(plan, pad) {
    const startedAt = performance.now();
    profileLog("autoBoard.pad:create:start", {
      padNumber: pad.anchor.padNumber,
      x: pad.anchor.point.x,
      y: pad.anchor.point.y
    });
    const primitive = await eda.pcb_PrimitivePad.create(
      EPCB_LayerId.MULTI,
      pad.anchor.padNumber,
      mmToPcbUnit(pad.anchor.point.x),
      mmToPcbUnit(pad.anchor.point.y),
      0,
      [
        EPCB_PrimitivePadShapeType.ELLIPSE,
        mmToPcbUnit(pad.diameterMm),
        mmToPcbUnit(pad.diameterMm)
      ],
      plan.params.netName,
      [
        EPCB_PrimitivePadHoleType.ROUND,
        mmToPcbUnit(pad.drillMm)
      ],
      0,
      0,
      0,
      true,
      EPCB_PrimitivePadType.NORMAL,
      void 0,
      null,
      null,
      false
    );
    const id = extractPrimitiveId(primitive);
    profileDone("autoBoard.pad:create:done", startedAt, { padNumber: pad.anchor.padNumber, hasId: Boolean(id) });
    return id;
  }
  async function createAutoBoardSetup(baseParams, options = {}) {
    const startedAt = performance.now();
    profileLog("autoBoard.setup:start");
    profileLog("autoBoard.assertPcbDocument:start");
    await assertPcbDocument();
    profileLog("autoBoard.assertPcbDocument:done");
    profileLog("autoBoard.plan:start");
    const plan = planAutoBoardSetup(baseParams, options);
    profileLog("autoBoard.plan:done", {
      boardShape: plan.boardShape,
      boardWidthMm: Math.abs(plan.boardArea.x2 - plan.boardArea.x1),
      boardHeightMm: Math.abs(plan.boardArea.y2 - plan.boardArea.y1)
    });
    const boardOutlineIds = plan.boardShape === "circular" ? await createCircularBoardOutline(plan) : await createBoardOutline(plan.boardArea);
    profileLog("autoBoard.pads:start");
    const padIds = (await Promise.all([
      createPad(plan, plan.startPad),
      createPad(plan, plan.endPad)
    ])).filter((id) => Boolean(id));
    profileLog("autoBoard.pads:done", { ids: padIds.length });
    if (padIds[0]) {
      plan.startPad.anchor.primitiveId = padIds[0];
      plan.params.startPad = plan.startPad.anchor;
    }
    if (padIds[1]) {
      plan.endPad.anchor.primitiveId = padIds[1];
      plan.params.endPad = plan.endPad.anchor;
    }
    profileLog("autoBoard.padRings:start", { pads: padIds.length });
    const padRingIds = await createPadRings([
      ...padIds[0] ? [plan.startPad.anchor] : [],
      ...padIds[1] ? [plan.endPad.anchor] : []
    ], plan.params.netName);
    profileLog("autoBoard.padRings:done", { ids: padRingIds.length });
    if (plan.params.freeRouteEndpoints) {
      profileDone("autoBoard.setup:done", startedAt, {
        boardOutlineIds: boardOutlineIds.length,
        padIds: padIds.length,
        padRingIds: padRingIds.length,
        mode: "internalPads"
      });
      return {
        plan,
        boardOutlineIds,
        padIds,
        padRingIds
      };
    }
    profileLog("autoBoard.padBoardOutlines:start", { pads: padIds.length });
    const padBoardOutlineIds = (await Promise.all([
      padIds[0] ? createPadBoardOutline(plan.startPad) : void 0,
      padIds[1] ? createPadBoardOutline(plan.endPad) : void 0
    ])).filter((id) => Boolean(id));
    boardOutlineIds.push(...padBoardOutlineIds);
    profileLog("autoBoard.padBoardOutlines:done", { ids: padBoardOutlineIds.length });
    profileDone("autoBoard.setup:done", startedAt, {
      boardOutlineIds: boardOutlineIds.length,
      padIds: padIds.length,
      padRingIds: padRingIds.length
    });
    return {
      plan,
      boardOutlineIds,
      padIds,
      padRingIds
    };
  }

  // src/pcb/diagnostics.ts
  var DEBUG_PREFIX = "[heater-debug]";
  var DEBUG_LOG_ENABLED = false;
  function describeReadError(error) {
    if (error instanceof Error && error.message.trim()) {
      return error.message;
    }
    if (typeof error === "string" && error.trim()) {
      return error;
    }
    if (error && typeof error === "object") {
      const record = error;
      if (typeof record.message === "string" && record.message.trim()) {
        return record.message;
      }
      if (typeof record.error === "string" && record.error.trim()) {
        return record.error;
      }
      try {
        return JSON.stringify(record);
      } catch {
        return String(error);
      }
    }
    return eda.sys_I18n.text("heater.error.unknown");
  }
  function debugLog(message, data) {
    if (!DEBUG_LOG_ENABLED) {
      return;
    }
    if (data === void 0) {
      console.warn(DEBUG_PREFIX, message);
      return;
    }
    console.warn(DEBUG_PREFIX, message, data);
  }
  function debugError(message, error) {
    if (!DEBUG_LOG_ENABLED) {
      return;
    }
    console.error(DEBUG_PREFIX, message, error);
  }
  async function withReadContext(label, action) {
    try {
      return await action();
    } catch (error) {
      throw new Error(`${label}: ${describeReadError(error)}`);
    }
  }
  async function readOptionalPrimitiveList(action) {
    try {
      return await action();
    } catch {
      return [];
    }
  }

  // src/pcb/outline.ts
  var GENERATED_PAD_BOARD_OUTLINE_MAX_RADIUS_MM = 5;
  function rotatePoint(point, center, degrees) {
    if (Math.abs(degrees) < 1e-4) {
      return point;
    }
    const radians = degrees * Math.PI / 180;
    const cos = Math.cos(radians);
    const sin = Math.sin(radians);
    const dx = point.x - center.x;
    const dy = point.y - center.y;
    return {
      x: center.x + dx * cos - dy * sin,
      y: center.y + dx * sin + dy * cos
    };
  }
  function circlePoints(center, radiusMm, count = 48) {
    const points = [];
    for (let index = 0; index < count; index += 1) {
      const angle = index / count * Math.PI * 2;
      points.push({
        x: center.x + Math.cos(angle) * radiusMm,
        y: center.y + Math.sin(angle) * radiusMm
      });
    }
    points.push({ ...points[0] });
    return points;
  }
  function readNumber(source, index) {
    const value = source[index];
    return typeof value === "number" ? value : void 0;
  }
  function isCommand(value) {
    return typeof value === "string";
  }
  function parsePolygonSource(source) {
    if (source.length === 0) {
      return [];
    }
    if (source[0] === "R") {
      const x = readNumber(source, 1);
      const y = readNumber(source, 2);
      const width = readNumber(source, 3);
      const height = readNumber(source, 4);
      const rotation = readNumber(source, 5) ?? 0;
      if (x === void 0 || y === void 0 || width === void 0 || height === void 0) {
        return [];
      }
      const leftTop = sourcePoint(x, y);
      const widthMm = pcbUnitToMm(width);
      const heightMm = pcbUnitToMm(height);
      const center = { x: leftTop.x + widthMm / 2, y: leftTop.y - heightMm / 2 };
      const points2 = [
        leftTop,
        { x: leftTop.x + widthMm, y: leftTop.y },
        { x: leftTop.x + widthMm, y: leftTop.y - heightMm },
        { x: leftTop.x, y: leftTop.y - heightMm }
      ].map((point) => rotatePoint(point, center, rotation));
      points2.push({ ...points2[0] });
      return points2;
    }
    if (source[0] === "CIRCLE") {
      const cx = readNumber(source, 1);
      const cy = readNumber(source, 2);
      const radius = readNumber(source, 3);
      if (cx === void 0 || cy === void 0 || radius === void 0) {
        return [];
      }
      return circlePoints(sourcePoint(cx, cy), pcbUnitToMm(radius));
    }
    const points = [];
    let index = 0;
    while (index < source.length) {
      const token = source[index];
      if (typeof token === "number" && typeof source[index + 1] === "number") {
        points.push(sourcePoint(token, source[index + 1]));
        index += 2;
        continue;
      }
      if (token === "ARC" || token === "CARC") {
        const endX = readNumber(source, index + 2);
        const endY = readNumber(source, index + 3);
        if (endX !== void 0 && endY !== void 0) {
          points.push(sourcePoint(endX, endY));
        }
        index += 4;
        continue;
      }
      if (token === "L" || token === "C") {
        index += 1;
        while (typeof source[index] === "number" && typeof source[index + 1] === "number") {
          points.push(sourcePoint(source[index], source[index + 1]));
          index += 2;
          if (isCommand(source[index])) {
            break;
          }
        }
        continue;
      }
      index += 1;
    }
    if (points.length > 2 && !samePoint(points[0], points[points.length - 1])) {
      points.push({ ...points[0] });
    }
    return points;
  }
  function normalizeComplexPolygonSource(source) {
    if (source.length === 0) {
      return [];
    }
    return Array.isArray(source[0]) ? source : [source];
  }
  function isGeneratedPadBoardOutlineSource(source) {
    if (source[0] !== "CIRCLE") {
      return false;
    }
    const radius = readNumber(source, 3);
    return radius !== void 0 && pcbUnitToMm(radius) <= GENERATED_PAD_BOARD_OUTLINE_MAX_RADIUS_MM;
  }
  function isGeneratedPadBoardOutlinePolyline(primitive) {
    return isGeneratedPadBoardOutlineSource(primitive.getState_Polygon().getSource());
  }
  function ringFromLineSegments(segments) {
    if (segments.length < 3) {
      return void 0;
    }
    const used = /* @__PURE__ */ new Set();
    const ring = [{ ...segments[0].start }, { ...segments[0].end }];
    used.add(0);
    while (used.size < segments.length) {
      const current = ring[ring.length - 1];
      let matched = false;
      for (let index = 0; index < segments.length; index += 1) {
        if (used.has(index)) {
          continue;
        }
        const segment = segments[index];
        if (samePoint(current, segment.start)) {
          ring.push({ ...segment.end });
          used.add(index);
          matched = true;
          break;
        }
        if (samePoint(current, segment.end)) {
          ring.push({ ...segment.start });
          used.add(index);
          matched = true;
          break;
        }
      }
      if (!matched) {
        break;
      }
      if (samePoint(ring[0], ring[ring.length - 1])) {
        break;
      }
    }
    return ring.length >= 4 && samePoint(ring[0], ring[ring.length - 1]) ? ring : void 0;
  }
  function closedLineSegmentsToArea(lines) {
    const ring = ringFromLineSegments(lines);
    if (ring) {
      return areaShapeFromRing(ring, "selected");
    }
    return void 0;
  }
  function lineSegmentsBoundsToArea(lines) {
    if (lines.length === 0) {
      return void 0;
    }
    const points = lines.flatMap((segment) => [segment.start, segment.end]);
    const bounds = boundsFromPoints(points);
    return rectToAreaShape({
      x1: bounds.left,
      y1: bounds.top,
      x2: bounds.right,
      y2: bounds.bottom
    }, "selected");
  }
  function largestAreaShape(shapes) {
    if (shapes.length === 0) {
      return void 0;
    }
    return [...shapes].sort((a, b) => b.bounds.width * b.bounds.height - a.bounds.width * a.bounds.height)[0];
  }
  async function readBoardOutlineAreaShape() {
    const [lines, arcs, polylines, regions] = await Promise.all([
      // Some clients bind filtered polygon getters to the unfiltered index.
      // Read complete collections and apply the layer filter locally.
      readOptionalPrimitiveList(() => eda.pcb_PrimitiveLine.getAll()),
      readOptionalPrimitiveList(() => eda.pcb_PrimitiveArc.getAll()),
      readOptionalPrimitiveList(() => eda.pcb_PrimitivePolyline.getAll()),
      readOptionalPrimitiveList(() => eda.pcb_PrimitiveRegion.getAll())
    ]);
    const shapes = [];
    const lineSegments = [];
    await withReadContext("parse board outline segments failed", async () => {
      for (const primitive of [...lines, ...arcs]) {
        if (primitive.getState_Layer?.() !== BOARD_OUTLINE_LINE_LAYER)
          continue;
        lineSegments.push(lineSegmentFromPrimitive(primitive));
      }
    });
    const lineArea = closedLineSegmentsToArea(lineSegments);
    if (lineArea) {
      shapes.push({ ...lineArea, source: "selected" });
    }
    await withReadContext("parse board outline polyline failed", async () => {
      for (const primitive of polylines) {
        if (primitive.getState_Layer() !== BOARD_OUTLINE_LINE_LAYER)
          continue;
        if (isGeneratedPadBoardOutlinePolyline(primitive)) {
          continue;
        }
        const ring = parsePolygonSource(primitive.getState_Polygon().getSource());
        if (ring.length >= 4) {
          shapes.push(areaShapeFromRing(ring, "selected"));
        }
      }
    });
    await withReadContext("parse board outline region failed", async () => {
      for (const primitive of regions) {
        if (primitive.getState_Layer() !== BOARD_OUTLINE_REGION_LAYER)
          continue;
        for (const source of normalizeComplexPolygonSource(primitive.getState_ComplexPolygon().getSource())) {
          const ring = parsePolygonSource(source);
          if (ring.length >= 4) {
            shapes.push(areaShapeFromRing(ring, "selected"));
          }
        }
      }
    });
    return largestAreaShape(shapes) ?? lineSegmentsBoundsToArea(lineSegments);
  }

  // src/pcb/pads.ts
  var DEFAULT_PAD_DRILL_MM2 = 1;
  async function assignExistingPadNets(pads, netName) {
    await assertPcbDocument();
    const existingPads = pads.filter((pad) => pad.isExisting);
    const primitives = await Promise.all(existingPads.map((pad) => eda.pcb_PrimitivePad.get(pad.primitiveId)));
    if (primitives.some((pad) => !pad)) {
      throw new Error("heater.error.placementChanged");
    }
    for (const [index, primitive] of primitives.entries()) {
      if (primitive.getState_Net() !== netName) {
        await primitive.toAsync().setState_Net(netName).done();
        const updated = await eda.pcb_PrimitivePad.get(existingPads[index].primitiveId);
        if (updated?.getState_Net() !== netName) {
          throw new Error("heater.error.placementChanged");
        }
      }
      existingPads[index].netName = netName;
    }
  }
  async function createRoundPad(pad, netName, drillMm = DEFAULT_PAD_DRILL_MM2) {
    await assertPcbDocument();
    const diameterMm = Number.isFinite(pad.diameterMm) && pad.diameterMm && pad.diameterMm > 0 ? pad.diameterMm : 3;
    const primitive = await eda.pcb_PrimitivePad.create(
      EPCB_LayerId.MULTI,
      pad.padNumber,
      mmToPcbUnit(pad.point.x),
      mmToPcbUnit(pad.point.y),
      0,
      [
        EPCB_PrimitivePadShapeType.ELLIPSE,
        mmToPcbUnit(diameterMm),
        mmToPcbUnit(diameterMm)
      ],
      netName,
      [
        EPCB_PrimitivePadHoleType.ROUND,
        mmToPcbUnit(drillMm)
      ],
      0,
      0,
      0,
      true,
      EPCB_PrimitivePadType.NORMAL,
      void 0,
      null,
      null,
      false
    );
    return extractPrimitiveId(primitive);
  }
  async function createRoundPads(pads, netName) {
    const ids = await Promise.all(pads.map((pad) => createRoundPad(pad, netName)));
    return ids.filter((id) => Boolean(id));
  }

  // src/pcb/regionBounds.ts
  function regionSourceBounds(source) {
    const points = [];
    const number = (index) => {
      const value = source[index];
      if (typeof value !== "number" || !Number.isFinite(value))
        throw new Error("heater.error.readKeepoutFailed");
      return value;
    };
    if (source[0] === "R") {
      const x = number(1);
      const y = number(2);
      const w = number(3);
      const h = number(4);
      const angle = number(5) * Math.PI / 180;
      const center = { x: x + w / 2, y: y - h / 2 };
      for (const dx of [-w / 2, w / 2]) {
        for (const dy of [-h / 2, h / 2]) {
          points.push({ x: center.x + dx * Math.cos(angle) - dy * Math.sin(angle), y: center.y + dx * Math.sin(angle) + dy * Math.cos(angle) });
        }
      }
    } else if (source[0] === "CIRCLE") {
      const x = number(1);
      const y = number(2);
      const radius = Math.abs(number(3));
      points.push({ x: x - radius, y: y - radius }, { x: x + radius, y: y + radius });
    } else {
      let last;
      for (let i = 0; i < source.length; ) {
        const token = source[i];
        if (token === "L" || token === "C") {
          i += 1;
        } else if (token === "ARC" || token === "CARC") {
          if (!last)
            throw new Error("heater.error.readKeepoutFailed");
          const angle = number(i + 1) * Math.PI / 180;
          const end = { x: number(i + 2), y: number(i + 3) };
          const dx = end.x - last.x;
          const dy = end.y - last.y;
          if (Math.abs(angle) < 1e-10 || Math.abs(angle) >= 2 * Math.PI - 1e-10)
            throw new Error("heater.error.readKeepoutFailed");
          const factor = 1 / (2 * Math.tan(angle / 2));
          const center = { x: (last.x + end.x) / 2 - dy * factor, y: (last.y + end.y) / 2 + dx * factor };
          const radius = Math.hypot(last.x - center.x, last.y - center.y);
          const startAngle = Math.atan2(last.y - center.y, last.x - center.x);
          const positive = (value) => (value % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
          for (let quadrant = 0; quadrant < 4; quadrant += 1) {
            const a = quadrant * Math.PI / 2;
            const sweep = angle > 0 ? positive(a - startAngle) : positive(startAngle - a);
            if (sweep <= Math.abs(angle) + 1e-10)
              points.push({ x: center.x + radius * Math.cos(a), y: center.y + radius * Math.sin(a) });
          }
          points.push(end);
          last = end;
          i += 4;
        } else if (typeof token === "number") {
          last = { x: number(i), y: number(i + 1) };
          points.push(last);
          i += 2;
        } else {
          throw new TypeError("heater.error.readKeepoutFailed");
        }
      }
    }
    if (points.length < 2)
      throw new Error("heater.error.readKeepoutFailed");
    const xs = points.map((point) => pcbUnitToMm(point.x));
    const ys = points.map((point) => pcbUnitToMm(point.y));
    const bounds = { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
    if (bounds.right <= bounds.left || bounds.bottom <= bounds.top)
      throw new Error("heater.error.readKeepoutFailed");
    return bounds;
  }

  // src/pcb/placement.ts
  function readPad(pad) {
    const shape = pad.getState_Pad();
    if (!shape || typeof shape[1] !== "number" || typeof shape[2] !== "number") {
      throw new Error("heater.error.unsupportedExistingPad");
    }
    const width = pcbUnitToMm(shape[1]);
    const height = shape[0] === EPCB_PrimitivePadShapeType.REGULAR_POLYGON ? width : pcbUnitToMm(shape[2]);
    if (![width, height].every((value) => Number.isFinite(value) && value > 0) || shape[0] === EPCB_PrimitivePadShapeType.REGULAR_POLYGON && (!Number.isInteger(shape[2]) || shape[2] < 3)) {
      throw new Error("heater.error.unsupportedExistingPad");
    }
    const circular = shape[0] === EPCB_PrimitivePadShapeType.ELLIPSE && Math.abs(width - height) < 1e-3;
    const connectionDiameter = shape[0] === EPCB_PrimitivePadShapeType.REGULAR_POLYGON ? width * Math.cos(Math.PI / shape[2]) : Math.min(width, height);
    return {
      primitiveId: pad.getState_PrimitiveId(),
      point: { x: pcbUnitToMm(pad.getState_X()), y: pcbUnitToMm(pad.getState_Y()) },
      padNumber: pad.getState_PadNumber(),
      netName: pad.getState_Net(),
      layer: pad.getState_Layer(),
      diameterMm: connectionDiameter,
      keepoutDiameterMm: circular ? width : Math.hypot(width, height),
      isRound: circular,
      isExisting: true
    };
  }
  async function readBoardPlacement(shape, customPads, useNtcKeepouts) {
    if (!customPads && !useNtcKeepouts)
      return { startPad: void 0, endPad: void 0, ntcKeepouts: [] };
    try {
      await assertPcbDocument();
      const bounds = shape.bounds;
      let pads = [];
      if (customPads) {
        const boardPads = (await eda.pcb_PrimitivePad.getAll()).filter((pad) => {
          const x = pcbUnitToMm(pad.getState_X());
          const y = pcbUnitToMm(pad.getState_Y());
          return x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom;
        });
        if (boardPads.length < 2) {
          throw new Error("heater.error.placeTwoPads");
        }
        let selectedPads = boardPads;
        if (boardPads.length > 2) {
          const selected = new Set(await eda.pcb_SelectControl.getAllSelectedPrimitives_PrimitiveId());
          selectedPads = boardPads.filter((pad) => selected.has(pad.getState_PrimitiveId()));
          if (selectedPads.length !== 2) {
            throw new Error("heater.error.selectTwoPads");
          }
        }
        pads = selectedPads.map(readPad).sort((a, b) => a.padNumber.localeCompare(b.padNumber, void 0, { numeric: true }) || a.primitiveId.localeCompare(b.primitiveId));
      }
      const ntcKeepouts = [];
      if (useNtcKeepouts) {
        const regions = await eda.pcb_PrimitiveRegion.getAll();
        for (const region of regions) {
          const rules = region.getState_RuleType();
          if (!rules.includes(EPCB_PrimitiveRegionRuleType.NO_WIRES) && !rules.includes(EPCB_PrimitiveRegionRuleType.NO_COMPONENTS)) {
            continue;
          }
          const polygon = region.getState_ComplexPolygon();
          if (typeof polygon?.getSource !== "function") {
            throw new TypeError("heater.error.readKeepoutFailed");
          }
          const { left, right, top, bottom } = regionSourceBounds(polygon.getSource());
          if (right < bounds.left || left > bounds.right || bottom < bounds.top || top > bounds.bottom) {
            continue;
          }
          ntcKeepouts.push({
            primitiveId: region.getState_PrimitiveId(),
            center: { x: (left + right) / 2, y: (top + bottom) / 2 },
            widthMm: right - left,
            heightMm: bottom - top,
            clearanceMm: 0.05
          });
        }
        if (useNtcKeepouts && ntcKeepouts.length === 0) {
          throw new Error("heater.error.placeNtcKeepout");
        }
      }
      return { startPad: pads[0], endPad: pads[1], ntcKeepouts };
    } catch (error) {
      console.error("[Heater]", "Could not read existing pads or placement keepouts", error);
      throw error;
    }
  }

  // src/pcb/selection.ts
  async function readSelectedHeatingSetup(defaultNetName) {
    await assertPcbDocument();
    const areaShape = await readBoardOutlineAreaShape();
    if (!areaShape) {
      throw new Error(eda.sys_I18n.text("heater.error.needAreaShape"));
    }
    return {
      areaShape,
      netName: defaultNetName,
      warnings: []
    };
  }

  // src/pcb/storage.ts
  function storedIdsKey(key) {
    return key === "preview" ? PREVIEW_IDS_KEY : GENERATED_IDS_KEY;
  }
  function isPlainConfig(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
  }
  function isUninitializedStorageError(error) {
    return error instanceof TypeError && error.message.includes("Cannot set properties of undefined");
  }
  async function setExtensionUserConfig(key, value) {
    try {
      await eda.sys_Storage.setExtensionUserConfig(key, value);
    } catch (error) {
      if (!isUninitializedStorageError(error)) {
        throw error;
      }
      const existing = eda.sys_Storage.getExtensionAllUserConfigs();
      await eda.sys_Storage.setExtensionAllUserConfigs({
        ...isPlainConfig(existing) ? existing : {},
        [key]: value
      });
    }
  }
  function getStoredIds(key) {
    const raw = eda.sys_Storage.getExtensionUserConfig(storedIdsKey(key));
    if (!Array.isArray(raw)) {
      return [];
    }
    return raw.filter((id) => typeof id === "string");
  }
  async function setStoredIds(key, ids) {
    await setExtensionUserConfig(storedIdsKey(key), ids);
  }
  function getStoredParams() {
    const raw = eda.sys_Storage.getExtensionUserConfig(PARAMS_KEY);
    if (!raw || typeof raw !== "object") {
      return void 0;
    }
    return raw;
  }
  async function setStoredParams(params) {
    await setExtensionUserConfig(PARAMS_KEY, params);
  }

  // src/pcb/tracks.ts
  var POINT_EPS_MM = 1e-3;
  var ARC_FIT_EPS_MM = 2e-3;
  var ARC_MIN_SEGMENTS = 3;
  var TRACK_LOG_PREFIX = "[heater-track]";
  function nextPaint() {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }
  function logTrackCreation(message, data) {
    console.warn(TRACK_LOG_PREFIX, message, data ?? "");
  }
  function samePoint2(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y) <= POINT_EPS_MM;
  }
  function orderedPolylinePoints(segments) {
    const first = segments[0];
    if (!first) {
      return void 0;
    }
    const points = [{ ...first.start }, { ...first.end }];
    for (const segment of segments.slice(1)) {
      const last = points[points.length - 1];
      if (samePoint2(last, segment.start)) {
        points.push({ ...segment.end });
        continue;
      }
      if (samePoint2(last, segment.end)) {
        points.push({ ...segment.start });
        continue;
      }
      return void 0;
    }
    return points;
  }
  function normalizeSignedAngle(angleRad) {
    let normalized = angleRad % (Math.PI * 2);
    if (normalized <= -Math.PI) {
      normalized += Math.PI * 2;
    }
    if (normalized > Math.PI) {
      normalized -= Math.PI * 2;
    }
    return normalized;
  }
  function circleFromThreePoints(a, b, c) {
    const ab = a.x * a.x + a.y * a.y;
    const bb = b.x * b.x + b.y * b.y;
    const cb = c.x * c.x + c.y * c.y;
    const denominator = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
    if (Math.abs(denominator) <= POINT_EPS_MM) {
      return void 0;
    }
    const center = {
      x: (ab * (b.y - c.y) + bb * (c.y - a.y) + cb * (a.y - b.y)) / denominator,
      y: (ab * (c.x - b.x) + bb * (a.x - c.x) + cb * (b.x - a.x)) / denominator
    };
    return { center, radius: Math.hypot(a.x - center.x, a.y - center.y) };
  }
  function circularRunAt(points, startIndex) {
    if (startIndex + ARC_MIN_SEGMENTS > points.length - 1) {
      return void 0;
    }
    const circle = circleFromThreePoints(points[startIndex], points[startIndex + 1], points[startIndex + 2]);
    if (!circle || circle.radius <= POINT_EPS_MM) {
      return void 0;
    }
    const angles = points.map((point) => Math.atan2(point.y - circle.center.y, point.x - circle.center.x));
    const firstStep = normalizeSignedAngle(angles[startIndex + 1] - angles[startIndex]);
    if (Math.abs(firstStep) <= POINT_EPS_MM) {
      return void 0;
    }
    const direction = Math.sign(firstStep);
    let sweepRad = firstStep;
    let endIndex = startIndex + 1;
    for (let index = startIndex + 2; index < points.length; index += 1) {
      const point = points[index];
      if (Math.abs(Math.hypot(point.x - circle.center.x, point.y - circle.center.y) - circle.radius) > ARC_FIT_EPS_MM) {
        break;
      }
      const step = normalizeSignedAngle(angles[index] - angles[index - 1]);
      if (Math.abs(step) <= POINT_EPS_MM || Math.sign(step) !== direction) {
        break;
      }
      sweepRad += step;
      endIndex = index;
    }
    if (endIndex - startIndex < ARC_MIN_SEGMENTS) {
      return void 0;
    }
    return { endIndex, sweepDegrees: sweepRad * 180 / Math.PI };
  }
  function polylineSourceFromSegments(segments) {
    const points = orderedPolylinePoints(segments);
    if (!points || points.length < 2) {
      return void 0;
    }
    const source = [
      mmToPcbUnit(points[0].x),
      mmToPcbUnit(points[0].y),
      "L"
    ];
    let writingLine = true;
    for (let index = 0; index < points.length - 1; ) {
      const arc = segments[index]?.allowArcInPolyline ? circularRunAt(points, index) : void 0;
      if (arc) {
        const end2 = points[arc.endIndex];
        source.push("ARC", arc.sweepDegrees, mmToPcbUnit(end2.x), mmToPcbUnit(end2.y));
        writingLine = false;
        index = arc.endIndex;
        continue;
      }
      const end = points[index + 1];
      if (!writingLine) {
        source.push("L");
        writingLine = true;
      }
      source.push(mmToPcbUnit(end.x), mmToPcbUnit(end.y));
      index += 1;
    }
    return source;
  }
  async function createTrackPolyline(segments, lineWidthMm, netName) {
    if (segments.length === 0) {
      return void 0;
    }
    const firstLayer = segments[0].layer;
    if (!segments.every((segment) => segment.layer === firstLayer)) {
      return void 0;
    }
    const source = polylineSourceFromSegments(segments);
    if (!source) {
      return void 0;
    }
    const arcCount = source.filter((token) => token === "ARC").length;
    const mode = arcCount > 0 ? "polyline-L-ARC" : "polyline-L";
    logTrackCreation("polyline attempt", {
      mode,
      segments: segments.length,
      arcCount,
      sourceTokens: source.length
    });
    console.warn(TRACK_LOG_PREFIX, "polyline source", source);
    console.warn(TRACK_LOG_PREFIX, "polyline source JSON", JSON.stringify(source));
    const polygon = eda.pcb_MathPolygon.createPolygon(source);
    if (!polygon) {
      logTrackCreation("polyline rejected", { mode, reason: "createPolygon returned undefined" });
      return void 0;
    }
    const primitive = await eda.pcb_PrimitivePolyline.create(
      netName,
      toLayer(firstLayer),
      polygon,
      mmToPcbUnit(lineWidthMm),
      false
    );
    const id = extractPrimitiveId(primitive);
    logTrackCreation("polyline result", { mode, created: Boolean(id) });
    return id;
  }
  async function createTrackLines(segments, lineWidthMm, netName, ids) {
    for (const [index, segment] of segments.entries()) {
      if (index === 0 || index % 25 === 0 || index === segments.length - 1) {
        debugLog("pcb.createTrackSegments:progress", { index, count: segments.length });
      }
      if (index > 0 && index % 25 === 0) {
        await nextPaint();
      }
      const primitive = await eda.pcb_PrimitiveLine.create(
        netName,
        toLayer(segment.layer),
        mmToPcbUnit(segment.start.x),
        mmToPcbUnit(segment.start.y),
        mmToPcbUnit(segment.end.x),
        mmToPcbUnit(segment.end.y),
        mmToPcbUnit(lineWidthMm),
        false
      );
      const id = extractPrimitiveId(primitive);
      if (!id) {
        throw new Error(eda.sys_I18n.text("heater.error.missingPrimitiveId"));
      }
      ids.push(id);
    }
  }
  async function createTrackSegments(segments, lineWidthMm, netName) {
    await assertPcbDocument();
    const ids = [];
    const start = performance.now();
    debugLog("pcb.createTrackSegments:start", { count: segments.length, lineWidthMm, netName });
    try {
      try {
        const polylineId = await createTrackPolyline(segments, lineWidthMm, netName);
        if (polylineId) {
          ids.push(polylineId);
          debugLog("pcb.createTrackSegments:done", { count: ids.length, mode: "polyline", ms: Math.round(performance.now() - start) });
          return ids;
        }
      } catch (error) {
        debugError("pcb.createTrackSegments:polylineFallback", error);
        console.error(TRACK_LOG_PREFIX, "polyline failed; falling back to lines", error);
      }
      logTrackCreation("line fallback", { mode: "lines", segments: segments.length });
      await createTrackLines(segments, lineWidthMm, netName, ids);
      debugLog("pcb.createTrackSegments:done", { count: ids.length, mode: "lines", ms: Math.round(performance.now() - start) });
      return ids;
    } catch (error) {
      debugError("pcb.createTrackSegments:error", { created: ids.length, ms: Math.round(performance.now() - start), error });
      if (ids.length > 0) {
        await removePrimitives(ids);
      }
      throw error;
    }
  }
  async function createTrackGroups(groups) {
    await assertPcbDocument();
    const ids = [];
    const start = performance.now();
    debugLog("pcb.createTrackGroups:start", {
      groups: groups.length,
      segments: groups.reduce((sum, group) => sum + group.segments.length, 0)
    });
    try {
      for (const [index, group] of groups.entries()) {
        debugLog("pcb.createTrackGroups:group", { index, segments: group.segments.length, netName: group.netName });
        const createdIds = await createTrackSegments(group.segments, group.lineWidthMm, group.netName);
        ids.push(...createdIds);
      }
      debugLog("pcb.createTrackGroups:done", { count: ids.length, ms: Math.round(performance.now() - start) });
      return ids;
    } catch (error) {
      debugError("pcb.createTrackGroups:error", { created: ids.length, ms: Math.round(performance.now() - start), error });
      if (ids.length > 0) {
        await removePrimitives(ids);
      }
      throw error;
    }
  }
  async function removePrimitives(ids) {
    if (ids.length === 0) {
      return;
    }
    const deleteAttempts = [
      (primitiveIds) => eda.pcb_PrimitiveLine.delete(primitiveIds),
      (primitiveIds) => eda.pcb_PrimitivePolyline.delete(primitiveIds),
      (primitiveIds) => eda.pcb_PrimitivePad.delete(primitiveIds)
    ];
    for (const deletePrimitives of deleteAttempts) {
      try {
        await deletePrimitives(ids);
      } catch {
      }
    }
  }
  async function removeTrackPrimitivesByNet(netNames) {
    await assertPcbDocument();
    const uniqueNetNames = [...new Set(netNames.map((netName) => netName.trim()).filter(Boolean))];
    const ids = /* @__PURE__ */ new Set();
    for (const netName of uniqueNetNames) {
      try {
        const lines = await eda.pcb_PrimitiveLine.getAll(netName);
        for (const line of lines) {
          const id = extractPrimitiveId(line);
          if (id) {
            ids.add(id);
          }
        }
      } catch {
      }
      try {
        const polylines = await eda.pcb_PrimitivePolyline.getAll(netName);
        for (const polyline of polylines) {
          const id = extractPrimitiveId(polyline);
          if (id) {
            ids.add(id);
          }
        }
      } catch {
      }
    }
    const primitiveIds = [...ids];
    if (primitiveIds.length > 0) {
      await removePrimitives(primitiveIds);
    }
    return primitiveIds;
  }

  // src/pcb/ui.ts
  function showToast(message) {
    eda.sys_Message.showToastMessage(message);
  }
  function showInfo(message, title = eda.sys_I18n.text("heater.title")) {
    eda.sys_Dialog.showInformationMessage(message, title);
  }
  function confirmDialog(message, title = eda.sys_I18n.text("heater.title"), mainButtonTitle = eda.sys_I18n.text("heater.confirm"), buttonTitle = eda.sys_I18n.text("heater.cancel")) {
    return new Promise((resolve) => {
      eda.sys_Dialog.showConfirmationMessage(message, title, mainButtonTitle, buttonTitle, (mainButtonClicked) => {
        resolve(mainButtonClicked);
      });
    });
  }

  // src/validator.ts
  function isPositive(value) {
    return Number.isFinite(value) && value > 0;
  }
  function samePoint3(a, b) {
    return Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;
  }
  function validateParams(params) {
    const issues = [];
    const bounds = normalizeBounds(params.area);
    const shape = params.areaShape;
    if (!isPositive(bounds.width) || !isPositive(bounds.height)) {
      issues.push({ field: "area", messageKey: "heater.error.invalidArea", level: "error" });
    }
    if (!shape || shape.rings.length === 0 || !isPositive(heatingAreaMm2(shape))) {
      issues.push({ field: "areaShape", messageKey: "heater.error.needAreaShape", level: "error" });
    }
    if (!params.startPad || !params.endPad) {
      issues.push({ field: "pads", messageKey: "heater.error.needTwoPads", level: "error" });
    }
    if (!isPositive(params.lineWidthMm)) {
      issues.push({ field: "lineWidthMm", messageKey: "heater.error.invalidLineWidth", level: "error" });
    }
    if (params.spacingMode === "manual" && !isPositive(params.manualSpacingMm)) {
      issues.push({ field: "manualSpacingMm", messageKey: "heater.error.invalidSpacing", level: "error" });
    }
    if (params.marginMm < 0 || !Number.isFinite(params.marginMm)) {
      issues.push({ field: "marginMm", messageKey: "heater.error.invalidMargin", level: "error" });
    }
    if (!isPositive(params.voltageV)) {
      issues.push({ field: "voltageV", messageKey: "heater.error.invalidVoltage", level: "error" });
    }
    if (!isPositive(params.targetPowerW)) {
      issues.push({ field: "targetPowerW", messageKey: "heater.error.invalidTargetPower", level: "error" });
    }
    if (!isPositive(params.materialThicknessMm)) {
      issues.push({ field: "materialThicknessMm", messageKey: "heater.error.invalidThickness", level: "error" });
    }
    if (!isPositive(params.materialResistivity)) {
      issues.push({ field: "materialResistivity", messageKey: "heater.error.invalidResistivity", level: "error" });
    }
    if (!Number.isInteger(params.groupCount) || params.groupCount < 1) {
      issues.push({ field: "groupCount", messageKey: "heater.error.invalidGroupCount", level: "error" });
    }
    if (samePoint3(params.startPoint, params.endPoint)) {
      issues.push({ field: "points", messageKey: "heater.error.samePoints", level: "error" });
    }
    try {
      if (params.traceShapeMode === "gridExpansion") {
        const marginMm = Math.max(0, params.marginMm);
        const usableWidthMm = shape.bounds.width - marginMm * 2;
        const usableHeightMm = shape.bounds.height - marginMm * 2;
        if (usableWidthMm <= 0 || usableHeightMm <= 0) {
          issues.push({ field: "area", messageKey: "heater.error.areaTooSmall", level: "error" });
        }
      } else {
        const usable = effectiveBounds(params);
        if (usable.width <= params.lineWidthMm || usable.height <= params.lineWidthMm) {
          issues.push({ field: "area", messageKey: "heater.error.areaTooSmall", level: "error" });
        }
      }
    } catch {
      if (params.traceShapeMode !== "gridExpansion") {
        issues.push({ field: "area", messageKey: "heater.error.areaTooSmall", level: "error" });
      }
    }
    if (shape?.rings.length) {
      issues.push(...placementIssues(params).map((messageKey) => ({ messageKey, level: "error" })));
    }
    return issues;
  }
  function hasBlockingIssue(issues) {
    return issues.some((issue) => issue.level === "error");
  }

  // iframe/panel.ts
  var currentParams = structuredClone(DEFAULT_PARAMS);
  var lastParallelLiteResult;
  var currentTraceShapeAvailability;
  var generatedIds = [];
  var busy = false;
  var calculationBusy = false;
  var activeLoadingButtonId;
  var calculationRefreshTimer;
  var calculationRefreshQueued = false;
  var materialPresetManuallySelected = true;
  var lastMaterialComparison = [];
  var lastRefreshCache;
  var refreshRequestId = 0;
  var materialComparisonSelectionPollTimer;
  var loadingButtonLockDepth = 0;
  var existingBoardLoadInProgress = false;
  var traceShapeAvailabilityCache = /* @__PURE__ */ new Map();
  var parallelLiteResultCache = /* @__PURE__ */ new Map();
  var TRACE_SHAPE_MODES = ["gridExpansion", "serpentine", "circular"];
  var DEBUG_PREFIX2 = "[heater-debug]";
  var DEBUG_LOG_ENABLED2 = false;
  var PROFILE_PREFIX2 = "[heater-profile]";
  var PROFILE_LOG_ENABLED = true;
  var PARALLEL_LITE_BRANCH_COUNT = 2;
  var PARALLEL_LITE_TARGET_SPACING_MM = 3;
  var DEFAULT_PAD_DIAMETER_MM4 = 2.5;
  var AUTO_BOARD_PAD_DIAMETER_MM = 2.5;
  var AUTO_BOARD_NARROW_LINE_PAD_DIAMETER_MM = 2;
  var AUTO_BOARD_NARROW_LINE_PAD_THRESHOLD_MM = 1;
  var PAD_RING_LINE_WIDTH_MM4 = 0.5;
  var NARROW_PAD_RING_LINE_WIDTH_MM4 = 0.25;
  var NARROW_PAD_DIAMETER_THRESHOLD_MM4 = 2;
  var PREFERRED_WIDTH_TO_SPACING_RATIO3 = 1.2;
  var SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO = 0.05;
  var PARALLEL_RESULT_IMPROVEMENT_EPSILON = 0.02;
  var MATERIAL_CLOSE_RESISTANCE_EPSILON = 5e-3;
  var CIRCULAR_SINGLE_LINE_WIDTHS_MM = [1, 1.5, 2, 2.5, 3, 4, 5, 6];
  var RESULT_CACHE_LIMIT = 16;
  var AUTO_RECOMMENDED_MATERIAL_PRESET = "sus304";
  var RESISTANCE_PRIORITY_LINE_WIDTHS_MM = [1, 1.5, 2, 2.5, 3];
  var AUTO_LINE_WIDTH_BINARY_SEARCH_STEPS = 8;
  var AUTO_LINE_WIDTH_MIN_INTERVAL_MM = 0.01;
  var AUTO_RECOMMEND_ROUTE_EVALUATION_BUDGET = 12;
  var LINE_WIDTH_SOLVER_MAX_EVALUATIONS = 5;
  var LINE_WIDTH_SOLVER_NO_ROUTE_RECOVERY_MAX_EVALUATIONS = 8;
  var LINE_WIDTH_SOLVER_UNBRACKETED_REFINEMENT_MAX_EVALUATIONS = 12;
  var LINE_WIDTH_SOLVER_MIN_INTERVAL_MM = 5e-3;
  var LINE_WIDTH_SOLVER_TARGET_ERROR_RATIO = 0.01;
  var SUPPRESSED_SETUP_TOAST_WARNINGS = /* @__PURE__ */ new Set(["heater.warning.padNetsMissing"]);
  var MATERIAL_COMPARISON_VIEW_KEY = "heater.materialComparisonView";
  var MATERIAL_COMPARISON_SELECTION_KEY = "heater.materialComparisonSelection";
  var MATERIAL_COMPARISON_VIEW_ID = "heaterMaterialComparisonView";
  var CIRCLE_OUTLINE_SEGMENTS2 = 96;
  function debugLog2(message, data) {
    if (!DEBUG_LOG_ENABLED2) {
      return;
    }
    if (data === void 0) {
      console.warn(DEBUG_PREFIX2, message);
      return;
    }
    console.warn(DEBUG_PREFIX2, message, data);
  }
  function debugError2(message, error) {
    if (!DEBUG_LOG_ENABLED2) {
      return;
    }
    console.error(DEBUG_PREFIX2, message, error);
  }
  function profileLog2(message, data) {
    if (!PROFILE_LOG_ENABLED) {
      return;
    }
    if (data === void 0) {
      console.warn(PROFILE_PREFIX2, message);
      return;
    }
    console.warn(PROFILE_PREFIX2, message, data);
  }
  function profileDone2(message, startedAt, data) {
    profileLog2(message, {
      ms: Math.round(performance.now() - startedAt),
      ...data ?? {}
    });
  }
  function netNameFromVoltage(voltageV) {
    if (!Number.isFinite(voltageV)) {
      return DEFAULT_PARAMS.netName;
    }
    const normalizedVoltage = Number(voltageV.toFixed(3));
    return `${normalizedVoltage}V`;
  }
  function timedSync(label, action) {
    const start = performance.now();
    debugLog2(`${label}:start`);
    try {
      const result = action();
      debugLog2(`${label}:done`, { ms: Math.round(performance.now() - start) });
      return result;
    } catch (error) {
      debugError2(`${label}:error after ${Math.round(performance.now() - start)}ms`, error);
      throw error;
    }
  }
  function nextPaint2() {
    return new Promise((resolve) => {
      window.requestAnimationFrame(() => window.setTimeout(resolve, 0));
    });
  }
  function t(key, ...args) {
    return eda.sys_I18n.text(key, void 0, void 0, ...args);
  }
  function input(id) {
    return document.getElementById(id);
  }
  function select(id) {
    return document.getElementById(id);
  }
  function button(id) {
    return document.getElementById(id);
  }
  function optionalElement(id) {
    return document.getElementById(id) ?? void 0;
  }
  function optionalButton(id) {
    return document.getElementById(id) ?? void 0;
  }
  function materialSelectValue() {
    return select("materialPreset").value || DEFAULT_PARAMS.materialPreset;
  }
  function isAutoMaterialRecommendationSelected() {
    if (traceShapeModeValue() === "gridExpansion") {
      return false;
    }
    return input("autoMaterialRecommend").checked;
  }
  function optimizationModeValue() {
    return "resistance";
  }
  function setOptimizationMode(value) {
    const mode = value === "power" ? "resistance" : value;
    const inputElement = document.querySelector(`input[name="optimizationMode"][value="${mode}"]`);
    if (inputElement) {
      inputElement.checked = true;
    }
  }
  function syncOptimizationModeAvailability() {
    const resistanceInput = document.querySelector('input[name="optimizationMode"][value="resistance"]');
    const resistanceCard = resistanceInput?.closest(".mode-card");
    if (resistanceInput) {
      resistanceInput.disabled = busy;
    }
    if (resistanceCard) {
      resistanceCard.hidden = false;
      resistanceCard.classList.toggle("disabled", busy);
    }
  }
  function traceShapeModeValue() {
    const value = document.querySelector('input[name="traceShapeMode"]:checked')?.value;
    return value && TRACE_SHAPE_MODES.includes(value) ? value : DEFAULT_PARAMS.traceShapeMode;
  }
  function setTraceShapeMode(value) {
    const mode = TRACE_SHAPE_MODES.includes(value) ? value : DEFAULT_PARAMS.traceShapeMode;
    const inputElement = document.querySelector(`input[name="traceShapeMode"][value="${mode}"]`);
    if (inputElement) {
      inputElement.checked = true;
    }
  }
  function gridCalcModeValue() {
    const value = document.querySelector('input[name="gridCalcMode"]:checked')?.value;
    return value === "fixWidth" ? "fixWidth" : "fixSpacing";
  }
  function setGridCalcMode(value) {
    const inputElement = document.querySelector(`input[name="gridCalcMode"][value="${value}"]`);
    if (inputElement) {
      inputElement.checked = true;
    }
  }
  function setupModeValue() {
    const value = document.querySelector('input[name="setupMode"]:checked')?.value;
    return value === "existing" ? "existing" : "auto";
  }
  function resistancePriorityBlocksTraceShape(_mode) {
    return false;
  }
  function autoBoardPadDiameterMm(lineWidthMm) {
    return lineWidthMm < AUTO_BOARD_NARROW_LINE_PAD_THRESHOLD_MM ? AUTO_BOARD_NARROW_LINE_PAD_DIAMETER_MM : AUTO_BOARD_PAD_DIAMETER_MM;
  }
  function autoBoardPadDiameterInputMm(lineWidthMm) {
    const fallback = autoBoardPadDiameterMm(lineWidthMm);
    const value = numberValue("autoPadDiameterMm", fallback);
    return value > 0 ? value : fallback;
  }
  function traceShapeHintKey(mode) {
    return `heater.shape.${mode}Hint`;
  }
  function traceShapeAvailabilityText(availability) {
    if (!availability.available) {
      return availability.reasonKey ? t(availability.reasonKey, ...availability.args ?? []) : t("heater.shape.unavailable.noRoute");
    }
    if (availability.estimatedPowerW === void 0) {
      return t(traceShapeHintKey(availability.mode));
    }
    return t("heater.shape.available", formatNumber(availability.estimatedPowerW, 1));
  }
  function cachedTraceShapeAvailability(params, mode) {
    const key = `${mode}:${paramsCacheKey({
      ...params,
      traceShapeMode: mode,
      optimizationMode: "area"
    })}`;
    const cached = traceShapeAvailabilityCache.get(key);
    if (cached) {
      return cached;
    }
    const availability = evaluateTraceShapeMode(params, mode);
    traceShapeAvailabilityCache.set(key, availability);
    if (traceShapeAvailabilityCache.size > RESULT_CACHE_LIMIT) {
      const oldestKey = traceShapeAvailabilityCache.keys().next().value;
      if (oldestKey !== void 0) {
        traceShapeAvailabilityCache.delete(oldestKey);
      }
    }
    return availability;
  }
  function updateTraceShapeOptions(params) {
    let selectedAvailability;
    if (resistancePriorityBlocksTraceShape(traceShapeModeValue())) {
      setTraceShapeMode("serpentine");
    }
    const selectedMode = traceShapeModeValue();
    for (const mode of TRACE_SHAPE_MODES) {
      const availability = cachedTraceShapeAvailability(params, mode);
      const inputElement = document.querySelector(`input[name="traceShapeMode"][value="${mode}"]`);
      const cardElement = inputElement?.closest(".shape-card");
      const subtitleElement = cardElement?.querySelector(".mode-subtitle");
      if (!inputElement || !cardElement || !subtitleElement) {
        continue;
      }
      const blockedByOptimizationMode = resistancePriorityBlocksTraceShape(mode);
      inputElement.disabled = busy || blockedByOptimizationMode;
      cardElement.hidden = blockedByOptimizationMode;
      cardElement.classList.toggle("disabled", busy || blockedByOptimizationMode);
      cardElement.title = traceShapeAvailabilityText(availability);
      subtitleElement.textContent = traceShapeAvailabilityText(availability);
      if (mode === selectedMode) {
        selectedAvailability = availability;
      }
    }
    return selectedAvailability;
  }
  function numberValue(id, fallback = 0) {
    const value = Number.parseFloat(input(id).value);
    return Number.isFinite(value) ? value : fallback;
  }
  function setNumber(id, value) {
    input(id).value = Number.isFinite(value) ? String(round(value, 4)) : "";
  }
  function circleDiameterValue(fallbackArea = currentParams.area) {
    const fallbackDiameter = Math.max(
      Math.abs(fallbackArea.x2 - fallbackArea.x1),
      Math.abs(fallbackArea.y2 - fallbackArea.y1)
    );
    return numberValue("circleRadiusMm", fallbackDiameter);
  }
  function circleRing2(center, radiusMm, segments = CIRCLE_OUTLINE_SEGMENTS2) {
    return Array.from({ length: segments }, (_, index) => {
      const angle = Math.PI * 2 * index / segments;
      return {
        x: center.x + Math.cos(angle) * radiusMm,
        y: center.y + Math.sin(angle) * radiusMm
      };
    });
  }
  function circleAreaShape2(center, radiusMm) {
    return areaShapeFromRing(circleRing2(center, radiusMm), "selected");
  }
  function numberValueFromElement(element, fallback = 0) {
    const value = Number.parseFloat(element.value);
    return Number.isFinite(value) ? value : fallback;
  }
  function updateTargetResistancePreview() {
    const targetResistanceElement = document.getElementById("resultTargetResistance");
    if (!targetResistanceElement) {
      return;
    }
    const voltage = numberValueFromElement(input("voltageV"), currentParams.voltageV);
    const power = numberValueFromElement(input("targetPowerW"), currentParams.targetPowerW);
    if (voltage <= 0 || power <= 0) {
      targetResistanceElement.textContent = "--";
      return;
    }
    targetResistanceElement.textContent = `${formatNumber(resistanceFromPower(voltage, power), 2)} ohm`;
  }
  function translateStaticText() {
    document.querySelectorAll("[data-i18n]").forEach((element) => {
      const key = element.dataset.i18n;
      if (key) {
        element.textContent = t(key);
      }
    });
  }
  function populateMaterialOptions() {
    const materialSelect = select("materialPreset");
    materialSelect.innerHTML = "";
    const materials = Object.values(MATERIALS).sort((first, second) => second.resistivity - first.resistivity);
    for (const material of materials) {
      const option = document.createElement("option");
      option.value = material.preset;
      option.textContent = t(material.labelKey);
      materialSelect.append(option);
    }
  }
  function mergeStoredParams(stored) {
    if (!stored) {
      return structuredClone(DEFAULT_PARAMS);
    }
    const area = {
      ...DEFAULT_PARAMS.area,
      ...stored.area
    };
    const storedMaterialPreset = String(stored.materialPreset).replace(/-0\.(03|05|08)$/, "");
    const materialPreset = storedMaterialPreset in MATERIALS ? storedMaterialPreset : DEFAULT_PARAMS.materialPreset;
    return {
      ...DEFAULT_PARAMS,
      ...stored,
      productType: DEFAULT_PARAMS.productType,
      lineWidthMode: stored.lineWidthMode ?? DEFAULT_PARAMS.lineWidthMode,
      optimizationMode: "resistance",
      traceShapeMode: TRACE_SHAPE_MODES.includes(stored.traceShapeMode) ? stored.traceShapeMode : DEFAULT_PARAMS.traceShapeMode,
      materialPreset,
      materialThicknessMm: storedMaterialPreset in MATERIALS ? stored.materialThicknessMm : DEFAULT_PARAMS.materialThicknessMm,
      materialResistivity: storedMaterialPreset in MATERIALS ? stored.materialResistivity : DEFAULT_PARAMS.materialResistivity,
      area,
      areaShape: stored.areaShape ?? rectToAreaShape(area, "manual"),
      startPoint: {
        ...DEFAULT_PARAMS.startPoint,
        ...stored.startPoint
      },
      endPoint: {
        ...DEFAULT_PARAMS.endPoint,
        ...stored.endPoint
      }
    };
  }
  function areaChanged(area) {
    const previous = currentParams.area;
    const sameCoordinate = (a, b) => Math.abs(a - b) < 1e-3;
    return !sameCoordinate(previous.x1, area.x1) || !sameCoordinate(previous.y1, area.y1) || !sameCoordinate(previous.x2, area.x2) || !sameCoordinate(previous.y2, area.y2);
  }
  function collectedPadAnchor(existing, point, kind, areaSource) {
    if (existing) {
      return { ...existing, point: { ...existing.point } };
    }
    if (areaSource !== "selected") {
      return void 0;
    }
    return manualPad(point, kind);
  }
  function applyParamsToForm(params) {
    currentParams = structuredClone(params);
    setNumber("areaX1", params.area.x1);
    setNumber("areaY1", params.area.y1);
    setNumber("areaX2", params.area.x2);
    setNumber("areaY2", params.area.y2);
    setNumber("boardWidthMm", Math.abs(params.area.x2 - params.area.x1));
    setNumber("boardHeightMm", Math.abs(params.area.y2 - params.area.y1));
    setNumber("circleRadiusMm", Math.max(Math.abs(params.area.x2 - params.area.x1), Math.abs(params.area.y2 - params.area.y1)));
    setNumber("autoPadDiameterMm", params.startPad?.diameterMm ?? params.endPad?.diameterMm ?? autoBoardPadDiameterMm(params.lineWidthMm));
    setNumber("startX", params.startPoint.x);
    input("customPadPositions").checked = params.customPadPositions ?? false;
    input("ntcEnabled").checked = params.useNtcKeepouts ?? false;
    setNumber("startY", params.startPoint.y);
    setNumber("endX", params.endPoint.x);
    setNumber("endY", params.endPoint.y);
    setNumber("lineWidthMm", params.lineWidthMm);
    setNumber("manualSpacingMm", params.manualSpacingMm);
    setNumber("minSpacingMm", params.minSpacingMm);
    setNumber("marginMm", params.marginMm);
    setNumber("voltageV", params.voltageV);
    setNumber("targetPowerW", params.targetPowerW);
    setNumber("materialThicknessMm", params.materialThicknessMm);
    setNumber("materialResistivity", params.materialResistivity);
    setNumber("groupCount", params.groupCount);
    setNumber("ambientTemperatureC", params.ambientTemperatureC);
    select("cornerStyle").value = params.cornerStyle;
    input("autoMaterialRecommend").checked = !materialPresetManuallySelected;
    select("materialPreset").value = params.materialPreset in MATERIALS ? params.materialPreset : DEFAULT_PARAMS.materialPreset;
    select("lineWidthMode").value = params.lineWidthMode ?? DEFAULT_PARAMS.lineWidthMode;
    setGridCalcMode((params.lineWidthMode ?? DEFAULT_PARAMS.lineWidthMode) === "fixed" ? "fixWidth" : "fixSpacing");
    setOptimizationMode(params.optimizationMode ?? DEFAULT_PARAMS.optimizationMode);
    setTraceShapeMode(params.traceShapeMode ?? DEFAULT_PARAMS.traceShapeMode);
    select("coolingScene").value = params.coolingScene;
    input("doubleLayer").checked = params.doubleLayer;
    const mode = document.querySelector(`input[name="spacingMode"][value="${params.spacingMode}"]`);
    if (mode) {
      mode.checked = true;
    }
    updateMaterialReadonly();
    updateOptimizationMode();
    updateLineWidthMode();
    updateSpacingMode();
    updateSetupModeControls();
  }
  function collectParams() {
    const selectedTraceShapeMode = traceShapeModeValue();
    const selectedGridCalcMode = gridCalcModeValue();
    const spacingMode = document.querySelector('input[name="spacingMode"]:checked')?.value;
    const resolvedSpacingMode = selectedTraceShapeMode === "gridExpansion" ? selectedGridCalcMode === "fixSpacing" ? "manual" : "auto" : spacingMode ?? "auto";
    const resolvedLineWidthMode = selectedTraceShapeMode === "gridExpansion" ? selectedGridCalcMode === "fixWidth" ? "fixed" : "auto" : select("lineWidthMode").value;
    const manualArea = {
      x1: numberValue("areaX1", currentParams.area.x1),
      y1: numberValue("areaY1", currentParams.area.y1),
      x2: numberValue("areaX2", currentParams.area.x2),
      y2: numberValue("areaY2", currentParams.area.y2)
    };
    const boardWidthMm = numberValue("boardWidthMm", Math.abs(manualArea.x2 - manualArea.x1));
    const boardHeightMm = numberValue("boardHeightMm", Math.abs(manualArea.y2 - manualArea.y1));
    const area = setupModeValue() === "auto" && traceShapeModeValue() !== "circular" ? {
      x1: manualArea.x1,
      y1: manualArea.y1,
      x2: manualArea.x1 + boardWidthMm,
      y2: manualArea.y1 + boardHeightMm
    } : manualArea;
    const shape = areaChanged(area) ? rectToAreaShape(area, "manual") : currentParams.areaShape;
    const startPoint = {
      x: numberValue("startX", currentParams.startPoint.x),
      y: numberValue("startY", currentParams.startPoint.y)
    };
    const endPoint = {
      x: numberValue("endX", currentParams.endPoint.x),
      y: numberValue("endY", currentParams.endPoint.y)
    };
    const voltageV = numberValue("voltageV", DEFAULT_PARAMS.voltageV);
    const selectedMaterialPreset = materialSelectValue();
    const autoMaterialRecommendation = isAutoMaterialRecommendationSelected();
    const materialPreset = selectedMaterialPreset in MATERIALS ? selectedMaterialPreset : currentParams.materialPreset;
    return {
      ...currentParams,
      area,
      areaShape: shape,
      customPadPositions: setupModeValue() === "existing" && input("customPadPositions").checked,
      useNtcKeepouts: setupModeValue() === "existing" && input("ntcEnabled").checked,
      ntcKeepouts: setupModeValue() === "existing" && input("ntcEnabled").checked ? currentParams.ntcKeepouts : void 0,
      startPoint,
      endPoint,
      startPad: collectedPadAnchor(currentParams.startPad, startPoint, "start", shape.source),
      endPad: collectedPadAnchor(currentParams.endPad, endPoint, "end", shape.source),
      spacingMode: resolvedSpacingMode,
      lineWidthMode: resolvedLineWidthMode,
      optimizationMode: optimizationModeValue(),
      traceShapeMode: selectedTraceShapeMode,
      lineWidthMm: numberValue("lineWidthMm", DEFAULT_PARAMS.lineWidthMm),
      manualSpacingMm: numberValue("manualSpacingMm", DEFAULT_PARAMS.manualSpacingMm),
      minSpacingMm: numberValue("minSpacingMm", DEFAULT_PARAMS.minSpacingMm),
      marginMm: numberValue("marginMm", DEFAULT_PARAMS.marginMm),
      voltageV,
      targetPowerW: numberValue("targetPowerW", DEFAULT_PARAMS.targetPowerW),
      productType: DEFAULT_PARAMS.productType,
      materialPreset,
      materialThicknessMm: numberValue("materialThicknessMm", DEFAULT_PARAMS.materialThicknessMm),
      materialResistivity: autoMaterialRecommendation ? MATERIALS[materialPreset]?.resistivity ?? DEFAULT_PARAMS.materialResistivity : numberValue("materialResistivity", DEFAULT_PARAMS.materialResistivity),
      groupCount: Math.max(1, Math.round(numberValue("groupCount", DEFAULT_PARAMS.groupCount))),
      doubleLayer: input("doubleLayer").checked,
      cornerStyle: select("cornerStyle").value,
      ambientTemperatureC: numberValue("ambientTemperatureC", DEFAULT_PARAMS.ambientTemperatureC),
      coolingScene: select("coolingScene").value,
      netName: netNameFromVoltage(voltageV)
    };
  }
  function issueText(issue) {
    return issue.messageKey.startsWith("heater.") ? t(issue.messageKey, ...issue.args ?? []) : issue.messageKey;
  }
  function errorMessage(error) {
    if (error instanceof Error && error.message) {
      return error.message.startsWith("heater.") ? t(error.message) : error.message;
    }
    if (typeof error === "string" && error.trim()) {
      return error.startsWith("heater.") ? t(error) : error;
    }
    if (error && typeof error === "object") {
      const record = error;
      if (typeof record.message === "string" && record.message.trim()) {
        return record.message.startsWith("heater.") ? t(record.message) : record.message;
      }
      if (typeof record.error === "string" && record.error.trim()) {
        return record.error.startsWith("heater.") ? t(record.error) : record.error;
      }
      try {
        return JSON.stringify(record);
      } catch {
        return String(error);
      }
    }
    return t("heater.error.unknown");
  }
  function renderIssues(issues) {
    const container = document.getElementById("issues");
    if (!container) {
      return;
    }
    container.innerHTML = "";
    for (const issue of issues) {
      const element = document.createElement("div");
      element.className = `issue ${issue.level}`;
      element.textContent = issueText(issue);
      container.append(element);
    }
  }
  function resetResults() {
    for (const id of [
      "resultSpacing",
      "resultCenterSpacing",
      "resultBranchResistances",
      "resultActualWidth",
      "resultTargetResistance",
      "resultTheoreticalLength",
      "resultOrientation",
      "resultPower",
      "resultPowerError",
      "resultLength",
      "resultResistance",
      "resultRouteMode",
      "resultMaterial",
      "resultMaterialThickness",
      "resultMaterialResistivity",
      "resultCurrent",
      "resultRows",
      "resultFill",
      "resultTemperature"
    ]) {
      const element = document.getElementById(id);
      if (element) {
        element.textContent = "--";
      }
    }
  }
  function materialLabel(params, material) {
    if (material) {
      return t(material.labelKey);
    }
    const preset = MATERIALS[params.materialPreset];
    if (preset) {
      return t(preset.labelKey);
    }
    return t(MATERIALS.custom.labelKey);
  }
  function renderMaterialResult(params, material) {
    document.getElementById("resultMaterial").textContent = materialLabel(params, material);
    document.getElementById("resultMaterialThickness").textContent = `${formatNumber(params.materialThicknessMm, 4)} mm`;
    document.getElementById("resultMaterialResistivity").textContent = `${formatNumber(params.materialResistivity, 4)}`;
  }
  function resistanceErrorRatio(actualResistanceOhm, targetResistanceOhm) {
    return (actualResistanceOhm - targetResistanceOhm) / Math.max(targetResistanceOhm, 1e-3);
  }
  function renderCalculation(calculation) {
    if (!calculation) {
      resetResults();
      return;
    }
    const { route, electrical, thermal } = calculation;
    renderMaterialResult(calculation.params);
    document.getElementById("resultRouteMode").textContent = t("heater.routeMode.single");
    document.getElementById("resultSpacing").textContent = `${formatNumber(route.metrics.wireSpacingMm, 3)} mm`;
    document.getElementById("resultCenterSpacing").textContent = `${formatNumber(route.metrics.centerLineSpacingMm, 3)} mm`;
    document.getElementById("resultBranchResistances").textContent = "--";
    document.getElementById("resultActualWidth").textContent = `${formatNumber(route.metrics.actualLineWidthMm, 3)} mm`;
    document.getElementById("resultTargetResistance").textContent = `${formatNumber(route.metrics.targetResistanceOhm, 2)} ohm`;
    document.getElementById("resultTheoreticalLength").textContent = `${formatNumber(route.metrics.theoreticalLengthMm, 1)} mm`;
    document.getElementById("resultOrientation").textContent = t(`heater.orientation.${route.metrics.orientation}`);
    document.getElementById("resultPower").textContent = `${formatNumber(electrical.powerW, 2)} W`;
    document.getElementById("resultPowerError").textContent = `${formatNumber(resistanceErrorRatio(
      electrical.equivalentResistanceOhm,
      route.metrics.targetResistanceOhm
    ) * 100, 1)}%`;
    document.getElementById("resultLength").textContent = `${formatNumber(route.metrics.totalLengthMm, 1)} mm`;
    document.getElementById("resultResistance").textContent = `${formatNumber(electrical.equivalentResistanceOhm, 2)} ohm`;
    document.getElementById("resultCurrent").textContent = `${formatNumber(electrical.totalCurrentA, 3)} A`;
    document.getElementById("resultRows").textContent = String(route.metrics.rowCount);
    document.getElementById("resultFill").textContent = `${formatNumber(route.metrics.fillRate * 100, 1)}%`;
    document.getElementById("resultTemperature").textContent = `${formatNumber(thermal.workingTemperatureC, 1)} C`;
  }
  function renderParallelLiteResult(result, params) {
    if (!result) {
      resetResults();
      return;
    }
    const averageSpacingMm = result.recommendation.laneSpacingMm;
    const averageCenterSpacingMm = result.branches.reduce((sum, branch) => sum + branch.route.metrics.centerLineSpacingMm, 0) / result.branches.length;
    const averageWidthMm = result.branches.reduce((sum, branch) => sum + branch.route.metrics.actualLineWidthMm, 0) / result.branches.length;
    const totalLengthMm = result.branches.reduce((sum, branch) => sum + branch.route.metrics.totalLengthMm, 0);
    const totalRows = result.branches.reduce((sum, branch) => sum + branch.route.metrics.rowCount, 0);
    const totalAreaMm2 = result.branches.reduce((sum, branch) => sum + branch.route.metrics.heatingAreaMm2, 0);
    const weightedFill = result.branches.reduce((sum, branch) => sum + branch.route.metrics.fillRate * branch.route.metrics.heatingAreaMm2, 0) / Math.max(totalAreaMm2, 1e-3);
    const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
    const maxTemperatureC = Math.max(
      ...result.branches.map((branch) => calculateThermal(branch.params, branch.route, branch.powerW).workingTemperatureC),
      params.ambientTemperatureC
    );
    renderMaterialResult({
      ...params,
      materialPreset: result.recommendation.material.preset,
      materialThicknessMm: result.recommendation.material.thicknessMm,
      materialResistivity: result.recommendation.material.resistivity
    }, result.recommendation.material);
    document.getElementById("resultRouteMode").textContent = t("heater.routeMode.parallel2");
    document.getElementById("resultSpacing").textContent = `${formatNumber(averageSpacingMm, 3)} mm`;
    document.getElementById("resultCenterSpacing").textContent = `${formatNumber(averageCenterSpacingMm, 3)} mm`;
    document.getElementById("resultBranchResistances").textContent = result.branches.map((branch, index) => `${index + 1}: ${formatNumber(branch.resistanceOhm, 2)} ohm`).join(" / ");
    document.getElementById("resultActualWidth").textContent = `${formatNumber(result.recommendation.lineWidthMm || averageWidthMm, 3)} mm`;
    document.getElementById("resultTargetResistance").textContent = `${formatNumber(targetResistanceOhm, 2)} ohm`;
    document.getElementById("resultTheoreticalLength").textContent = `${formatNumber(totalLengthMm, 1)} mm`;
    document.getElementById("resultOrientation").textContent = `2 parallel / ${t(result.recommendation.material.labelKey)}`;
    document.getElementById("resultPower").textContent = `${formatNumber(result.totalPowerW, 2)} W`;
    document.getElementById("resultPowerError").textContent = `${formatNumber(resistanceErrorRatio(
      result.equivalentResistanceOhm,
      targetResistanceOhm
    ) * 100, 1)}%`;
    document.getElementById("resultLength").textContent = `${formatNumber(totalLengthMm, 1)} mm`;
    document.getElementById("resultResistance").textContent = `${formatNumber(result.equivalentResistanceOhm, 2)} ohm`;
    document.getElementById("resultCurrent").textContent = `${formatNumber(result.totalCurrentA, 3)} A`;
    document.getElementById("resultRows").textContent = String(totalRows);
    document.getElementById("resultFill").textContent = `${formatNumber(weightedFill * 100, 1)}%`;
    document.getElementById("resultTemperature").textContent = `${formatNumber(maxTemperatureC, 1)} C`;
  }
  function materialComparisonStatus(candidate) {
    if (candidate.errorMessage) {
      return candidate.errorMessage;
    }
    if (candidate.calculation && hasBlockingIssue(candidate.calculation.issues)) {
      const firstBlockingIssue = candidate.calculation.issues.find((issue) => issue.level === "error");
      return firstBlockingIssue ? issueText(firstBlockingIssue) : t("heater.error.noSpacingSolution");
    }
    if (candidate.selected) {
      return t("heater.compare.best");
    }
    return candidate.resistanceMatched ? t("heater.compare.matched") : t("heater.compare.notMatched");
  }
  function materialComparisonCandidateGeneratable(candidate) {
    if (!candidate.calculation || candidate.errorMessage || hasBlockingIssue(candidate.calculation.issues)) {
      return false;
    }
    if (candidate.routeMode === "parallel2") {
      return Boolean(candidate.parallelResult);
    }
    return true;
  }
  function materialComparisonCells(candidate) {
    const hasRouteResult = Boolean(candidate.calculation || candidate.parallelResult);
    const resistance = candidate.parallelResult ? `${formatNumber(candidate.parallelResult.equivalentResistanceOhm, 2)} ohm` : candidate.calculation ? `${formatNumber(candidate.calculation.electrical.equivalentResistanceOhm, 2)} ohm` : "--";
    const power = candidate.parallelResult ? `${formatNumber(candidate.parallelResult.totalPowerW, 2)} W` : candidate.calculation ? `${formatNumber(candidate.calculation.electrical.powerW, 2)} W` : "--";
    return [
      t(candidate.material.labelKey),
      candidate.routeMode === "parallel2" ? t("heater.routeMode.parallel2") : t("heater.routeMode.single"),
      candidate.lineWidthMm > 0 ? `${formatNumber(candidate.lineWidthMm, 1)} mm` : "--",
      resistance,
      candidate.calculation && hasBlockingIssue(candidate.calculation.issues) ? "--" : Number.isFinite(candidate.resistanceErrorRatio) ? `${formatNumber(candidate.resistanceErrorRatio * 100, 1)}%` : "--",
      hasRouteResult ? `${formatNumber(candidate.coverage * 100, 1)}%` : "--",
      power,
      materialComparisonStatus(candidate)
    ];
  }
  function materialComparisonViewPayload() {
    return {
      title: t("heater.compare.title"),
      columns: [
        t("heater.compare.material"),
        t("heater.compare.routeMode"),
        t("heater.compare.lineWidth"),
        t("heater.compare.resistance"),
        t("heater.compare.error"),
        t("heater.compare.coverage"),
        t("heater.compare.power"),
        t("heater.compare.status"),
        t("heater.compare.action")
      ],
      actionLabel: t("heater.compare.generateCandidate"),
      rows: lastMaterialComparison.map((candidate, index) => ({
        index,
        selected: Boolean(candidate.selected),
        generatable: materialComparisonCandidateGeneratable(candidate),
        cells: materialComparisonCells(candidate)
      }))
    };
  }
  function renderMaterialComparisonDialog(payload = materialComparisonViewPayload()) {
    const body = document.getElementById("materialComparisonBody");
    if (!body) {
      return;
    }
    body.innerHTML = "";
    for (const candidate of payload.rows) {
      const row = document.createElement("tr");
      row.classList.toggle("best", candidate.selected);
      for (const cellText of candidate.cells) {
        const cell = document.createElement("td");
        cell.textContent = cellText;
        row.append(cell);
      }
      const actionCell = document.createElement("td");
      if (candidate.generatable) {
        const action = document.createElement("button");
        action.className = "primary small comparison-generate";
        action.type = "button";
        action.textContent = payload.actionLabel;
        action.addEventListener("click", () => void generateMaterialComparisonCandidate(candidate.index));
        actionCell.append(action);
      } else {
        actionCell.textContent = "--";
      }
      row.append(actionCell);
      body.append(row);
    }
  }
  function stopMaterialComparisonSelectionPolling() {
    if (materialComparisonSelectionPollTimer !== void 0) {
      window.clearInterval(materialComparisonSelectionPollTimer);
      materialComparisonSelectionPollTimer = void 0;
    }
  }
  function startMaterialComparisonSelectionPolling() {
    stopMaterialComparisonSelectionPolling();
    materialComparisonSelectionPollTimer = window.setInterval(() => {
      void (async () => {
        try {
          const selection = await eda.sys_Storage.getExtensionUserConfig(MATERIAL_COMPARISON_SELECTION_KEY);
          const index = typeof selection?.index === "number" ? selection.index : void 0;
          if (index === void 0) {
            return;
          }
          await eda.sys_Storage.setExtensionUserConfig(MATERIAL_COMPARISON_SELECTION_KEY, {});
          await generateMaterialComparisonCandidate(index);
        } catch (error) {
          debugLog2("materialComparison.selectionPollFailed", error);
        }
      })();
    }, 350);
  }
  async function showMaterialComparison() {
    if (lastMaterialComparison.length === 0) {
      showInfo(t("heater.compare.noData"));
      return;
    }
    const payload = materialComparisonViewPayload();
    const visibleRows = Math.max(payload.rows.length, 1);
    const popupHeight = 122 + visibleRows * 42;
    try {
      await eda.sys_Storage.setExtensionUserConfig(MATERIAL_COMPARISON_VIEW_KEY, payload);
      await eda.sys_Storage.setExtensionUserConfig(MATERIAL_COMPARISON_SELECTION_KEY, {});
      const opened = await eda.sys_IFrame.openIFrame("/iframe/material-comparison.html", 980, popupHeight, MATERIAL_COMPARISON_VIEW_ID, {
        title: payload.title,
        maximizeButton: true,
        minimizeButton: true,
        minimizeStyle: "collapsed"
      });
      if (opened) {
        startMaterialComparisonSelectionPolling();
        return;
      }
    } catch (error) {
      debugLog2("materialComparison.openOuterFailed", error);
    }
    renderMaterialComparisonDialog(payload);
    const dialog = document.getElementById("materialComparisonDialog");
    if (!dialog) {
      return;
    }
    if (typeof dialog.showModal === "function") {
      dialog.showModal();
    } else {
      dialog.setAttribute("open", "");
    }
  }
  function closeMaterialComparison() {
    const dialog = document.getElementById("materialComparisonDialog");
    if (!dialog) {
      return;
    }
    if (typeof dialog.close === "function") {
      dialog.close();
    } else {
      dialog.removeAttribute("open");
    }
  }
  function segmentsForPcbOutput(calculation) {
    return calculation.route.segments.map((segment) => ({
      ...segment,
      start: { ...segment.start },
      end: { ...segment.end }
    }));
  }
  function routeEndpoints(segments) {
    const first = segments[0];
    const last = segments[segments.length - 1];
    if (!first || !last) {
      throw new Error("heater.error.noSpacingSolution");
    }
    return {
      first: { ...first.start },
      last: { ...last.end }
    };
  }
  function pointDistance(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }
  function pointToSegmentDistanceForClearance(point, start, end) {
    const lengthSquared = (end.x - start.x) ** 2 + (end.y - start.y) ** 2;
    if (lengthSquared <= 1e-6) {
      return pointDistance(point, start);
    }
    const ratio = Math.max(0, Math.min(1, ((point.x - start.x) * (end.x - start.x) + (point.y - start.y) * (end.y - start.y)) / lengthSquared));
    return pointDistance(point, {
      x: start.x + (end.x - start.x) * ratio,
      y: start.y + (end.y - start.y) * ratio
    });
  }
  function padKeepoutRadiusMm(pad, lineWidthMm) {
    const padDiameterMm4 = Number.isFinite(pad.diameterMm) && pad.diameterMm && pad.diameterMm > 0 ? pad.diameterMm : DEFAULT_PAD_DIAMETER_MM4;
    return padDiameterMm4 / 2 + lineWidthMm / 2;
  }
  function padDiameterMm3(pad) {
    return Number.isFinite(pad.diameterMm) && pad.diameterMm && pad.diameterMm > 0 ? pad.diameterMm : DEFAULT_PAD_DIAMETER_MM4;
  }
  function padRingLineWidthMm4(pad) {
    return padDiameterMm3(pad) < NARROW_PAD_DIAMETER_THRESHOLD_MM4 ? NARROW_PAD_RING_LINE_WIDTH_MM4 : PAD_RING_LINE_WIDTH_MM4;
  }
  function padRingConnectionRadiusMm(pad, currentDistanceMm) {
    const padRadiusMm = padDiameterMm3(pad) / 2;
    const ringLineWidthMm = padRingLineWidthMm4(pad);
    const ringInnerRadiusMm = padRadiusMm;
    const ringOuterRadiusMm = padRadiusMm + ringLineWidthMm;
    const contactMinRadiusMm = ringInnerRadiusMm + Math.min(ringLineWidthMm * 0.75, 0.15);
    const contactMaxRadiusMm = ringOuterRadiusMm - Math.min(ringLineWidthMm * 0.25, 0.05);
    const preferredRadiusMm = Math.max(contactMinRadiusMm, Math.min(contactMaxRadiusMm, currentDistanceMm));
    return Math.max(ringInnerRadiusMm, Math.min(ringOuterRadiusMm, preferredRadiusMm));
  }
  function padRingContactPoint(pad, toward) {
    const distanceMm = pointDistance(pad.point, toward);
    if (distanceMm <= 1e-3) {
      return { ...pad.point };
    }
    const radiusMm = Math.min(padRingConnectionRadiusMm(pad, distanceMm), distanceMm);
    return {
      x: pad.point.x + (toward.x - pad.point.x) / distanceMm * radiusMm,
      y: pad.point.y + (toward.y - pad.point.y) / distanceMm * radiusMm
    };
  }
  function trimPathStartToPadRing(path, pad) {
    const toward = path.find((point) => pointDistance(point, pad.point) > 1e-3);
    if (!toward) {
      return path;
    }
    return [padRingContactPoint(pad, toward), ...path.slice(1)];
  }
  function padOutwardFanoutSign(pad, otherPad, verticalEntry) {
    if (!otherPad) {
      return -1;
    }
    const delta = verticalEntry ? pad.point.x - otherPad.point.x : pad.point.y - otherPad.point.y;
    if (Math.abs(delta) <= 1e-3) {
      return -1;
    }
    return delta < 0 ? -1 : 1;
  }
  function padKeepoutsForParams(params, lineWidthMm) {
    return [params.startPad, params.endPad].filter((pad) => Boolean(pad)).map((pad) => ({
      center: { ...pad.point },
      radiusMm: padKeepoutRadiusMm(pad, lineWidthMm)
    }));
  }
  function segmentIntersectsPadKeepout2(segment, keepout) {
    return pointDistance(segment.start, keepout.center) < keepout.radiusMm || pointDistance(segment.end, keepout.center) < keepout.radiusMm || pointToSegmentDistanceForClearance(keepout.center, segment.start, segment.end) < keepout.radiusMm;
  }
  function validateHeaterSegmentsAvoidPadKeepouts(params, segments, lineWidthMm) {
    const keepouts = padKeepoutsForParams(params, lineWidthMm);
    if (keepouts.length === 0) {
      return;
    }
    if (segments.some((segment) => segment.role !== "lead" && keepouts.some((keepout) => segmentIntersectsPadKeepout2(segment, keepout)))) {
      throw new Error("heater.error.noSpacingSolution");
    }
  }
  function productLineWidthRange(params) {
    if (params.productType === "silicone") {
      return { min: 1.3, max: 6 };
    }
    if (params.productType === "pi") {
      return { min: 0.25, max: 8 };
    }
    return { min: 0.1, max: 8 };
  }
  function preferredWireSpacingMm3(params, lineWidthMm) {
    return lineWidthMm / PREFERRED_WIDTH_TO_SPACING_RATIO3;
  }
  function maybeShowLineWidthSpacingAdvice(route) {
    if (route.metrics.actualLineWidthMm + 1e-3 < route.metrics.wireSpacingMm) {
      showToast(t("heater.toast.lineWidthBelowSpacing"));
    }
  }
  function edgeBalancedPitchMm(lineWidthMm, crossLengthMm, targetPitchMm) {
    const count = Math.max(2, Math.floor((crossLengthMm + lineWidthMm) / Math.max(targetPitchMm, 1e-3)) - 1);
    return (crossLengthMm + lineWidthMm) / (count + 1);
  }
  function edgeBalancedCenterInsetMm2(lineWidthMm, crossLengthMm, targetPitchMm) {
    const pitchMm = edgeBalancedPitchMm(lineWidthMm, crossLengthMm, targetPitchMm);
    return Math.max(lineWidthMm / 2, pitchMm - lineWidthMm / 2);
  }
  function spacingPreferencePenalty2(params, spacingMm, lineWidthMm) {
    const preferredSpacing = preferredWireSpacingMm3(params, lineWidthMm);
    const ratioPenalty = Math.abs(spacingMm - preferredSpacing) / Math.max(preferredSpacing, 1e-3);
    const largerThanWidthPenalty = spacingMm >= lineWidthMm ? (spacingMm - lineWidthMm) / Math.max(lineWidthMm, 1e-3) + 2 : 0;
    return ratioPenalty + largerThanWidthPenalty;
  }
  function parallelLineWidthCandidates(params) {
    const range = productLineWidthRange(params);
    const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
    const totalCurrentA = params.voltageV / Math.max(targetResistanceOhm, 1e-3);
    const branchCurrentA = totalCurrentA / PARALLEL_LITE_BRANCH_COUNT;
    const currentDensityLimitedWidth = branchCurrentA / Math.max(20 * params.materialThicknessMm, 1e-3);
    const nearby = [
      params.lineWidthMm,
      params.lineWidthMm * 0.75,
      params.lineWidthMm * 1.25,
      currentDensityLimitedWidth,
      currentDensityLimitedWidth * 1.15
    ];
    const candidates = /* @__PURE__ */ new Set([
      ...nearby,
      1.5,
      2,
      3,
      4,
      5,
      6,
      range.max
    ]);
    return [...candidates].map((width) => round(width, 3)).filter((width) => Number.isFinite(width) && width >= range.min && width <= range.max).sort((a, b) => a - b);
  }
  function parallelLaneSpacingCandidates(params, lineWidthMm) {
    const preferredSpacing = preferredWireSpacingMm3(params, lineWidthMm);
    return [preferredSpacing, Math.min(0.5, preferredSpacing), 1, 2, PARALLEL_LITE_TARGET_SPACING_MM].map((spacing) => round(spacing, 3)).filter((spacing, index, values) => spacing > 0 && values.indexOf(spacing) === index).sort((a, b) => spacingPreferencePenalty2(params, a, lineWidthMm) - spacingPreferencePenalty2(params, b, lineWidthMm));
  }
  function leadSegment(start, end, role = "lead") {
    if (pointDistance(start, end) < 1e-3) {
      return void 0;
    }
    return {
      start: { ...start },
      end: { ...end },
      layer: "top",
      role
    };
  }
  function feederPathLength(path) {
    return path.reduce((sum, point, index) => index === 0 ? sum : sum + pointDistance(path[index - 1], point), 0);
  }
  function feederOrientation(a, b, c) {
    const value = (b.y - a.y) * (c.x - b.x) - (b.x - a.x) * (c.y - b.y);
    if (Math.abs(value) <= 1e-3) {
      return 0;
    }
    return value > 0 ? 1 : 2;
  }
  function feederPointOnSegment(a, b, c) {
    return b.x <= Math.max(a.x, c.x) + 1e-3 && b.x + 1e-3 >= Math.min(a.x, c.x) && b.y <= Math.max(a.y, c.y) + 1e-3 && b.y + 1e-3 >= Math.min(a.y, c.y);
  }
  function feederSegmentsIntersect(aStart, aEnd, bStart, bEnd) {
    const o1 = feederOrientation(aStart, aEnd, bStart);
    const o2 = feederOrientation(aStart, aEnd, bEnd);
    const o3 = feederOrientation(bStart, bEnd, aStart);
    const o4 = feederOrientation(bStart, bEnd, aEnd);
    if (o1 !== o2 && o3 !== o4) {
      return true;
    }
    return o1 === 0 && feederPointOnSegment(aStart, bStart, aEnd) || o2 === 0 && feederPointOnSegment(aStart, bEnd, aEnd) || o3 === 0 && feederPointOnSegment(bStart, aStart, bEnd) || o4 === 0 && feederPointOnSegment(bStart, aEnd, bEnd);
  }
  function segmentDistanceForClearance(first, second) {
    if (feederSegmentsIntersect(first.start, first.end, second.start, second.end)) {
      return 0;
    }
    return Math.min(
      pointToSegmentDistanceForClearance(first.start, second.start, second.end),
      pointToSegmentDistanceForClearance(first.end, second.start, second.end),
      pointToSegmentDistanceForClearance(second.start, first.start, first.end),
      pointToSegmentDistanceForClearance(second.end, first.start, first.end)
    );
  }
  function feederSegmentTouchesPoint(segment, point) {
    return pointDistance(segment.start, point) <= 1e-3 || pointDistance(segment.end, point) <= 1e-3;
  }
  function feederPathIntersections(paths, sharedPoint) {
    let intersections = 0;
    const pathSegments = paths.map((path) => segmentsFromPoints3(path, "lead"));
    for (let firstPathIndex = 0; firstPathIndex < pathSegments.length; firstPathIndex += 1) {
      for (let secondPathIndex = firstPathIndex + 1; secondPathIndex < pathSegments.length; secondPathIndex += 1) {
        for (const firstSegment of pathSegments[firstPathIndex]) {
          for (const secondSegment of pathSegments[secondPathIndex]) {
            const sharedPadOnly = feederSegmentTouchesPoint(firstSegment, sharedPoint) && feederSegmentTouchesPoint(secondSegment, sharedPoint);
            if (!sharedPadOnly && feederSegmentsIntersect(firstSegment.start, firstSegment.end, secondSegment.start, secondSegment.end)) {
              intersections += 1;
            }
          }
        }
      }
    }
    return intersections;
  }
  function uniqueEndpointOrders(endpoints) {
    const indexed = endpoints.map((endpoint, index) => ({ endpoint, index }));
    const candidates = [
      indexed,
      [...indexed].reverse(),
      [...indexed].sort((a, b) => a.endpoint.x - b.endpoint.x || a.endpoint.y - b.endpoint.y || a.index - b.index),
      [...indexed].sort((a, b) => b.endpoint.x - a.endpoint.x || b.endpoint.y - a.endpoint.y || a.index - b.index)
    ];
    const seen = /* @__PURE__ */ new Set();
    return candidates.filter((candidate) => {
      const key = candidate.map((item) => item.index).join(",");
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
  }
  function orthogonalBusSegments(pad, endpoints, laneIndex, params, recommendation, entrySide) {
    if (endpoints.length === 0) {
      return [];
    }
    const bounds = params.areaShape.bounds;
    const groupWidthMm = recommendation.lineWidthMm * PARALLEL_LITE_BRANCH_COUNT + recommendation.laneSpacingMm;
    const edgeClearanceMm = groupWidthMm / 2 + Math.max(params.marginMm, params.minSpacingMm, 0.8);
    const fanoutPitchMm = Math.max(1e-3, recommendation.lineWidthMm + recommendation.laneSpacingMm);
    const endpointOrders = uniqueEndpointOrders(endpoints);
    const verticalEntry = entrySide === "top" || entrySide === "bottom";
    const otherPad = laneIndex === 1 ? params.endPad : params.startPad;
    const outwardSign = padOutwardFanoutSign(pad, otherPad, verticalEntry);
    const trunkBaseY = entrySide === "top" ? bounds.top + edgeClearanceMm : bounds.bottom - edgeClearanceMm;
    const trunkBaseX = entrySide === "left" ? bounds.left + edgeClearanceMm : bounds.right - edgeClearanceMm;
    const buildPaths = (orderedEndpoints) => orderedEndpoints.map((item, fanoutOrder) => {
      const laneOffsetMm = fanoutOrder * fanoutPitchMm;
      if (verticalEntry) {
        const fanoutX = pad.point.x + outwardSign * fanoutOrder * fanoutPitchMm;
        const laneY = entrySide === "top" ? trunkBaseY + laneOffsetMm : trunkBaseY - laneOffsetMm;
        return trimPathStartToPadRing([
          pad.point,
          { x: fanoutX, y: pad.point.y },
          { x: fanoutX, y: laneY },
          { x: item.endpoint.x, y: laneY },
          item.endpoint
        ], pad);
      }
      const fanoutY = pad.point.y + outwardSign * fanoutOrder * fanoutPitchMm;
      const laneX = entrySide === "left" ? trunkBaseX + laneOffsetMm : trunkBaseX - laneOffsetMm;
      return trimPathStartToPadRing([
        pad.point,
        { x: pad.point.x, y: fanoutY },
        { x: laneX, y: fanoutY },
        { x: laneX, y: item.endpoint.y },
        item.endpoint
      ], pad);
    });
    const bestCandidate = endpointOrders.map((orderedEndpoints) => {
      const paths = buildPaths(orderedEndpoints);
      return {
        paths,
        intersections: feederPathIntersections(paths, pad.point),
        lengthMm: paths.reduce((sum, path) => sum + feederPathLength(path), 0)
      };
    }).sort((a, b) => a.intersections - b.intersections || a.lengthMm - b.lengthMm)[0];
    const bestPaths = bestCandidate?.paths ?? buildPaths(endpointOrders[0]);
    const segments = [];
    for (const path of bestPaths) {
      segments.push(...segmentsFromPoints3(path, "lead"));
    }
    return segments;
  }
  function radialBusSegments(pad, endpoints, params, recommendation) {
    if (endpoints.length === 0) {
      return [];
    }
    const center = { x: params.areaShape.bounds.centerX, y: params.areaShape.bounds.centerY };
    const padRadius = Math.max(pointDistance(center, pad.point), 1e-3);
    const radial = {
      x: (pad.point.x - center.x) / padRadius,
      y: (pad.point.y - center.y) / padRadius
    };
    const branchOffsetMm = Math.max(
      recommendation.lineWidthMm + params.minSpacingMm,
      recommendation.laneSpacingMm
    );
    const junctionInsetMm = Math.max(
      branchOffsetMm * 1.2,
      recommendation.lineWidthMm * 2,
      params.minSpacingMm * 2
    );
    const junction = {
      x: pad.point.x - radial.x * junctionInsetMm,
      y: pad.point.y - radial.y * junctionInsetMm
    };
    const trunkStart = padRingContactPoint(pad, junction);
    const sortedEndpoints = [...endpoints].sort((a, b) => {
      const da = pointDistance(a, pad.point);
      const db = pointDistance(b, pad.point);
      return da - db || a.x - b.x || a.y - b.y;
    });
    const segments = [];
    const trunk = leadSegment(trunkStart, junction, "lead");
    if (trunk) {
      segments.push(trunk);
    }
    for (const endpoint of sortedEndpoints) {
      const branch = leadSegment(junction, endpoint, "lead");
      if (branch) {
        segments.push(branch);
      }
    }
    return segments;
  }
  function recommendedParallelMaterial(params, route, lineWidthMm, laneSpacingMm, useSelectedMaterial = false) {
    return recommendedParallelMaterialForLengths(
      params,
      [route.metrics.singleLayerLengthMm, route.metrics.singleLayerLengthMm],
      route.metrics.wireSpacingMm,
      lineWidthMm,
      laneSpacingMm,
      useSelectedMaterial
    );
  }
  function recommendedParallelMaterialForLengths(params, branchLengthsMm, branchSpacingMm, lineWidthMm, laneSpacingMm, useSelectedMaterial = false) {
    const averageBranchLengthMm = branchLengthsMm.reduce((sum, lengthMm) => sum + lengthMm, 0) / Math.max(branchLengthsMm.length, 1);
    const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
    const materials = useSelectedMaterial ? [MATERIALS[params.materialPreset] ?? MATERIALS.custom] : Object.values(MATERIALS).filter((material) => material.preset !== "custom" && material.recommendedProducts.includes(params.productType));
    let best;
    for (const materialDefinition of materials) {
      const useCurrentMaterialValues = useSelectedMaterial && materialDefinition.preset === params.materialPreset;
      const material = {
        ...materialDefinition,
        thicknessMm: params.materialThicknessMm,
        resistivity: useCurrentMaterialValues ? params.materialResistivity : materialDefinition.resistivity
      };
      const branchResistancesOhm = branchLengthsMm.map(
        (lengthMm) => resistanceFromGeometry(
          lengthMm,
          lineWidthMm,
          material.thicknessMm,
          material.resistivity,
          params.groupCount
        ) / (params.doubleLayer ? 2 : 1)
      );
      const branchResistanceOhm = branchResistancesOhm.reduce((sum, resistanceOhm) => sum + resistanceOhm, 0) / Math.max(branchResistancesOhm.length, 1);
      const conductance = branchResistancesOhm.reduce((sum, resistanceOhm) => sum + 1 / Math.max(resistanceOhm, 1e-3), 0);
      const equivalentResistanceOhm = 1 / Math.max(conductance, 1e-3);
      const totalPowerW = params.voltageV * params.voltageV / Math.max(equivalentResistanceOhm, 1e-3);
      const powerErrorRatio = (totalPowerW - params.targetPowerW) / params.targetPowerW;
      const spacingPenalty = spacingPreferencePenalty2(params, branchSpacingMm, lineWidthMm);
      const resistancePenalty = Math.abs(equivalentResistanceOhm - targetResistanceOhm) / Math.max(targetResistanceOhm, 1e-3);
      const currentDensity = Math.max(...branchResistancesOhm.map(
        (resistanceOhm) => params.voltageV / Math.max(resistanceOhm, 1e-3) / Math.max(lineWidthMm * material.thicknessMm, 1e-3)
      ));
      const currentDensityPenalty = Math.max(0, currentDensity - 20) / 20;
      const recommendation = {
        material,
        lineWidthMm,
        laneSpacingMm,
        virtualLineWidthMm: lineWidthMm,
        branchResistanceOhm,
        equivalentResistanceOhm,
        totalPowerW,
        powerErrorRatio,
        branchLengthMm: averageBranchLengthMm,
        branchSpacingMm,
        score: resistancePenalty * 10 + spacingPenalty + currentDensityPenalty
      };
      if (!best || recommendation.score < best.score) {
        best = recommendation;
      }
    }
    if (!best) {
      throw new Error("heater.error.noSpacingSolution");
    }
    return best;
  }
  function padEntrySide(params) {
    const bounds = params.areaShape.bounds;
    const points = [params.startPad?.point ?? params.startPoint, params.endPad?.point ?? params.endPoint];
    const sideScores = {
      left: Math.max(...points.map((point) => Math.abs(point.x - bounds.left))),
      right: Math.max(...points.map((point) => Math.abs(point.x - bounds.right))),
      top: Math.max(...points.map((point) => Math.abs(point.y - bounds.top))),
      bottom: Math.max(...points.map((point) => Math.abs(point.y - bounds.bottom)))
    };
    return Object.entries(sideScores).sort((a, b) => a[1] - b[1])[0][0];
  }
  function padDepthFromEntrySide(bounds, side, point) {
    if (side === "left") {
      return point.x - bounds.left;
    }
    if (side === "right") {
      return bounds.right - point.x;
    }
    if (side === "top") {
      return point.y - bounds.top;
    }
    return bounds.bottom - point.y;
  }
  function padReservedChannelMm(params, entrySide, lineWidthMm, fallbackChannelMm) {
    const pads = [params.startPad, params.endPad].filter((pad) => Boolean(pad));
    if (pads.length === 0) {
      return fallbackChannelMm;
    }
    const padDepthMm = Math.max(...pads.map((pad) => padDepthFromEntrySide(params.areaShape.bounds, entrySide, pad.point)));
    const padRadiusMm = Math.max(...pads.map((pad) => padKeepoutRadiusMm(pad, lineWidthMm)));
    return Math.max(fallbackChannelMm, padDepthMm + padRadiusMm + Math.max(params.minSpacingMm, 0.5));
  }
  function parallelBusChannelFallbackMm(params, lineWidthMm, laneSpacingMm) {
    const branchPitchMm = lineWidthMm + laneSpacingMm;
    return branchPitchMm * 2.5 + Math.max(params.minSpacingMm, laneSpacingMm, 0.8);
  }
  function roundedPolyline(points, radiusMm) {
    if (points.length <= 2 || radiusMm <= 0) {
      return points.map((point) => ({ ...point }));
    }
    const rounded = [{ ...points[0] }];
    for (let index = 1; index < points.length - 1; index += 1) {
      const prev = points[index - 1];
      const corner = points[index];
      const next = points[index + 1];
      const inLength = pointDistance(prev, corner);
      const outLength = pointDistance(corner, next);
      const radius = Math.min(radiusMm, inLength * 0.42, outLength * 0.42);
      if (radius <= 0.05) {
        rounded.push({ ...corner });
        continue;
      }
      const inDir = { x: (corner.x - prev.x) / inLength, y: (corner.y - prev.y) / inLength };
      const outDir = { x: (next.x - corner.x) / outLength, y: (next.y - corner.y) / outLength };
      const entry = { x: corner.x - inDir.x * radius, y: corner.y - inDir.y * radius };
      const exit = { x: corner.x + outDir.x * radius, y: corner.y + outDir.y * radius };
      if (pointDistance(rounded[rounded.length - 1], entry) > 1e-3) {
        rounded.push(entry);
      }
      const center = { x: entry.x + outDir.x * radius, y: entry.y + outDir.y * radius };
      const startAngle = Math.atan2(entry.y - center.y, entry.x - center.x);
      const endAngle = Math.atan2(exit.y - center.y, exit.x - center.x);
      const cross2 = inDir.x * outDir.y - inDir.y * outDir.x;
      let delta = endAngle - startAngle;
      if (cross2 > 0 && delta < 0) {
        delta += Math.PI * 2;
      }
      if (cross2 < 0 && delta > 0) {
        delta -= Math.PI * 2;
      }
      const steps = Math.max(3, Math.ceil(Math.abs(delta) / (Math.PI / 10)));
      for (let step = 1; step < steps; step += 1) {
        const angle = startAngle + delta * step / steps;
        rounded.push({
          x: center.x + Math.cos(angle) * radius,
          y: center.y + Math.sin(angle) * radius
        });
      }
      rounded.push(exit);
    }
    rounded.push({ ...points[points.length - 1] });
    return rounded;
  }
  function segmentsFromPoints3(points, role = "heater") {
    const segments = [];
    for (let index = 1; index < points.length; index += 1) {
      const segment = leadSegment(points[index - 1], points[index], role);
      if (segment) {
        segments.push(segment);
      }
    }
    return segments;
  }
  function addPathPoint2(points, point) {
    const last = points[points.length - 1];
    if (!last || pointDistance(last, point) > 1e-3) {
      points.push({ ...point });
    }
  }
  function polarPoint2(center, radiusMm, angleRad) {
    return {
      x: center.x + Math.cos(angleRad) * radiusMm,
      y: center.y + Math.sin(angleRad) * radiusMm
    };
  }
  function pointAngle2(center, point) {
    const angle = Math.atan2(point.y - center.y, point.x - center.x);
    return angle >= 0 ? angle : angle + Math.PI * 2;
  }
  function normalizeAngleRad(angleRad) {
    return (angleRad % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
  }
  function clockwiseDeltaRad2(from, to) {
    return (to - from + Math.PI * 2) % (Math.PI * 2);
  }
  function counterClockwiseDeltaRad2(from, to) {
    return (from - to + Math.PI * 2) % (Math.PI * 2);
  }
  function halfAngleForChord2(chordMm, radiusMm) {
    return Math.asin(Math.min(0.95, chordMm / Math.max(radiusMm * 2, 1e-3)));
  }
  function appendArcPoints2(points, center, radiusMm, startAngleRad, endAngleRad, clockwise) {
    const delta = clockwise ? clockwiseDeltaRad2(startAngleRad, endAngleRad) : counterClockwiseDeltaRad2(startAngleRad, endAngleRad);
    const steps = Math.max(8, Math.ceil(delta / (Math.PI / 40)));
    for (let step = 1; step <= steps; step += 1) {
      const ratio = step / steps;
      const angle = clockwise ? startAngleRad + delta * ratio : startAngleRad - delta * ratio;
      addPathPoint2(points, polarPoint2(center, radiusMm, angle));
    }
  }
  function appendChordSemicircleBridge2(points, start, end, bulgeToward) {
    const chordLengthMm = pointDistance(start, end);
    if (chordLengthMm <= 1e-3) {
      addPathPoint2(points, end);
      return;
    }
    const bridgeCenter = {
      x: (start.x + end.x) / 2,
      y: (start.y + end.y) / 2
    };
    const radiusMm = chordLengthMm / 2;
    const axis = {
      x: (end.x - start.x) / chordLengthMm,
      y: (end.y - start.y) / chordLengthMm
    };
    let normal = { x: -axis.y, y: axis.x };
    if ((bulgeToward.x - bridgeCenter.x) * normal.x + (bulgeToward.y - bridgeCenter.y) * normal.y < 0) {
      normal = { x: -normal.x, y: -normal.y };
    }
    const steps = Math.max(8, Math.ceil(Math.PI / (Math.PI / 40)));
    for (let step = 1; step <= steps; step += 1) {
      const angle = Math.PI - Math.PI * (step / steps);
      addPathPoint2(points, {
        x: bridgeCenter.x + radiusMm * (Math.cos(angle) * axis.x + Math.sin(angle) * normal.x),
        y: bridgeCenter.y + radiusMm * (Math.cos(angle) * axis.y + Math.sin(angle) * normal.y)
      });
    }
  }
  function buildCombCenterline(params, lineWidthMm, laneSpacingMm, columnCountOverride) {
    const bounds = params.areaShape.bounds;
    const entrySide = padEntrySide(params);
    const groupWidthMm = lineWidthMm * PARALLEL_LITE_BRANCH_COUNT + laneSpacingMm;
    const outerClearanceMm = groupWidthMm / 2 + Math.max(params.marginMm, params.minSpacingMm, 0.8);
    const busChannelMm = padReservedChannelMm(
      params,
      entrySide,
      lineWidthMm,
      parallelBusChannelFallbackMm(params, lineWidthMm, laneSpacingMm)
    );
    const left = bounds.left + outerClearanceMm;
    const right = bounds.right - outerClearanceMm;
    const top = bounds.top + outerClearanceMm + (entrySide === "top" ? busChannelMm : 0);
    const bottom = bounds.bottom - outerClearanceMm - (entrySide === "bottom" ? busChannelMm : 0);
    const routedLeft = left + (entrySide === "left" ? busChannelMm : 0);
    const routedRight = right - (entrySide === "right" ? busChannelMm : 0);
    const width = right - left;
    const height = bottom - top;
    const horizontalEntry = entrySide === "left" || entrySide === "right";
    const runWidth = routedRight - routedLeft;
    if ((horizontalEntry ? runWidth : width) <= groupWidthMm * 2 || height <= groupWidthMm * 2) {
      throw new Error("heater.error.noSpacingSolution");
    }
    const pitchMm = groupWidthMm + Math.max(params.minSpacingMm, laneSpacingMm);
    const crossSpan = horizontalEntry ? height : width;
    const maxColumns = Math.max(2, Math.floor(crossSpan / Math.max(pitchMm, 1e-3)) + 1);
    const evenMaxColumns = Math.max(2, maxColumns % 2 === 0 ? maxColumns : maxColumns - 1);
    const requestedColumns = columnCountOverride ?? evenMaxColumns;
    const columnCount = Math.max(2, Math.min(evenMaxColumns, requestedColumns % 2 === 0 ? requestedColumns : requestedColumns - 1));
    const usedSpan = pitchMm * (columnCount - 1);
    const points = [];
    if (horizontalEntry) {
      const centeredTop = top + Math.max(0, (height - usedSpan) / 2);
      const entryX = entrySide === "left" ? routedLeft : routedRight;
      const farX = entrySide === "left" ? routedRight : routedLeft;
      for (let index = 0; index < columnCount; index += 1) {
        const y = centeredTop + pitchMm * index;
        if (index === 0) {
          points.push({ x: entryX, y });
        }
        points.push({ x: index % 2 === 0 ? farX : entryX, y });
        if (index < columnCount - 1) {
          points.push({ x: index % 2 === 0 ? farX : entryX, y: centeredTop + pitchMm * (index + 1) });
        }
      }
    } else {
      const centeredLeft = left + Math.max(0, (width - usedSpan) / 2);
      const entryY = entrySide === "top" ? top : bottom;
      const farY = entrySide === "top" ? bottom : top;
      for (let index = 0; index < columnCount; index += 1) {
        const x = centeredLeft + pitchMm * index;
        if (index === 0) {
          points.push({ x, y: entryY });
        }
        points.push({ x, y: index % 2 === 0 ? farY : entryY });
        if (index < columnCount - 1) {
          points.push({ x: centeredLeft + pitchMm * (index + 1), y: index % 2 === 0 ? farY : entryY });
        }
      }
    }
    const cornerRadiusMm = Math.min(Math.max(groupWidthMm * 0.9, Math.min(pitchMm, runWidth, height) * 0.18), Math.min(pitchMm, runWidth, height) * 0.38);
    return {
      points,
      pitchMm,
      rowCount: columnCount,
      entrySide,
      cornerRadiusMm
    };
  }
  function buildCombTemplateRoute(params, lineWidthMm, laneSpacingMm, columnCount) {
    const comb = buildCombCenterline(params, lineWidthMm, laneSpacingMm, columnCount);
    const roundedPoints = roundedPolyline(comb.points, comb.cornerRadiusMm);
    const segments = segmentsFromPoints3(roundedPoints);
    const lengthMm = segments.reduce((sum, segment) => sum + pointDistance(segment.start, segment.end), 0);
    const groupWidthMm = lineWidthMm * PARALLEL_LITE_BRANCH_COUNT + laneSpacingMm;
    const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
    const orientation2 = comb.entrySide === "left" || comb.entrySide === "right" ? "horizontal" : "vertical";
    const metrics = {
      areaWidthMm: params.areaShape.bounds.width,
      areaHeightMm: params.areaShape.bounds.height,
      usableWidthMm: params.areaShape.bounds.width,
      usableHeightMm: params.areaShape.bounds.height,
      heatingAreaMm2: Math.max(params.areaShape.bounds.width * params.areaShape.bounds.height, 1e-3),
      rowCount: comb.rowCount,
      orientation: orientation2,
      pitchMm: comb.pitchMm,
      spacingMm: Math.max(0, comb.pitchMm - groupWidthMm),
      centerLineSpacingMm: comb.pitchMm,
      wireSpacingMm: laneSpacingMm,
      safeMarginMm: params.marginMm,
      targetResistanceOhm,
      sopRatio: 0,
      theoreticalLengthMm: lengthMm,
      actualLineWidthMm: groupWidthMm,
      longestSegmentMm: segments.reduce((longest, segment) => Math.max(longest, pointDistance(segment.start, segment.end)), 0),
      singleLayerHeaterLengthMm: lengthMm,
      singleLayerLeadLengthMm: 0,
      singleLayerLengthMm: lengthMm,
      totalLengthMm: lengthMm,
      fillRate: Math.min(1, lengthMm * groupWidthMm / Math.max(params.areaShape.bounds.width * params.areaShape.bounds.height, 1e-3)),
      targetLengthMm: lengthMm
    };
    const spacingOption = {
      orientation: orientation2,
      count: comb.rowCount,
      pitchMm: comb.pitchMm,
      spacingMm: metrics.spacingMm,
      targetLengthMm: lengthMm,
      estimatedLengthMm: lengthMm,
      estimatedResistanceOhm: targetResistanceOhm,
      estimatedPowerW: params.targetPowerW,
      powerErrorRatio: 0,
      leadLengthMm: 0,
      valid: metrics.spacingMm > 0,
      warnings: []
    };
    return {
      segments,
      topLayerSegments: segments,
      bottomLayerSegments: [],
      metrics,
      spacingOption,
      warnings: [],
      centerlinePoints: comb.points,
      cornerRadiusMm: comb.cornerRadiusMm,
      entrySide: comb.entrySide
    };
  }
  function combColumnCountCandidates(params, lineWidthMm, laneSpacingMm) {
    const bounds = params.areaShape.bounds;
    const entrySide = padEntrySide(params);
    const groupWidthMm = lineWidthMm * PARALLEL_LITE_BRANCH_COUNT + laneSpacingMm;
    const outerClearanceMm = groupWidthMm / 2 + Math.max(params.marginMm, params.minSpacingMm, 0.8);
    const busChannelMm = padReservedChannelMm(
      params,
      entrySide,
      lineWidthMm,
      parallelBusChannelFallbackMm(params, lineWidthMm, laneSpacingMm)
    );
    const horizontalEntry = entrySide === "left" || entrySide === "right";
    const width = bounds.width - outerClearanceMm * 2 - (horizontalEntry ? busChannelMm : 0);
    const height = bounds.height - outerClearanceMm * 2 - (horizontalEntry ? 0 : busChannelMm);
    if (width <= groupWidthMm * 2 || height <= groupWidthMm * 2) {
      return [];
    }
    const pitchMm = groupWidthMm + Math.max(params.minSpacingMm, laneSpacingMm);
    const crossSpan = horizontalEntry ? height : width;
    const maxColumns = Math.max(2, Math.floor(crossSpan / Math.max(pitchMm, 1e-3)) + 1);
    const evenMaxColumns = Math.max(2, maxColumns % 2 === 0 ? maxColumns : maxColumns - 1);
    const candidates = [];
    for (let count = 2; count <= evenMaxColumns; count += 2) {
      candidates.push(count);
    }
    return candidates;
  }
  function circularTemplateOuterRadius(params, groupWidthMm) {
    const bounds = params.areaShape.bounds;
    const center = { x: bounds.centerX, y: bounds.centerY };
    const clearanceMm = groupWidthMm / 2 + Math.max(params.marginMm, params.minSpacingMm, 0.8);
    const distances = params.areaShape.rings.flat().map((point) => pointDistance(center, point)).filter((distanceMm) => distanceMm > 1e-3);
    const vertexLimitedRadius = distances.length > 0 ? Math.min(...distances) : Math.min(bounds.width, bounds.height) / 2;
    return Math.max(0, vertexLimitedRadius - clearanceMm);
  }
  function buildCircularCenterline(params, lineWidthMm, laneSpacingMm) {
    const bounds = params.areaShape.bounds;
    const groupWidthMm = lineWidthMm * PARALLEL_LITE_BRANCH_COUNT + laneSpacingMm;
    const center = { x: bounds.centerX, y: bounds.centerY };
    const pitchMm = groupWidthMm + Math.max(params.minSpacingMm, laneSpacingMm);
    const startPadRadius = pointDistance(center, params.startPad?.point ?? params.startPoint);
    const endPadRadius = pointDistance(center, params.endPad?.point ?? params.endPoint);
    const outerRadiusMm = Math.min(circularTemplateOuterRadius(params, groupWidthMm), Math.max(startPadRadius, endPadRadius));
    if (outerRadiusMm <= groupWidthMm * 2) {
      throw new Error("heater.error.noSpacingSolution");
    }
    const startAngle = pointAngle2(center, params.startPad?.point ?? params.startPoint);
    const endAngle = pointAngle2(center, params.endPad?.point ?? params.endPoint);
    const clockwiseStartToEnd = clockwiseDeltaRad2(startAngle, endAngle);
    const counterClockwiseStartToEnd = counterClockwiseDeltaRad2(startAngle, endAngle);
    const shortGapIsClockwise = clockwiseStartToEnd <= counterClockwiseStartToEnd;
    const gapMidAngle = normalizeAngleRad(shortGapIsClockwise ? startAngle + clockwiseStartToEnd / 2 : startAngle - counterClockwiseStartToEnd / 2);
    const oppositeGapAngle = normalizeAngleRad(gapMidAngle + Math.PI);
    const shortestClockwise = (from, to) => clockwiseDeltaRad2(from, to) <= counterClockwiseDeltaRad2(from, to);
    const innerRadiusMm = Math.max(pitchMm, groupWidthMm + params.minSpacingMm);
    const rowCount = Math.max(3, Math.floor((outerRadiusMm - innerRadiusMm) / pitchMm) + 1);
    if (rowCount < 3) {
      throw new Error("heater.error.noSpacingSolution");
    }
    const radii = Array.from({ length: rowCount }, (_, index) => outerRadiusMm - index * pitchMm);
    const innerRadius = radii[radii.length - 1];
    const channelCenterlineGapMm = Math.max(pitchMm, groupWidthMm + params.minSpacingMm);
    if (innerRadius <= 0) {
      throw new Error("heater.error.noSpacingSolution");
    }
    const padEntryHalfAngle = Math.min(clockwiseStartToEnd, counterClockwiseStartToEnd) / 2;
    const entryHalfAngleAt = (radiusMm, index) => index === 0 ? Math.max(padEntryHalfAngle, halfAngleForChord2(channelCenterlineGapMm, radiusMm)) : halfAngleForChord2(channelCenterlineGapMm, radiusMm);
    const channelHalfAngleAt = (radiusMm) => halfAngleForChord2(channelCenterlineGapMm, radiusMm);
    const entryStartAngle = (radiusMm, index) => normalizeAngleRad(shortGapIsClockwise ? gapMidAngle - entryHalfAngleAt(radiusMm, index) : gapMidAngle + entryHalfAngleAt(radiusMm, index));
    const entryEndAngle = (radiusMm, index) => normalizeAngleRad(shortGapIsClockwise ? gapMidAngle + entryHalfAngleAt(radiusMm, index) : gapMidAngle - entryHalfAngleAt(radiusMm, index));
    const topStartAngle = (radiusMm) => normalizeAngleRad(shortGapIsClockwise ? oppositeGapAngle + channelHalfAngleAt(radiusMm) : oppositeGapAngle - channelHalfAngleAt(radiusMm));
    const topEndAngle = (radiusMm) => normalizeAngleRad(shortGapIsClockwise ? oppositeGapAngle - channelHalfAngleAt(radiusMm) : oppositeGapAngle + channelHalfAngleAt(radiusMm));
    const points = [];
    const firstEntryStartAngle = entryStartAngle(radii[0], 0);
    const firstEntryEndAngle = entryEndAngle(radii[0], 0);
    addPathPoint2(points, polarPoint2(center, radii[0], startAngle));
    appendArcPoints2(points, center, radii[0], startAngle, firstEntryStartAngle, shortestClockwise(startAngle, firstEntryStartAngle));
    let currentAngle = firstEntryStartAngle;
    let targetAngle = topStartAngle(radii[0], 0);
    let currentAngleAt = entryStartAngle;
    let targetAngleAt = topStartAngle;
    let currentClockwise = shortestClockwise(currentAngle, targetAngle);
    for (let index = 0; index < radii.length; index += 1) {
      appendArcPoints2(points, center, radii[index], currentAngle, targetAngle, currentClockwise);
      if (index < radii.length - 1) {
        const nextRadius = radii[index + 1];
        addPathPoint2(points, polarPoint2(center, nextRadius, targetAngleAt(nextRadius, index + 1)));
        [currentAngleAt, targetAngleAt] = [targetAngleAt, currentAngleAt];
        currentAngle = currentAngleAt(nextRadius, index + 1);
        targetAngle = targetAngleAt(nextRadius, index + 1);
        currentClockwise = !currentClockwise;
      }
    }
    const startBridgeAngle = topStartAngle(innerRadius, radii.length - 1);
    const endBridgeAngle = topEndAngle(innerRadius, radii.length - 1);
    appendArcPoints2(points, center, innerRadius, targetAngle, startBridgeAngle, shortestClockwise(targetAngle, startBridgeAngle));
    appendArcPoints2(points, center, innerRadius, startBridgeAngle, endBridgeAngle, !shortestClockwise(startBridgeAngle, endBridgeAngle));
    currentAngle = endBridgeAngle;
    targetAngle = entryEndAngle(innerRadius, radii.length - 1);
    currentAngleAt = topEndAngle;
    targetAngleAt = entryEndAngle;
    currentClockwise = shortestClockwise(currentAngle, targetAngle);
    for (let index = radii.length - 1; index >= 0; index -= 1) {
      appendArcPoints2(points, center, radii[index], currentAngle, targetAngle, currentClockwise);
      if (index > 0) {
        const nextRadius = radii[index - 1];
        addPathPoint2(points, polarPoint2(center, nextRadius, targetAngleAt(nextRadius, index - 1)));
        [currentAngleAt, targetAngleAt] = [targetAngleAt, currentAngleAt];
        currentAngle = currentAngleAt(nextRadius, index - 1);
        targetAngle = targetAngleAt(nextRadius, index - 1);
        currentClockwise = !currentClockwise;
      }
    }
    appendArcPoints2(points, center, radii[0], firstEntryEndAngle, endAngle, shortestClockwise(firstEntryEndAngle, endAngle));
    const entrySide = ((params.startPad?.point.y ?? params.startPoint.y) + (params.endPad?.point.y ?? params.endPoint.y)) / 2 <= bounds.centerY ? "top" : "bottom";
    return {
      points,
      pitchMm,
      rowCount,
      entrySide,
      cornerRadiusMm: Math.max(lineWidthMm, laneSpacingMm)
    };
  }
  function buildCircularTemplateRoute(params, lineWidthMm, laneSpacingMm) {
    const circular = buildCircularCenterline(params, lineWidthMm, laneSpacingMm);
    const segments = segmentsFromPoints3(circular.points);
    const lengthMm = segments.reduce((sum, segment) => sum + pointDistance(segment.start, segment.end), 0);
    const groupWidthMm = lineWidthMm * PARALLEL_LITE_BRANCH_COUNT + laneSpacingMm;
    const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
    const metrics = {
      areaWidthMm: params.areaShape.bounds.width,
      areaHeightMm: params.areaShape.bounds.height,
      usableWidthMm: params.areaShape.bounds.width,
      usableHeightMm: params.areaShape.bounds.height,
      heatingAreaMm2: Math.max(params.areaShape.bounds.width * params.areaShape.bounds.height, 1e-3),
      rowCount: circular.rowCount,
      orientation: "horizontal",
      pitchMm: circular.pitchMm,
      spacingMm: Math.max(0, circular.pitchMm - groupWidthMm),
      centerLineSpacingMm: circular.pitchMm,
      wireSpacingMm: laneSpacingMm,
      safeMarginMm: params.marginMm,
      targetResistanceOhm,
      sopRatio: 0,
      theoreticalLengthMm: lengthMm,
      actualLineWidthMm: groupWidthMm,
      longestSegmentMm: segments.reduce((longest, segment) => Math.max(longest, pointDistance(segment.start, segment.end)), 0),
      singleLayerHeaterLengthMm: lengthMm,
      singleLayerLeadLengthMm: 0,
      singleLayerLengthMm: lengthMm,
      totalLengthMm: lengthMm,
      fillRate: Math.min(1, lengthMm * groupWidthMm / Math.max(params.areaShape.bounds.width * params.areaShape.bounds.height, 1e-3)),
      targetLengthMm: lengthMm
    };
    const spacingOption = {
      orientation: "horizontal",
      count: circular.rowCount,
      pitchMm: circular.pitchMm,
      spacingMm: metrics.spacingMm,
      targetLengthMm: lengthMm,
      estimatedLengthMm: lengthMm,
      estimatedResistanceOhm: targetResistanceOhm,
      estimatedPowerW: params.targetPowerW,
      powerErrorRatio: 0,
      leadLengthMm: 0,
      valid: metrics.spacingMm > 0,
      warnings: ["heater.warning.arcApproximation"]
    };
    return {
      segments,
      topLayerSegments: segments,
      bottomLayerSegments: [],
      metrics,
      spacingOption,
      warnings: ["heater.warning.arcApproximation"],
      centerlinePoints: circular.points,
      cornerRadiusMm: circular.cornerRadiusMm,
      entrySide: circular.entrySide
    };
  }
  function chooseParallelLiteTemplate(params, useSelectedMaterial = false, fixedLineWidthMm) {
    let best;
    const lineWidthCandidates = fixedLineWidthMm && fixedLineWidthMm > 0 ? [round(fixedLineWidthMm, 3)] : parallelLineWidthCandidates(params);
    for (const lineWidthMm of lineWidthCandidates) {
      for (const laneSpacingMm of parallelLaneSpacingCandidates(params, lineWidthMm)) {
        const columnCounts = params.traceShapeMode === "circular" ? [void 0] : combColumnCountCandidates(params, lineWidthMm, laneSpacingMm);
        for (const columnCount of columnCounts) {
          try {
            const route = timedSync(
              `parallelLite.${params.traceShapeMode}.width${lineWidthMm}.spacing${laneSpacingMm}.columns${columnCount ?? "auto"}.generate`,
              () => params.traceShapeMode === "circular" ? buildCircularTemplateRoute(params, lineWidthMm, laneSpacingMm) : buildCombTemplateRoute(params, lineWidthMm, laneSpacingMm, columnCount)
            );
            const recommendation = recommendedParallelMaterial(params, route, lineWidthMm, laneSpacingMm, useSelectedMaterial);
            const candidate = { route, recommendation };
            if (!best || compareParallelTemplates(params, candidate, best) < 0) {
              best = { route, recommendation };
            }
          } catch {
          }
        }
      }
    }
    if (!best) {
      throw new Error("heater.error.noSpacingSolution");
    }
    return best;
  }
  function materialPreferenceRank(material, lineWidthMm) {
    if (lineWidthMm <= 1) {
      return 0;
    }
    if (material.preset === "sus304") {
      return 3;
    }
    if (material.preset === "fecral") {
      return 2;
    }
    if (material.preset === "brass") {
      return 1;
    }
    return 0;
  }
  function parallelTemplateResistanceError(params, template) {
    const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
    return Math.abs(template.recommendation.equivalentResistanceOhm - targetResistanceOhm) / Math.max(targetResistanceOhm, 1e-3);
  }
  function compareParallelTemplates(params, first, second) {
    const firstError = parallelTemplateResistanceError(params, first);
    const secondError = parallelTemplateResistanceError(params, second);
    const firstMatched = firstError <= SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO;
    const secondMatched = secondError <= SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO;
    if (firstMatched !== secondMatched) {
      return firstMatched ? -1 : 1;
    }
    if (firstMatched && Math.abs(first.route.metrics.fillRate - second.route.metrics.fillRate) > 2e-3) {
      return second.route.metrics.fillRate - first.route.metrics.fillRate;
    }
    const closeResistance = Math.abs(firstError - secondError) <= MATERIAL_CLOSE_RESISTANCE_EPSILON;
    if (closeResistance) {
      const materialTie = materialPreferenceRank(second.recommendation.material, second.recommendation.lineWidthMm) - materialPreferenceRank(first.recommendation.material, first.recommendation.lineWidthMm);
      if (materialTie !== 0) {
        return materialTie;
      }
      if (Math.abs(first.recommendation.lineWidthMm - second.recommendation.lineWidthMm) > 1e-3) {
        return second.recommendation.lineWidthMm - first.recommendation.lineWidthMm;
      }
    }
    if (Math.abs(firstError - secondError) > 1e-4) {
      return firstError - secondError;
    }
    if (Math.abs(first.route.metrics.fillRate - second.route.metrics.fillRate) > 1e-4) {
      return second.route.metrics.fillRate - first.route.metrics.fillRate;
    }
    return first.recommendation.score - second.recommendation.score;
  }
  function normalizeVector(vector) {
    const length = Math.hypot(vector.x, vector.y);
    if (length <= 1e-3) {
      return { x: 0, y: 0 };
    }
    return {
      x: vector.x / length,
      y: vector.y / length
    };
  }
  function lineIntersection(firstStart, firstEnd, secondStart, secondEnd) {
    const firstVector = { x: firstEnd.x - firstStart.x, y: firstEnd.y - firstStart.y };
    const secondVector = { x: secondEnd.x - secondStart.x, y: secondEnd.y - secondStart.y };
    const denominator = firstVector.x * secondVector.y - firstVector.y * secondVector.x;
    if (Math.abs(denominator) <= 1e-6) {
      return void 0;
    }
    const delta = { x: secondStart.x - firstStart.x, y: secondStart.y - firstStart.y };
    const ratio = (delta.x * secondVector.y - delta.y * secondVector.x) / denominator;
    return {
      x: firstStart.x + firstVector.x * ratio,
      y: firstStart.y + firstVector.y * ratio
    };
  }
  function offsetSegmentEndpoints(start, end, offsetMm) {
    const direction = normalizeVector({ x: end.x - start.x, y: end.y - start.y });
    const normal = { x: -direction.y, y: direction.x };
    return {
      start: {
        x: start.x + normal.x * offsetMm,
        y: start.y + normal.y * offsetMm
      },
      end: {
        x: end.x + normal.x * offsetMm,
        y: end.y + normal.y * offsetMm
      }
    };
  }
  function offsetPathByNormal(points, offsetMm) {
    const cleanPoints = points.filter((point, index) => index === 0 || pointDistance(points[index - 1], point) > 1e-3);
    if (cleanPoints.length <= 1 || Math.abs(offsetMm) <= 1e-3) {
      return cleanPoints.map((point) => ({ ...point }));
    }
    const offsetSegments = [];
    for (let index = 1; index < cleanPoints.length; index += 1) {
      offsetSegments.push(offsetSegmentEndpoints(cleanPoints[index - 1], cleanPoints[index], offsetMm));
    }
    const offsetPoints = [{ ...offsetSegments[0].start }];
    const miterLimitMm = Math.max(Math.abs(offsetMm) * 3, Math.abs(offsetMm) + 1);
    for (let index = 1; index < cleanPoints.length - 1; index += 1) {
      const previous = offsetSegments[index - 1];
      const next = offsetSegments[index];
      const intersection = lineIntersection(previous.start, previous.end, next.start, next.end);
      if (intersection && pointDistance(intersection, cleanPoints[index]) <= miterLimitMm) {
        addPathPoint2(offsetPoints, intersection);
        continue;
      }
      addPathPoint2(offsetPoints, previous.end);
      addPathPoint2(offsetPoints, next.start);
    }
    addPathPoint2(offsetPoints, offsetSegments[offsetSegments.length - 1].end);
    return offsetPoints;
  }
  function branchCornerRadiusForPath(points, requestedRadiusMm, lineWidthMm, laneSpacingMm) {
    const segmentLengths = points.slice(1).map((point, index) => pointDistance(points[index], point)).filter((length) => length > 1e-3);
    const shortestSegmentMm = Math.min(...segmentLengths);
    if (!Number.isFinite(shortestSegmentMm)) {
      return requestedRadiusMm;
    }
    const minStraightMm = Math.max(lineWidthMm, laneSpacingMm, 1);
    const radiusForVisibleStraight = (shortestSegmentMm - minStraightMm) / 2;
    return Math.max(0, Math.min(requestedRadiusMm, radiusForVisibleStraight));
  }
  function pairedBranchSegments(centerlinePoints, cornerRadiusMm, laneSign, lineWidthMm, laneSpacingMm, startPoint, endPoint) {
    const offsetMm = laneSign * (lineWidthMm + laneSpacingMm) / 2;
    const offsetPoints = offsetPathByNormal(centerlinePoints, offsetMm);
    if (startPoint && offsetPoints[0]) {
      offsetPoints[0] = { ...startPoint };
    }
    if (endPoint && offsetPoints[offsetPoints.length - 1]) {
      offsetPoints[offsetPoints.length - 1] = { ...endPoint };
    }
    const branchCornerRadiusMm = branchCornerRadiusForPath(
      offsetPoints,
      Math.min(cornerRadiusMm, Math.max(lineWidthMm, laneSpacingMm) * 1.2),
      lineWidthMm,
      laneSpacingMm
    );
    return segmentsFromPoints3(roundedPolyline(offsetPoints, branchCornerRadiusMm));
  }
  function temporaryParallelRecommendation(params, lineWidthMm, laneSpacingMm) {
    return {
      material: autoBoardMaterial(params),
      lineWidthMm,
      laneSpacingMm,
      virtualLineWidthMm: lineWidthMm,
      branchResistanceOhm: 1,
      equivalentResistanceOhm: 1,
      totalPowerW: 1,
      powerErrorRatio: 0,
      branchLengthMm: 1,
      branchSpacingMm: laneSpacingMm,
      score: 0
    };
  }
  function circularParallelCandidateFromBranches(params, branchSegments, rowCount, pitchMm, lineWidthMm, laneSpacingMm, useSelectedMaterial) {
    for (const segments of branchSegments) {
      validateHeaterSegmentsAvoidPadKeepouts(params, segments, lineWidthMm);
    }
    validateCircularParallelClearance(branchSegments, lineWidthMm, 0);
    const endpoints = branchSegments.map((segments) => routeEndpoints(segments));
    const temporaryRecommendation = temporaryParallelRecommendation(params, lineWidthMm, laneSpacingMm);
    const positiveSegments = radialBusSegments(params.startPad, endpoints.map((endpoint) => endpoint.first), params, temporaryRecommendation);
    const negativeSegments = radialBusSegments(params.endPad, endpoints.map((endpoint) => endpoint.last), params, temporaryRecommendation);
    validateCircularParallelClearance([...branchSegments, positiveSegments, negativeSegments], lineWidthMm, 0);
    const branchLengthsMm = branchSegments.map(
      (segments) => segments.reduce((sum, segment) => sum + pointDistance(segment.start, segment.end), 0)
    );
    const recommendation = recommendedParallelMaterialForLengths(
      params,
      branchLengthsMm,
      laneSpacingMm,
      lineWidthMm,
      laneSpacingMm,
      useSelectedMaterial
    );
    return {
      branchSegments,
      positiveSegments,
      negativeSegments,
      rowCount,
      pitchMm,
      spacingMm: laneSpacingMm,
      branchLengthMm: branchLengthsMm.reduce((sum, lengthMm) => sum + lengthMm, 0) / branchLengthsMm.length,
      branchLengthsMm,
      recommendation
    };
  }
  function buildCircularPairedParallelCandidate(params, lineWidthMm, laneSpacingMm, useSelectedMaterial = false) {
    const route = buildCircularTemplateRoute(params, lineWidthMm, laneSpacingMm);
    const startPoint = params.startPad?.point ?? params.startPoint;
    const endPoint = params.endPad?.point ?? params.endPoint;
    const branchSegments = [
      pairedBranchSegments(route.centerlinePoints, route.cornerRadiusMm, -1, lineWidthMm, laneSpacingMm, startPoint, endPoint),
      pairedBranchSegments(route.centerlinePoints, route.cornerRadiusMm, 1, lineWidthMm, laneSpacingMm, startPoint, endPoint)
    ];
    return circularParallelCandidateFromBranches(
      params,
      branchSegments,
      route.metrics.rowCount * PARALLEL_LITE_BRANCH_COUNT,
      route.metrics.pitchMm,
      lineWidthMm,
      laneSpacingMm,
      useSelectedMaterial
    );
  }
  function buildCircularParallelBranchPoints(params, branchIndex, lineWidthMm, laneSpacingMm, outerRadiusMm, rowCount, pitchMm) {
    const bounds = params.areaShape.bounds;
    const center = { x: bounds.centerX, y: bounds.centerY };
    const branchPitchMm = lineWidthMm + laneSpacingMm;
    if (rowCount < 3) {
      throw new Error("heater.error.noSpacingSolution");
    }
    const radii = Array.from({ length: rowCount }, (_, index) => outerRadiusMm - index * pitchMm);
    const innerRadius = radii[radii.length - 1];
    const channelCenterlineGapMm = Math.max(branchPitchMm, lineWidthMm + params.minSpacingMm);
    if (innerRadius <= 0) {
      throw new Error("heater.error.noSpacingSolution");
    }
    const baseStartAngle = pointAngle2(center, params.startPad?.point ?? params.startPoint);
    const baseEndAngle = pointAngle2(center, params.endPad?.point ?? params.endPoint);
    const fanoutAngle = Math.asin(Math.min(0.45, branchPitchMm / Math.max(outerRadiusMm * 2, 1e-3)));
    const laneAngleSign = branchIndex === 0 ? -1 : 1;
    const startAngle = normalizeAngleRad(baseStartAngle + laneAngleSign * fanoutAngle);
    const endAngle = normalizeAngleRad(baseEndAngle + laneAngleSign * fanoutAngle);
    const clockwiseStartToEnd = clockwiseDeltaRad2(startAngle, endAngle);
    const counterClockwiseStartToEnd = counterClockwiseDeltaRad2(startAngle, endAngle);
    const shortGapIsClockwise = clockwiseStartToEnd <= counterClockwiseStartToEnd;
    const gapMidAngle = normalizeAngleRad(shortGapIsClockwise ? startAngle + clockwiseStartToEnd / 2 : startAngle - counterClockwiseStartToEnd / 2);
    const oppositeGapAngle = normalizeAngleRad(gapMidAngle + Math.PI);
    const shortestClockwise = (from, to) => clockwiseDeltaRad2(from, to) <= counterClockwiseDeltaRad2(from, to);
    const padEntryHalfAngle = Math.min(clockwiseStartToEnd, counterClockwiseStartToEnd) / 2;
    const entryHalfAngleAt = (radiusMm, index) => index === 0 ? Math.max(padEntryHalfAngle, halfAngleForChord2(channelCenterlineGapMm, radiusMm)) : halfAngleForChord2(channelCenterlineGapMm, radiusMm);
    const channelHalfAngleAt = (radiusMm) => halfAngleForChord2(channelCenterlineGapMm, radiusMm);
    const entryStartAngle = (radiusMm, index) => normalizeAngleRad(shortGapIsClockwise ? gapMidAngle - entryHalfAngleAt(radiusMm, index) : gapMidAngle + entryHalfAngleAt(radiusMm, index));
    const entryEndAngle = (radiusMm, index) => normalizeAngleRad(shortGapIsClockwise ? gapMidAngle + entryHalfAngleAt(radiusMm, index) : gapMidAngle - entryHalfAngleAt(radiusMm, index));
    const topStartAngle = (radiusMm) => normalizeAngleRad(shortGapIsClockwise ? oppositeGapAngle + channelHalfAngleAt(radiusMm) : oppositeGapAngle - channelHalfAngleAt(radiusMm));
    const topEndAngle = (radiusMm) => normalizeAngleRad(shortGapIsClockwise ? oppositeGapAngle - channelHalfAngleAt(radiusMm) : oppositeGapAngle + channelHalfAngleAt(radiusMm));
    const points = [];
    const firstEntryStartAngle = entryStartAngle(radii[0], 0);
    const firstEntryEndAngle = entryEndAngle(radii[0], 0);
    addPathPoint2(points, polarPoint2(center, radii[0], startAngle));
    appendArcPoints2(points, center, radii[0], startAngle, firstEntryStartAngle, shortestClockwise(startAngle, firstEntryStartAngle));
    let currentAngle = firstEntryStartAngle;
    let targetAngle = topStartAngle(radii[0], 0);
    let currentAngleAt = entryStartAngle;
    let targetAngleAt = topStartAngle;
    let currentClockwise = shortestClockwise(currentAngle, targetAngle);
    for (let index = 0; index < radii.length; index += 1) {
      appendArcPoints2(points, center, radii[index], currentAngle, targetAngle, currentClockwise);
      if (index < radii.length - 1) {
        const nextRadius = radii[index + 1];
        addPathPoint2(points, polarPoint2(center, nextRadius, targetAngleAt(nextRadius, index + 1)));
        [currentAngleAt, targetAngleAt] = [targetAngleAt, currentAngleAt];
        currentAngle = currentAngleAt(nextRadius, index + 1);
        targetAngle = targetAngleAt(nextRadius, index + 1);
        currentClockwise = !currentClockwise;
      }
    }
    const startBridgeAngle = topStartAngle(innerRadius, radii.length - 1);
    const endBridgeAngle = topEndAngle(innerRadius, radii.length - 1);
    appendArcPoints2(points, center, innerRadius, targetAngle, startBridgeAngle, shortestClockwise(targetAngle, startBridgeAngle));
    appendArcPoints2(points, center, innerRadius, startBridgeAngle, endBridgeAngle, !shortestClockwise(startBridgeAngle, endBridgeAngle));
    currentAngle = endBridgeAngle;
    targetAngle = entryEndAngle(innerRadius, radii.length - 1);
    currentAngleAt = topEndAngle;
    targetAngleAt = entryEndAngle;
    currentClockwise = shortestClockwise(currentAngle, targetAngle);
    for (let index = radii.length - 1; index >= 0; index -= 1) {
      appendArcPoints2(points, center, radii[index], currentAngle, targetAngle, currentClockwise);
      if (index > 0) {
        const nextRadius = radii[index - 1];
        addPathPoint2(points, polarPoint2(center, nextRadius, targetAngleAt(nextRadius, index - 1)));
        [currentAngleAt, targetAngleAt] = [targetAngleAt, currentAngleAt];
        currentAngle = currentAngleAt(nextRadius, index - 1);
        targetAngle = targetAngleAt(nextRadius, index - 1);
        currentClockwise = !currentClockwise;
      }
    }
    appendArcPoints2(points, center, radii[0], firstEntryEndAngle, endAngle, shortestClockwise(firstEntryEndAngle, endAngle));
    return points;
  }
  function segmentsShareEndpoint(first, second) {
    return pointDistance(first.start, second.start) <= 1e-3 || pointDistance(first.start, second.end) <= 1e-3 || pointDistance(first.end, second.start) <= 1e-3 || pointDistance(first.end, second.end) <= 1e-3;
  }
  function segmentsShareConnectionNode(first, second, nodeRadiusMm) {
    if (first.role !== "lead" && second.role !== "lead") {
      return false;
    }
    return pointDistance(first.start, second.start) <= nodeRadiusMm || pointDistance(first.start, second.end) <= nodeRadiusMm || pointDistance(first.end, second.start) <= nodeRadiusMm || pointDistance(first.end, second.end) <= nodeRadiusMm;
  }
  function validateCircularParallelClearance(branches, lineWidthMm, minSpacingMm) {
    const minCenterlineDistance = lineWidthMm + minSpacingMm;
    const clearanceToleranceMm = Math.min(0.05, Math.max(5e-3, minSpacingMm * 0.1));
    for (let firstIndex = 0; firstIndex < branches.length; firstIndex += 1) {
      for (let secondIndex = firstIndex + 1; secondIndex < branches.length; secondIndex += 1) {
        for (const first of branches[firstIndex]) {
          for (const second of branches[secondIndex]) {
            if (segmentsShareEndpoint(first, second)) {
              continue;
            }
            if (segmentsShareConnectionNode(first, second, minCenterlineDistance)) {
              continue;
            }
            if (segmentDistanceForClearance(first, second) + clearanceToleranceMm < minCenterlineDistance) {
              throw new Error("heater.error.noSpacingSolution");
            }
          }
        }
      }
    }
  }
  function validateRectangularParallelBusClearance(branchSegments, busSegments, lineWidthMm, minSpacingMm) {
    const minCenterlineDistance = lineWidthMm + minSpacingMm;
    const clearanceToleranceMm = Math.min(0.05, Math.max(5e-3, minSpacingMm * 0.1));
    for (const bus of busSegments) {
      for (const busSegment of bus) {
        for (const branch of branchSegments) {
          for (const branchSegment of branch) {
            if (segmentsShareConnectionNode(busSegment, branchSegment, minCenterlineDistance)) {
              continue;
            }
            if (segmentDistanceForClearance(busSegment, branchSegment) + clearanceToleranceMm < minCenterlineDistance) {
              throw new Error("heater.error.noSpacingSolution");
            }
          }
        }
      }
    }
    for (let firstIndex = 0; firstIndex < busSegments.length; firstIndex += 1) {
      for (let secondIndex = firstIndex + 1; secondIndex < busSegments.length; secondIndex += 1) {
        for (const first of busSegments[firstIndex]) {
          for (const second of busSegments[secondIndex]) {
            if (segmentsShareEndpoint(first, second) || segmentsShareConnectionNode(first, second, minCenterlineDistance)) {
              continue;
            }
            if (segmentDistanceForClearance(first, second) + clearanceToleranceMm < minCenterlineDistance) {
              throw new Error("heater.error.noSpacingSolution");
            }
          }
        }
      }
    }
  }
  function circularBranchRouteFromSegments(params, segments, rowCount, pitchMm, lineWidthMm, laneSpacingMm) {
    const lengthMm = segments.reduce((sum, segment) => sum + pointDistance(segment.start, segment.end), 0);
    const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
    const areaMm2 = Math.max(params.areaShape.bounds.width * params.areaShape.bounds.height, 1e-3);
    const metrics = {
      areaWidthMm: params.areaShape.bounds.width,
      areaHeightMm: params.areaShape.bounds.height,
      usableWidthMm: params.areaShape.bounds.width,
      usableHeightMm: params.areaShape.bounds.height,
      heatingAreaMm2: areaMm2,
      rowCount,
      orientation: "horizontal",
      pitchMm,
      spacingMm: laneSpacingMm,
      centerLineSpacingMm: pitchMm,
      wireSpacingMm: laneSpacingMm,
      safeMarginMm: params.marginMm,
      targetResistanceOhm,
      sopRatio: 0,
      theoreticalLengthMm: lengthMm,
      actualLineWidthMm: lineWidthMm,
      longestSegmentMm: segments.reduce((longest, segment) => Math.max(longest, pointDistance(segment.start, segment.end)), 0),
      singleLayerHeaterLengthMm: lengthMm,
      singleLayerLeadLengthMm: 0,
      singleLayerLengthMm: lengthMm,
      totalLengthMm: lengthMm,
      fillRate: Math.min(1, lengthMm * lineWidthMm / areaMm2),
      targetLengthMm: lengthMm
    };
    const spacingOption = {
      orientation: "horizontal",
      count: rowCount,
      pitchMm,
      spacingMm: laneSpacingMm,
      targetLengthMm: lengthMm,
      estimatedLengthMm: lengthMm,
      estimatedResistanceOhm: targetResistanceOhm,
      estimatedPowerW: params.targetPowerW,
      powerErrorRatio: 0,
      leadLengthMm: 0,
      valid: laneSpacingMm > 0,
      warnings: ["heater.warning.arcApproximation"]
    };
    return {
      segments,
      topLayerSegments: segments,
      bottomLayerSegments: [],
      metrics,
      spacingOption,
      warnings: ["heater.warning.arcApproximation"]
    };
  }
  function buildCircularParallelCandidate(params, lineWidthMm, laneSpacingMm, useSelectedMaterial = false) {
    try {
      return buildCircularPairedParallelCandidate(params, lineWidthMm, laneSpacingMm, useSelectedMaterial);
    } catch {
    }
    const minCenterDistanceMm = lineWidthMm + params.minSpacingMm;
    const branchPitchMm = lineWidthMm + laneSpacingMm;
    const radialBandGapMm = Math.max(minCenterDistanceMm, laneSpacingMm, 0.8);
    const center = { x: params.areaShape.bounds.centerX, y: params.areaShape.bounds.centerY };
    const outerLimitMm = circularTemplateOuterRadius(params, lineWidthMm);
    const startPadRadius = pointDistance(center, params.startPad?.point ?? params.startPoint);
    const endPadRadius = pointDistance(center, params.endPad?.point ?? params.endPoint);
    const outerRadiusMm = Math.min(outerLimitMm, Math.max(startPadRadius, endPadRadius));
    if (outerRadiusMm <= branchPitchMm * 4) {
      throw new Error("heater.error.noSpacingSolution");
    }
    let best;
    const minInnerRadiusMm = Math.max(branchPitchMm * 1.5, minCenterDistanceMm * 3);
    for (let outerRowCount = 5; outerRowCount <= 11; outerRowCount += 2) {
      for (let innerRowCount = 3; innerRowCount <= 9; innerRowCount += 2) {
        const outerBandDepthMm = (outerRowCount - 1) * branchPitchMm;
        const innerOuterRadiusMm = outerRadiusMm - outerBandDepthMm - radialBandGapMm;
        if (innerOuterRadiusMm <= branchPitchMm * 3) {
          continue;
        }
        const innerRadiusMm = innerOuterRadiusMm - (innerRowCount - 1) * branchPitchMm;
        if (innerRadiusMm < minInnerRadiusMm) {
          continue;
        }
        const branchPoints = [
          buildCircularParallelBranchPoints(params, 0, lineWidthMm, laneSpacingMm, outerRadiusMm, outerRowCount, branchPitchMm),
          buildCircularParallelBranchPoints(params, 1, lineWidthMm, laneSpacingMm, innerOuterRadiusMm, innerRowCount, branchPitchMm)
        ];
        const branchSegments = branchPoints.map((points) => segmentsFromPoints3(points));
        const candidate = circularParallelCandidateFromBranches(
          params,
          branchSegments,
          outerRowCount + innerRowCount,
          branchPitchMm,
          lineWidthMm,
          laneSpacingMm,
          useSelectedMaterial
        );
        if (!best || candidate.recommendation.score < best.recommendation.score) {
          best = candidate;
        }
      }
    }
    if (!best) {
      throw new Error("heater.error.noSpacingSolution");
    }
    return best;
  }
  function buildParallelLiteResult(params, netName, useSelectedMaterial = false, fixedLineWidthMm) {
    if (!params.startPad || !params.endPad) {
      throw new Error(t("heater.error.needTwoPads"));
    }
    if (params.traceShapeMode === "circular") {
      let bestCandidate;
      for (const lineWidthMm of parallelLineWidthCandidates(params)) {
        for (const laneSpacingMm of parallelLaneSpacingCandidates(params, lineWidthMm)) {
          try {
            const candidate = buildCircularParallelCandidate(params, lineWidthMm, laneSpacingMm, useSelectedMaterial);
            if (!bestCandidate || candidate.recommendation.score < bestCandidate.recommendation.score) {
              bestCandidate = candidate;
            }
          } catch {
          }
        }
      }
      if (!bestCandidate) {
        throw new Error("heater.error.noSpacingSolution");
      }
      const recommendation2 = bestCandidate.recommendation;
      const recommendedParams2 = {
        ...params,
        lineWidthMode: "fixed",
        lineWidthMm: recommendation2.lineWidthMm,
        spacingMode: "manual",
        manualSpacingMm: recommendation2.laneSpacingMm,
        materialPreset: recommendation2.material.preset,
        materialThicknessMm: recommendation2.material.thicknessMm,
        materialResistivity: recommendation2.material.resistivity
      };
      const groups2 = [];
      const branches2 = [];
      for (let index = 0; index < bestCandidate.branchSegments.length; index += 1) {
        const branchId = `parallel-lite-${index + 1}`;
        const branchSegments = bestCandidate.branchSegments[index];
        const branchLengthMm = bestCandidate.branchLengthsMm[index];
        const branchResistanceOhm = resistanceFromGeometry(
          branchLengthMm,
          recommendation2.lineWidthMm,
          recommendation2.material.thicknessMm,
          recommendation2.material.resistivity,
          params.groupCount
        ) / (params.doubleLayer ? 2 : 1);
        const branchCurrentA = params.voltageV / Math.max(branchResistanceOhm, 1e-3);
        const branchParams = {
          ...recommendedParams2,
          targetPowerW: params.targetPowerW / PARALLEL_LITE_BRANCH_COUNT
        };
        const branchRoute = circularBranchRouteFromSegments(
          branchParams,
          branchSegments,
          Math.round(bestCandidate.rowCount / PARALLEL_LITE_BRANCH_COUNT),
          bestCandidate.pitchMm,
          recommendation2.lineWidthMm,
          recommendation2.laneSpacingMm
        );
        groups2.push({
          id: branchId,
          kind: "branch-serpentine",
          branchId,
          netName,
          lineWidthMm: recommendation2.lineWidthMm,
          segments: branchSegments
        });
        branches2.push({
          id: branchId,
          route: branchRoute,
          params: branchParams,
          resistanceOhm: branchResistanceOhm,
          currentA: branchCurrentA,
          powerW: params.voltageV * branchCurrentA
        });
      }
      const positiveSegments2 = bestCandidate.positiveSegments;
      const negativeSegments2 = bestCandidate.negativeSegments;
      const allCircularSegments = [
        ...bestCandidate.branchSegments,
        positiveSegments2,
        negativeSegments2
      ];
      validateCircularParallelClearance(allCircularSegments, recommendation2.lineWidthMm, 0);
      groups2.push(
        {
          id: "parallel-lite-positive-busbar",
          kind: "positive-busbar",
          netName,
          lineWidthMm: recommendation2.lineWidthMm,
          segments: positiveSegments2
        },
        {
          id: "parallel-lite-negative-busbar",
          kind: "negative-busbar",
          netName,
          lineWidthMm: recommendation2.lineWidthMm,
          segments: negativeSegments2
        }
      );
      const output2 = {
        groups: groups2,
        allSegments: groups2.flatMap((group) => group.segments),
        warnings: ["heater.warning.arcApproximation"]
      };
      const conductance2 = branches2.reduce((sum, branch) => sum + 1 / Math.max(branch.resistanceOhm, 1e-3), 0);
      const equivalentResistanceOhm2 = 1 / Math.max(conductance2, 1e-3);
      const totalCurrentA2 = params.voltageV / equivalentResistanceOhm2;
      const totalPowerW2 = params.voltageV * totalCurrentA2;
      return {
        output: output2,
        branches: branches2,
        recommendation: recommendation2,
        equivalentResistanceOhm: equivalentResistanceOhm2,
        totalCurrentA: totalCurrentA2,
        totalPowerW: totalPowerW2,
        powerErrorRatio: (totalPowerW2 - params.targetPowerW) / params.targetPowerW
      };
    }
    const template = chooseParallelLiteTemplate(params, useSelectedMaterial, fixedLineWidthMm);
    const recommendation = template.recommendation;
    const recommendedParams = {
      ...params,
      lineWidthMode: "fixed",
      lineWidthMm: recommendation.lineWidthMm,
      spacingMode: "manual",
      manualSpacingMm: recommendation.laneSpacingMm,
      materialPreset: recommendation.material.preset,
      materialThicknessMm: recommendation.material.thicknessMm,
      materialResistivity: recommendation.material.resistivity
    };
    const groups = [];
    const branches = [];
    const branchSegmentSets = [];
    const positiveEndpoints = [];
    const negativeEndpoints = [];
    for (let index = 0; index < PARALLEL_LITE_BRANCH_COUNT; index += 1) {
      const branchId = `parallel-lite-${index + 1}`;
      const branchParams = {
        ...recommendedParams,
        targetPowerW: params.targetPowerW / PARALLEL_LITE_BRANCH_COUNT
      };
      const route = template.route;
      const laneSign = index === 0 ? -1 : 1;
      const branchSegments = pairedBranchSegments(
        route.centerlinePoints,
        route.cornerRadiusMm,
        laneSign,
        recommendation.lineWidthMm,
        recommendation.laneSpacingMm
      );
      validateHeaterSegmentsAvoidPadKeepouts(params, branchSegments, recommendation.lineWidthMm);
      branchSegmentSets.push(branchSegments);
      const endpoints = routeEndpoints(branchSegments);
      positiveEndpoints.push(endpoints.first);
      negativeEndpoints.push(endpoints.last);
      const branchResistanceOhm = recommendation.branchResistanceOhm;
      const branchCurrentA = params.voltageV / Math.max(branchResistanceOhm, 1e-3);
      groups.push({
        id: branchId,
        kind: "branch-serpentine",
        branchId,
        netName,
        lineWidthMm: recommendation.lineWidthMm,
        segments: branchSegments
      });
      branches.push({
        id: branchId,
        route,
        params: branchParams,
        resistanceOhm: branchResistanceOhm,
        currentA: branchCurrentA,
        powerW: params.voltageV * branchCurrentA
      });
    }
    const positiveSegments = orthogonalBusSegments(params.startPad, positiveEndpoints, 1, params, recommendation, template.route.entrySide);
    const negativeSegments = orthogonalBusSegments(params.endPad, negativeEndpoints, 2, params, recommendation, template.route.entrySide);
    validateRectangularParallelBusClearance(
      branchSegmentSets,
      [positiveSegments, negativeSegments],
      recommendation.lineWidthMm,
      0
    );
    groups.push(
      {
        id: "parallel-lite-positive-busbar",
        kind: "positive-busbar",
        netName,
        lineWidthMm: recommendation.lineWidthMm,
        segments: positiveSegments
      },
      {
        id: "parallel-lite-negative-busbar",
        kind: "negative-busbar",
        netName,
        lineWidthMm: recommendation.lineWidthMm,
        segments: negativeSegments
      }
    );
    const output = {
      groups,
      allSegments: groups.flatMap((group) => group.segments),
      warnings: []
    };
    const conductance = branches.reduce((sum, branch) => sum + 1 / Math.max(branch.resistanceOhm, 1e-3), 0);
    const equivalentResistanceOhm = 1 / Math.max(conductance, 1e-3);
    const totalCurrentA = params.voltageV / equivalentResistanceOhm;
    const totalPowerW = params.voltageV * totalCurrentA;
    return {
      output,
      branches,
      recommendation,
      equivalentResistanceOhm,
      totalCurrentA,
      totalPowerW,
      powerErrorRatio: (totalPowerW - params.targetPowerW) / params.targetPowerW
    };
  }
  function _cachedParallelLiteResult(params, netName, useSelectedMaterial = false, fixedLineWidthMm) {
    const fixedWidthKey = fixedLineWidthMm && fixedLineWidthMm > 0 ? `:fixedWidth${round(fixedLineWidthMm, 3)}` : "";
    const key = `${useSelectedMaterial ? "selected" : "auto"}${fixedWidthKey}:${netName}:${paramsCacheKey(params)}`;
    const cached = parallelLiteResultCache.get(key);
    if (cached) {
      return cached;
    }
    const result = buildParallelLiteResult(params, netName, useSelectedMaterial, fixedLineWidthMm);
    parallelLiteResultCache.set(key, result);
    if (parallelLiteResultCache.size > RESULT_CACHE_LIMIT) {
      const oldestKey = parallelLiteResultCache.keys().next().value;
      if (oldestKey !== void 0) {
        parallelLiteResultCache.delete(oldestKey);
      }
    }
    return result;
  }
  function outputForNet(output, netName) {
    const groups = output.groups.map((group) => ({
      ...group,
      netName,
      segments: group.segments.map((segment) => ({
        ...segment,
        start: { ...segment.start },
        end: { ...segment.end }
      }))
    }));
    return {
      ...output,
      groups,
      allSegments: groups.flatMap((group) => group.segments)
    };
  }
  function setStatus(issues) {
    const pill = document.getElementById("statusPill");
    if (!pill) {
      return;
    }
    pill.className = "status-pill";
    if (issues.some((issue) => issue.level === "error")) {
      pill.classList.add("error");
      pill.textContent = t("heater.status.error");
    } else if (issues.some((issue) => issue.level === "warning")) {
      pill.classList.add("warn");
      pill.textContent = t("heater.status.warning");
    } else {
      pill.classList.add("good");
      pill.textContent = t("heater.status.valid");
    }
  }
  function setStaleStatus() {
    const pill = document.getElementById("statusPill");
    if (!pill) {
      return;
    }
    pill.className = "status-pill";
    pill.textContent = t("heater.status.stale");
  }
  function canCreateBoardSetup(params) {
    const hasBoardSize = params.traceShapeMode === "circular" ? circleDiameterValue(params.area) > 0 : numberValue("boardWidthMm", Math.abs(params.area.x2 - params.area.x1)) > 0 && numberValue("boardHeightMm", Math.abs(params.area.y2 - params.area.y1)) > 0;
    return params.voltageV > 0 && params.targetPowerW > 0 && params.lineWidthMm > 0 && hasBoardSize && params.materialThicknessMm > 0 && params.materialResistivity > 0;
  }
  function updateAutoBoardSummary(params = currentParams) {
    const summary = optionalElement("autoBoardSummary");
    if (!summary) {
      return;
    }
    const bounds = params.areaShape?.bounds;
    if (bounds && params.areaShape.source === "selected" && params.startPad && params.endPad) {
      summary.textContent = t(
        "heater.autoBoard.summaryReady",
        formatNumber(bounds.width, 2),
        formatNumber(bounds.height, 2),
        formatNumber(params.startPad.diameterMm ?? autoBoardPadDiameterInputMm(params.lineWidthMm), 2)
      );
      return;
    }
    summary.textContent = t("heater.autoBoard.summaryIdle");
  }
  function markAutoBoardSummaryStale() {
    const summary = optionalElement("autoBoardSummary");
    if (summary) {
      summary.textContent = t("heater.autoBoard.summaryStale");
    }
  }
  function updateMaterialComparisonVisibility() {
    const buttonElement = optionalButton("compareMaterials");
    if (!buttonElement) {
      return;
    }
    const visible = traceShapeModeValue() !== "gridExpansion" && isAutoMaterialRecommendationSelected();
    buttonElement.hidden = !visible;
    buttonElement.disabled = !visible || busy || calculationBusy || lastMaterialComparison.length === 0;
  }
  function updateButtons() {
    const isBusy = busy || calculationBusy;
    button("generateRoute").disabled = isBusy;
    button("clearGenerated").disabled = isBusy || generatedIds.length === 0;
    button("calculateResult").disabled = isBusy;
    updateMaterialComparisonVisibility();
    for (const id of ["calculateResult", "generateRoute", "clearGenerated"]) {
      button(id).classList.toggle("loading", activeLoadingButtonId === id);
    }
    optionalButton("pickAreaA")?.toggleAttribute("disabled", isBusy);
    optionalButton("pickAreaB")?.toggleAttribute("disabled", isBusy);
    optionalButton("pickStart")?.toggleAttribute("disabled", isBusy);
    optionalButton("pickEnd")?.toggleAttribute("disabled", isBusy);
  }
  function updateSpacingMode() {
    if (traceShapeModeValue() === "gridExpansion") {
      input("manualSpacingMm").readOnly = gridCalcModeValue() !== "fixSpacing";
      return;
    }
    const mode = document.querySelector('input[name="spacingMode"]:checked')?.value;
    const manual = mode === "manual";
    input("manualSpacingMm").readOnly = !manual;
  }
  function isResistancePriorityMode(params) {
    return params.optimizationMode === "resistance" || params.optimizationMode === "power";
  }
  function _parallelResultImprovesResistance(singleLine, parallel) {
    const targetResistanceOhm = singleLine.electrical.targetResistanceOhm;
    const singleError = Math.abs(singleLine.electrical.equivalentResistanceOhm - targetResistanceOhm) / Math.max(targetResistanceOhm, 1e-3);
    const parallelError = Math.abs(parallel.equivalentResistanceOhm - targetResistanceOhm) / Math.max(targetResistanceOhm, 1e-3);
    const singlePowerError = Math.abs(singleLine.electrical.powerErrorRatio);
    const parallelPowerError = Math.abs(parallel.powerErrorRatio);
    return parallelError + PARALLEL_RESULT_IMPROVEMENT_EPSILON < singleError || parallelPowerError + PARALLEL_RESULT_IMPROVEMENT_EPSILON < singlePowerError;
  }
  function tryParallelLiteFallback(calculation) {
    if (calculation.params.traceShapeMode === "circular" || calculation.params.traceShapeMode === "gridExpansion") {
      return false;
    }
    if (Math.abs(calculation.electrical.powerErrorRatio) <= SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO) {
      return false;
    }
    try {
      const parallel = _cachedParallelLiteResult(
        calculation.params,
        calculation.params.netName,
        true
      );
      if (!_parallelResultImprovesResistance(calculation, parallel)) {
        return false;
      }
      lastParallelLiteResult = parallel;
      return true;
    } catch (error) {
      debugError2("refresh.areaParallelFallbackRejected", error);
      return false;
    }
  }
  function renderResolvedCalculation(calculation) {
    if (calculation && calculation.params.traceShapeMode !== "gridExpansion" && lastParallelLiteResult) {
      renderParallelLiteResult(lastParallelLiteResult, calculation.params);
      return;
    }
    if (calculation && setupModeValue() !== "auto" && tryParallelLiteFallback(calculation) && lastParallelLiteResult) {
      renderParallelLiteResult(lastParallelLiteResult, calculation.params);
      return;
    }
    renderCalculation(calculation);
  }
  function updateLineWidthMode() {
    if (traceShapeModeValue() === "gridExpansion") {
      const fixedWidth = gridCalcModeValue() === "fixWidth";
      select("lineWidthMode").value = fixedWidth ? "fixed" : "auto";
      input("lineWidthMm").readOnly = !fixedWidth;
      return;
    }
    const mode = select("lineWidthMode").value;
    if (mode !== "fixed" && mode !== "auto") {
      select("lineWidthMode").value = "auto";
    }
    input("lineWidthMm").readOnly = true;
  }
  function updateOptimizationMode() {
    syncOptimizationModeAvailability();
    if (traceShapeModeValue() === "gridExpansion") {
      input("autoMaterialRecommend").checked = false;
      input("autoMaterialRecommend").disabled = true;
    } else {
      input("autoMaterialRecommend").disabled = busy;
    }
    select("materialPreset").disabled = busy || isAutoMaterialRecommendationSelected();
    select("lineWidthMode").disabled = true;
  }
  function updateSetupModeControls() {
    const autoMode = setupModeValue() === "auto";
    const circularMode = traceShapeModeValue() === "circular";
    const gridExpansionMode = traceShapeModeValue() === "gridExpansion";
    const existingMode = !autoMode;
    document.body.classList.toggle("grid-expansion-active", gridExpansionMode);
    if (gridExpansionMode && (select("terminalSide").value === "diagonal" || select("terminalSide").value === "sameSide")) {
      select("terminalSide").value = "bottom";
    }
    const customPads = existingMode && input("customPadPositions").checked;
    document.querySelector(".placement-section").hidden = !existingMode;
    input("customPadPositions").disabled = busy || !existingMode;
    input("ntcEnabled").disabled = busy || !existingMode;
    select("terminalSide").disabled = busy || customPads;
    input("autoPadDiameterMm").disabled = busy || customPads;
    input("autoMaterialRecommend").closest(".auto-material-toggle")?.toggleAttribute("hidden", gridExpansionMode);
    for (const value of ["diagonal", "sameSide"]) {
      const option = select("terminalSide").querySelector(`option[value="${value}"]`);
      if (option) {
        option.hidden = gridExpansionMode;
        option.disabled = gridExpansionMode;
      }
    }
    document.querySelectorAll(".grid-expansion-calc-block").forEach((element) => {
      element.hidden = !gridExpansionMode;
    });
    document.querySelectorAll(".spacing-mode-control").forEach((element) => {
      element.hidden = gridExpansionMode;
    });
    document.querySelectorAll(".line-width-field").forEach((element) => {
      element.hidden = !gridExpansionMode;
    });
    document.querySelectorAll(".circle-radius-field").forEach((element) => {
      element.hidden = !circularMode;
    });
    const boardWidthField = input("boardWidthMm").closest(".field");
    const boardHeightField = input("boardHeightMm").closest(".field");
    if (boardWidthField) {
      boardWidthField.hidden = existingMode || circularMode;
    }
    if (boardHeightField) {
      boardHeightField.hidden = existingMode || circularMode;
    }
    input("boardWidthMm").readOnly = existingMode;
    input("boardHeightMm").readOnly = existingMode;
    input("circleRadiusMm").readOnly = existingMode;
  }
  function updateMaterialReadonly() {
    const preset = select("materialPreset").value;
    const material = MATERIALS[preset];
    const readonly = isAutoMaterialRecommendationSelected() || (material?.readonly ?? false);
    input("materialThicknessMm").readOnly = false;
    input("materialResistivity").readOnly = readonly;
  }
  function applyMaterialPreset() {
    const preset = select("materialPreset").value;
    const material = MATERIALS[preset];
    if (!material || preset === "custom") {
      updateMaterialReadonly();
      return;
    }
    setNumber("materialResistivity", material.resistivity);
    updateMaterialReadonly();
  }
  function setParameterInputsDisabled(disabled) {
    document.querySelectorAll("input, select").forEach((element) => {
      element.disabled = disabled;
    });
  }
  function restoreParameterInputState() {
    setParameterInputsDisabled(false);
    updateSpacingMode();
    updateMaterialReadonly();
    updateOptimizationMode();
    updateLineWidthMode();
    updateSetupModeControls();
    currentTraceShapeAvailability = updateTraceShapeOptions(collectParams());
  }
  async function handleSetupModeChange() {
    if (setupModeValue() !== "existing" || existingBoardLoadInProgress) {
      return;
    }
    existingBoardLoadInProgress = true;
    try {
      await withBusy(async () => {
        if (setupModeValue() === "existing") {
          await loadBoardAndPadsFromCanvas(true);
        }
      }, "loadExistingBoard");
    } finally {
      existingBoardLoadInProgress = false;
    }
  }
  function handleParameterInputChange(element) {
    if (busy) {
      return;
    }
    cancelScheduledCalculationRefresh();
    lastRefreshCache = void 0;
    currentTraceShapeAvailability = void 0;
    lastMaterialComparison = [];
    if (element.id === "materialPreset") {
      input("autoMaterialRecommend").checked = false;
      materialPresetManuallySelected = true;
      applyMaterialPreset();
    }
    if (element.id === "autoMaterialRecommend") {
      materialPresetManuallySelected = !isAutoMaterialRecommendationSelected();
      if (!isAutoMaterialRecommendationSelected()) {
        applyMaterialPreset();
      }
      updateMaterialReadonly();
    }
    if (element.id === "voltageV" || element.id === "targetPowerW") {
      updateTargetResistancePreview();
    }
    if (["materialPreset", "autoMaterialRecommend", "voltageV", "targetPowerW", "terminalSide", "autoPadDiameterMm", "boardWidthMm", "boardHeightMm", "circleRadiusMm"].includes(element.id) || ["customPadPositions", "ntcEnabled"].includes(element.id) || ["setupMode", "traceShapeMode"].includes(element.getAttribute("name") ?? "")) {
      markAutoBoardSummaryStale();
    }
    if (element.getAttribute("name") === "setupMode" || ["customPadPositions", "ntcEnabled"].includes(element.id)) {
      void handleSetupModeChange();
    }
    updateSpacingMode();
    updateOptimizationMode();
    updateLineWidthMode();
    updateSetupModeControls();
    if (["boardWidthMm", "boardHeightMm"].includes(element.id)) {
      traceShapeAvailabilityCache.clear();
      currentTraceShapeAvailability = updateTraceShapeOptions(collectParams());
    }
    setStaleStatus();
    updateButtons();
  }
  function calculateSingleLineResult(params, baseIssues, routeParams = params) {
    if (setupModeValue() === "existing" && usesFreeEndpointPadMode()) {
      const planned = planExistingFreeEndpointPads(routeParams, routeParams.lineWidthMm);
      return calculateSingleLineResultFromRoute(planned.params, baseIssues, planned.route);
    }
    const route = timedSync("refresh.generateHeaterRoute", () => generateHeaterRoute(routeParams));
    return calculateSingleLineResultFromRoute(params, baseIssues, route);
  }
  function calculateSingleLineResultFromRoute(params, baseIssues, route) {
    const issues = [...baseIssues];
    debugLog2("refresh.route", {
      segments: route.segments.length,
      totalLengthMm: round(route.metrics.totalLengthMm, 3),
      actualLineWidthMm: round(route.metrics.actualLineWidthMm, 3),
      powerErrorRatio: round(route.spacingOption.powerErrorRatio, 4)
    });
    for (const warningKey of route.warnings) {
      issues.push({ messageKey: warningKey, level: "warning" });
    }
    if (route.metrics.longestSegmentMm > 150) {
      issues.push({
        messageKey: "heater.warning.segmentTooLong",
        level: "warning",
        args: [formatNumber(route.metrics.longestSegmentMm, 1)]
      });
    }
    if (params.productType === "pi" && (route.metrics.actualLineWidthMm < 0.25 || route.metrics.actualLineWidthMm > 3)) {
      issues.push({ messageKey: "heater.warning.piWidthRange", level: "warning" });
    }
    if (params.productType === "silicone" && (route.metrics.actualLineWidthMm < 1.3 || route.metrics.actualLineWidthMm > 3)) {
      issues.push({ messageKey: "heater.warning.siliconeWidthRange", level: "warning" });
    }
    const widthSpacingRatio = route.metrics.actualLineWidthMm / Math.max(route.metrics.wireSpacingMm, 1e-3);
    if (widthSpacingRatio < 1.05 || widthSpacingRatio > 1.4) {
      issues.push({ messageKey: "heater.warning.widthSpacingRatio", level: "warning" });
    }
    const firstElectrical = timedSync("refresh.calculateElectrical.first", () => calculateElectrical(params, route, params.ambientTemperatureC));
    const thermal = timedSync("refresh.calculateThermal", () => calculateThermal(params, route, firstElectrical.powerW));
    const electrical = timedSync("refresh.calculateElectrical.thermal", () => calculateElectrical(params, route, thermal.workingTemperatureC));
    if (Math.abs(electrical.powerErrorRatio) > 0.1) {
      issues.push({
        messageKey: "heater.warning.powerDeviation",
        level: "warning",
        args: [formatNumber(electrical.powerErrorRatio * 100, 1)]
      });
    }
    if (thermal.temperatureWarning) {
      issues.push({ messageKey: "heater.warning.temperatureHigh", level: "warning" });
    }
    if (electrical.currentDensityAmm2 > 20) {
      issues.push({ messageKey: "heater.warning.currentDensityHigh", level: "warning" });
    }
    return { params, route, electrical, thermal, issues };
  }
  function resistanceCandidateRouteParams(params, lineWidthMm) {
    const candidateParams = {
      ...params,
      lineWidthMode: "fixed",
      lineWidthMm,
      spacingMode: "auto",
      optimizationMode: "resistance"
    };
    if (candidateParams.customPadPositions || candidateParams.traceShapeMode !== "circular") {
      return candidateParams;
    }
    const bounds = candidateParams.areaShape?.bounds ?? rectToAreaShape(candidateParams.area).bounds;
    const radiusMm = Math.min(bounds.width, bounds.height) / 2;
    const center = { x: bounds.centerX, y: bounds.centerY };
    const padDiameterMm4 = autoBoardPadDiameterInputMm(lineWidthMm);
    const routeMarginMm = autoBoardRouteMarginMm2(candidateParams, candidateParams.area);
    const padCenterInsetMm = routeMarginMm + lineWidthMm / 2;
    const pitchMm = Math.max(lineWidthMm + preferredWireSpacingMm3(candidateParams, lineWidthMm), 1e-3);
    const padCenterGapMm = Math.max(
      padDiameterMm4 + pitchMm,
      padDiameterMm4 * 2,
      pitchMm
    );
    if (radiusMm - padCenterInsetMm <= padCenterGapMm / 2) {
      return candidateParams;
    }
    const padCenters = circularPadCenters(
      select("terminalSide").value,
      center,
      radiusMm,
      padCenterInsetMm,
      padCenterGapMm
    );
    const startPad = autoPadAnchor(padCenters.start, "1", candidateParams.netName, padDiameterMm4);
    const endPad = autoPadAnchor(padCenters.end, "2", candidateParams.netName, padDiameterMm4);
    return {
      ...candidateParams,
      startPoint: startPad.point,
      endPoint: endPad.point,
      startPad,
      endPad
    };
  }
  function materialParams(params, material) {
    const useCurrentMaterialValues = material.preset === params.materialPreset;
    return {
      ...params,
      materialPreset: material.preset,
      materialThicknessMm: params.materialThicknessMm,
      materialResistivity: useCurrentMaterialValues ? params.materialResistivity : material.resistivity
    };
  }
  function materialCandidatePreferenceRank(material) {
    if (material.preset === "sus304") {
      return 4;
    }
    if (material.preset === "fecral") {
      return 3;
    }
    if (material.preset === "brass") {
      return 2;
    }
    return 1;
  }
  function materialUnitResistanceRank(material) {
    return material.resistivity / Math.max(material.thicknessMm, 1e-6);
  }
  function materialCandidates(params, autoRecommend) {
    if (!autoRecommend) {
      return [{
        ...MATERIALS[params.materialPreset] ?? MATERIALS.custom,
        thicknessMm: params.materialThicknessMm,
        resistivity: params.materialResistivity
      }];
    }
    const priorityPresets = ["sus304", "fecral", "constantan", "brass"];
    const priorityMaterials = priorityPresets.map((preset) => MATERIALS[preset]).filter((material) => Boolean(material) && material.recommendedProducts.includes(params.productType));
    const prioritySet = new Set(priorityMaterials.map((material) => material.preset));
    const otherMaterials = Object.values(MATERIALS).filter((material) => material.preset !== "custom" && material.recommendedProducts.includes(params.productType)).filter((material) => !prioritySet.has(material.preset)).sort((first, second) => materialCandidatePreferenceRank(second) - materialCandidatePreferenceRank(first) || materialUnitResistanceRank(second) - materialUnitResistanceRank(first));
    return [...priorityMaterials, ...otherMaterials].map((material) => ({
      ...material,
      thicknessMm: params.materialThicknessMm
    }));
  }
  function materialFamilyRank(material) {
    if (material.preset === "sus304") {
      return 1;
    }
    if (material.preset === "fecral") {
      return 2;
    }
    if (material.preset === "brass") {
      return 3;
    }
    return 4;
  }
  function resistancePriorityLineWidthCandidates(params) {
    const range = productLineWidthRange(params);
    return RESISTANCE_PRIORITY_LINE_WIDTHS_MM.filter((width) => width >= range.min && width <= range.max);
  }
  function approximateFullRouteLengthMm(params, lineWidthMm) {
    const bounds = params.areaShape?.bounds ?? rectToAreaShape(params.area).bounds;
    if (params.traceShapeMode === "circular") {
      return approximateCircularRouteLengthMm(params, lineWidthMm);
    }
    const inset = Math.max(params.marginMm, Math.max(bounds.width, bounds.height) / 100) + lineWidthMm;
    const usableWidth = Math.max(0, bounds.width - inset * 2);
    const usableHeight = Math.max(0, bounds.height - inset * 2);
    const pitch = lineWidthMm + preferredWireSpacingMm3(params, lineWidthMm);
    const horizontalRows = Math.max(2, Math.floor(usableHeight / Math.max(pitch, 1e-3)) + 1);
    const verticalRows = Math.max(2, Math.floor(usableWidth / Math.max(pitch, 1e-3)) + 1);
    return Math.max(horizontalRows * usableWidth, verticalRows * usableHeight);
  }
  function circularSeedRecommendedMarginMm(params) {
    const bounds = params.areaShape?.bounds ?? rectToAreaShape(params.area).bounds;
    const base = Math.max(params.marginMm, Math.max(bounds.width, bounds.height) / 100);
    if (params.productType === "silicone") {
      return Math.min(5, Math.max(2.5, base));
    }
    if (params.productType === "pi") {
      return Math.min(5, Math.max(1, base));
    }
    return Math.max(0, base);
  }
  function autoBoardRouteMarginMm2(params, area) {
    const widthMm = Math.abs(area.x2 - area.x1);
    const heightMm = Math.abs(area.y2 - area.y1);
    const base = Math.max(params.marginMm, Math.max(widthMm, heightMm) / 100);
    if (params.productType === "silicone") {
      return Math.min(5, Math.max(2.5, base));
    }
    if (params.productType === "pi") {
      return Math.min(5, Math.max(1, base));
    }
    return Math.max(0, base);
  }
  function circularSeedRadiusInsideShape(shape, center, angleRad, insetMm) {
    const rayEnd = {
      x: center.x + Math.cos(angleRad) * Math.max(shape.bounds.width, shape.bounds.height) * 2,
      y: center.y + Math.sin(angleRad) * Math.max(shape.bounds.width, shape.bounds.height) * 2
    };
    let nearest = Number.POSITIVE_INFINITY;
    for (const ring of shape.rings) {
      for (let index = 1; index < ring.length; index += 1) {
        const start = ring[index - 1];
        const end = ring[index];
        const dx = rayEnd.x - center.x;
        const dy = rayEnd.y - center.y;
        const ex = end.x - start.x;
        const ey = end.y - start.y;
        const denominator = dx * ey - dy * ex;
        if (Math.abs(denominator) <= 1e-6) {
          continue;
        }
        const qx = start.x - center.x;
        const qy = start.y - center.y;
        const t2 = (qx * ey - qy * ex) / denominator;
        const u = (qx * dy - qy * dx) / denominator;
        if (t2 > 1e-6 && u >= -1e-6 && u <= 1.000001) {
          nearest = Math.min(nearest, t2 * Math.hypot(dx, dy));
        }
      }
    }
    return Math.max(0, nearest - insetMm);
  }
  function circularSeedOuterRadius(shape, center, insetMm) {
    let radius = Number.POSITIVE_INFINITY;
    const samples = 96;
    for (let index = 0; index < samples; index += 1) {
      radius = Math.min(radius, circularSeedRadiusInsideShape(shape, center, Math.PI * 2 * index / samples, insetMm));
    }
    return Number.isFinite(radius) ? radius : 0;
  }
  function circularSeedNearestSide(bounds, point) {
    const distances = [
      { side: "left", value: Math.abs(point.x - bounds.left) },
      { side: "right", value: Math.abs(point.x - bounds.right) },
      { side: "top", value: Math.abs(point.y - bounds.top) },
      { side: "bottom", value: Math.abs(point.y - bounds.bottom) }
    ];
    distances.sort((a, b) => a.value - b.value);
    return distances[0].side;
  }
  function circularSeedPairedPadEntrySide(params, bounds) {
    const points = [params.startPoint, params.endPoint];
    const sideScores = {
      left: Math.max(...points.map((point) => Math.abs(point.x - bounds.left))),
      right: Math.max(...points.map((point) => Math.abs(point.x - bounds.right))),
      top: Math.max(...points.map((point) => Math.abs(point.y - bounds.top))),
      bottom: Math.max(...points.map((point) => Math.abs(point.y - bounds.bottom)))
    };
    const entries = Object.entries(sideScores);
    entries.sort((a, b) => a[1] - b[1]);
    return entries[0][0];
  }
  function circularSeedEntrySide(params, shape) {
    const startSide = circularSeedNearestSide(shape.bounds, params.startPoint);
    const endSide = circularSeedNearestSide(shape.bounds, params.endPoint);
    return startSide === endSide ? startSide : circularSeedPairedPadEntrySide(params, shape.bounds);
  }
  function circularSeedLocalFrame(center, entrySide) {
    const toLocal = (point) => {
      const dx = point.x - center.x;
      const dy = point.y - center.y;
      switch (entrySide) {
        case "top":
          return { x: -dx, y: -dy };
        case "left":
          return { x: dy, y: -dx };
        case "right":
          return { x: -dy, y: dx };
        case "bottom":
        default:
          return { x: dx, y: dy };
      }
    };
    const fromLocal = (point) => {
      switch (entrySide) {
        case "top":
          return { x: center.x - point.x, y: center.y - point.y };
        case "left":
          return { x: center.x - point.y, y: center.y + point.x };
        case "right":
          return { x: center.x + point.y, y: center.y - point.x };
        case "bottom":
        default:
          return { x: center.x + point.x, y: center.y + point.y };
      }
    };
    return { toLocal, fromLocal };
  }
  function circularSeedLocalEndpointAtGap(sideSign, vertical, radiusMm, halfGapMm) {
    const safeHalfGapMm = Math.min(Math.max(0, halfGapMm), Math.max(0, radiusMm - 1e-6));
    const y = Math.sqrt(Math.max(0, radiusMm * radiusMm - safeHalfGapMm * safeHalfGapMm));
    return {
      x: sideSign * safeHalfGapMm,
      y: vertical === "bottom" ? y : -y
    };
  }
  function appendCircularSeedSideArc(points, radiusMm, sideSign, fromVertical, toVertical, halfGapMm) {
    const center = { x: 0, y: 0 };
    const start = circularSeedLocalEndpointAtGap(sideSign, fromVertical, radiusMm, halfGapMm);
    const end = circularSeedLocalEndpointAtGap(sideSign, toVertical, radiusMm, halfGapMm);
    addPathPoint2(points, start);
    const clockwise = sideSign < 0 && fromVertical === "bottom" || sideSign > 0 && fromVertical === "top";
    appendArcPoints2(points, center, radiusMm, pointAngle2(center, start), pointAngle2(center, end), clockwise);
  }
  function appendCircularSeedSideArcWithGaps(points, radiusMm, sideSign, fromVertical, toVertical, fromHalfGapMm, toHalfGapMm) {
    const center = { x: 0, y: 0 };
    const start = circularSeedLocalEndpointAtGap(sideSign, fromVertical, radiusMm, fromHalfGapMm);
    const end = circularSeedLocalEndpointAtGap(sideSign, toVertical, radiusMm, toHalfGapMm);
    addPathPoint2(points, start);
    const clockwise = sideSign < 0 && fromVertical === "bottom" || sideSign > 0 && fromVertical === "top";
    appendArcPoints2(points, center, radiusMm, pointAngle2(center, start), pointAngle2(center, end), clockwise);
  }
  function appendCircularSeedCenterTurn(points, sideSign, vertical, radiusMm) {
    const start = { x: sideSign * radiusMm, y: 0 };
    const end = { x: -sideSign * radiusMm, y: 0 };
    const bulgeToward = { x: 0, y: vertical === "top" ? radiusMm : -radiusMm };
    addPathPoint2(points, start);
    appendChordSemicircleBridge2(points, start, end, bulgeToward);
  }
  function pointPathLengthMm(points) {
    let lengthMm = 0;
    for (let index = 1; index < points.length; index += 1) {
      lengthMm += pointDistance(points[index - 1], points[index]);
    }
    return lengthMm;
  }
  function approximateCircularSeedPath(params, lineWidthMm) {
    const shape = params.areaShape ?? rectToAreaShape(params.area);
    const center = { x: shape.bounds.centerX, y: shape.bounds.centerY };
    const outerRadiusMm = circularSeedOuterRadius(shape, center, circularSeedRecommendedMarginMm(params) + lineWidthMm / 2);
    const pitchMm = Math.max(lineWidthMm + preferredWireSpacingMm3(params, lineWidthMm), 1e-3);
    const spacingMm = pitchMm - lineWidthMm;
    if (outerRadiusMm <= lineWidthMm || pitchMm <= lineWidthMm) {
      return void 0;
    }
    const centerlineGapMm = Math.max(pitchMm, lineWidthMm);
    const halfGapMm = centerlineGapMm / 2;
    const centerTurnRadiusMm = halfGapMm;
    const radiusCount = Math.floor((outerRadiusMm - centerTurnRadiusMm) / pitchMm);
    if (radiusCount < 2) {
      return void 0;
    }
    const radii = Array.from(
      { length: radiusCount },
      (_, index) => centerTurnRadiusMm + pitchMm * (radiusCount - index)
    );
    const innerSideRadius = radii[radii.length - 1];
    if (innerSideRadius - centerTurnRadiusMm < pitchMm - 1e-6) {
      return void 0;
    }
    const frame = circularSeedLocalFrame(center, circularSeedEntrySide(params, shape));
    const localStart = frame.toLocal(params.startPoint);
    const localEnd = frame.toLocal(params.endPoint);
    const startSide = localStart.x <= localEnd.x ? -1 : 1;
    const outerStartHalfGapMm = Math.min(Math.abs(localStart.x), Math.max(0, radii[0] - 1e-6));
    const outerEndHalfGapMm = Math.min(Math.abs(localEnd.x), Math.max(0, radii[0] - 1e-6));
    const localPoints = [];
    let side = startSide;
    let vertical = "bottom";
    addPathPoint2(localPoints, localStart);
    addPathPoint2(localPoints, circularSeedLocalEndpointAtGap(side, "bottom", radii[0], outerStartHalfGapMm));
    appendCircularSeedSideArcWithGaps(localPoints, radii[0], side, "bottom", "top", outerStartHalfGapMm, halfGapMm);
    vertical = "top";
    if (radii.length > 1) {
      addPathPoint2(localPoints, circularSeedLocalEndpointAtGap(side, vertical, radii[1], halfGapMm));
    }
    for (let index = 1; index < radii.length; index += 1) {
      const radiusMm = radii[index];
      const nextVertical = vertical === "bottom" ? "top" : "bottom";
      appendCircularSeedSideArc(localPoints, radiusMm, side, vertical, nextVertical, halfGapMm);
      vertical = nextVertical;
      if (index < radii.length - 1) {
        addPathPoint2(localPoints, circularSeedLocalEndpointAtGap(side, vertical, radii[index + 1], halfGapMm));
      }
    }
    side = -side;
    appendCircularSeedCenterTurn(localPoints, -side, vertical, centerTurnRadiusMm);
    addPathPoint2(localPoints, circularSeedLocalEndpointAtGap(side, vertical, innerSideRadius, halfGapMm));
    for (let index = radii.length - 1; index >= 1; index -= 1) {
      const radiusMm = radii[index];
      const nextVertical = vertical === "bottom" ? "top" : "bottom";
      appendCircularSeedSideArc(localPoints, radiusMm, side, vertical, nextVertical, halfGapMm);
      vertical = nextVertical;
      if (index > 1) {
        addPathPoint2(localPoints, circularSeedLocalEndpointAtGap(side, vertical, radii[index - 1], halfGapMm));
      }
    }
    addPathPoint2(localPoints, circularSeedLocalEndpointAtGap(side, vertical, radii[0], halfGapMm));
    appendCircularSeedSideArcWithGaps(localPoints, radii[0], side, vertical, "bottom", halfGapMm, outerEndHalfGapMm);
    addPathPoint2(localPoints, localEnd);
    const points = localPoints.map((point) => frame.fromLocal(point));
    if (points.length < 4) {
      return void 0;
    }
    return {
      lengthMm: pointPathLengthMm(points),
      rowCount: radii.length,
      spacingMm,
      outerRadiusMm
    };
  }
  function approximateCircularRouteLengthMm(params, lineWidthMm) {
    return approximateCircularSeedPath(params, lineWidthMm)?.lengthMm ?? 0;
  }
  function approximateResistanceForLineWidth(params, material, lineWidthMm) {
    const approximateLengthMm = approximateFullRouteLengthMm(params, lineWidthMm);
    const approximateResistanceOhm = resistanceFromGeometry(
      approximateLengthMm,
      lineWidthMm,
      material.thicknessMm,
      material.resistivity,
      params.groupCount
    );
    return params.doubleLayer ? approximateResistanceOhm / 2 : approximateResistanceOhm;
  }
  function approximateLineWidthSeedDetail(params, material, lineWidthMm) {
    const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
    const estimatedLengthMm = approximateFullRouteLengthMm(params, lineWidthMm);
    const estimatedResistanceOhm = approximateResistanceForLineWidth(params, material, lineWidthMm);
    const estimatedErrorPct = Math.abs(estimatedResistanceOhm - targetResistanceOhm) / Math.max(targetResistanceOhm, 1e-3) * 100;
    return {
      widthMm: round(lineWidthMm, 3),
      estimatedLengthMm: round(estimatedLengthMm, 1),
      estimatedResistanceOhm: round(estimatedResistanceOhm, 2),
      estimatedErrorPct: round(estimatedErrorPct, 2)
    };
  }
  function approximateLineWidthSeeds(params, material) {
    if (params.traceShapeMode === "circular") {
      return approximateCircularLineWidthSeeds(params, material);
    }
    const range = productLineWidthRange(params);
    const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
    const sampleCount = 32;
    const samples = /* @__PURE__ */ new Set([
      ...resistancePriorityLineWidthCandidates(params),
      range.min,
      range.max
    ]);
    for (let index = 0; index <= sampleCount; index += 1) {
      const ratio = index / sampleCount;
      samples.add(round(range.min + (range.max - range.min) * ratio, 3));
    }
    const scored = [...samples].filter((width) => width >= range.min && width <= range.max).map((width) => {
      const approximateResistanceOhm = approximateResistanceForLineWidth(params, material, width);
      const errorRatio = Math.abs(approximateResistanceOhm - targetResistanceOhm) / Math.max(targetResistanceOhm, 1e-3);
      return { width, approximateResistanceOhm, errorRatio };
    }).sort((first, second) => first.errorRatio - second.errorRatio);
    const top = scored.slice(0, 4).flatMap((candidate) => [
      candidate.width,
      candidate.width * 0.9,
      candidate.width * 1.1
    ]);
    return uniqueLineWidths(top).map((width) => clampProductLineWidth(params, width)).filter((width) => width >= range.min && width <= range.max);
  }
  function circularRingCountForLineWidth(params, lineWidthMm) {
    return approximateCircularSeedPath(params, lineWidthMm)?.rowCount ?? 0;
  }
  function approximateCircularLineWidthSeeds(params, material) {
    const range = productLineWidthRange(params);
    const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
    const samples = /* @__PURE__ */ new Set([
      ...circularSingleLineWidthCandidates(params),
      ...resistancePriorityLineWidthCandidates(params),
      range.min,
      range.max
    ]);
    const sampleCount = 48;
    for (let index = 0; index <= sampleCount; index += 1) {
      const ratio = index / sampleCount;
      samples.add(round(range.min + (range.max - range.min) * ratio, 3));
    }
    const sortedSamples = [...samples].map((width) => clampProductLineWidth(params, width)).filter((width) => width >= range.min && width <= range.max).sort((a, b) => a - b);
    for (let index = 1; index < sortedSamples.length; index += 1) {
      const previous = sortedSamples[index - 1];
      const current = sortedSamples[index];
      if (circularRingCountForLineWidth(params, previous) !== circularRingCountForLineWidth(params, current)) {
        const midpoint = (previous + current) / 2;
        samples.add(midpoint);
        samples.add(midpoint * 0.97);
        samples.add(midpoint * 1.03);
      }
    }
    const scored = [...samples].map((width) => clampProductLineWidth(params, width)).filter((width) => width >= range.min && width <= range.max).map((width) => {
      const equivalentResistanceOhm = approximateResistanceForLineWidth(params, material, width);
      const errorRatio = Math.abs(equivalentResistanceOhm - targetResistanceOhm) / Math.max(targetResistanceOhm, 1e-3);
      const ringCount = circularRingCountForLineWidth(params, width);
      const ringPenalty = ringCount < 2 ? 100 : 0;
      return { width, errorRatio: errorRatio + ringPenalty, ringCount };
    }).sort((first, second) => first.errorRatio - second.errorRatio || second.ringCount - first.ringCount);
    const top = scored.slice(0, 6).flatMap((candidate) => [
      candidate.width,
      candidate.width * 0.94,
      candidate.width * 1.06
    ]);
    return uniqueLineWidths(top).map((width) => clampProductLineWidth(params, width)).filter((width) => width >= range.min && width <= range.max);
  }
  function calibratedLineWidthFromApproximation(params, material, targetFastResistanceOhm) {
    const range = productLineWidthRange(params);
    const sampleCount = 96;
    let best = range.min;
    let bestError = Number.POSITIVE_INFINITY;
    for (let index = 0; index <= sampleCount; index += 1) {
      const width = range.min + (range.max - range.min) * (index / sampleCount);
      const resistanceOhm = approximateResistanceForLineWidth(params, material, width);
      const error = Math.abs(resistanceOhm - targetFastResistanceOhm);
      if (error < bestError) {
        best = width;
        bestError = error;
      }
    }
    return clampProductLineWidth(params, best);
  }
  function prioritizedLineWidthCandidates(params, material) {
    const range = productLineWidthRange(params);
    const candidates = [.../* @__PURE__ */ new Set([
      ...approximateLineWidthSeeds(params, material),
      ...resistancePriorityLineWidthCandidates(params),
      round(range.min, 3)
    ])].sort((a, b) => a - b);
    const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
    const scored = candidates.map((width) => {
      const equivalentResistanceOhm = approximateResistanceForLineWidth(params, material, width);
      const errorRatio = Math.abs(equivalentResistanceOhm - targetResistanceOhm) / Math.max(targetResistanceOhm, 1e-3);
      return { width, errorRatio };
    });
    return scored.sort((first, second) => first.errorRatio - second.errorRatio).map((candidate) => candidate.width);
  }
  function circularSingleLineWidthCandidates(params) {
    const range = productLineWidthRange(params);
    return CIRCULAR_SINGLE_LINE_WIDTHS_MM.filter((width) => width >= range.min && width <= range.max);
  }
  function materialCandidateFromCalculation(material, calculation, lineWidthMm) {
    const targetResistanceOhm = calculation.electrical.targetResistanceOhm;
    const resistanceErrorRatio2 = Math.abs(calculation.electrical.equivalentResistanceOhm - targetResistanceOhm) / Math.max(targetResistanceOhm, 1e-3);
    return {
      material,
      lineWidthMm,
      calculation,
      routeMode: "single",
      resistanceMatched: resistanceErrorRatio2 <= SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO,
      resistanceErrorRatio: resistanceErrorRatio2,
      coverage: calculation.route.metrics.fillRate,
      fillRate: calculation.route.metrics.fillRate,
      powerErrorRatio: Math.abs(calculation.electrical.powerErrorRatio),
      selected: false
    };
  }
  function virtualRouteCacheKey(params) {
    return paramsCacheKey(params);
  }
  function virtualSingleRouteParams(params, lineWidthMm) {
    return resistanceCandidateRouteParams(params, lineWidthMm);
  }
  function getVirtualSingleRoute(cache, routeParams) {
    if (!cache) {
      const startedAt = performance.now();
      profileLog2("virtualRoute.generate:start", {
        material: routeParams.materialPreset,
        lineWidthMm: round(routeParams.lineWidthMm, 3),
        targetPowerW: round(routeParams.targetPowerW, 3)
      });
      try {
        const route = timedSync("virtual.single.generateHeaterRoute", () => generateHeaterRoute(routeParams));
        profileDone2("virtualRoute.generate:done", startedAt, {
          material: routeParams.materialPreset,
          lineWidthMm: round(routeParams.lineWidthMm, 3),
          lengthMm: round(route.metrics.singleLayerLengthMm, 1),
          fillRate: round(route.metrics.fillRate, 4)
        });
        return { params: routeParams, route };
      } catch (error) {
        profileDone2("virtualRoute.generate:error", startedAt, {
          material: routeParams.materialPreset,
          lineWidthMm: round(routeParams.lineWidthMm, 3),
          error: errorMessage(error)
        });
        return { params: routeParams, error };
      }
    }
    const key = virtualRouteCacheKey(routeParams);
    const cached = cache.singleRoutes.get(key);
    if (cached) {
      profileLog2("virtualRoute.cache:hit", {
        material: routeParams.materialPreset,
        lineWidthMm: round(routeParams.lineWidthMm, 3)
      });
      return cached;
    }
    profileLog2("virtualRoute.cache:miss", {
      material: routeParams.materialPreset,
      lineWidthMm: round(routeParams.lineWidthMm, 3)
    });
    const result = getVirtualSingleRoute(void 0, routeParams);
    cache.singleRoutes.set(key, result);
    return result;
  }
  function targetLineLengthForMaterial(params, targetResistanceOhm) {
    const singleLayerTargetResistanceOhm = params.doubleLayer ? targetResistanceOhm * 2 : targetResistanceOhm;
    return singleLayerTargetResistanceOhm * 1e3 * Math.max(params.lineWidthMm, 1e-3) * Math.max(params.materialThicknessMm, 1e-6) * Math.max(1, params.groupCount) / Math.max(params.materialResistivity, 1e-6);
  }
  function routeForMaterial(route, params) {
    const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
    const targetLengthMm = targetLineLengthForMaterial(params, targetResistanceOhm);
    const singleLayerResistanceOhm = resistanceFromGeometry(
      route.metrics.singleLayerLengthMm,
      route.metrics.actualLineWidthMm || params.lineWidthMm,
      params.materialThicknessMm,
      params.materialResistivity,
      params.groupCount
    );
    const equivalentResistanceOhm = params.doubleLayer ? singleLayerResistanceOhm / 2 : singleLayerResistanceOhm;
    const estimatedPowerW = params.voltageV * params.voltageV / Math.max(equivalentResistanceOhm, 1e-3);
    return {
      ...route,
      metrics: {
        ...route.metrics,
        targetResistanceOhm,
        theoreticalLengthMm: targetLengthMm,
        targetLengthMm
      },
      spacingOption: {
        ...route.spacingOption,
        targetLengthMm,
        estimatedResistanceOhm: equivalentResistanceOhm,
        estimatedPowerW,
        powerErrorRatio: (estimatedPowerW - params.targetPowerW) / params.targetPowerW
      }
    };
  }
  function failedMaterialCandidate(material, lineWidthMm, error, routeMode = "single") {
    return {
      material,
      lineWidthMm,
      routeMode,
      resistanceMatched: false,
      resistanceErrorRatio: Number.POSITIVE_INFINITY,
      coverage: 0,
      fillRate: 0,
      powerErrorRatio: Number.POSITIVE_INFINITY,
      errorMessage: errorMessage(error),
      selected: false
    };
  }
  function materialCandidatesForLineWidth(params, baseIssues, material, lineWidthMm, virtualRoutes) {
    const candidateParams = resistanceCandidateRouteParams(materialParams(params, material), lineWidthMm);
    try {
      const calculation = virtualRoutes ? (() => {
        const virtual = getVirtualSingleRoute(virtualRoutes, virtualSingleRouteParams(candidateParams, lineWidthMm));
        if (!virtual.route) {
          throw virtual.error ?? new Error("heater.error.noSpacingSolution");
        }
        return calculateSingleLineResultFromRoute(candidateParams, baseIssues, routeForMaterial(virtual.route, candidateParams));
      })() : calculateSingleLineResult(candidateParams, baseIssues, candidateParams);
      return [materialCandidateFromCalculation(material, calculation, lineWidthMm)];
    } catch (error) {
      return [failedMaterialCandidate(material, lineWidthMm, error)];
    }
  }
  function clampProductLineWidth(params, lineWidthMm) {
    const range = productLineWidthRange(params);
    return round(Math.min(Math.max(lineWidthMm, range.min), range.max), 3);
  }
  function uniqueLineWidths(widths) {
    return [...new Set(widths.map((width) => round(width, 3)))];
  }
  function lineWidthBracketFromEvaluations(evaluations) {
    const valid = [...evaluations].filter((evaluation) => evaluation.deltaOhm !== void 0).sort((first, second) => first.widthMm - second.widthMm);
    for (let index = 1; index < valid.length; index++) {
      const previous = valid[index - 1];
      const current = valid[index];
      if (previous.deltaOhm === void 0 || current.deltaOhm === void 0) {
        continue;
      }
      if (previous.deltaOhm * current.deltaOhm <= 0) {
        return previous.deltaOhm > 0 ? { low: previous, high: current } : { low: current, high: previous };
      }
    }
    return void 0;
  }
  function noRouteRecoveryLineWidth(params, material, evaluations) {
    const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
    const range = productLineWidthRange(params);
    const evaluated = [...evaluations];
    const attempted = new Set(evaluated.map((evaluation) => evaluation.widthMm));
    const sorted = evaluated.filter((evaluation) => !evaluation.candidate.calculation).sort((first, second) => first.widthMm - second.widthMm);
    const intervalCandidates = [];
    for (const failed of sorted) {
      const lower = evaluated.filter((evaluation) => evaluation.widthMm < failed.widthMm).sort((first, second) => second.widthMm - first.widthMm)[0];
      const upper = evaluated.filter((evaluation) => evaluation.widthMm > failed.widthMm).sort((first, second) => first.widthMm - second.widthMm)[0];
      const lowerBound = lower?.widthMm ?? range.min;
      const upperBound = upper?.widthMm ?? range.max;
      for (const [left, right] of [[lowerBound, failed.widthMm], [failed.widthMm, upperBound]]) {
        if (right - left <= AUTO_LINE_WIDTH_MIN_INTERVAL_MM) {
          continue;
        }
        const width = clampProductLineWidth(params, (left + right) / 2);
        if (attempted.has(width)) {
          continue;
        }
        intervalCandidates.push({
          width,
          span: right - left,
          anchorError: Math.abs(approximateResistanceForLineWidth(params, material, width) - targetResistanceOhm)
        });
      }
    }
    if (intervalCandidates.length > 0) {
      intervalCandidates.sort((first, second) => second.span - first.span || first.anchorError - second.anchorError);
      return intervalCandidates[0].width;
    }
    const candidateWidths = [];
    candidateWidths.push(...prioritizedLineWidthCandidates(params, material));
    return uniqueLineWidths(candidateWidths).map((width) => clampProductLineWidth(params, width)).filter((width) => !attempted.has(width)).sort((first, second) => {
      const firstError = Math.abs(approximateResistanceForLineWidth(params, material, first) - targetResistanceOhm);
      const secondError = Math.abs(approximateResistanceForLineWidth(params, material, second) - targetResistanceOhm);
      return firstError - secondError;
    })[0];
  }
  function unbracketedResistanceRefinementLineWidth(params, material, evaluations) {
    const evaluated = [...evaluations];
    const attempted = new Set(evaluated.map((evaluation) => evaluation.widthMm));
    const valid = evaluated.filter((evaluation) => evaluation.deltaOhm !== void 0).sort((first, second) => first.widthMm - second.widthMm);
    if (valid.length === 0) {
      return void 0;
    }
    const allAboveTarget = valid.every((evaluation) => (evaluation.deltaOhm ?? 0) > 0);
    const allBelowTarget = valid.every((evaluation) => (evaluation.deltaOhm ?? 0) < 0);
    if (!allAboveTarget && !allBelowTarget) {
      return void 0;
    }
    const range = productLineWidthRange(params);
    const boundary = allBelowTarget ? valid[0].widthMm : valid[valid.length - 1].widthMm;
    const searchMin = allBelowTarget ? range.min : boundary;
    const searchMax = allBelowTarget ? boundary : range.max;
    if (searchMax - searchMin <= AUTO_LINE_WIDTH_MIN_INTERVAL_MM) {
      return void 0;
    }
    const candidateWidths = uniqueLineWidths([
      (searchMin + searchMax) / 2,
      ...allBelowTarget ? [boundary * 0.85, boundary * 0.7, boundary * 0.55] : [boundary * 1.15, boundary * 1.3, boundary * 1.5]
    ]).map((width) => clampProductLineWidth(params, width)).filter((width) => width >= searchMin && width <= searchMax).filter((width) => !attempted.has(width));
    return candidateWidths.sort((first, second) => {
      const firstError = Math.abs(approximateResistanceForLineWidth(params, material, first) - resistanceFromPower(params.voltageV, params.targetPowerW));
      const secondError = Math.abs(approximateResistanceForLineWidth(params, material, second) - resistanceFromPower(params.voltageV, params.targetPowerW));
      return firstError - secondError;
    })[0];
  }
  function solveLineWidthForResistanceCandidate(params, baseIssues, material, virtualRoutes) {
    const startedAt = performance.now();
    const range = productLineWidthRange(params);
    const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
    if ((params.customPadPositions || params.useNtcKeepouts) && params.traceShapeMode !== "gridExpansion") {
      const candidateParams = materialParams(params, material);
      const initialWidth = prioritizedLineWidthCandidates(params, material)[0] ?? range.min;
      const fit = fitExistingPadPower(candidateParams, range.min, range.max, initialWidth);
      if (fit) {
        const calculation = calculateSingleLineResultFromRoute(fit.params, baseIssues, fit.route);
        return materialCandidateFromCalculation(material, calculation, fit.params.lineWidthMm);
      }
      return failedMaterialCandidate(material, initialWidth, new Error("heater.error.noSpacingSolution"));
    }
    const evaluations = /* @__PURE__ */ new Map();
    let best;
    const evaluate = (lineWidthMm) => {
      const width = clampProductLineWidth(params, lineWidthMm);
      const cached = evaluations.get(width);
      if (cached) {
        return cached;
      }
      const candidate = materialCandidatesForLineWidth(params, baseIssues, material, width, virtualRoutes)[0] ?? failedMaterialCandidate(material, width, new Error("heater.error.noSpacingSolution"));
      const deltaOhm = candidate.calculation ? candidate.calculation.electrical.equivalentResistanceOhm - targetResistanceOhm : void 0;
      const evaluation = { widthMm: width, candidate, deltaOhm };
      evaluations.set(width, evaluation);
      if (candidate.calculation && (!best || candidate.resistanceErrorRatio < best.candidate.resistanceErrorRatio)) {
        best = evaluation;
      }
      profileLog2("lineWidthSolver.evaluate", {
        material: material.preset,
        widthMm: width,
        resistanceOhm: candidate.calculation ? round(candidate.calculation.electrical.equivalentResistanceOhm, 2) : void 0,
        deltaOhm: deltaOhm === void 0 ? void 0 : round(deltaOhm, 2),
        errorPct: Number.isFinite(candidate.resistanceErrorRatio) ? round(candidate.resistanceErrorRatio * 100, 2) : void 0,
        hasCalculation: Boolean(candidate.calculation)
      });
      return evaluation;
    };
    profileLog2("lineWidthSolver:start", {
      material: material.preset,
      range,
      targetResistanceOhm: round(targetResistanceOhm, 2)
    });
    const midpointWidth = (range.min + range.max) / 2;
    const seedWidths = uniqueLineWidths([
      ...prioritizedLineWidthCandidates(params, material).filter((width) => Math.abs(width - range.min) > 1e-3),
      midpointWidth,
      range.max,
      range.min
    ]).filter((width) => width >= range.min && width <= range.max);
    profileLog2("lineWidthSolver:seeds", {
      material: material.preset,
      widthsMm: seedWidths.slice(0, LINE_WIDTH_SOLVER_MAX_EVALUATIONS).map((width) => round(width, 3)),
      seedDetails: seedWidths.slice(0, LINE_WIDTH_SOLVER_MAX_EVALUATIONS).map((width) => approximateLineWidthSeedDetail(params, material, width)),
      source: params.traceShapeMode === "circular" ? "approx-circular-template" : "approx-full-template",
      finalEvaluation: "legacy-generateHeaterRoute"
    });
    const firstSeed = seedWidths[0] ?? range.min;
    const first = evaluate(firstSeed);
    if (first.candidate.calculation && first.candidate.resistanceErrorRatio <= SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO) {
      profileDone2("lineWidthSolver:done", startedAt, {
        material: material.preset,
        reason: "seedMatched",
        evaluations: evaluations.size,
        widthMm: first.widthMm,
        errorPct: round(first.candidate.resistanceErrorRatio * 100, 2)
      });
      return first.candidate;
    }
    if (first.candidate.calculation && evaluations.size < LINE_WIDTH_SOLVER_MAX_EVALUATIONS) {
      const fastResistanceOhm = approximateResistanceForLineWidth(params, material, first.widthMm);
      const actualResistanceOhm = first.candidate.calculation.electrical.equivalentResistanceOhm;
      const calibrationRatio = actualResistanceOhm / Math.max(fastResistanceOhm, 1e-3);
      const calibratedTargetFastResistanceOhm = targetResistanceOhm / Math.max(calibrationRatio, 1e-3);
      const calibratedWidth = calibratedLineWidthFromApproximation(
        params,
        material,
        calibratedTargetFastResistanceOhm
      );
      profileLog2("lineWidthSolver:calibratedSeed", {
        material: material.preset,
        fromWidthMm: first.widthMm,
        actualResistanceOhm: round(actualResistanceOhm, 2),
        fastResistanceOhm: round(fastResistanceOhm, 2),
        calibrationRatio: round(calibrationRatio, 3),
        targetFastResistanceOhm: round(calibratedTargetFastResistanceOhm, 2),
        calibratedWidthMm: calibratedWidth
      });
      if (!evaluations.has(calibratedWidth)) {
        const calibrated = evaluate(calibratedWidth);
        if (calibrated.candidate.calculation && calibrated.candidate.resistanceErrorRatio <= SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO) {
          profileDone2("lineWidthSolver:done", startedAt, {
            material: material.preset,
            reason: "calibratedSeedMatched",
            evaluations: evaluations.size,
            widthMm: calibrated.widthMm,
            errorPct: round(calibrated.candidate.resistanceErrorRatio * 100, 2)
          });
          return calibrated.candidate;
        }
      }
    }
    for (const width of seedWidths.slice(1)) {
      if (evaluations.size >= Math.min(3, LINE_WIDTH_SOLVER_MAX_EVALUATIONS) || lineWidthBracketFromEvaluations(evaluations.values())) {
        break;
      }
      evaluate(width);
    }
    while (evaluations.size < LINE_WIDTH_SOLVER_NO_ROUTE_RECOVERY_MAX_EVALUATIONS && (!best || best.candidate.resistanceErrorRatio > SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO) && !lineWidthBracketFromEvaluations(evaluations.values())) {
      const width = noRouteRecoveryLineWidth(params, material, evaluations.values());
      if (width === void 0 || evaluations.has(width)) {
        break;
      }
      evaluate(width);
    }
    while (evaluations.size < LINE_WIDTH_SOLVER_UNBRACKETED_REFINEMENT_MAX_EVALUATIONS && best && best.candidate.resistanceErrorRatio > SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO && !lineWidthBracketFromEvaluations(evaluations.values())) {
      const width = unbracketedResistanceRefinementLineWidth(params, material, evaluations.values());
      if (width === void 0 || evaluations.has(width)) {
        break;
      }
      evaluate(width);
    }
    let bracket = lineWidthBracketFromEvaluations(evaluations.values());
    if (!bracket && evaluations.size < LINE_WIDTH_SOLVER_MAX_EVALUATIONS) {
      const valid = [...evaluations.values()].filter((evaluation) => evaluation.deltaOhm !== void 0).sort((first2, second) => first2.widthMm - second.widthMm);
      const allAboveTarget = valid.length > 0 && valid.every((evaluation) => (evaluation.deltaOhm ?? 0) > 0);
      const allBelowTarget = valid.length > 0 && valid.every((evaluation) => (evaluation.deltaOhm ?? 0) < 0);
      if (allAboveTarget) {
        evaluate(range.max);
      } else if (allBelowTarget) {
        const narrowest = valid[0]?.widthMm ?? midpointWidth;
        evaluate((range.min + narrowest) / 2);
      }
      bracket = lineWidthBracketFromEvaluations(evaluations.values());
    }
    const minEvaluation = evaluations.get(round(range.min, 3));
    if (minEvaluation?.deltaOhm !== void 0 && minEvaluation.deltaOhm <= 0) {
      profileDone2("lineWidthSolver:done", startedAt, {
        material: material.preset,
        reason: "minWidthBelowTarget",
        evaluations: evaluations.size,
        widthMm: minEvaluation.widthMm
      });
      return minEvaluation.candidate;
    }
    const maxEvaluation = evaluations.get(round(range.max, 3));
    if (maxEvaluation?.deltaOhm !== void 0 && maxEvaluation.deltaOhm >= 0) {
      profileDone2("lineWidthSolver:done", startedAt, {
        material: material.preset,
        reason: "maxWidthAboveTarget",
        evaluations: evaluations.size,
        widthMm: maxEvaluation.widthMm
      });
      return maxEvaluation.candidate;
    }
    if (!bracket) {
      const fallback = best ?? [...evaluations.values()][0];
      profileDone2("lineWidthSolver:done", startedAt, {
        material: material.preset,
        reason: fallback?.candidate.calculation ? "bestWithoutBracket" : "noRoute",
        evaluations: evaluations.size,
        widthMm: fallback?.widthMm,
        errorPct: fallback && Number.isFinite(fallback.candidate.resistanceErrorRatio) ? round(fallback.candidate.resistanceErrorRatio * 100, 2) : void 0
      });
      return fallback?.candidate ?? failedMaterialCandidate(material, range.min, new Error("heater.error.noSpacingSolution"));
    }
    let { low, high } = bracket;
    while (evaluations.size < LINE_WIDTH_SOLVER_MAX_EVALUATIONS && Math.abs(high.widthMm - low.widthMm) > LINE_WIDTH_SOLVER_MIN_INTERVAL_MM && (!best || best.candidate.resistanceErrorRatio > LINE_WIDTH_SOLVER_TARGET_ERROR_RATIO)) {
      if (low.deltaOhm === void 0 || high.deltaOhm === void 0) {
        break;
      }
      const minWidth = Math.min(low.widthMm, high.widthMm);
      const maxWidth = Math.max(low.widthMm, high.widthMm);
      const secantWidth = low.widthMm - low.deltaOhm * (high.widthMm - low.widthMm) / (high.deltaOhm - low.deltaOhm);
      const midpoint = (low.widthMm + high.widthMm) / 2;
      const nextWidth = Number.isFinite(secantWidth) && secantWidth > minWidth && secantWidth < maxWidth ? secantWidth : midpoint;
      const next = evaluate(nextWidth);
      if (next.deltaOhm === void 0) {
        break;
      }
      if (next.deltaOhm > 0) {
        low = next;
      } else {
        high = next;
      }
    }
    const result = best;
    profileDone2("lineWidthSolver:done", startedAt, {
      material: material.preset,
      reason: "bracketSolved",
      evaluations: evaluations.size,
      widthMm: result?.widthMm,
      errorPct: result ? round(result.candidate.resistanceErrorRatio * 100, 2) : void 0
    });
    return result?.candidate ?? failedMaterialCandidate(material, range.min, new Error("heater.error.noSpacingSolution"));
  }
  function solveLineWidthMaterialCandidate(params, baseIssues, material, virtualRoutes) {
    try {
      return [solveLineWidthForResistanceCandidate(params, baseIssues, material, virtualRoutes)];
    } catch (error) {
      const range = productLineWidthRange(params);
      profileLog2("lineWidthSolver:error", {
        material: material.preset,
        lineWidthMm: range.min,
        error: errorMessage(error)
      });
      return [failedMaterialCandidate(material, range.min, error)];
    }
  }
  function materialCandidateFromParallelResult(material, calculation, parallel) {
    const targetResistanceOhm = calculation.electrical.targetResistanceOhm;
    const resistanceErrorRatio2 = Math.abs(parallel.equivalentResistanceOhm - targetResistanceOhm) / Math.max(targetResistanceOhm, 1e-3);
    return {
      material,
      lineWidthMm: parallel.recommendation.lineWidthMm,
      calculation,
      parallelResult: parallel,
      routeMode: "parallel2",
      resistanceMatched: resistanceErrorRatio2 <= SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO,
      resistanceErrorRatio: resistanceErrorRatio2,
      coverage: parallel.branches.reduce(
        (sum, branch) => sum + branch.route.metrics.fillRate * branch.route.metrics.heatingAreaMm2,
        0
      ) / Math.max(parallel.branches.reduce((sum, branch) => sum + branch.route.metrics.heatingAreaMm2, 0), 1e-3),
      fillRate: parallel.branches.reduce(
        (sum, branch) => sum + branch.route.metrics.fillRate * branch.route.metrics.heatingAreaMm2,
        0
      ) / Math.max(parallel.branches.reduce((sum, branch) => sum + branch.route.metrics.heatingAreaMm2, 0), 1e-3),
      powerErrorRatio: Math.abs(parallel.powerErrorRatio),
      selected: false
    };
  }
  function calculationFromParallelResult(params, baseIssues, parallel) {
    const route = parallel.branches[0]?.route;
    if (!route) {
      throw new Error("heater.error.noSpacingSolution");
    }
    const electrical = calculateElectrical(params, route, params.ambientTemperatureC);
    const thermal = calculateThermal(params, route, parallel.totalPowerW);
    const issues = [...baseIssues];
    for (const warningKey of parallel.output.warnings) {
      issues.push({ messageKey: warningKey, level: "warning" });
    }
    return { params, route, electrical, thermal, issues };
  }
  function compareParallelMaterialCandidate(params, baseIssues, material, lineWidthMm) {
    const candidateParams = {
      ...materialParams(params, material),
      lineWidthMode: "fixed",
      lineWidthMm,
      spacingMode: "auto",
      optimizationMode: "resistance",
      traceShapeMode: "serpentine"
    };
    try {
      const parallel = _cachedParallelLiteResult(candidateParams, candidateParams.netName, true, candidateParams.lineWidthMm);
      const calculation = calculationFromParallelResult(candidateParams, baseIssues, parallel);
      return materialCandidateFromParallelResult(material, calculation, parallel);
    } catch (error) {
      return failedMaterialCandidate(material, candidateParams.lineWidthMm, error, "parallel2");
    }
  }
  function preferredMaterialTieRank(candidate) {
    if (candidate.lineWidthMm <= 1) {
      return 0;
    }
    if (candidate.material.preset === "sus304") {
      return 3;
    }
    if (candidate.material.preset === "fecral") {
      return 2;
    }
    if (candidate.material.preset === "brass") {
      return 1;
    }
    return 0;
  }
  function standardLineWidthRank(lineWidthMm) {
    const index = RESISTANCE_PRIORITY_LINE_WIDTHS_MM.findIndex((width) => Math.abs(width - lineWidthMm) <= 1e-3);
    return index >= 0 ? RESISTANCE_PRIORITY_LINE_WIDTHS_MM.length - index : 0;
  }
  function chooseBestMaterialCandidate(candidates) {
    const sorted = [...candidates].sort((a, b) => {
      const aValid = Boolean(a.calculation && !hasBlockingIssue(a.calculation.issues));
      const bValid = Boolean(b.calculation && !hasBlockingIssue(b.calculation.issues));
      if (aValid !== bValid) {
        return aValid ? -1 : 1;
      }
      if (aValid && bValid && a.resistanceMatched !== b.resistanceMatched) {
        return a.resistanceMatched ? -1 : 1;
      }
      const closeResistance = Math.abs(a.resistanceErrorRatio - b.resistanceErrorRatio) <= MATERIAL_CLOSE_RESISTANCE_EPSILON;
      if (closeResistance) {
        if (Math.abs(a.coverage - b.coverage) > 1e-4) {
          return b.coverage - a.coverage;
        }
        const materialTie = preferredMaterialTieRank(b) - preferredMaterialTieRank(a);
        if (materialTie !== 0) {
          return materialTie;
        }
      }
      if (Math.abs(a.resistanceErrorRatio - b.resistanceErrorRatio) > 1e-4) {
        return a.resistanceErrorRatio - b.resistanceErrorRatio;
      }
      if (Math.abs(a.coverage - b.coverage) > 1e-4) {
        return b.coverage - a.coverage;
      }
      const standardWidthTie = standardLineWidthRank(b.lineWidthMm) - standardLineWidthRank(a.lineWidthMm);
      if (standardWidthTie !== 0) {
        return standardWidthTie;
      }
      return a.powerErrorRatio - b.powerErrorRatio;
    });
    return sorted.find((candidate) => candidate.calculation && !hasBlockingIssue(candidate.calculation.issues));
  }
  function singleLineCanBenefitFromParallel(calculation) {
    const targetResistanceOhm = calculation.electrical.targetResistanceOhm;
    return calculation.electrical.equivalentResistanceOhm > targetResistanceOhm * (1 + SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO);
  }
  function candidateResistanceDelta(candidate, targetResistanceOhm) {
    if (!candidate.calculation) {
      return void 0;
    }
    return candidate.calculation.electrical.equivalentResistanceOhm - targetResistanceOhm;
  }
  function lineWidthBinarySearchBounds(params, material, standardCandidates) {
    const range = productLineWidthRange(params);
    const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
    const candidates = standardCandidates.filter((candidate) => candidate.calculation && candidate.material.preset === material.preset).sort((a, b) => a.lineWidthMm - b.lineWidthMm);
    for (let index = 1; index < candidates.length; index += 1) {
      const previous = candidates[index - 1];
      const current = candidates[index];
      const previousDelta = candidateResistanceDelta(previous, targetResistanceOhm);
      const currentDelta = candidateResistanceDelta(current, targetResistanceOhm);
      if (previousDelta === void 0 || currentDelta === void 0) {
        continue;
      }
      if (previousDelta === 0 || currentDelta === 0 || previousDelta * currentDelta < 0) {
        return {
          low: Math.min(previous.lineWidthMm, current.lineWidthMm),
          high: Math.max(previous.lineWidthMm, current.lineWidthMm)
        };
      }
    }
    const best = chooseBestMaterialCandidate(candidates);
    if (!best?.calculation) {
      return void 0;
    }
    const bestDelta = candidateResistanceDelta(best, targetResistanceOhm);
    if (bestDelta === void 0) {
      return void 0;
    }
    if (bestDelta < 0 && best.lineWidthMm > range.min) {
      return { low: range.min, high: best.lineWidthMm };
    }
    if (bestDelta > 0 && best.lineWidthMm < range.max) {
      return { low: best.lineWidthMm, high: range.max };
    }
    return void 0;
  }
  function binarySearchLineWidthCandidates(params, baseIssues, material, standardCandidates, virtualRoutes) {
    const bounds = lineWidthBinarySearchBounds(params, material, standardCandidates);
    if (!bounds) {
      return [];
    }
    const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
    const evaluated = [];
    const attempted = /* @__PURE__ */ new Set();
    let low = bounds.low;
    let high = bounds.high;
    for (let step = 0; step < AUTO_LINE_WIDTH_BINARY_SEARCH_STEPS && high - low >= AUTO_LINE_WIDTH_MIN_INTERVAL_MM; step += 1) {
      const width = round((low + high) / 2, 3);
      if (attempted.has(width)) {
        break;
      }
      attempted.add(width);
      const nextCandidates = materialCandidatesForLineWidth(params, baseIssues, material, width, virtualRoutes);
      evaluated.push(...nextCandidates);
      const nextBest = chooseBestMaterialCandidate(nextCandidates);
      if (!nextBest?.calculation) {
        break;
      }
      const delta = candidateResistanceDelta(nextBest, targetResistanceOhm);
      if (delta === void 0) {
        break;
      }
      if (delta > 0) {
        high = width;
      } else {
        low = width;
      }
    }
    return evaluated;
  }
  function rankedSingleCandidatesForParallel(candidates) {
    const targetResistanceOhm = candidates.find((candidate) => candidate.calculation)?.calculation?.electrical.targetResistanceOhm ?? 0;
    return candidates.filter((candidate) => candidate.calculation && candidate.routeMode === "single").sort((a, b) => {
      const aParallelError = Math.abs((a.calculation?.electrical.equivalentResistanceOhm ?? 0) / 2 - targetResistanceOhm) / Math.max(targetResistanceOhm, 1e-3);
      const bParallelError = Math.abs((b.calculation?.electrical.equivalentResistanceOhm ?? 0) / 2 - targetResistanceOhm) / Math.max(targetResistanceOhm, 1e-3);
      if (Math.abs(aParallelError - bParallelError) > 1e-4) {
        return aParallelError - bParallelError;
      }
      const materialTie = materialCandidatePreferenceRank(b.material) - materialCandidatePreferenceRank(a.material);
      if (materialTie !== 0) {
        return materialTie;
      }
      return b.coverage - a.coverage;
    });
  }
  function bestParallelSeedByMaterialFamily(candidates) {
    const ranked = rankedSingleCandidatesForParallel(candidates);
    const selected = [];
    const seenFamilies = /* @__PURE__ */ new Set();
    for (const candidate of ranked) {
      const family = materialFamilyRank(candidate.material);
      if (seenFamilies.has(family)) {
        continue;
      }
      seenFamilies.add(family);
      selected.push(candidate);
      if (selected.length >= 3) {
        break;
      }
    }
    return selected;
  }
  function parallelSeedsByMaterial(candidates) {
    return rankedSingleCandidatesForParallel(candidates);
  }
  function addPromisingParallelCandidates(params, baseIssues, candidates, exhaustiveByMaterial = false) {
    if (params.ntcKeepouts?.length || params.useNtcKeepouts || params.customPadPositions || params.traceShapeMode === "circular") {
      return;
    }
    const ranked = exhaustiveByMaterial ? parallelSeedsByMaterial(candidates) : bestParallelSeedByMaterialFamily(candidates);
    const attempted = /* @__PURE__ */ new Set();
    for (const candidate of ranked) {
      const calculation = candidate.calculation;
      if (!calculation) {
        continue;
      }
      if (!singleLineCanBenefitFromParallel(calculation)) {
        continue;
      }
      const key = `${candidate.material.preset}:${round(calculation.params.lineWidthMm, 3)}:${round(calculation.route.metrics.wireSpacingMm, 3)}`;
      if (attempted.has(key)) {
        continue;
      }
      attempted.add(key);
      const parallelCandidate = compareParallelMaterialCandidate(params, baseIssues, candidate.material, calculation.params.lineWidthMm);
      candidates.push(parallelCandidate);
    }
  }
  function maybePruneLowerUnitResistanceMaterials(params, material, candidates, remainingMaterials) {
    const viable = candidates.filter((candidate) => candidate.calculation && candidate.material.preset === material.preset);
    if (viable.length === 0) {
      return false;
    }
    const targetResistanceOhm = resistanceFromPower(params.voltageV, params.targetPowerW);
    const maxResistanceOhm = Math.max(...viable.map((candidate) => {
      if (candidate.parallelResult) {
        return candidate.parallelResult.equivalentResistanceOhm;
      }
      return candidate.calculation?.electrical.equivalentResistanceOhm ?? 0;
    }));
    const belowTarget = maxResistanceOhm < targetResistanceOhm * (1 - SINGLE_LINE_MAX_RESISTANCE_ERROR_RATIO);
    const currentUnitResistance = materialUnitResistanceRank(material);
    const remainingMaxUnitResistance = Math.max(0, ...remainingMaterials.map(materialUnitResistanceRank));
    return belowTarget && currentUnitResistance >= remainingMaxUnitResistance - 1e-6;
  }
  function compareMaterialCandidates(params, baseIssues, material, budget, virtualRoutes, evaluateRemainingStandardWidths = true, refineWithBinarySearch = false) {
    const startedAt = performance.now();
    profileLog2("materialCandidates:start", {
      material: material.preset,
      virtualRoutes: Boolean(virtualRoutes),
      evaluateRemainingStandardWidths,
      refineWithBinarySearch
    });
    if (virtualRoutes || params.customPadPositions || params.traceShapeMode !== "gridExpansion" && params.useNtcKeepouts) {
      const solvedCandidates = solveLineWidthMaterialCandidate(params, baseIssues, material, virtualRoutes);
      if (solvedCandidates.some((candidate) => candidate.calculation)) {
        const best2 = chooseBestMaterialCandidate(solvedCandidates);
        profileDone2("materialCandidates:lineWidthSolverDone", startedAt, {
          material: material.preset,
          count: solvedCandidates.length,
          bestResistanceOhm: best2?.calculation ? round(best2.calculation.electrical.equivalentResistanceOhm, 2) : void 0,
          bestErrorPct: best2 ? round(best2.resistanceErrorRatio * 100, 2) : void 0
        });
      } else {
        profileDone2("materialCandidates:lineWidthSolverFailed", startedAt, {
          material: material.preset,
          count: solvedCandidates.length
        });
      }
      return solvedCandidates;
    }
    const widthCandidates = prioritizedLineWidthCandidates(params, material);
    const evaluateWidth = (width) => {
      if (budget && budget.remaining <= 0) {
        return [];
      }
      if (budget) {
        budget.remaining -= 1;
      }
      return materialCandidatesForLineWidth(params, baseIssues, material, width, virtualRoutes);
    };
    const firstPassWidths = widthCandidates.slice(0, 1);
    const candidates = firstPassWidths.flatMap((width) => evaluateWidth(width));
    const matchedStandard = candidates.some((candidate) => candidate.resistanceMatched && candidate.calculation);
    if (evaluateRemainingStandardWidths && (virtualRoutes || !matchedStandard)) {
      const remainingStandardWidths = widthCandidates.slice(1);
      for (const width of remainingStandardWidths) {
        candidates.push(...evaluateWidth(width));
        if (!virtualRoutes && candidates.some((candidate) => candidate.resistanceMatched && candidate.calculation)) {
          break;
        }
        if (budget && budget.remaining <= 0) {
          break;
        }
      }
    }
    const matchedAfterStandards = candidates.some((candidate) => candidate.resistanceMatched && candidate.calculation);
    if ((!matchedAfterStandards || refineWithBinarySearch) && (!budget || budget.remaining > 0)) {
      candidates.push(...binarySearchLineWidthCandidates(params, baseIssues, material, candidates, virtualRoutes));
    }
    const result = candidates.length > 0 ? candidates : [failedMaterialCandidate(material, widthCandidates[0] ?? 0, new Error("heater.error.noSpacingSolution"))];
    const best = chooseBestMaterialCandidate(result);
    profileDone2("materialCandidates:done", startedAt, {
      material: material.preset,
      count: result.length,
      bestWidthMm: best?.lineWidthMm,
      bestResistanceOhm: best?.calculation ? round(best.calculation.electrical.equivalentResistanceOhm, 2) : void 0,
      bestErrorPct: best ? round(best.resistanceErrorRatio * 100, 2) : void 0
    });
    return result;
  }
  function calculateResistancePriorityMaterialResult(params, issues, autoRecommend) {
    const startedAt = performance.now();
    const candidates = [];
    const materials = materialCandidates(params, autoRecommend);
    const useSerpentineVirtualRoutes = params.traceShapeMode === "serpentine" && !params.ntcKeepouts?.length && !params.useNtcKeepouts && !params.customPadPositions;
    profileLog2("calculation:start", {
      autoRecommend,
      setupMode: setupModeValue(),
      materials: materials.map((material) => material.preset),
      useSerpentineVirtualRoutes,
      targetResistanceOhm: round(resistanceFromPower(params.voltageV, params.targetPowerW), 2),
      area: params.area
    });
    const virtualRoutes = useSerpentineVirtualRoutes ? { singleRoutes: /* @__PURE__ */ new Map() } : void 0;
    const routeBudget = autoRecommend && !useSerpentineVirtualRoutes ? { remaining: AUTO_RECOMMEND_ROUTE_EVALUATION_BUDGET } : void 0;
    let pruned = false;
    for (let index = 0; index < materials.length; index += 1) {
      const material = materials[index];
      const materialStartedAt = performance.now();
      profileLog2("calculation.material:start", { material: material.preset, index });
      const materialCandidateSet = compareMaterialCandidates(
        params,
        issues,
        material,
        routeBudget,
        virtualRoutes,
        autoRecommend,
        !autoRecommend
      );
      if (materialCandidateSet.length === 0) {
        break;
      }
      candidates.push(...materialCandidateSet);
      const materialBest = chooseBestMaterialCandidate(materialCandidateSet);
      profileDone2("calculation.material:done", materialStartedAt, {
        material: material.preset,
        candidates: materialCandidateSet.length,
        bestMode: materialBest?.routeMode,
        bestWidthMm: materialBest?.lineWidthMm,
        bestResistanceOhm: materialBest?.calculation ? round(materialBest.calculation.electrical.equivalentResistanceOhm, 2) : void 0,
        bestErrorPct: materialBest ? round(materialBest.resistanceErrorRatio * 100, 2) : void 0
      });
      if (autoRecommend && maybePruneLowerUnitResistanceMaterials(params, material, materialCandidateSet, materials.slice(index + 1))) {
        pruned = true;
        profileLog2("calculation.material:pruned", { material: material.preset });
        break;
      }
      if (routeBudget && routeBudget.remaining <= 0) {
        break;
      }
    }
    const parallelStartedAt = performance.now();
    profileLog2("calculation.parallel:start", { candidates: candidates.length });
    addPromisingParallelCandidates(params, issues, candidates, false);
    profileDone2("calculation.parallel:done", parallelStartedAt, { candidates: candidates.length });
    const best = chooseBestMaterialCandidate(candidates);
    lastParallelLiteResult = best?.routeMode === "parallel2" ? best.parallelResult : void 0;
    lastMaterialComparison = candidates.map((candidate) => ({
      ...candidate,
      selected: Boolean(best && candidate.material.preset === best.material.preset && candidate.routeMode === best.routeMode && Math.abs(candidate.lineWidthMm - best.lineWidthMm) <= 1e-3)
    }));
    debugLog2("materialCandidates.summary", {
      materialsEvaluated: candidates.length,
      virtualSingleRoutes: virtualRoutes?.singleRoutes.size,
      pruned,
      best: best?.material.preset,
      routeMode: best?.routeMode,
      lineWidthMm: best?.lineWidthMm,
      elapsedMs: round(performance.now() - startedAt, 1)
    });
    profileDone2("calculation:done", startedAt, {
      totalCandidates: candidates.length,
      virtualSingleRoutes: virtualRoutes?.singleRoutes.size,
      pruned,
      best: best?.material.preset,
      routeMode: best?.routeMode,
      lineWidthMm: best?.lineWidthMm,
      resistanceOhm: best?.calculation ? round(best.calculation.electrical.equivalentResistanceOhm, 2) : void 0,
      errorPct: best ? round(best.resistanceErrorRatio * 100, 2) : void 0
    });
    return best?.calculation;
  }
  function paramsCacheKey(params) {
    return JSON.stringify(params);
  }
  function currentPreparedParamsKey() {
    const collectedParams = collectParams();
    const plannedParams = setupModeValue() === "auto" ? plannedAutoSetupParams() : void 0;
    const params = prepareHeaterRouteParams(plannedParams ?? collectedParams);
    return {
      inputKey: paramsCacheKey(params),
      formKey: paramsCacheKey(collectedParams)
    };
  }
  function restoreRefreshCache(cache) {
    lastParallelLiteResult = cache.parallelLiteResult;
    lastMaterialComparison = cache.materialComparison;
    currentTraceShapeAvailability = cache.traceShapeAvailability;
    renderIssues([...cache.issues]);
    setStatus(cache.issues);
    if (cache.parallelLiteResult && cache.calculation) {
      renderParallelLiteResult(cache.parallelLiteResult, cache.calculation.params);
    } else {
      renderCalculation(cache.calculation);
    }
    updateButtons();
    return cache.calculation;
  }
  async function runCalculationWithLoading(action, loadingButtonId, queueWhenBusy = false) {
    if (calculationBusy) {
      calculationRefreshQueued = queueWhenBusy;
      return void 0;
    }
    calculationBusy = true;
    calculationRefreshQueued = false;
    if (loadingButtonLockDepth === 0) {
      activeLoadingButtonId = loadingButtonId;
    }
    updateButtons();
    await nextPaint2();
    try {
      return await action();
    } finally {
      calculationBusy = false;
      if (loadingButtonLockDepth === 0) {
        activeLoadingButtonId = void 0;
      }
      updateButtons();
      if (calculationRefreshQueued && !busy) {
        calculationRefreshQueued = false;
        void runCalculationWithLoading(() => refreshCalculation(), void 0, true);
      }
    }
  }
  function cancelScheduledCalculationRefresh() {
    if (calculationRefreshTimer === void 0) {
      return;
    }
    window.clearTimeout(calculationRefreshTimer);
    calculationRefreshTimer = void 0;
  }
  async function waitForCalculationIdle() {
    if (!calculationBusy) {
      return;
    }
    await nextPaint2();
    return waitForCalculationIdle();
  }
  async function getCalculationForCurrentParams(loadingButtonId, existingBoardPrepared = false) {
    cancelScheduledCalculationRefresh();
    await waitForCalculationIdle();
    if (setupModeValue() !== "auto" && !existingBoardPrepared) {
      const prepared = await prepareExistingBoardForGenerate();
      if (!prepared) {
        return void 0;
      }
    }
    const currentKey = currentPreparedParamsKey();
    if (lastRefreshCache?.inputKey === currentKey.inputKey && lastRefreshCache.formKey === currentKey.formKey && lastRefreshCache.calculation) {
      return restoreRefreshCache(lastRefreshCache);
    }
    lastRefreshCache = void 0;
    return runCalculationWithLoading(() => refreshCalculation(), loadingButtonId);
  }
  async function refreshCalculation() {
    const requestId = ++refreshRequestId;
    const collectedParams = collectParams();
    const plannedParams = setupModeValue() === "auto" ? plannedAutoSetupParams() : void 0;
    const params = timedSync("refresh.prepareHeaterRouteParams", () => prepareHeaterRouteParams(plannedParams ?? collectedParams));
    const inputKey = paramsCacheKey(params);
    const currentFormKey = paramsCacheKey(collectParams());
    if (lastRefreshCache?.inputKey === inputKey && lastRefreshCache.formKey === currentFormKey && lastRefreshCache.calculation) {
      currentParams = structuredClone(params);
      return restoreRefreshCache(lastRefreshCache);
    }
    debugLog2("refresh.params", {
      area: params.area,
      areaSource: params.areaShape.source,
      optimizationMode: params.optimizationMode,
      traceShapeMode: params.traceShapeMode,
      targetPowerW: params.targetPowerW,
      voltageV: params.voltageV,
      lineWidthMm: params.lineWidthMm
    });
    currentParams = structuredClone(params);
    lastParallelLiteResult = void 0;
    lastMaterialComparison = [];
    await setStoredParams(params);
    if (requestId !== refreshRequestId) {
      return void 0;
    }
    if (params.optimizationMode === "resistance" || params.optimizationMode === "power") {
      if (materialPresetManuallySelected) {
        select("materialPreset").value = params.materialPreset;
      }
      setNumber("materialThicknessMm", params.materialThicknessMm);
      setNumber("materialResistivity", params.materialResistivity);
      updateMaterialReadonly();
      updateOptimizationMode();
      updateLineWidthMode();
      updateSetupModeControls();
      updateAutoBoardSummary(params);
    }
    const issues = timedSync("refresh.validateParams", () => validateParams(params));
    const selectedTraceShape = timedSync("refresh.updateTraceShapeOptions", () => updateTraceShapeOptions(params));
    currentTraceShapeAvailability = selectedTraceShape;
    let calculation;
    if (isResistancePriorityMode(params)) {
      if (!hasBlockingIssue(issues)) {
        try {
          const autoRecommendMaterial = params.traceShapeMode !== "gridExpansion" && !materialPresetManuallySelected && isAutoMaterialRecommendationSelected();
          calculation = params.traceShapeMode === "gridExpansion" ? timedSync("refresh.gridExpansionSingleLine", () => calculateSingleLineResult(params, issues)) : timedSync("refresh.materialCandidates", () => calculateResistancePriorityMaterialResult(params, issues, autoRecommendMaterial));
          if (!calculation) {
            throw new Error("heater.error.noSpacingSolution");
          }
          const selectedMaterial = MATERIALS[calculation.params.materialPreset] ?? MATERIALS.custom;
          if (autoRecommendMaterial) {
            setNumber("materialThicknessMm", calculation.params.materialThicknessMm);
            setNumber("materialResistivity", selectedMaterial.resistivity);
          }
          if (params.traceShapeMode === "gridExpansion") {
            if (gridCalcModeValue() === "fixSpacing") {
              setNumber("lineWidthMm", calculation.route.metrics.actualLineWidthMm);
            } else {
              setNumber("manualSpacingMm", calculation.route.metrics.wireSpacingMm);
            }
            calculation = {
              ...calculation,
              params: {
                ...calculation.params,
                lineWidthMm: calculation.route.metrics.actualLineWidthMm,
                manualSpacingMm: calculation.route.metrics.wireSpacingMm
              }
            };
          } else {
            setNumber("manualSpacingMm", calculation.route.metrics.wireSpacingMm);
          }
          currentParams = structuredClone(calculation.params);
          await setStoredParams(calculation.params);
          updateMaterialReadonly();
          updateLineWidthMode();
          debugLog2("refresh.materialSelected", {
            material: selectedMaterial.preset,
            resistanceOhm: round(calculation.electrical.equivalentResistanceOhm, 4),
            fillRate: round(calculation.route.metrics.fillRate, 4),
            powerErrorRatio: round(calculation.electrical.powerErrorRatio, 4)
          });
        } catch (error) {
          profileLog2("refresh.materialCandidates:error", {
            error: errorMessage(error),
            material: params.materialPreset,
            autoRecommendMaterial: !materialPresetManuallySelected && isAutoMaterialRecommendationSelected()
          });
          issues.push({
            messageKey: errorMessage(error),
            level: "error"
          });
        }
      }
      if (requestId !== refreshRequestId) {
        return void 0;
      }
      renderResolvedCalculation(calculation);
      renderIssues(issues);
      setStatus(issues);
      updateButtons();
      const cacheKey2 = currentPreparedParamsKey();
      lastRefreshCache = {
        inputKey: cacheKey2.inputKey,
        formKey: cacheKey2.formKey,
        calculation,
        parallelLiteResult: lastParallelLiteResult,
        materialComparison: [...lastMaterialComparison],
        traceShapeAvailability: currentTraceShapeAvailability,
        issues: [...issues]
      };
      return calculation;
    }
    if (requestId !== refreshRequestId) {
      return void 0;
    }
    renderResolvedCalculation(calculation);
    renderIssues(issues);
    setStatus(issues);
    updateButtons();
    const cacheKey = currentPreparedParamsKey();
    lastRefreshCache = {
      inputKey: cacheKey.inputKey,
      formKey: cacheKey.formKey,
      calculation,
      parallelLiteResult: lastParallelLiteResult,
      materialComparison: [...lastMaterialComparison],
      traceShapeAvailability: currentTraceShapeAvailability,
      issues: [...issues]
    };
    return calculation;
  }
  async function withBusy(action, loadingButtonId) {
    if (busy) {
      return;
    }
    const startedAt = performance.now();
    profileLog2("busy:start", { loadingButtonId });
    busy = true;
    cancelScheduledCalculationRefresh();
    loadingButtonLockDepth += 1;
    activeLoadingButtonId = loadingButtonId;
    setParameterInputsDisabled(true);
    updateButtons();
    await nextPaint2();
    try {
      await action();
    } catch (error) {
      const message = errorMessage(error);
      profileDone2("busy:error", startedAt, { loadingButtonId, error: message });
      if (error instanceof Error && error.message === "heater.error.noSpacingSolution") {
        showToast(message);
      } else {
        showInfo(message);
      }
    } finally {
      busy = false;
      loadingButtonLockDepth = Math.max(0, loadingButtonLockDepth - 1);
      activeLoadingButtonId = void 0;
      restoreParameterInputState();
      updateButtons();
      profileDone2("busy:done", startedAt, { loadingButtonId });
    }
  }
  async function bestEffortSdkCleanup(action) {
    let timeoutId;
    await Promise.race([
      action(),
      new Promise((resolve) => {
        timeoutId = window.setTimeout(resolve, 3e3);
      })
    ]).finally(() => {
      if (timeoutId !== void 0) {
        window.clearTimeout(timeoutId);
      }
    });
  }
  async function clearGenerated(showMessage) {
    const startedAt = performance.now();
    const existingIds = /* @__PURE__ */ new Set([
      ...[currentParams.startPad, currentParams.endPad].filter((pad) => pad?.isExisting).map((pad) => pad.primitiveId),
      ...(currentParams.ntcKeepouts ?? []).map((region) => region.primitiveId)
    ]);
    const ids = (generatedIds.length > 0 ? generatedIds : getStoredIds("generated")).filter((id) => !existingIds.has(id));
    profileLog2("clearGenerated:start", { ids: ids.length, showMessage });
    await bestEffortSdkCleanup(async () => {
      await removePrimitives(ids);
      await removeTrackPrimitivesByNet([currentParams.netName || DEFAULT_PARAMS.netName, DEFAULT_PARAMS.netName]);
    });
    generatedIds = [];
    await setStoredIds("generated", []);
    if (showMessage) {
      showToast(t("heater.toast.generatedCleared"));
    }
    updateButtons();
    profileDone2("clearGenerated:done", startedAt);
  }
  async function loadBoardAndPadsFromCanvas(showLoadedToast) {
    try {
      const base = collectParams();
      const setup = await readSelectedHeatingSetup(base.netName || DEFAULT_PARAMS.netName);
      const placement = await readBoardPlacement(setup.areaShape, base.customPadPositions ?? false, base.useNtcKeepouts ?? false);
      const bounds = setup.areaShape.bounds;
      const boardArea = {
        x1: bounds.left,
        y1: bounds.top,
        x2: bounds.right,
        y2: bounds.bottom
      };
      const padDiameterMm4 = autoBoardPadDiameterInputMm(base.lineWidthMm);
      const boardEdgeClearanceMm = 2;
      const routeMarginMm = autoBoardRouteMarginMm2({ ...base, area: boardArea, areaShape: setup.areaShape, marginMm: boardEdgeClearanceMm }, boardArea);
      const padCenterInsetMm = routeMarginMm + base.lineWidthMm / 2;
      const pitchMm = Math.max(base.lineWidthMm + preferredWireSpacingMm3(base, base.lineWidthMm), 1e-3);
      const padCenterGapMm = Math.max(padDiameterMm4 + pitchMm, padDiameterMm4 * 2, pitchMm);
      const padCenters = base.customPadPositions ? { start: base.startPoint, end: base.endPoint } : setup.areaShape.kind === "polygon" && base.traceShapeMode === "circular" ? circularPadCenters(
        select("terminalSide").value,
        { x: bounds.centerX, y: bounds.centerY },
        Math.min(bounds.width, bounds.height) / 2,
        padCenterInsetMm,
        padCenterGapMm
      ) : rectangularPadCentersForBounds(
        select("terminalSide").value,
        bounds,
        padCenterInsetMm,
        padCenterGapMm
      );
      const startPad = placement.startPad ?? autoPadAnchor(padCenters.start, "1", netNameFromVoltage(base.voltageV), padDiameterMm4);
      const endPad = placement.endPad ?? autoPadAnchor(padCenters.end, "2", netNameFromVoltage(base.voltageV), padDiameterMm4);
      const next = {
        ...base,
        area: boardArea,
        areaShape: setup.areaShape,
        ntcKeepouts: placement.ntcKeepouts,
        startPoint: startPad.point,
        endPoint: endPad.point,
        startPad,
        endPad,
        netName: netNameFromVoltage(base.voltageV)
      };
      applyParamsToForm(next);
      if (paramsCacheKey(next) !== paramsCacheKey(base))
        lastRefreshCache = void 0;
      currentTraceShapeAvailability = updateTraceShapeOptions(next);
      renderIssues([]);
      setStaleStatus();
      updateButtons();
      await nextPaint2();
      for (const warningKey of setup.warnings.filter((warningKey2) => !SUPPRESSED_SETUP_TOAST_WARNINGS.has(warningKey2))) {
        showToast(t(warningKey));
      }
      if (showLoadedToast) {
        showToast(t("heater.toast.selectionLoaded"));
      }
      return next;
    } catch (error) {
      showToast(errorMessage(error));
      return void 0;
    }
  }
  async function prepareExistingBoardForGenerate() {
    return loadBoardAndPadsFromCanvas(false);
  }
  async function commitExistingPadRings(params) {
    if (params.customPadPositions) {
      await assignExistingPadNets([params.startPad, params.endPad].filter((pad) => Boolean(pad)), params.netName);
      return [];
    }
    const pads = [params.startPad, params.endPad].filter((pad) => Boolean(pad));
    const padIds = await createRoundPads(pads, params.netName);
    pads.forEach((pad, index) => {
      if (padIds[index]) {
        pad.primitiveId = padIds[index];
      }
    });
    const ringIds = await createPadRings(pads, params.netName);
    return [...padIds, ...ringIds];
  }
  function usesFreeEndpointPadMode() {
    const usesBoardPlacement = setupModeValue() === "existing" && (input("customPadPositions").checked || input("ntcEnabled").checked);
    if (usesBoardPlacement || traceShapeModeValue() === "gridExpansion") {
      return false;
    }
    const side = select("terminalSide").value;
    return side === "diagonal" || side === "sameSide";
  }
  function planExistingFreeEndpointPads(params, lineWidthMm = params.lineWidthMm) {
    const bounds = params.areaShape.bounds;
    const plan = planAutoBoardSetup(params, {
      lineWidthMm,
      boardWidthMm: bounds.width,
      boardHeightMm: bounds.height,
      fixedBoardSize: true,
      boardEdgeClearanceMm: 0,
      padDiameterMm: autoBoardPadDiameterInputMm(lineWidthMm),
      terminalSide: select("terminalSide").value,
      origin: { x: bounds.left, y: bounds.top }
    });
    return {
      route: plan.route,
      params: {
        ...plan.params,
        area: params.area,
        areaShape: params.areaShape,
        netName: params.netName
      }
    };
  }
  async function commitExistingFreeEndpointPads(params) {
    const planned = planExistingFreeEndpointPads(params, params.lineWidthMm);
    const ids = await commitExistingPadRings(planned.params);
    return {
      ids,
      route: planned.route,
      params: planned.params
    };
  }
  function autoBoardMaterial(params) {
    return {
      ...MATERIALS[params.materialPreset] ?? MATERIALS[AUTO_RECOMMENDED_MATERIAL_PRESET],
      thicknessMm: params.materialThicknessMm,
      resistivity: params.materialResistivity
    };
  }
  function autoPadAnchor(point, padNumber, netName, diameterMm) {
    return {
      point,
      primitiveId: `auto-${padNumber}`,
      padNumber,
      netName,
      diameterMm,
      isRound: true
    };
  }
  function clampPadCenterToRectBoard2(point, area, padDiameterMm4) {
    const radiusMm = padOuterRadiusFromDiameterMm(padDiameterMm4);
    const left = Math.min(area.x1, area.x2) + radiusMm;
    const right = Math.max(area.x1, area.x2) - radiusMm;
    const top = Math.min(area.y1, area.y2) + radiusMm;
    const bottom = Math.max(area.y1, area.y2) - radiusMm;
    if (left > right || top > bottom) {
      return point;
    }
    return {
      x: Math.min(Math.max(point.x, left), right),
      y: Math.min(Math.max(point.y, top), bottom)
    };
  }
  function padRingLineWidthFromDiameterMm(padDiameterMm4) {
    return padDiameterMm4 < NARROW_PAD_DIAMETER_THRESHOLD_MM4 ? NARROW_PAD_RING_LINE_WIDTH_MM4 : PAD_RING_LINE_WIDTH_MM4;
  }
  function padOuterRadiusFromDiameterMm(padDiameterMm4) {
    return Math.max(0, padDiameterMm4 / 2 + padRingLineWidthFromDiameterMm(padDiameterMm4));
  }
  function circularPadCenters(side, center, radiusMm, padCenterInsetMm, padCenterGapMm) {
    const halfGap = padCenterGapMm / 2;
    const innerRadius = Math.max(0, radiusMm - padCenterInsetMm);
    const axisOffset = Math.sqrt(Math.max(0, innerRadius * innerRadius - halfGap * halfGap));
    if (side === "diagonal") {
      return {
        start: { x: center.x - axisOffset, y: center.y - halfGap },
        end: { x: center.x + axisOffset, y: center.y + halfGap }
      };
    }
    if (side === "sameSide") {
      return {
        start: { x: center.x - axisOffset, y: center.y - halfGap },
        end: { x: center.x + axisOffset, y: center.y - halfGap }
      };
    }
    if (side === "right") {
      return {
        start: { x: center.x + axisOffset, y: center.y - halfGap },
        end: { x: center.x + axisOffset, y: center.y + halfGap }
      };
    }
    if (side === "top") {
      return {
        start: { x: center.x - halfGap, y: center.y + axisOffset },
        end: { x: center.x + halfGap, y: center.y + axisOffset }
      };
    }
    if (side === "bottom") {
      return {
        start: { x: center.x - halfGap, y: center.y - axisOffset },
        end: { x: center.x + halfGap, y: center.y - axisOffset }
      };
    }
    return {
      start: { x: center.x - axisOffset, y: center.y - halfGap },
      end: { x: center.x - axisOffset, y: center.y + halfGap }
    };
  }
  function rectangularPadCentersForBounds(side, bounds, padCenterInsetMm, padCenterGapMm) {
    const halfGap = padCenterGapMm / 2;
    if (side === "diagonal") {
      return {
        start: { x: bounds.left + padCenterInsetMm, y: bounds.top + padCenterInsetMm },
        end: { x: bounds.right - padCenterInsetMm, y: bounds.bottom - padCenterInsetMm }
      };
    }
    if (side === "sameSide") {
      return {
        start: { x: bounds.left + padCenterInsetMm, y: bounds.top + padCenterInsetMm },
        end: { x: bounds.right - padCenterInsetMm, y: bounds.top + padCenterInsetMm }
      };
    }
    if (side === "right") {
      return {
        start: { x: bounds.right - padCenterInsetMm, y: bounds.centerY - halfGap },
        end: { x: bounds.right - padCenterInsetMm, y: bounds.centerY + halfGap }
      };
    }
    if (side === "top") {
      return {
        start: { x: bounds.centerX - halfGap, y: bounds.bottom - padCenterInsetMm },
        end: { x: bounds.centerX + halfGap, y: bounds.bottom - padCenterInsetMm }
      };
    }
    if (side === "bottom") {
      return {
        start: { x: bounds.centerX - halfGap, y: bounds.top + padCenterInsetMm },
        end: { x: bounds.centerX + halfGap, y: bounds.top + padCenterInsetMm }
      };
    }
    return {
      start: { x: bounds.left + padCenterInsetMm, y: bounds.centerY - halfGap },
      end: { x: bounds.left + padCenterInsetMm, y: bounds.centerY + halfGap }
    };
  }
  function plannedAutoBoardParams() {
    const collectedParams = collectParams();
    if (!canCreateBoardSetup(collectedParams)) {
      showInfo(t("heater.error.noSpacingSolution"));
      return void 0;
    }
    const material = autoBoardMaterial(collectedParams);
    const boardWidthMm = numberValue("boardWidthMm", Math.abs(collectedParams.area.x2 - collectedParams.area.x1));
    const boardHeightMm = numberValue("boardHeightMm", Math.abs(collectedParams.area.y2 - collectedParams.area.y1));
    const boardArea = {
      x1: 0,
      y1: 0,
      x2: boardWidthMm,
      y2: boardHeightMm
    };
    const padDiameterMm4 = autoBoardPadDiameterInputMm(collectedParams.lineWidthMm);
    const boardEdgeClearanceMm = 2;
    const targetPitchMm = collectedParams.lineWidthMm + preferredWireSpacingMm3(collectedParams, collectedParams.lineWidthMm);
    const terminalSide2 = select("terminalSide").value;
    const terminalCrossLengthMm = terminalSide2 === "top" || terminalSide2 === "bottom" ? boardWidthMm : boardHeightMm;
    const padCenterInsetMm = Math.max(
      edgeBalancedCenterInsetMm2(collectedParams.lineWidthMm, terminalCrossLengthMm, targetPitchMm),
      padOuterRadiusFromDiameterMm(padDiameterMm4) + collectedParams.lineWidthMm + boardEdgeClearanceMm
    );
    const padCenterGapMm = Math.max(padDiameterMm4 + boardEdgeClearanceMm, padDiameterMm4 * 2);
    const centerX = boardWidthMm / 2;
    const centerY = boardHeightMm / 2;
    const halfGap = padCenterGapMm / 2;
    const padCenters = (() => {
      if (terminalSide2 === "diagonal") {
        return {
          start: { x: padCenterInsetMm, y: padCenterInsetMm },
          end: { x: boardWidthMm - padCenterInsetMm, y: boardHeightMm - padCenterInsetMm }
        };
      }
      if (terminalSide2 === "sameSide") {
        return {
          start: { x: padCenterInsetMm, y: padCenterInsetMm },
          end: { x: boardWidthMm - padCenterInsetMm, y: padCenterInsetMm }
        };
      }
      if (terminalSide2 === "right") {
        return {
          start: { x: boardWidthMm - padCenterInsetMm, y: centerY - halfGap },
          end: { x: boardWidthMm - padCenterInsetMm, y: centerY + halfGap }
        };
      }
      if (terminalSide2 === "top") {
        return {
          start: { x: centerX - halfGap, y: boardHeightMm - padCenterInsetMm },
          end: { x: centerX + halfGap, y: boardHeightMm - padCenterInsetMm }
        };
      }
      if (terminalSide2 === "bottom") {
        return {
          start: { x: centerX - halfGap, y: padCenterInsetMm },
          end: { x: centerX + halfGap, y: padCenterInsetMm }
        };
      }
      return {
        start: { x: padCenterInsetMm, y: centerY - halfGap },
        end: { x: padCenterInsetMm, y: centerY + halfGap }
      };
    })();
    const safePadCenters = {
      start: clampPadCenterToRectBoard2(padCenters.start, boardArea, padDiameterMm4),
      end: clampPadCenterToRectBoard2(padCenters.end, boardArea, padDiameterMm4)
    };
    const startPad = autoPadAnchor(safePadCenters.start, "1", collectedParams.netName, padDiameterMm4);
    const endPad = autoPadAnchor(safePadCenters.end, "2", collectedParams.netName, padDiameterMm4);
    return {
      ...collectedParams,
      area: boardArea,
      areaShape: rectToAreaShape(boardArea, "selected"),
      startPoint: startPad.point,
      endPoint: endPad.point,
      startPad,
      endPad,
      optimizationMode: "resistance",
      materialPreset: material.preset,
      materialThicknessMm: material.thicknessMm,
      materialResistivity: material.resistivity
    };
  }
  function plannedCircularBoardParams() {
    const collectedParams = collectParams();
    if (!canCreateBoardSetup(collectedParams)) {
      showInfo(t("heater.error.noSpacingSolution"));
      return void 0;
    }
    const diameterMm = circleDiameterValue(collectedParams.area);
    if (!Number.isFinite(diameterMm) || diameterMm <= 0) {
      showInfo(t("heater.error.noSpacingSolution"));
      return void 0;
    }
    const radiusMm = diameterMm / 2;
    const material = autoBoardMaterial(collectedParams);
    const boardArea = {
      x1: 0,
      y1: 0,
      x2: diameterMm,
      y2: diameterMm
    };
    const padDiameterMm4 = autoBoardPadDiameterInputMm(collectedParams.lineWidthMm);
    const boardEdgeClearanceMm = 2;
    const routeMarginMm = autoBoardRouteMarginMm2({ ...collectedParams, marginMm: boardEdgeClearanceMm }, boardArea);
    const padCenterInsetMm = routeMarginMm + collectedParams.lineWidthMm / 2;
    const pitchMm = Math.max(collectedParams.lineWidthMm + preferredWireSpacingMm3(collectedParams, collectedParams.lineWidthMm), 1e-3);
    const padCenterGapMm = Math.max(padDiameterMm4 + pitchMm, padDiameterMm4 * 2, pitchMm);
    if (radiusMm - padCenterInsetMm <= padCenterGapMm / 2) {
      showInfo(t("heater.error.noSpacingSolution"));
      return void 0;
    }
    const center = { x: radiusMm, y: radiusMm };
    const padCenters = circularPadCenters(
      select("terminalSide").value,
      center,
      radiusMm,
      padCenterInsetMm,
      padCenterGapMm
    );
    const startPad = autoPadAnchor(padCenters.start, "1", collectedParams.netName, padDiameterMm4);
    const endPad = autoPadAnchor(padCenters.end, "2", collectedParams.netName, padDiameterMm4);
    return {
      ...collectedParams,
      area: boardArea,
      areaShape: circleAreaShape2(center, radiusMm),
      startPoint: startPad.point,
      endPoint: endPad.point,
      startPad,
      endPad,
      optimizationMode: "resistance",
      traceShapeMode: "circular",
      materialPreset: material.preset,
      materialThicknessMm: material.thicknessMm,
      materialResistivity: material.resistivity
    };
  }
  function plannedAutoSetupParams() {
    const collectedParams = collectParams();
    if (setupModeValue() !== "auto") {
      return void 0;
    }
    return collectedParams.traceShapeMode === "circular" ? plannedCircularBoardParams() : plannedAutoBoardParams();
  }
  async function commitAutoBoardSetupForCalculation(calculation) {
    const selectedLineWidthMm2 = lastParallelLiteResult?.recommendation.lineWidthMm || calculation.route.metrics.actualLineWidthMm || calculation.params.lineWidthMm;
    const created = await createAutoBoardSetup(calculation.params, {
      lineWidthMm: selectedLineWidthMm2,
      boardWidthMm: Math.abs(calculation.params.area.x2 - calculation.params.area.x1),
      boardHeightMm: Math.abs(calculation.params.area.y2 - calculation.params.area.y1),
      fixedBoardSize: true,
      boardEdgeClearanceMm: 2,
      padDiameterMm: autoBoardPadDiameterInputMm(selectedLineWidthMm2),
      terminalSide: select("terminalSide").value
    });
    return {
      ids: [...created.boardOutlineIds, ...created.padIds, ...created.padRingIds],
      route: created.plan.route,
      params: created.plan.params
    };
  }
  async function commitAutoBoardSetupForCandidate(candidate) {
    const calculation = candidate.calculation;
    if (!calculation) {
      return void 0;
    }
    const selectedLineWidthMm2 = candidate.parallelResult?.recommendation.lineWidthMm || calculation.route.metrics.actualLineWidthMm || candidate.lineWidthMm || calculation.params.lineWidthMm;
    const created = await createAutoBoardSetup(calculation.params, {
      lineWidthMm: selectedLineWidthMm2,
      boardWidthMm: Math.abs(calculation.params.area.x2 - calculation.params.area.x1),
      boardHeightMm: Math.abs(calculation.params.area.y2 - calculation.params.area.y1),
      fixedBoardSize: true,
      boardEdgeClearanceMm: 2,
      padDiameterMm: autoBoardPadDiameterInputMm(selectedLineWidthMm2),
      terminalSide: select("terminalSide").value
    });
    return { ids: [...created.boardOutlineIds, ...created.padIds, ...created.padRingIds], params: created.plan.params, route: created.plan.route };
  }
  async function generateMaterialComparisonCandidate(candidateIndex) {
    const candidate = lastMaterialComparison[candidateIndex];
    if (!candidate || !materialComparisonCandidateGeneratable(candidate) || !candidate.calculation) {
      showInfo(t("heater.error.noSpacingSolution"));
      return;
    }
    let calculation = candidate.calculation;
    await withBusy(async () => {
      const setupIds = [];
      const autoSetupMode = setupModeValue() === "auto";
      if (autoSetupMode) {
        await clearGenerated(false);
        const setup = await commitAutoBoardSetupForCandidate(candidate);
        if (!setup)
          throw new Error("heater.error.noSpacingSolution");
        setupIds.push(...setup.ids);
        if (!candidate.parallelResult && (setup.params.traceShapeMode === "serpentine" || setup.params.traceShapeMode === "auto")) {
          calculation = calculateSingleLineResultFromRoute(setup.params, [], setup.route);
          candidate.calculation = calculation;
        }
        if (setupIds.length === 0) {
          throw new Error("heater.error.noSpacingSolution");
        }
      } else if (!await prepareExistingBoardForGenerate()) {
        return;
      } else {
        const latest = collectParams();
        if (!candidate.parallelResult) {
          const params = {
            ...calculation.params,
            area: latest.area,
            areaShape: latest.areaShape,
            customPadPositions: latest.customPadPositions,
            useNtcKeepouts: latest.useNtcKeepouts,
            ntcKeepouts: latest.ntcKeepouts,
            startPoint: latest.startPoint,
            endPoint: latest.endPoint,
            startPad: latest.startPad,
            endPad: latest.endPad
          };
          calculation = calculateSingleLineResult(params, []);
          candidate.calculation = calculation;
        } else if (latest.ntcKeepouts?.length || latest.customPadPositions) {
          throw new Error("heater.error.placementChanged");
        }
        await clearGenerated(false);
        if (usesFreeEndpointPadMode()) {
          const existingSetup = await commitExistingFreeEndpointPads(calculation.params);
          setupIds.push(...existingSetup.ids);
          candidate.calculation = {
            ...calculation,
            params: existingSetup.params,
            route: existingSetup.route
          };
          calculation = candidate.calculation;
        } else {
          setupIds.push(...await commitExistingPadRings(collectParams()));
        }
      }
      let ids;
      assertNtcClearance(collectParams(), calculation.route);
      assertSerpentinePadClearance(calculation.params, calculation.route);
      assertRouteClearance(calculation.route.segments, calculation.route.metrics.actualLineWidthMm, calculation.route.metrics.wireSpacingMm);
      if (candidate.parallelResult) {
        const output = outputForNet(candidate.parallelResult.output, calculation.params.netName);
        ids = await createTrackGroups(output.groups);
      } else {
        const segments = segmentsForPcbOutput(calculation);
        ids = await createTrackSegments(
          segments,
          calculation.route.metrics.actualLineWidthMm,
          calculation.params.netName
        );
      }
      if (ids.length === 0) {
        throw new Error("heater.error.noSpacingSolution");
      }
      ids = [...setupIds, ...ids];
      generatedIds = ids;
      await setStoredIds("generated", ids);
      lastParallelLiteResult = candidate.parallelResult;
      lastMaterialComparison = lastMaterialComparison.map((item, index) => ({
        ...item,
        selected: index === candidateIndex
      }));
      renderMaterialComparisonDialog();
      if (candidate.parallelResult) {
        renderParallelLiteResult(candidate.parallelResult, calculation.params);
      } else {
        renderCalculation(calculation);
      }
      updateButtons();
      showToast(t("heater.toast.generateDone"));
      maybeShowLineWidthSpacingAdvice(calculation.route);
    }, "generateRoute");
  }
  async function handleGenerate() {
    await withBusy(async () => {
      const startedAt = performance.now();
      profileLog2("handleGenerate:start", {
        setupMode: setupModeValue(),
        autoRecommend: isAutoMaterialRecommendationSelected()
      });
      const setupIds = [];
      const autoSetupMode = setupModeValue() === "auto";
      const existingPreparedParams = autoSetupMode ? void 0 : await prepareExistingBoardForGenerate();
      if (!autoSetupMode && !existingPreparedParams) {
        profileDone2("handleGenerate:existingPrepareSkipped", startedAt);
        return;
      }
      profileLog2("handleGenerate:getCalculation:start");
      const calculation = await getCalculationForCurrentParams("generateRoute", Boolean(existingPreparedParams));
      profileLog2("handleGenerate:getCalculation:done", {
        hasCalculation: Boolean(calculation),
        resistanceOhm: calculation ? round(calculation.electrical.equivalentResistanceOhm, 2) : void 0
      });
      if (!calculation || hasBlockingIssue(calculation.issues)) {
        if (calculation) {
          renderIssues(calculation.issues);
          const firstBlockingIssue = calculation.issues.find((issue) => issue.level === "error");
          const message = firstBlockingIssue ? issueText(firstBlockingIssue) : t("heater.error.noSpacingSolution");
          traceShapeModeValue() === "gridExpansion" ? showToast(message) : showInfo(message);
        } else {
          traceShapeModeValue() === "gridExpansion" ? showToast(t("heater.error.noSpacingSolution")) : showInfo(t("heater.error.noSpacingSolution"));
        }
        profileDone2("handleGenerate:noCalculation", startedAt);
        return;
      }
      profileLog2("handleGenerate:clear:start");
      await clearGenerated(false);
      profileLog2("handleGenerate:clear:done");
      let outputRoute = calculation.route;
      let outputParams = calculation.params;
      if (autoSetupMode) {
        profileLog2("handleGenerate:commitAutoBoard:start");
        try {
          const autoBoardSetup = await commitAutoBoardSetupForCalculation(calculation);
          setupIds.push(...autoBoardSetup.ids);
          outputRoute = autoBoardSetup.route;
          outputParams = autoBoardSetup.params;
        } catch (error) {
          profileLog2("handleGenerate:commitAutoBoard:error", { error: errorMessage(error) });
          throw error;
        }
        profileLog2("handleGenerate:commitAutoBoard:done", { ids: setupIds.length });
        if (setupIds.length === 0) {
          throw new Error("heater.error.noSpacingSolution");
        }
      } else {
        profileLog2("handleGenerate:commitExistingPadRings:start");
        if (usesFreeEndpointPadMode()) {
          const existingSetup = await commitExistingFreeEndpointPads(calculation.params);
          setupIds.push(...existingSetup.ids);
          outputRoute = existingSetup.route;
          outputParams = existingSetup.params;
        } else {
          setupIds.push(...await commitExistingPadRings(calculation.params));
        }
        profileLog2("handleGenerate:commitExistingPadRings:done", { ids: setupIds.length });
      }
      let ids;
      assertNtcClearance(outputParams, outputRoute);
      assertSerpentinePadClearance(outputParams, outputRoute);
      assertGridPlacementInvariants(outputParams, outputRoute);
      assertRouteClearance(outputRoute.segments, outputRoute.metrics.actualLineWidthMm, outputRoute.metrics.wireSpacingMm);
      if (calculation.params.traceShapeMode !== "gridExpansion" && !outputParams.ntcKeepouts?.length && !outputParams.customPadPositions && lastParallelLiteResult && _parallelResultImprovesResistance(calculation, lastParallelLiteResult)) {
        profileLog2("handleGenerate:createTrackGroups:start", { groups: lastParallelLiteResult.output.groups.length });
        const output = outputForNet(lastParallelLiteResult.output, calculation.params.netName);
        ids = await createTrackGroups(output.groups);
      } else {
        const segments = outputRoute.segments;
        const lineWidthMm = outputRoute.metrics.actualLineWidthMm;
        profileLog2("handleGenerate:createTrackSegments:start", { segments: segments.length });
        ids = await createTrackSegments(
          segments,
          lineWidthMm,
          outputParams.netName
        );
      }
      profileLog2("handleGenerate:createTracks:done", { ids: ids.length });
      if (ids.length === 0) {
        throw new Error("heater.error.noSpacingSolution");
      }
      ids = [...setupIds, ...ids];
      if (ids.length === 0) {
        throw new Error("heater.error.noSpacingSolution");
      }
      generatedIds = ids;
      await setStoredIds("generated", ids);
      if (outputRoute !== calculation.route || outputParams !== calculation.params) {
        const outputCalculation = calculateSingleLineResultFromRoute(outputParams, validateParams(outputParams), outputRoute);
        renderCalculation(outputCalculation);
      }
      updateButtons();
      await nextPaint2();
      showToast(t("heater.toast.generateDone"));
      maybeShowLineWidthSpacingAdvice(outputRoute);
      profileDone2("handleGenerate:done", startedAt, { ids: ids.length });
    }, "generateRoute");
  }
  function manualPad(point, kind) {
    return {
      point,
      primitiveId: `manual-${kind}`,
      padNumber: kind === "start" ? "Manual Start" : "Manual End",
      netName: netNameFromVoltage(numberValue("voltageV", currentParams.voltageV))
    };
  }
  async function handlePick(target) {
    await withBusy(async () => {
      const position = await getMousePositionMm();
      if (!position) {
        showInfo(t("heater.error.mouseOutside"));
        return;
      }
      if (target === "areaA") {
        setNumber("areaX1", position.x);
        setNumber("areaY1", position.y);
      }
      if (target === "areaB") {
        setNumber("areaX2", position.x);
        setNumber("areaY2", position.y);
      }
      if (target === "start") {
        setNumber("startX", position.x);
        setNumber("startY", position.y);
        currentParams.startPad = manualPad(position, "start");
      }
      if (target === "end") {
        setNumber("endX", position.x);
        setNumber("endY", position.y);
        currentParams.endPad = manualPad(position, "end");
      }
      cancelScheduledCalculationRefresh();
      lastRefreshCache = void 0;
      currentTraceShapeAvailability = updateTraceShapeOptions(collectParams());
      renderIssues([]);
      setStaleStatus();
      updateButtons();
    });
  }
  async function handleCalculateResult() {
    await getCalculationForCurrentParams("calculateResult");
  }
  async function handleClearGenerated() {
    const confirmed = await confirmDialog(t("heater.confirm.clearGenerated"));
    if (!confirmed) {
      return;
    }
    await withBusy(async () => {
      await clearGenerated(true);
    }, "clearGenerated");
  }
  function bindEvents() {
    document.querySelectorAll("input, select").forEach((element) => {
      element.addEventListener("input", () => {
        handleParameterInputChange(element);
      });
      element.addEventListener("change", () => {
        handleParameterInputChange(element);
      });
    });
    button("calculateResult").addEventListener("click", () => void handleCalculateResult());
    optionalButton("compareMaterials")?.addEventListener("click", () => void showMaterialComparison());
    optionalButton("closeMaterialComparison")?.addEventListener("click", () => closeMaterialComparison());
    button("generateRoute").addEventListener("click", () => void handleGenerate());
    button("clearGenerated").addEventListener("click", () => void handleClearGenerated());
    optionalButton("pickAreaA")?.addEventListener("click", () => void handlePick("areaA"));
    optionalButton("pickAreaB")?.addEventListener("click", () => void handlePick("areaB"));
    optionalButton("pickStart")?.addEventListener("click", () => void handlePick("start"));
    optionalButton("pickEnd")?.addEventListener("click", () => void handlePick("end"));
  }
  async function init() {
    translateStaticText();
    populateMaterialOptions();
    generatedIds = getStoredIds("generated");
    const stored = getStoredParams();
    applyParamsToForm(mergeStoredParams(stored));
    updateAutoBoardSummary(currentParams);
    bindEvents();
    currentTraceShapeAvailability = updateTraceShapeOptions(currentParams);
    lastParallelLiteResult = void 0;
    lastMaterialComparison = [];
    lastRefreshCache = void 0;
    renderIssues([]);
    resetResults();
    setStaleStatus();
    updateButtons();
  }
  void init();
})();
