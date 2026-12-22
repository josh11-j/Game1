window.TransitSim = window.TransitSim || {};

window.TransitSim.Depot = (() => {
  const pathCache = new Map(); // `${depotId}->${stationId}` -> { polyline, totalMeters }

  function clearPathCache() {
    pathCache.clear();
  }

  function getDepotSpec(type) {
    const { CONFIG } = window.TransitSim;
    return (CONFIG.DEPOTS && CONFIG.DEPOTS[type]) || CONFIG.DEPOTS.bus;
  }

  function getDepotLevelSpec(depot) {
    const spec = getDepotSpec(depot.type);
    const lvlIdx = Math.max(0, Math.min(spec.levels.length - 1, (depot.level || 1) - 1));
    const cur = spec.levels[lvlIdx];
    const next = lvlIdx + 1 < spec.levels.length ? spec.levels[lvlIdx + 1] : null;
    return {
      name: spec.name,
      level: lvlIdx + 1,
      maxLevel: spec.levels.length,
      cap: cur.cap,
      repairRate: cur.repairRate,
      dailyMaint: cur.dailyMaint || 0,
      nextCap: next ? next.cap : null,
      nextUpgradeCost: next ? next.upgradeCost : null
    };
  }

  function getCapacityStats(state, type) {
    const depots = (state.depots || []).filter((d) => d.type === type);
    let totalCap = 0;
    for (const d of depots) {
      totalCap += getDepotLevelSpec(d).cap;
    }
    const used = (state.vehicles || []).filter((v) => v.type === type).length;
    return {
      totalCap,
      used,
      available: Math.max(0, totalCap - used),
      depots
    };
  }

  function getDepotUsedCount(state, depotId) {
    return (state.vehicles || []).filter((v) => v.depotId === depotId).length;
  }

  function findDepotWithSpace(state, type) {
    const depots = (state.depots || []).filter((d) => d.type === type);
    for (const d of depots) {
      const cap = getDepotLevelSpec(d).cap;
      if (getDepotUsedCount(state, d.id) < cap) return d;
    }
    return null;
  }

  function findNearestDepot(state, type, lat, lng) {
    const { haversineMeters } = window.TransitSim.Router;
    let best = null;
    let bestDist = Infinity;
    for (const d of state.depots || []) {
      if (d.type !== type) continue;
      const dist = haversineMeters(d.lat, d.lng, lat, lng);
      if (dist < bestDist) {
        bestDist = dist;
        best = d;
      }
    }
    return best;
  }

  function buildMetroTrackCurve(depot, station) {
    const { Router } = window.TransitSim;
    const midLat = (depot.lat + station.lat) * 0.5 + (station.lng - depot.lng) * 0.08;
    const midLng = (depot.lng + station.lng) * 0.5 - (station.lat - depot.lat) * 0.08;
    const pts = [];
    const steps = 10;
    let total = 0;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const u = 1 - t;
      const lng = u * u * depot.lng + 2 * u * t * midLng + t * t * station.lng;
      const lat = u * u * depot.lat + 2 * u * t * midLat + t * t * station.lat;
      if (i > 0) {
        total += Router.haversineMeters(pts[i - 1][1], pts[i - 1][0], lat, lng);
      }
      pts.push([lng, lat]);
    }
    return { polyline: pts, totalMeters: Math.max(30, total) };
  }

  function buildConnectorGeometry(state, depot, station) {
    const { Router } = window.TransitSim;
    if (depot.type === 'tram' && state.roadGraph && state.roadGraph.nodes.size > 0) {
      const coords = Router.findRoadPath(
        state.roadGraph,
        { lat: depot.lat, lng: depot.lng },
        { lat: station.lat, lng: station.lng }
      );
      if (Array.isArray(coords) && coords.length >= 2) {
        return { polyline: coords, totalMeters: polylineLength(coords) };
      }
    }
    return buildMetroTrackCurve(depot, station);
  }

  function polylineLength(pts) {
    const { Router } = window.TransitSim;
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      total += Router.haversineMeters(pts[i - 1][1], pts[i - 1][0], pts[i][1], pts[i][0]);
    }
    return Math.max(30, total);
  }

  function findRailPathFromConnectors(state, depot, targetStationId) {
    const connectors = depot.connectors || [];
    if (connectors.length === 0) return null;

    // Direct 0-hop match
    const direct = connectors.find((c) => c.stationId === targetStationId);
    if (direct && direct.polyline && direct.polyline.length >= 2) {
      return { polyline: [...direct.polyline], totalMeters: direct.totalMeters || polylineLength(direct.polyline) };
    }

    // Build same-type rail adjacency graph using actual line segment polylines
    const adj = new Map();
    const pushEdge = (a, b, segCoords) => {
      if (!adj.has(a)) adj.set(a, []);
      adj.get(a).push({ to: b, coords: segCoords });
    };
    for (const line of state.lines || []) {
      if (line.type !== depot.type || !line.geometry || !line.geometry.segments) continue;
      for (let i = 0; i < line.stationIds.length - 1; i++) {
        const a = line.stationIds[i];
        const b = line.stationIds[i + 1];
        const seg = line.geometry.segments[i];
        if (!seg || seg.length < 2) continue;
        pushEdge(a, b, seg);
        pushEdge(b, a, [...seg].reverse());
      }
    }

    // BFS from all connected stations to targetStationId
    const queue = [];
    const visited = new Set();
    const parent = new Map(); // stationId -> { prev, coords }
    const connByStation = new Map();
    for (const c of connectors) {
      if (!visited.has(c.stationId)) {
        visited.add(c.stationId);
        connByStation.set(c.stationId, c);
        queue.push(c.stationId);
      }
    }

    let found = false;
    while (queue.length > 0) {
      const cur = queue.shift();
      if (cur === targetStationId) {
        found = true;
        break;
      }
      for (const edge of adj.get(cur) || []) {
        if (!visited.has(edge.to)) {
          visited.add(edge.to);
          parent.set(edge.to, { prev: cur, coords: edge.coords });
          queue.push(edge.to);
        }
      }
    }
    if (!found) return null;

    // Reconstruct rail segments backwards
    const segs = [];
    let node = targetStationId;
    while (parent.has(node)) {
      const p = parent.get(node);
      segs.unshift(p.coords);
      node = p.prev;
    }
    const startConn = connByStation.get(node);
    const full = startConn && startConn.polyline ? [...startConn.polyline] : [];
    for (const seg of segs) {
      for (let i = 0; i < seg.length; i++) {
        if (i === 0 && full.length > 0) {
          const last = full[full.length - 1];
          if (Math.abs(last[0] - seg[0][0]) < 1e-6 && Math.abs(last[1] - seg[0][1]) < 1e-6) continue;
        }
        full.push(seg[i]);
      }
    }
    if (full.length < 2) return null;
    return { polyline: full, totalMeters: polylineLength(full) };
  }

  function getDeadheadPath(state, depot, station) {
    if (!depot || !station) return null;
    const isTempOrigin = typeof station.id === 'string' && station.id.startsWith('tmp_');
    const cacheKey = `${depot.id}->${station.id}`;
    if (!isTempOrigin && pathCache.has(cacheKey)) {
      return pathCache.get(cacheKey);
    }

    const { Router } = window.TransitSim;
    let result = null;

    if (depot.type === 'bus') {
      if (!state.roadGraph || state.roadGraph.nodes.size === 0) return null;
      const startSnap = Router.findNearestRoadNode(state.roadGraph, depot.lat, depot.lng, 500);
      const endSnap = Router.findNearestRoadNode(state.roadGraph, station.lat, station.lng, 500);
      if (startSnap && endSnap) {
        const coords = Router.findRoadPath(
          state.roadGraph,
          { lat: depot.lat, lng: depot.lng },
          { lat: station.lat, lng: station.lng }
        );
        if (Array.isArray(coords) && coords.length >= 2) {
          result = { polyline: coords, totalMeters: polylineLength(coords) };
        }
      }
    } else {
      // Metro & Tram must travel strictly via yard connector tracks + same-type rail lines
      result = findRailPathFromConnectors(state, depot, station.id);
    }

    if (result && !isTempOrigin) {
      pathCache.set(cacheKey, result);
    }
    return result;
  }

  function canDepotReachLine(state, depot, line) {
    if (!depot) return true;
    if (!line || !line.stationIds || line.stationIds.length === 0) return false;
    const firstSt = state.stations.find((s) => s.id === line.stationIds[0]);
    if (firstSt && getDeadheadPath(state, depot, firstSt)) return true;
    if (depot.type === 'metro' || depot.type === 'tram') {
      for (let i = 1; i < line.stationIds.length; i++) {
        const st = state.stations.find((s) => s.id === line.stationIds[i]);
        if (st && getDeadheadPath(state, depot, st)) return true;
      }
    }
    return false;
  }

  return {
    clearPathCache,
    getDepotSpec,
    getDepotLevelSpec,
    getCapacityStats,
    getDepotUsedCount,
    findDepotWithSpace,
    findNearestDepot,
    buildMetroTrackCurve,
    buildConnectorGeometry,
    getDeadheadPath,
    canDepotReachLine
  };
})();
