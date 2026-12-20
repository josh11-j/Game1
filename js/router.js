window.TransitSim = window.TransitSim || {};

window.TransitSim.Router = (() => {
  const R_EARTH = 6371000;

  function haversineMeters(lat1, lng1, lat2, lng2) {
    if (!Number.isFinite(lat1) || !Number.isFinite(lng1) || !Number.isFinite(lat2) || !Number.isFinite(lng2)) {
      return 0;
    }
    const toRad = Math.PI / 180;
    const dLat = (lat2 - lat1) * toRad;
    const dLng = (lng2 - lng1) * toRad;
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLng / 2) ** 2;
    return 2 * R_EARTH * Math.asin(Math.min(1, Math.max(0, Math.sqrt(Math.max(0, a)))));
  }

  class MinHeap {
    constructor() {
      this.items = [];
    }
    push(node, prio) {
      this.items.push({ node, prio });
      let i = this.items.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (this.items[p].prio <= this.items[i].prio) break;
        [this.items[p], this.items[i]] = [this.items[i], this.items[p]];
        i = p;
      }
    }
    pop() {
      if (this.items.length === 0) return null;
      const top = this.items[0];
      const last = this.items.pop();
      if (this.items.length > 0) {
        this.items[0] = last;
        let i = 0;
        const n = this.items.length;
        while (true) {
          let smallest = i;
          const l = 2 * i + 1;
          const r = 2 * i + 2;
          if (l < n && this.items[l].prio < this.items[smallest].prio) smallest = l;
          if (r < n && this.items[r].prio < this.items[smallest].prio) smallest = r;
          if (smallest === i) break;
          [this.items[i], this.items[smallest]] = [this.items[smallest], this.items[i]];
          i = smallest;
        }
      }
      return top;
    }
    get size() {
      return this.items.length;
    }
  }

  function findNearestRoadNodes(graph, lat, lng, maxMeters = 450, limit = 4) {
    if (!graph || graph.nodes.size === 0) return [];
    const cands = [];

    if (graph.nodeBuckets && graph.nodeBuckets.size > 0) {
      const bx = Math.floor(lng / 0.005);
      const by = Math.floor(lat / 0.0045);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const list = graph.nodeBuckets.get(`${bx + dx},${by + dy}`);
          if (!list) continue;
          for (let i = 0; i < list.length; i++) {
            const pt = list[i];
            const d = haversineMeters(lat, lng, pt.lat, pt.lng);
            if (d <= maxMeters) {
              cands.push({ id: pt.id, dist: d, coord: graph.nodes.get(pt.id) });
            }
          }
        }
      }
    } else {
      for (const [id, pt] of graph.nodes.entries()) {
        if (Math.abs(pt.lat - lat) > 0.006 || Math.abs(pt.lng - lng) > 0.006) continue;
        const d = haversineMeters(lat, lng, pt.lat, pt.lng);
        if (d <= maxMeters) {
          cands.push({ id, dist: d, coord: pt });
        }
      }
    }

    cands.sort((a, b) => a.dist - b.dist);
    return cands.slice(0, limit);
  }

  function findNearestRoadNode(graph, lat, lng, maxMeters = 450) {
    const list = findNearestRoadNodes(graph, lat, lng, maxMeters, 1);
    return list.length > 0 ? list[0] : null;
  }

  function runMultiAStar(graph, startLatLng, endLatLng, startCands, endCands, allowReverseOneway) {
    const startDistMap = new Map();
    const endDistMap = new Map();
    const endPenaltyMap = new Map();
    for (const sc of startCands) startDistMap.set(sc.id, sc.dist);
    for (const ec of endCands) {
      endDistMap.set(ec.id, ec.dist);
      endPenaltyMap.set(ec.id, ec.dist * 6);
    }

    const open = new MinHeap();
    const gScore = new Map();
    const cameFrom = new Map();
    const closed = new Set();

    for (const sc of startCands) {
      const initG = sc.dist * 6;
      gScore.set(sc.id, initG);
      open.push(sc.id, initG + haversineMeters(sc.coord.lat, sc.coord.lng, endLatLng.lat, endLatLng.lng));
    }

    let bestGoal = null;
    let bestGoalCost = Infinity;
    let iterations = 0;
    const MAX_ITER = 18000;

    while (open.size > 0 && iterations < MAX_ITER) {
      iterations++;
      const { node: current, prio } = open.pop();
      if (prio >= bestGoalCost) break;
      if (closed.has(current)) continue;
      closed.add(current);

      const curG = gScore.get(current);
      if (endPenaltyMap.has(current)) {
        const totalGoalCost = curG + endPenaltyMap.get(current);
        if (totalGoalCost < bestGoalCost) {
          bestGoalCost = totalGoalCost;
          bestGoal = current;
        }
        continue;
      }

      const prev = cameFrom.get(current);
      const prevCoord = prev ? graph.nodes.get(prev) : null;
      const curCoord = graph.nodes.get(current);
      const neighbors = graph.adj.get(current) || [];

      for (const edge of neighbors) {
        if (closed.has(edge.to)) continue;
        if (edge.reverseOneway && !allowReverseOneway) continue;

        const nCoord = graph.nodes.get(edge.to);
        if (!nCoord || !curCoord) continue;

        // Penalize acute/hairpin turns (prevents cutting across medians or short cross-links)
        let turnPenalty = 0;
        if (prevCoord) {
          const ax = curCoord.lng - prevCoord.lng;
          const ay = curCoord.lat - prevCoord.lat;
          const bx = nCoord.lng - curCoord.lng;
          const by = nCoord.lat - curCoord.lat;
          const la = Math.hypot(ax, ay);
          const lb = Math.hypot(bx, by);
          if (la > 1e-7 && lb > 1e-7) {
            const dot = (ax * bx + ay * by) / (la * lb);
            if (dot < -0.5) turnPenalty = 220;
            else if (dot < -0.15) turnPenalty = 25;
          }
        }

        const stepCost = (edge.reverseOneway ? edge.dist * 25 : edge.dist) + turnPenalty;
        const tentativeG = curG + stepCost;
        const prevG = gScore.get(edge.to);
        if (prevG === undefined || tentativeG < prevG) {
          cameFrom.set(edge.to, current);
          gScore.set(edge.to, tentativeG);
          const h = haversineMeters(nCoord.lat, nCoord.lng, endLatLng.lat, endLatLng.lng);
          open.push(edge.to, tentativeG + h);
        }
      }
    }

    if (!bestGoal) return null;
    const endDist = endDistMap.get(bestGoal) ?? 999;
    const path = [];
    if (endDist <= 22) path.push([endLatLng.lng, endLatLng.lat]);

    let cur = bestGoal;
    let firstNode = bestGoal;
    while (cur) {
      firstNode = cur;
      const c = graph.nodes.get(cur);
      if (c) path.push([c.lng, c.lat]);
      cur = cameFrom.get(cur);
    }

    const startDist = startDistMap.get(firstNode) ?? 999;
    if (startDist <= 22) path.push([startLatLng.lng, startLatLng.lat]);
    path.reverse();
    return path.length >= 2 ? path : null;
  }

  function findRoadPath(graph, startLatLng, endLatLng) {
    const fallback = [
      [startLatLng.lng, startLatLng.lat],
      [endLatLng.lng, endLatLng.lat]
    ];
    if (!graph || graph.nodes.size === 0) return fallback;

    const rawStart = findNearestRoadNodes(graph, startLatLng.lat, startLatLng.lng, 500, 6);
    const rawEnd = findNearestRoadNodes(graph, endLatLng.lat, endLatLng.lng, 500, 6);
    if (rawStart.length === 0 || rawEnd.length === 0) return fallback;

    // Tight curb-side snap window so stops never jump across divided-boulevard medians
    const startMax = Math.min(45, rawStart[0].dist + 14);
    const endMax = Math.min(45, rawEnd[0].dist + 14);
    const startCands = rawStart.filter((c) => c.dist <= startMax);
    const endCands = rawEnd.filter((c) => c.dist <= endMax);

    if (startCands.length === 0) startCands.push(rawStart[0]);
    if (endCands.length === 0) endCands.push(rawEnd[0]);

    if (rawStart[0].id === rawEnd[0].id && startCands.length === 1 && endCands.length === 1) {
      return [
        [startLatLng.lng, startLatLng.lat],
        [rawStart[0].coord.lng, rawStart[0].coord.lat],
        [endLatLng.lng, endLatLng.lat]
      ];
    }

    // Strict one-way multi-source / multi-target A* picks the optimal curb lane without crossing medians
    return runMultiAStar(graph, startLatLng, endLatLng, startCands, endCands, false) ||
           runMultiAStar(graph, startLatLng, endLatLng, startCands, endCands, true) ||
           fallback;
  }

  function buildDistanceTable(polyline) {
    const cumDist = [0];
    let total = 0;
    if (Array.isArray(polyline)) {
      for (let i = 1; i < polyline.length; i++) {
        const [lng1, lat1] = polyline[i - 1] || [];
        const [lng2, lat2] = polyline[i] || [];
        const seg = haversineMeters(lat1, lng1, lat2, lng2);
        if (Number.isFinite(seg)) total += seg;
        cumDist.push(total);
      }
    }
    return { cumDist, totalMeters: Number.isFinite(total) ? Math.max(1, total) : 1 };
  }

  function computeDirectedBusPass(graph, stations, segmentVias) {
    const segments = [];
    const fullPolyline = [];
    const stationDistances = [0];
    let runningDist = 0;

    for (let i = 0; i < stations.length - 1; i++) {
      const sA = stations[i];
      const sB = stations[i + 1];
      const vias = (segmentVias && segmentVias[i]) || [];
      const chain = [
        { lat: sA.lat, lng: sA.lng },
        ...vias.map((v) => ({ lat: v[1], lng: v[0] })),
        { lat: sB.lat, lng: sB.lng }
      ];

      const segPoly = [];
      for (let k = 0; k < chain.length - 1; k++) {
        const sub = findRoadPath(graph, chain[k], chain[k + 1]);
        for (let p = 0; p < sub.length; p++) {
          if (segPoly.length > 0 && p === 0) continue;
          segPoly.push(sub[p]);
        }
      }

      segments.push(segPoly);
      for (let p = 0; p < segPoly.length; p++) {
        if (fullPolyline.length > 0 && p === 0) continue;
        fullPolyline.push(segPoly[p]);
      }

      const segTable = buildDistanceTable(segPoly);
      runningDist += segTable.totalMeters;
      stationDistances.push(runningDist);
    }

    const table = buildDistanceTable(fullPolyline);
    return {
      segments,
      fullPolyline,
      cumDist: table.cumDist,
      totalMeters: table.totalMeters,
      stationDistances
    };
  }

  function computeBusLineGeometry(graph, stations, segmentVias) {
    const segCount = Math.max(0, stations.length - 1);
    const normVias = Array.from({ length: segCount }, (_, i) =>
      (segmentVias && Array.isArray(segmentVias[i]) ? segmentVias[i] : [])
    );
    const forward = computeDirectedBusPass(graph, stations, normVias);
    const isLoop = stations.length >= 4 && stations[0].id === stations[stations.length - 1].id;
    if (isLoop) {
      return {
        ...forward,
        returnGeom: null
      };
    }
    const revStations = [...stations].reverse();
    const revVias = normVias.slice().reverse().map((v) => [...v].reverse());
    const returnGeom = computeDirectedBusPass(graph, revStations, revVias);
    return {
      ...forward,
      returnGeom
    };
  }

  function sampleQuadraticBezier(p0, p1, p2, steps = 20) {
    const pts = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const u = 1 - t;
      const lng = u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0];
      const lat = u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1];
      pts.push([lng, lat]);
    }
    return pts;
  }

  function computeMetroLineGeometry(stations, segmentVias) {
    const segments = [];
    const fullPolyline = [];
    const stationDistances = [0];
    let runningDist = 0;

    for (let i = 0; i < stations.length - 1; i++) {
      const p0 = [stations[i].lng, stations[i].lat];
      const p2 = [stations[i + 1].lng, stations[i + 1].lat];
      const vias = (segmentVias && segmentVias[i]) || [];
      let segPoly;
      if (vias.length > 0) {
        const mid = vias[0];
        const ctrl = [
          2 * mid[0] - 0.5 * (p0[0] + p2[0]),
          2 * mid[1] - 0.5 * (p0[1] + p2[1])
        ];
        segPoly = sampleQuadraticBezier(p0, ctrl, p2, 24);
      } else {
        segPoly = [p0, p2];
      }

      segments.push(segPoly);
      for (let p = 0; p < segPoly.length; p++) {
        if (fullPolyline.length > 0 && p === 0) continue;
        fullPolyline.push(segPoly[p]);
      }

      const segTable = buildDistanceTable(segPoly);
      runningDist += segTable.totalMeters;
      stationDistances.push(runningDist);
    }

    const table = buildDistanceTable(fullPolyline);
    return {
      segments,
      fullPolyline,
      cumDist: table.cumDist,
      totalMeters: table.totalMeters,
      stationDistances
    };
  }

  function samplePositionAlongLine(geometry, progressMeters) {
    const { fullPolyline, cumDist, totalMeters } = geometry;
    if (!fullPolyline || fullPolyline.length === 0) return null;
    if (fullPolyline.length === 1) {
      return { lng: fullPolyline[0][0], lat: fullPolyline[0][1], bearing: 0 };
    }

    const target = Math.max(0, Math.min(totalMeters, progressMeters));
    let idx = 0;
    while (idx < cumDist.length - 2 && cumDist[idx + 1] < target) {
      idx++;
    }

    const d0 = cumDist[idx];
    const d1 = cumDist[idx + 1];
    const frac = d1 > d0 ? (target - d0) / (d1 - d0) : 0;
    const [lng1, lat1] = fullPolyline[idx];
    const [lng2, lat2] = fullPolyline[idx + 1];
    const lng = lng1 + (lng2 - lng1) * frac;
    const lat = lat1 + (lat2 - lat1) * frac;

    const dx = (lng2 - lng1) * Math.cos((lat1 * Math.PI) / 180);
    const dy = lat2 - lat1;
    const bearing = Math.atan2(dx, dy); // radians from north clockwise

    return { lng, lat, bearing };
  }

  return {
    haversineMeters,
    findNearestRoadNode,
    findRoadPath,
    computeBusLineGeometry,
    computeMetroLineGeometry,
    samplePositionAlongLine
  };
})();
