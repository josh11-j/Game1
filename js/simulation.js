window.TransitSim = window.TransitSim || {};

window.TransitSim.Simulation = (() => {
  function emptyTodayFinance() {
    return {
      ticketRevenue: 0,
      busMaint: 0,
      tramMaint: 0,
      metroMaint: 0,
      stationBuildCost: 0,
      vehiclePurchaseCost: 0,
      tileUnlockCost: 0,
      loanRepayment: 0,
      grantIncome: 0,
      energyCost: 0,
      operatingCost: 0
    };
  }

  const state = {
    city: null,
    money: 200000,
    sandboxMode: false,
    vehicleSpeedScale: 1.0,
    demandScale: 1.0,
    dailyRevenue: 0,
    dailyCost: 0,
    finance: {
      today: emptyTodayFinance(),
      history: []
    },
    loans: [], // { id, name, amount, remainingPrincipal, dailyPayment, daysLeft, totalDays }
    completedMissions: [],
    pendingMissionToasts: [],
    cityStats: { modeSharePct: 0, satisfactionPct: 85, totalPassengers: 0, isRushTraffic: false },
    undoStack: [],
    day: 1,
    dayMinutes: 7 * 60, // 07:00
    speed: 1,
    unlockedTiles: new Set(),
    roadGraph: null,
    realStops: [], // { id, name, type, lat, lng, builtStationId }
    demandNodes: [],
    odMap: new Map(),
    stations: [], // { id, name, type, lat, lng, isReal, waiting: Array<{ destStationId, transferred, spawnAtMin }> }
    depots: [],   // { id, name, type, lat, lng, level }
    lines: [],    // { id, name, type, color, stationIds, segmentVias, geometry, baseFare, farePerKm, hasBusLane, schedule, ... }
    vehicles: [], // { id, lineId, type, modelId, depotId, livery, status, condition, deadhead, progressMeters, direction, nextStationIdx, dwellTimer, passengers }
    feedbackFeed: [],
    transferPairs: new Map(), // stationId -> Array<stationId> within 250m
    activeStationIds: new Set(),
    stationReachability: new Map(), // stationId -> Set<stationId>
    stationProfiles: new Map(),
    odDestTables: new Map()
  };

  let idSeq = 1;
  let realStopIdSet = new Set();
  let simElapsedSec = 0;
  function nextId(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${idSeq++}`;
  }

  function resetForCity(city) {
    const { CONFIG, OSM } = window.TransitSim;
    state.city = { ...city };
    state.money = CONFIG.COSTS.startingMoney;
    state.sandboxMode = false;
    state.vehicleSpeedScale = 1.0;
    state.demandScale = 1.0;
    state.dailyRevenue = 0;
    state.dailyCost = 0;
    state.finance = {
      today: emptyTodayFinance(),
      history: []
    };
    state.loans = [];
    state.completedMissions = [];
    state.pendingMissionToasts = [];
    state.cityStats = { modeSharePct: 0, satisfactionPct: 85, totalPassengers: 0, isRushTraffic: false };
    state.undoStack = [];
    state.day = 1;
    state.dayMinutes = 7 * 60;
    state.speed = 1;
    state.unlockedTiles = new Set();
    state.roadGraph = OSM.createEmptyGraph();
    state.realStops = [];
    realStopIdSet = new Set();
    state.demandNodes = [];
    state.odMap = new Map();
    state.stations = [];
    state.depots = [];
    state.lines = [];
    state.vehicles = [];
    state.feedbackFeed = [];
    state.transferPairs = new Map();
    state.activeStationIds = new Set();
    state.stationReachability = new Map();
    state.stationProfiles = new Map();
    state.odDestTables = new Map();
    simElapsedSec = 0;
    spawnAccumulator = 0;
    statsAccumulator = 0;
    if (window.TransitSim.Feedback) window.TransitSim.Feedback.reset();
    if (window.TransitSim.Depot) window.TransitSim.Depot.clearPathCache();
    if (window.TransitSim.Schedule && window.TransitSim.Schedule.reset) window.TransitSim.Schedule.reset();
  }

  function applyFullTestBundle(bundle, radius = 12, options = {}) {
    const { Grid, OSM, Demand } = window.TransitSim;
    const buildStations = options.buildStations !== false;
    if (Array.isArray(options.unlockedTileKeys) && options.unlockedTileKeys.length > 0) {
      for (const k of options.unlockedTileKeys) {
        state.unlockedTiles.add(k);
      }
    } else {
      for (let gy = -radius; gy <= radius; gy++) {
        for (let gx = -radius; gx <= radius; gx++) {
          state.unlockedTiles.add(Grid.tileKey(gx, gy));
        }
      }
    }

    OSM.mergeRoadGraph(state.roadGraph, bundle.roads);

    if (buildStations) {
      // Pre-build all extracted real stations directly into state.stations
      const pushBuilt = (s) => {
        if (realStopIdSet.has(s.id)) return;
        realStopIdSet.add(s.id);
        const station = {
          id: nextId('st'),
          name: s.name,
          type: s.type,
          lat: s.lat,
          lng: s.lng,
          isReal: true,
          realStopId: s.id,
          waiting: []
        };
        state.stations.push(station);
        state.realStops.push({ ...s, builtStationId: station.id });
      };
      (bundle.realMetroStops || []).forEach(pushBuilt);
      (bundle.realBusStops || []).forEach(pushBuilt);
    } else {
      const pushUnbuilt = (s) => {
        if (realStopIdSet.has(s.id)) return;
        realStopIdSet.add(s.id);
        state.realStops.push({ ...s, builtStationId: null });
      };
      (bundle.realMetroStops || []).forEach(pushUnbuilt);
      (bundle.realBusStops || []).forEach(pushUnbuilt);
    }

    state.demandNodes = (bundle.demandHints || []).map((h, i) => ({
      id: `dn_test_${i}`,
      lat: h.lat,
      lng: h.lng,
      kind: h.kind || 'commercial',
      weight: h.weight || 1.4,
      label: h.label || (h.kind === 'residential' ? '住宅區' : h.kind === 'commercial' ? '商辦區' : '熱門地標')
    }));
    state.odMap = Demand.recomputeODMatrix(state.demandNodes);
    if (buildStations) {
      recomputeReachability();
    }
  }

  function applyTileData(gx, gy, bounds, tileData, options = {}) {
    const { Grid, OSM, Demand } = window.TransitSim;
    const key = Grid.tileKey(gx, gy);
    if (state.unlockedTiles.has(key)) return;
    state.unlockedTiles.add(key);

    OSM.mergeRoadGraph(state.roadGraph, tileData.roads);

    const addStop = (s) => {
      if (!realStopIdSet.has(s.id)) {
        realStopIdSet.add(s.id);
        state.realStops.push({ ...s, builtStationId: null });
      }
    };
    (tileData.realBusStops || []).forEach(addStop);
    (tileData.realMetroStops || []).forEach(addStop);

    const newNodes = Demand.generateDemandNodesForTile(bounds, tileData.demandHints, gx, gy);
    state.demandNodes.push(...newNodes);
    if (!options.deferOD) {
      state.odMap = Demand.recomputeODMatrix(state.demandNodes);
    }
  }

  function finalizeTileBatch() {
    state.odMap = window.TransitSim.Demand.recomputeODMatrix(state.demandNodes);
  }

  function isLatLngUnlocked(lat, lng) {
    if (!state.city) return false;
    const { Grid } = window.TransitSim;
    const { gx, gy } = Grid.latLngToTile(state.city.lat, state.city.lng, lat, lng);
    return state.unlockedTiles.has(Grid.tileKey(gx, gy));
  }

  function pushUndo(action) {
    state.undoStack.push(action);
    if (state.undoStack.length > 20) state.undoStack.shift();
  }

  function canUndo() {
    return state.undoStack.length > 0;
  }

  function undoLastAction() {
    const act = state.undoStack.pop();
    if (!act) return { ok: false, error: '沒有可復原的操作' };

    if (act.type === 'addStation') {
      const res = deleteStation(act.stationId);
      if (!res.ok) {
        state.undoStack.push(act);
        return res;
      }
      if (!state.sandboxMode && act.cost > 0) {
        state.money += act.cost;
        state.finance.today.stationBuildCost = Math.max(0, state.finance.today.stationBuildCost - act.cost);
      }
      return { ok: true, message: '已復原：移除剛建立的站點並退回費用' };
    }

    if (act.type === 'createLine') {
      deleteLine(act.lineId);
      if (!state.sandboxMode && act.infraCost > 0) {
        state.money += act.infraCost;
        state.finance.today.stationBuildCost = Math.max(0, state.finance.today.stationBuildCost - act.infraCost);
      }
      return { ok: true, message: '已復原：撤銷剛建立的路線' };
    }

    if (act.type === 'setSegmentVia') {
      const line = state.lines.find((l) => l.id === act.lineId);
      if (line && line.segmentVias) {
        line.segmentVias[act.segIdx] = act.prevVias || [];
        recomputeLineGeometry(line);
      }
      return { ok: true, message: '已復原：恢復路線改道' };
    }

    if (act.type === 'moveStation') {
      const st = state.stations.find((s) => s.id === act.stationId);
      if (!st) return { ok: false, error: '找不到要復原位置的站點' };
      if (st.realStopId) {
        const curRs = state.realStops.find((r) => r.id === st.realStopId);
        if (curRs && curRs.builtStationId === st.id) curRs.builtStationId = null;
      }
      st.lat = act.prevLat;
      st.lng = act.prevLng;
      st.realStopId = act.prevRealStopId || null;
      st.isReal = Boolean(act.prevIsReal);
      if (st.realStopId) {
        const prevRs = state.realStops.find((r) => r.id === st.realStopId);
        if (prevRs) prevRs.builtStationId = st.id;
      }
      for (const ln of state.lines) {
        if (ln.stationIds.includes(st.id)) recomputeLineGeometry(ln);
      }
      for (const dp of state.depots || []) {
        if (Array.isArray(dp.connectors)) {
          for (const c of dp.connectors) {
            if (c.stationId === st.id) {
              const geom = window.TransitSim.Depot.buildConnectorGeometry(state, dp, st);
              c.polyline = geom.polyline;
              c.totalMeters = geom.totalMeters;
            }
          }
        }
      }
      if (window.TransitSim.Depot) window.TransitSim.Depot.clearPathCache();
      recomputeReachability();
      if (!state.sandboxMode && act.cost > 0) {
        state.money += act.cost;
        state.finance.today.stationBuildCost = Math.max(0, state.finance.today.stationBuildCost - act.cost);
      }
      return { ok: true, message: '已復原：移回站點並退回搬遷費用' };
    }

    if (act.type === 'buyVehicle') {
      const idx = state.vehicles.findIndex((v) => v.id === act.vehicleId && v.lineId === null && v.status === 'parked');
      if (idx === -1) return { ok: false, error: '該車輛已派上線，請先召回再撤銷' };
      state.vehicles.splice(idx, 1);
      if (!state.sandboxMode && act.cost > 0) {
        state.money += act.cost;
        state.finance.today.vehiclePurchaseCost = Math.max(0, state.finance.today.vehiclePurchaseCost - act.cost);
      }
      return { ok: true, message: '已復原：取消購車並退回全額' };
    }

    if (act.type === 'addDepot') {
      const res = deleteDepot(act.depotId);
      if (!res.ok) {
        state.undoStack.push(act);
        return res;
      }
      if (!state.sandboxMode && act.cost > 0) {
        state.money += act.cost;
        state.finance.today.stationBuildCost = Math.max(0, state.finance.today.stationBuildCost - act.cost);
      }
      return { ok: true, message: '已復原：移除剛建造的車庫／機廠並退回費用' };
    }

    return { ok: false, error: '無法復原此操作' };
  }

  function addDepot({ type, lat, lng, name = null }) {
    const { Depot, Router } = window.TransitSim;
    const spec = Depot.getDepotSpec(type);
    let finalLat = lat;
    let finalLng = lng;
    let roadNodeId = null;

    if (type === 'bus') {
      const snap = Router.findNearestRoadNode(state.roadGraph, lat, lng, 120);
      if (!snap) {
        return { ok: false, error: '公車車庫須建於道路旁（120m 內需有道路）' };
      }
      finalLat = snap.coord.lat;
      finalLng = snap.coord.lng;
      roadNodeId = snap.id;
    }

    const cost = state.sandboxMode ? 0 : spec.buildCost;
    if (!state.sandboxMode && state.money < cost) {
      return { ok: false, error: `資金不足（建造${spec.name}需要 $${cost.toLocaleString()}）` };
    }
    if (!state.sandboxMode) {
      state.money -= cost;
      state.finance.today.stationBuildCost += cost;
    }
    const count = state.depots.filter((d) => d.type === type).length + 1;
    const depot = {
      id: nextId('dp'),
      name: name || `${spec.name} ${count}`,
      type,
      lat: finalLat,
      lng: finalLng,
      roadNodeId,
      connectedStationIds: [],
      connectors: [],
      level: 1
    };
    state.depots.push(depot);
    pushUndo({ type: 'addDepot', depotId: depot.id, cost });
    return { ok: true, depot, cost };
  }

  function connectDepotToStation(depotId, stationId) {
    const { Depot } = window.TransitSim;
    const depot = state.depots.find((d) => d.id === depotId);
    const station = state.stations.find((s) => s.id === stationId);
    if (!depot || !station) return { ok: false, error: '找不到場站或車站' };
    if (depot.type !== station.type) {
      return { ok: false, error: '僅能連接同類型的車站（例如地鐵機廠連接地鐵站）' };
    }
    if (!Array.isArray(depot.connectedStationIds)) depot.connectedStationIds = [];
    if (!Array.isArray(depot.connectors)) depot.connectors = [];
    if (depot.connectedStationIds.includes(stationId)) {
      return { ok: false, error: '此場站已連接該車站' };
    }

    const geom = Depot.buildConnectorGeometry(state, depot, station);
    const cost = calcInfraCost(depot.type, geom.totalMeters);
    if (!state.sandboxMode && cost > 0) {
      if (state.money < cost) {
        return { ok: false, error: `資金不足（聯絡軌建設費需 $${cost.toLocaleString()}）` };
      }
      state.money -= cost;
      state.finance.today.stationBuildCost += cost;
    }

    depot.connectedStationIds.push(stationId);
    depot.connectors.push({
      stationId,
      polyline: geom.polyline,
      totalMeters: geom.totalMeters
    });
    Depot.clearPathCache();
    return { ok: true, depot, station, cost };
  }

  function disconnectDepotStation(depotId, stationId) {
    const { Depot } = window.TransitSim;
    const depot = state.depots.find((d) => d.id === depotId);
    if (!depot) return { ok: false, error: '找不到場站' };
    depot.connectedStationIds = (depot.connectedStationIds || []).filter((id) => id !== stationId);
    depot.connectors = (depot.connectors || []).filter((c) => c.stationId !== stationId);
    Depot.clearPathCache();
    return { ok: true };
  }

  function upgradeDepot(depotId) {
    const { Depot } = window.TransitSim;
    const depot = state.depots.find((d) => d.id === depotId);
    if (!depot) return { ok: false, error: '找不到場站' };
    const info = Depot.getDepotLevelSpec(depot);
    if (!info.nextUpgradeCost) return { ok: false, error: '已達最高等級' };
    const cost = state.sandboxMode ? 0 : info.nextUpgradeCost;
    if (!state.sandboxMode && state.money < cost) {
      return { ok: false, error: `資金不足（升級需要 $${cost.toLocaleString()}）` };
    }
    if (!state.sandboxMode) {
      state.money -= cost;
      state.finance.today.stationBuildCost += cost;
    }
    depot.level = info.level + 1;
    return { ok: true, depot, cost };
  }

  function renameDepot(depotId, newName) {
    const depot = state.depots.find((d) => d.id === depotId);
    const trimmed = (newName || '').trim();
    if (!depot || !trimmed) return { ok: false, error: '場站名稱不可為空' };
    depot.name = trimmed.slice(0, 24);
    return { ok: true, depot };
  }

  function deleteDepot(depotId) {
    const hasVehicles = state.vehicles.some((v) => v.depotId === depotId);
    if (hasVehicles) {
      return { ok: false, error: '此場站仍有歸屬車輛，請先出售或調配車輛至其他場站後再拆除' };
    }
    const idx = state.depots.findIndex((d) => d.id === depotId);
    if (idx === -1) return { ok: false, error: '找不到場站' };
    state.depots.splice(idx, 1);
    return { ok: true };
  }

  function addStation({ name, type, lat, lng, realStopId = null }) {
    const { CONFIG } = window.TransitSim;
    const baseCost = type === 'metro' ? CONFIG.COSTS.metroStop : type === 'tram' ? CONFIG.COSTS.tramStop : CONFIG.COSTS.busStop;
    const rawCost = realStopId ? Math.round(baseCost * (1 - CONFIG.COSTS.realStationDiscount)) : baseCost;
    const cost = state.sandboxMode ? 0 : rawCost;

    if (!state.sandboxMode && state.money < cost) {
      return { ok: false, error: `資金不足（需要 $${cost.toLocaleString()}）` };
    }

    if (!state.sandboxMode) {
      state.money -= cost;
      state.finance.today.stationBuildCost += cost;
    }
    const station = {
      id: nextId('st'),
      name: name || (type === 'metro' ? `地鐵站 ${state.stations.length + 1}` : type === 'tram' ? `輕軌站 ${state.stations.length + 1}` : `公車站 ${state.stations.length + 1}`),
      type,
      lat,
      lng,
      isReal: Boolean(realStopId),
      realStopId,
      waiting: []
    };
    state.stations.push(station);

    if (realStopId) {
      const rs = state.realStops.find((r) => r.id === realStopId);
      if (rs) rs.builtStationId = station.id;
    }

    recomputeReachability();
    pushUndo({ type: 'addStation', stationId: station.id, cost });
    return { ok: true, station, cost };
  }

  function getStationCost(type) {
    const { CONFIG } = window.TransitSim;
    return type === 'metro' ? CONFIG.COSTS.metroStop : type === 'tram' ? CONFIG.COSTS.tramStop : CONFIG.COSTS.busStop;
  }

  function moveStation(stationId, newLat, newLng, snapRealStopId = null) {
    if (!Number.isFinite(newLat) || !Number.isFinite(newLng)) {
      return { ok: false, error: '無效的座標位置' };
    }
    const st = state.stations.find((s) => s.id === stationId);
    if (!st) return { ok: false, error: '找不到站點' };
    if (!isLatLngUnlocked(newLat, newLng)) {
      return { ok: false, error: '請先解鎖該區塊，才能將站點搬遷至此處' };
    }

    const movedMeters = window.TransitSim.Router.haversineMeters(st.lat, st.lng, newLat, newLng);
    const sameRealStop = (snapRealStopId || null) === (st.realStopId || null);
    if (movedMeters < 5 && sameRealStop) {
      return { ok: true, noChange: true, station: st, cost: 0 };
    }

    const rawCost = getStationCost(st.type);
    const cost = state.sandboxMode ? 0 : rawCost;
    if (!state.sandboxMode && state.money < cost) {
      return { ok: false, error: `資金不足（搬遷站點需要 $${cost.toLocaleString()}）` };
    }

    const prevLat = st.lat;
    const prevLng = st.lng;
    const prevRealStopId = st.realStopId || null;
    const prevIsReal = Boolean(st.isReal);

    if (prevRealStopId) {
      const oldRs = state.realStops.find((r) => r.id === prevRealStopId);
      if (oldRs && oldRs.builtStationId === st.id) oldRs.builtStationId = null;
    }

    st.lat = newLat;
    st.lng = newLng;
    if (snapRealStopId) {
      const newRs = state.realStops.find((r) => r.id === snapRealStopId && r.type === st.type && !r.builtStationId);
      if (newRs) {
        newRs.builtStationId = st.id;
        st.realStopId = newRs.id;
        st.isReal = true;
      } else {
        st.realStopId = null;
        st.isReal = false;
      }
    } else {
      st.realStopId = null;
      st.isReal = false;
    }

    if (!state.sandboxMode && cost > 0) {
      state.money -= cost;
      state.finance.today.stationBuildCost += cost;
    }

    for (const ln of state.lines) {
      if (ln.stationIds.includes(st.id)) {
        recomputeLineGeometry(ln);
      }
    }
    for (const dp of state.depots || []) {
      if (Array.isArray(dp.connectors)) {
        for (const c of dp.connectors) {
          if (c.stationId === st.id) {
            const geom = window.TransitSim.Depot.buildConnectorGeometry(state, dp, st);
            c.polyline = geom.polyline;
            c.totalMeters = geom.totalMeters;
          }
        }
      }
    }
    if (window.TransitSim.Depot) window.TransitSim.Depot.clearPathCache();
    recomputeReachability();
    pushUndo({
      type: 'moveStation',
      stationId: st.id,
      prevLat,
      prevLng,
      prevRealStopId,
      prevIsReal,
      cost
    });
    return { ok: true, station: st, cost };
  }

  function renameStation(stationId, newName) {
    const st = state.stations.find((s) => s.id === stationId);
    const trimmed = (newName || '').trim();
    if (!st || !trimmed) return { ok: false, error: '站名不可為空' };
    st.name = trimmed.slice(0, 24);
    return { ok: true, station: st };
  }

  function renameLine(lineId, newName) {
    const ln = state.lines.find((l) => l.id === lineId);
    const trimmed = (newName || '').trim();
    if (!ln || !trimmed) return { ok: false, error: '路線名稱不可為空' };
    ln.name = trimmed.slice(0, 24);
    return { ok: true, line: ln };
  }

  function setGlobalVehicleSpeed(scale) {
    state.vehicleSpeedScale = Math.max(0.5, Math.min(2.5, Number(scale) || 1.0));
    return state.vehicleSpeedScale;
  }

  function setLineSpeed(lineId, scale) {
    const ln = state.lines.find((l) => l.id === lineId);
    if (!ln) return null;
    ln.speedScale = Math.max(0.5, Math.min(2.0, Number(scale) || 1.0));
    return ln.speedScale;
  }

  function recordTileUnlockCost(cost) {
    if (!state.sandboxMode && cost > 0) {
      state.finance.today.tileUnlockCost += cost;
    }
  }

  function deleteStation(stationId) {
    const usedByLine = state.lines.some((l) => l.stationIds.includes(stationId));
    if (usedByLine) {
      return { ok: false, error: '此站仍有路線停靠，請先移除相關路線。' };
    }
    const idx = state.stations.findIndex((s) => s.id === stationId);
    if (idx === -1) return { ok: false, error: '找不到站點' };
    const st = state.stations[idx];
    if (st.realStopId) {
      const rs = state.realStops.find((r) => r.id === st.realStopId);
      if (rs) rs.builtStationId = null;
    }
    state.stations.splice(idx, 1);
    for (const d of state.depots || []) {
      if (Array.isArray(d.connectedStationIds)) {
        d.connectedStationIds = d.connectedStationIds.filter((id) => id !== stationId);
      }
      if (Array.isArray(d.connectors)) {
        d.connectors = d.connectors.filter((c) => c.stationId !== stationId);
      }
    }
    if (window.TransitSim.Depot) window.TransitSim.Depot.clearPathCache();
    recomputeReachability();
    return { ok: true };
  }

  function recomputeLineGeometry(line) {
    const { Router } = window.TransitSim;
    const stations = line.stationIds.map((id) => state.stations.find((s) => s.id === id)).filter(Boolean);
    if (stations.length < 2) return;
    if (line.type === 'bus' || line.type === 'tram') {
      line.geometry = Router.computeBusLineGeometry(state.roadGraph, stations, line.segmentVias);
    } else {
      line.geometry = Router.computeMetroLineGeometry(stations, line.segmentVias);
    }
    if (window.TransitSim.Depot) window.TransitSim.Depot.clearPathCache();
  }

  function calcInfraCost(type, meters) {
    const { CONFIG } = window.TransitSim;
    if (state.sandboxMode) return 0;
    const km = Math.max(0, meters / 1000);
    if (type === 'tram') return Math.round(km * (CONFIG.COSTS.tramTrackPerKm || 28000));
    if (type === 'metro') return Math.round(km * (CONFIG.COSTS.metroTunnelPerKm || 95000));
    return 0;
  }

  function createLine({ type, stationIds, color, turnaroundStationId = null }) {
    const { CONFIG, Schedule } = window.TransitSim;
    if (stationIds.length < 2) return { ok: false, error: '至少需要 2 個站點' };

    const validTurnaround = (turnaroundStationId && stationIds.slice(1, -1).includes(turnaroundStationId))
      ? turnaroundStationId
      : null;

    const lineNum = state.lines.filter((l) => l.type === type).length + 1;
    const segmentVias = Array.from({ length: stationIds.length - 1 }, () => []);
    const line = {
      id: nextId('ln'),
      name: type === 'metro' ? `M${lineNum} 地鐵線` : type === 'tram' ? `T${lineNum} 輕軌線` : `${lineNum} 號公車`,
      type,
      color: color || CONFIG.LINE_COLORS[state.lines.length % CONFIG.LINE_COLORS.length],
      stationIds: [...stationIds],
      segmentVias,
      geometry: null,
      baseFare: CONFIG.SPECS[type].baseFare,
      farePerKm: CONFIG.SPECS[type].farePerKm,
      speedScale: 1.0,
      hasBusLane: false,
      autoSpaceDispatch: true,
      turnaroundStationId: validTurnaround,
      preferredModelId: null,
      nextDepartureSimSec: 0,
      schedule: Schedule ? Schedule.createDefaultSchedule(1) : null,
      passengersCarried: 0,
      revenue: 0,
      todayPassengers: 0,
      todayRevenue: 0
    };

    recomputeLineGeometry(line);
    const infraCost = calcInfraCost(type, line.geometry ? line.geometry.totalMeters : 0);
    if (!state.sandboxMode && infraCost > 0) {
      if (state.money < infraCost) {
        const infraLabel = type === 'metro' ? '地鐵隧道開挖費' : '輕軌鋪軌費';
        return { ok: false, error: `資金不足（${infraLabel}需要 $${infraCost.toLocaleString()}）` };
      }
      state.money -= infraCost;
      state.finance.today.stationBuildCost += infraCost;
    }

    state.lines.push(line);
    recomputeReachability();
    pushUndo({ type: 'createLine', lineId: line.id, infraCost });
    return { ok: true, line, infraCost };
  }

  function setLineColor(lineId, color) {
    const line = state.lines.find((l) => l.id === lineId);
    if (line) line.color = color;
  }

  function resetLineVias(lineId) {
    const line = state.lines.find((l) => l.id === lineId);
    if (!line) return;
    line.segmentVias = Array.from({ length: Math.max(0, line.stationIds.length - 1) }, () => []);
    recomputeLineGeometry(line);
  }

  function removeStationFromLine(lineId, stopIndex) {
    const line = state.lines.find((l) => l.id === lineId);
    if (!line || line.stationIds.length <= 2) {
      return { ok: false, error: '路線至少需保留 2 個站點' };
    }
    if (!Number.isInteger(stopIndex) || stopIndex < 0 || stopIndex >= line.stationIds.length) {
      return { ok: false, error: '無效的站點索引' };
    }
    const [removedId] = line.stationIds.splice(stopIndex, 1);
    if (line.turnaroundStationId === removedId && !line.stationIds.includes(removedId)) {
      line.turnaroundStationId = null;
    }
    const stillOnLine = line.stationIds.includes(removedId);
    for (const v of state.vehicles) {
      if (v.lineId !== lineId) continue;
      if (typeof v.lastStationIdx === 'number' && v.lastStationIdx > stopIndex) {
        v.lastStationIdx -= 1;
      } else if (v.lastStationIdx === stopIndex) {
        v.lastStationIdx = -1;
      }
      if (!stillOnLine && Array.isArray(v.passengers) && v.passengers.length > 0) {
        v.passengers = v.passengers.filter((p) => p.destStationId !== removedId);
      }
    }
    const prevSegCount = Math.max(0, line.stationIds.length); // length before splice was stationIds.length + 1
    const nextVias = Array.from({ length: prevSegCount }, (_, i) =>
      (Array.isArray(line.segmentVias) && Array.isArray(line.segmentVias[i])) ? line.segmentVias[i] : []
    );
    if (stopIndex === 0) {
      nextVias.splice(0, 1);
    } else if (stopIndex === prevSegCount) {
      nextVias.splice(prevSegCount - 1, 1);
    } else {
      nextVias.splice(stopIndex - 1, 2, []);
    }
    line.segmentVias = nextVias;
    recomputeLineGeometry(line);
    recomputeReachability();
    return { ok: true };
  }

  function insertStationIntoLine(lineId, insertIndex, stationId) {
    const line = state.lines.find((l) => l.id === lineId);
    const st = state.stations.find((s) => s.id === stationId);
    if (!line || !st) return { ok: false, error: '找不到路線或站點' };
    if (st.type !== line.type) return { ok: false, error: '站點類型與路線不符' };
    const idx = Math.max(0, Math.min(line.stationIds.length, insertIndex));
    if ((idx > 0 && line.stationIds[idx - 1] === stationId) || (idx < line.stationIds.length && line.stationIds[idx] === stationId)) {
      return { ok: false, error: '相鄰站點不可重複' };
    }
    const prevStationIds = [...line.stationIds];
    const prevSegmentVias = line.segmentVias ? line.segmentVias.map((v) => [...v]) : null;
    const prevGeometry = line.geometry;
    const prevMeters = prevGeometry ? prevGeometry.totalMeters : 0;
    line.stationIds.splice(idx, 0, stationId);
    const prevSegCount = Math.max(0, prevStationIds.length - 1);
    const nextVias = Array.from({ length: prevSegCount }, (_, i) =>
      (prevSegmentVias && Array.isArray(prevSegmentVias[i])) ? prevSegmentVias[i].map((v) => ({ ...v })) : []
    );
    if (idx === 0) {
      nextVias.splice(0, 0, []);
    } else if (idx >= prevStationIds.length) {
      nextVias.splice(nextVias.length, 0, []);
    } else {
      nextVias.splice(idx - 1, 1, [], []);
    }
    line.segmentVias = nextVias;
    recomputeLineGeometry(line);
    const addedMeters = Math.max(0, (line.geometry ? line.geometry.totalMeters : 0) - prevMeters);
    const infraCost = calcInfraCost(line.type, addedMeters);
    if (!state.sandboxMode && infraCost > 0) {
      if (state.money < infraCost) {
        line.stationIds = prevStationIds;
        line.segmentVias = prevSegmentVias;
        line.geometry = prevGeometry;
        return { ok: false, error: `資金不足（擴建需要 $${infraCost.toLocaleString()}）` };
      }
      state.money -= infraCost;
      state.finance.today.stationBuildCost += infraCost;
    }
    for (const v of state.vehicles) {
      if (v.lineId === lineId && typeof v.lastStationIdx === 'number' && v.lastStationIdx >= idx) {
        v.lastStationIdx += 1;
      }
    }
    recomputeReachability();
    return { ok: true, infraCost };
  }

  function closeLineLoop(lineId) {
    const line = state.lines.find((l) => l.id === lineId);
    if (!line || line.stationIds.length < 3) {
      return { ok: false, error: '至少需要 3 個站點才能閉合環狀線' };
    }
    if (line.stationIds[0] === line.stationIds[line.stationIds.length - 1]) {
      return { ok: false, error: '此路線已經是環狀線' };
    }
    const prevStationIds = [...line.stationIds];
    const prevSegmentVias = line.segmentVias ? line.segmentVias.map((v) => [...v]) : null;
    const prevGeometry = line.geometry;
    const prevMeters = prevGeometry ? prevGeometry.totalMeters : 0;
    line.stationIds.push(line.stationIds[0]);
    if (!line.segmentVias) line.segmentVias = [];
    line.segmentVias.push([]);
    recomputeLineGeometry(line);
    const addedMeters = Math.max(0, (line.geometry ? line.geometry.totalMeters : 0) - prevMeters);
    const infraCost = calcInfraCost(line.type, addedMeters);
    if (!state.sandboxMode && infraCost > 0) {
      if (state.money < infraCost) {
        line.stationIds = prevStationIds;
        line.segmentVias = prevSegmentVias;
        line.geometry = prevGeometry;
        return { ok: false, error: `資金不足（閉合環狀線需要 $${infraCost.toLocaleString()}）` };
      }
      state.money -= infraCost;
      state.finance.today.stationBuildCost += infraCost;
    }
    recomputeReachability();
    return { ok: true, infraCost };
  }

  function reverseLine(lineId) {
    const line = state.lines.find((l) => l.id === lineId);
    if (!line) return { ok: false };
    const n = line.stationIds.length;
    const oldTotal = line.geometry ? line.geometry.totalMeters : 0;
    const oldReturnTotal = line.geometry && line.geometry.returnGeom ? line.geometry.returnGeom.totalMeters : 0;
    line.stationIds.reverse();
    if (line.segmentVias) {
      line.segmentVias.reverse();
      line.segmentVias = line.segmentVias.map((v) => [...v].reverse());
    }
    recomputeLineGeometry(line);
    const newTotal = line.geometry ? line.geometry.totalMeters : 0;
    const newReturnTotal = line.geometry && line.geometry.returnGeom ? line.geometry.returnGeom.totalMeters : 0;
    for (const v of state.vehicles) {
      if (v.lineId !== lineId) continue;
      const hadReturn = oldReturnTotal > 0;
      const oldDir = v.direction || 1;
      v.direction = oldDir === 1 ? -1 : 1;
      if (typeof v.lastStationIdx === 'number' && v.lastStationIdx >= 0) {
        v.lastStationIdx = Math.max(0, Math.min(n - 1, (n - 1) - v.lastStationIdx));
      }
      if (hadReturn && newReturnTotal > 0) {
        const refOld = oldDir === -1 ? oldReturnTotal : oldTotal;
        const refNew = v.direction === -1 ? newReturnTotal : newTotal;
        const ratio = refOld > 0 ? Math.max(0, Math.min(1, v.progressMeters / refOld)) : 0;
        v.progressMeters = (1 - ratio) * refNew;
      } else if (oldTotal > 0) {
        const ratio = Math.max(0, Math.min(1, v.progressMeters / oldTotal));
        v.progressMeters = (1 - ratio) * newTotal;
      }
    }
    return { ok: true };
  }

  function appendStationToLine(lineId, stationId) {
    const line = state.lines.find((l) => l.id === lineId);
    const st = state.stations.find((s) => s.id === stationId);
    if (!line || !st) return { ok: false, error: '找不到路線或站點' };
    if (st.type !== line.type) return { ok: false, error: '站點類型與路線不符' };
    if (line.stationIds[line.stationIds.length - 1] === stationId) {
      return { ok: false, error: '此站已是路線終點站' };
    }
    const prevStationIds = [...line.stationIds];
    const prevSegmentVias = line.segmentVias ? line.segmentVias.map((v) => [...v]) : null;
    const prevGeometry = line.geometry;
    const prevMeters = prevGeometry ? prevGeometry.totalMeters : 0;
    line.stationIds.push(stationId);
    if (!line.segmentVias) line.segmentVias = [];
    line.segmentVias.push([]);
    recomputeLineGeometry(line);
    const addedMeters = Math.max(0, (line.geometry ? line.geometry.totalMeters : 0) - prevMeters);
    const infraCost = calcInfraCost(line.type, addedMeters);
    if (!state.sandboxMode && infraCost > 0) {
      if (state.money < infraCost) {
        line.stationIds = prevStationIds;
        line.segmentVias = prevSegmentVias;
        line.geometry = prevGeometry;
        return { ok: false, error: `資金不足（延伸需要 $${infraCost.toLocaleString()}）` };
      }
      state.money -= infraCost;
      state.finance.today.stationBuildCost += infraCost;
    }
    recomputeReachability();
    return { ok: true, infraCost };
  }

  function setSegmentVia(lineId, segIdx, lngLat) {
    if (!Array.isArray(lngLat) || lngLat.length < 2 || !Number.isFinite(lngLat[0]) || !Number.isFinite(lngLat[1])) {
      return;
    }
    const line = state.lines.find((l) => l.id === lineId);
    const segCount = line ? Math.max(0, line.stationIds.length - 1) : 0;
    if (!line || segIdx < 0 || segIdx >= segCount) return;
    if (!Array.isArray(line.segmentVias) || line.segmentVias.length < segCount) {
      const next = Array.from({ length: segCount }, (_, i) =>
        (Array.isArray(line.segmentVias && line.segmentVias[i]) ? line.segmentVias[i] : [])
      );
      line.segmentVias = next;
    }
    // Keep single primary draggable waypoint per segment for clean UX (can be moved freely)
    line.segmentVias[segIdx] = [lngLat];
    recomputeLineGeometry(line);
  }

  function clearSegmentVia(lineId, segIdx) {
    const line = state.lines.find((l) => l.id === lineId);
    if (!line || !line.segmentVias || !line.segmentVias[segIdx]) return;
    line.segmentVias[segIdx] = [];
    recomputeLineGeometry(line);
  }

  function buyVehicle(typeOrModelId, livery = null, preferredDepotId = null) {
    const { Fleet, Depot } = window.TransitSim;
    const isModelId = Boolean(window.TransitSim.CONFIG.VEHICLE_MODELS && window.TransitSim.CONFIG.VEHICLE_MODELS[typeOrModelId]);
    const model = isModelId
      ? Fleet.getModel(typeOrModelId)
      : Fleet.getModel(Fleet.defaultModelId(typeOrModelId), typeOrModelId);
    const type = model.type;

    let depot = null;
    if (preferredDepotId) {
      const pref = state.depots.find((d) => d.id === preferredDepotId && d.type === type);
      if (pref) {
        const cap = Depot.getDepotLevelSpec(pref).cap;
        if (Depot.getDepotUsedCount(state, pref.id) >= cap) {
          return { ok: false, error: `所選場站「${pref.name}」車位已滿，請選擇其他場站或升級` };
        }
        depot = pref;
      }
    }
    if (!depot) {
      depot = Depot.findDepotWithSpace(state, type);
    }
    if (!depot) {
      const spec = Depot.getDepotSpec(type);
      return { ok: false, error: `車位不足！請先在地圖建造或升級「${spec.name}」` };
    }

    const cost = state.sandboxMode ? 0 : model.cost;
    if (!state.sandboxMode && state.money < cost) {
      return { ok: false, error: `資金不足（需要 $${cost.toLocaleString()}）` };
    }
    if (!state.sandboxMode) {
      state.money -= cost;
      state.finance.today.vehiclePurchaseCost += cost;
    }
    const vehicle = {
      id: nextId('vh'),
      lineId: null,
      scheduledStandbyLineId: null,
      type,
      modelId: model.id,
      depotId: depot.id,
      livery: livery || null,
      status: 'parked',
      condition: 100,
      deadhead: null,
      progressMeters: 0,
      direction: 1,
      dwellTimer: 0,
      lastStationIdx: -1,
      passengers: []
    };
    state.vehicles.push(vehicle);
    pushUndo({ type: 'buyVehicle', vehicleId: vehicle.id, cost });
    return { ok: true, vehicle, model, cost, depot };
  }

  function takeLoan(loanOptionId) {
    const { CONFIG } = window.TransitSim;
    if (state.loans.length >= 3) {
      return { ok: false, error: '同時最多僅能持有 3 筆貸款' };
    }
    const opt = CONFIG.LOANS.find((l) => l.id === loanOptionId);
    if (!opt) return { ok: false, error: '找不到貸款方案' };

    state.money += opt.amount;
    const loan = {
      id: nextId('ln_bank'),
      name: opt.name,
      amount: opt.amount,
      remainingPrincipal: opt.amount,
      dailyPayment: opt.dailyPayment,
      daysLeft: opt.days,
      totalDays: opt.days
    };
    state.loans.push(loan);
    return { ok: true, loan };
  }

  function repayLoanEarly(loanId) {
    const idx = state.loans.findIndex((l) => l.id === loanId);
    if (idx === -1) return { ok: false, error: '找不到該筆貸款' };
    const loan = state.loans[idx];
    if (!state.sandboxMode && state.money < loan.remainingPrincipal) {
      return { ok: false, error: `資金不足（提前清償需 $${loan.remainingPrincipal.toLocaleString()}）` };
    }
    if (!state.sandboxMode) {
      const payoff = loan.remainingPrincipal;
      state.money -= payoff;
      state.finance.today.loanRepayment = (state.finance.today.loanRepayment || 0) + payoff;
    }
    state.loans.splice(idx, 1);
    return { ok: true };
  }

  function reassignVehicleDepot(vehicleId, targetDepotId) {
    const { Depot } = window.TransitSim;
    const v = state.vehicles.find((item) => item.id === vehicleId);
    const targetDepot = state.depots.find((d) => d.id === targetDepotId);
    if (!v || !targetDepot) return { ok: false, error: '找不到車輛或目標場站' };
    if (v.type !== targetDepot.type) return { ok: false, error: '僅能調派至同類型的場站' };
    if (v.depotId === targetDepotId) return { ok: false, error: '此車輛已歸屬該場站' };
    const cap = Depot.getDepotLevelSpec(targetDepot).cap;
    if (Depot.getDepotUsedCount(state, targetDepotId) >= cap) {
      return { ok: false, error: `目標場站「${targetDepot.name}」車位已滿（${cap}/${cap}）` };
    }
    const prevDepotId = v.depotId;
    v.depotId = targetDepotId;
    if (v.status === 'pulling-in') {
      const rerouted = startPullIn(v, null, { keepCurrentOnFail: true });
      if (!rerouted) {
        v.depotId = prevDepotId;
        return { ok: false, error: `目標場站「${targetDepot.name}」無法連接該路線，無法於回庫途中改派` };
      }
    }
    return { ok: true, vehicle: v, targetDepot };
  }

  function sellIdleVehicle(typeOrModelId) {
    const { Fleet } = window.TransitSim;
    const isModelId = Boolean(window.TransitSim.CONFIG.VEHICLE_MODELS && window.TransitSim.CONFIG.VEHICLE_MODELS[typeOrModelId]);
    const idx = state.vehicles.findIndex((v) =>
      v.status === 'parked' && !v.lineId && (isModelId ? v.modelId === typeOrModelId : v.type === typeOrModelId)
    );
    if (idx === -1) return { ok: false, error: '車庫沒有閒置停放的對應車輛可出售' };
    const [removed] = state.vehicles.splice(idx, 1);
    const model = Fleet.getModel(removed.modelId, removed.type);
    const refund = state.sandboxMode ? 0 : Math.round(model.cost * 0.5);
    if (!state.sandboxMode) {
      state.money += refund;
    }
    return { ok: true, refund };
  }

  function getFleetStats() {
    let busIdle = 0, busActive = 0, tramIdle = 0, tramActive = 0, metroIdle = 0, metroActive = 0;
    const byModel = {};
    for (const v of state.vehicles) {
      const mId = v.modelId || window.TransitSim.Fleet.defaultModelId(v.type);
      if (!byModel[mId]) byModel[mId] = { idle: 0, active: 0 };
      const isActive = v.status !== 'parked' && Boolean(v.lineId);
      if (isActive) byModel[mId].active++; else byModel[mId].idle++;

      if (v.type === 'metro') {
        if (isActive) metroActive++; else metroIdle++;
      } else if (v.type === 'tram') {
        if (isActive) tramActive++; else tramIdle++;
      } else {
        if (isActive) busActive++; else busIdle++;
      }
    }
    return { busIdle, busActive, tramIdle, tramActive, metroIdle, metroActive, byModel };
  }

  function samplePolyline(polyline, distMeters) {
    const { Router } = window.TransitSim;
    if (!polyline || polyline.length === 0) return null;
    if (polyline.length === 1) return { lng: polyline[0][0], lat: polyline[0][1], bearing: 0 };
    let acc = 0;
    for (let i = 1; i < polyline.length; i++) {
      const a = polyline[i - 1];
      const b = polyline[i];
      const segLen = Math.max(0.5, Router.haversineMeters(a[1], a[0], b[1], b[0]));
      if (acc + segLen >= distMeters || i === polyline.length - 1) {
        const t = Math.max(0, Math.min(1, (distMeters - acc) / segLen));
        return {
          lng: a[0] + (b[0] - a[0]) * t,
          lat: a[1] + (b[1] - a[1]) * t,
          bearing: Math.atan2(b[0] - a[0], b[1] - a[1])
        };
      }
      acc += segLen;
    }
    const last = polyline[polyline.length - 1];
    return { lng: last[0], lat: last[1], bearing: 0 };
  }

  function startPullOut(vehicle, line) {
    const { Depot, Fleet } = window.TransitSim;
    const autoSpace = line.autoSpaceDispatch !== false;
    const lineVehicles = state.vehicles.filter((v) => v.lineId === line.id && v.id !== vehicle.id);
    const existingCount = lineVehicles.length;
    const totalMeters = line.geometry ? line.geometry.totalMeters : 1000;

    const depot = vehicle.depotId ? state.depots.find((d) => d.id === vehicle.depotId) : null;
    const firstSt = line.stationIds.length > 0 ? state.stations.find((s) => s.id === line.stationIds[0]) : null;
    let deadheadPath = null;
    let targetStIdx = 0;

    if (depot && firstSt) {
      deadheadPath = Depot.getDeadheadPath(state, depot, firstSt);
      if (!deadheadPath && (depot.type === 'metro' || depot.type === 'tram')) {
        // Also check if depot connects to any other station on the same line
        for (let i = 1; i < line.stationIds.length; i++) {
          const st = state.stations.find((s) => s.id === line.stationIds[i]);
          const alt = st ? Depot.getDeadheadPath(state, depot, st) : null;
          if (alt) {
            deadheadPath = alt;
            targetStIdx = i;
            break;
          }
        }
      }
      if (!deadheadPath) {
        const msg = (depot.type === 'metro' || depot.type === 'tram')
          ? '機廠尚未鋪設聯絡軌連接至該路線！請點擊機廠「🔗 連接車站」鋪設聯絡軌。'
          : '公車車庫無法經由道路到達該路線起點，請確認道路連通。';
        return { ok: false, error: msg };
      }
    }

    vehicle.lineId = line.id;
    vehicle.pendingRecall = false;
    vehicle.dwellTimer = 0;
    vehicle.lastStationIdx = -1;
    vehicle.passengers = [];

    let launchDelay = 0;
    if (autoSpace) {
      const model = Fleet.getModel(vehicle.modelId, vehicle.type);
      const speedMps = Math.max(2, (model.speedKmh * 1000) / 3600);
      const roundTripMeters = (line.geometry && line.geometry.returnGeom)
        ? totalMeters + line.geometry.returnGeom.totalMeters
        : totalMeters * 2;
      const totalLineVehicles = Math.max(2, existingCount + 1);
      const roundTripSimSec = (roundTripMeters / speedMps) / 30;
      const headwaySimSec = Math.max(4, Math.min(20, roundTripSimSec / totalLineVehicles));
      const scheduledAt = Math.max(simElapsedSec, line.nextDepartureSimSec || 0);
      launchDelay = Math.max(0, scheduledAt - simElapsedSec);
      line.nextDepartureSimSec = scheduledAt + headwaySimSec;
    }

    if (depot && deadheadPath && deadheadPath.polyline && deadheadPath.polyline.length >= 2) {
      const targetProgress = (line.geometry && line.geometry.stationDistances && line.geometry.stationDistances[targetStIdx]) || 0;
      vehicle.status = 'pulling-out';
      vehicle.deadhead = {
        polyline: deadheadPath.polyline,
        totalMeters: deadheadPath.totalMeters,
        progressMeters: 0,
        launchDelay,
        targetProgress,
        targetDirection: 1
      };
      vehicle.lat = depot.lat;
      vehicle.lng = depot.lng;
      return { ok: true };
    }
    // No physical depot linked: still honor staggered departure queue from first station
    if (firstSt && launchDelay > 0) {
      vehicle.status = 'pulling-out';
      vehicle.deadhead = {
        polyline: [[firstSt.lng, firstSt.lat], [firstSt.lng, firstSt.lat]],
        totalMeters: 1,
        progressMeters: 0,
        launchDelay,
        targetProgress: 0,
        targetDirection: 1
      };
      vehicle.lat = firstSt.lat;
      vehicle.lng = firstSt.lng;
      return { ok: true };
    }
    vehicle.status = 'in-service';
    vehicle.deadhead = null;
    vehicle.progressMeters = 0;
    vehicle.direction = 1;
    return { ok: true };
  }

  function startPullIn(vehicle, fromStation = null, options = {}) {
    const { Depot } = window.TransitSim;
    const depot = vehicle.depotId ? state.depots.find((d) => d.id === vehicle.depotId) : null;
    let origin = fromStation;
    if (!origin && vehicle.lat !== undefined && vehicle.lng !== undefined) {
      if (vehicle.type === 'bus') {
        origin = { id: `tmp_${Math.round(vehicle.lat * 1000)}_${Math.round(vehicle.lng * 1000)}`, lat: vehicle.lat, lng: vehicle.lng };
      } else {
        const line = vehicle.lineId ? state.lines.find((l) => l.id === vehicle.lineId) : null;
        if (line && line.stationIds.length > 0) {
          let nearest = null;
          let bestDist = Infinity;
          for (const sid of line.stationIds) {
            const st = state.stations.find((s) => s.id === sid);
            if (!st) continue;
            const d = window.TransitSim.Router.haversineMeters(vehicle.lat, vehicle.lng, st.lat, st.lng);
            if (d < bestDist) {
              bestDist = d;
              nearest = st;
            }
          }
          origin = nearest;
        }
      }
    }
    if (depot && origin) {
      const path = Depot.getDeadheadPath(state, depot, origin);
      if (path && path.polyline && path.polyline.length >= 2) {
        vehicle.passengers = [];
        vehicle.pendingRecall = false;
        vehicle.dwellTimer = 0;
        vehicle.lastStationIdx = -1;
        vehicle.status = 'pulling-in';
        vehicle.deadhead = {
          polyline: [...path.polyline].reverse(),
          totalMeters: path.totalMeters,
          progressMeters: 0
        };
        return true;
      }
    }
    if (options && options.keepCurrentOnFail) {
      return false;
    }
    vehicle.passengers = [];
    vehicle.pendingRecall = false;
    vehicle.dwellTimer = 0;
    vehicle.lastStationIdx = -1;
    vehicle.status = 'parked';
    vehicle.lineId = null;
    vehicle.deadhead = null;
    vehicle.lat = undefined;
    vehicle.lng = undefined;
    return false;
  }

  function requestRecallVehicle(v) {
    if (v.status === 'pulling-out' && v.deadhead && v.deadhead.launchDelay > 0) {
      // Hasn't left depot yet: cancel immediately and recalculate line's nextDepartureSimSec
      const prevLineId = v.lineId;
      v.status = 'parked';
      v.lineId = null;
      v.deadhead = null;
      v.pendingRecall = false;
      v.lat = undefined;
      v.lng = undefined;
      if (prevLineId) {
        const line = state.lines.find((l) => l.id === prevLineId);
        if (line) {
          let maxWaitEnd = simElapsedSec;
          for (const ov of state.vehicles) {
            if (ov.lineId === prevLineId && ov.status === 'pulling-out' && ov.deadhead && ov.deadhead.launchDelay > 0) {
              const end = simElapsedSec + ov.deadhead.launchDelay;
              if (end > maxWaitEnd) maxWaitEnd = end;
            }
          }
          line.nextDepartureSimSec = maxWaitEnd;
        }
      }
      return { ok: true, pending: false };
    }
    if (v.status === 'pulling-out') {
      startPullIn(v);
      return { ok: true, pending: false };
    }
    if (v.status === 'in-service') {
      v.pendingRecall = true;
      return { ok: true, pending: true };
    }
    return { ok: false };
  }

  function findReachableIdleVehicle(line, preferredModelId = null) {
    const { Depot } = window.TransitSim;
    const canReach = (v) => {
      if (!v.depotId || !Depot || !Depot.canDepotReachLine) return true;
      const dp = state.depots.find((d) => d.id === v.depotId);
      return Depot.canDepotReachLine(state, dp, line);
    };
    if (preferredModelId) {
      const pref = state.vehicles.find((v) => v.status === 'parked' && !v.lineId && v.type === line.type && v.modelId === preferredModelId && canReach(v));
      if (pref) return pref;
      const prefUnreachable = state.vehicles.find((v) => v.status === 'parked' && !v.lineId && v.type === line.type && v.modelId === preferredModelId);
      if (prefUnreachable) return { __unreachablePreferred: true };
    }
    const anyReach = state.vehicles.find((v) => v.status === 'parked' && !v.lineId && v.type === line.type && canReach(v));
    if (anyReach) return anyReach;
    // Return any idle vehicle so startPullOut reports the exact connectivity error
    return state.vehicles.find((v) => v.status === 'parked' && !v.lineId && v.type === line.type) || null;
  }

  function assignVehicleToLine(lineId, preferredModelId = null) {
    const line = state.lines.find((l) => l.id === lineId);
    if (!line) return { ok: false, error: '找不到路線' };
    const activeCount = state.vehicles.filter((v) =>
      v.lineId === lineId && !v.pendingRecall && (v.status === 'in-service' || v.status === 'pulling-out')
    ).length;
    if (line.schedule && line.schedule.enabled) {
      const cap = Math.max(1, line.schedule.maxVehicles || 4);
      if (activeCount >= cap) {
        return { ok: false, error: `已達此路線自動排班上限 (${cap} 輛)` };
      }
    }
    const idle = findReachableIdleVehicle(line, preferredModelId);
    if (idle && idle.__unreachablePreferred) {
      return { ok: false, error: '所選車型目前位於未連通場站，請先鋪設聯絡軌或改選其他車型' };
    }
    if (!idle) {
      const label = line.type === 'metro' ? '地鐵' : line.type === 'tram' ? '輕軌' : '公車';
      return {
        ok: false,
        error: `車庫沒有閒置的${label}，請先到「🏢 車庫」購買！`
      };
    }

    const res = startPullOut(idle, line);
    if (!res.ok) return res;
    idle.scheduledStandbyLineId = line.id;
    if (line.schedule && line.schedule.enabled && window.TransitSim.Demand) {
      const pCls = window.TransitSim.Demand.getPeriodInfo(state.dayMinutes).cls;
      const p = line.schedule.periods[pCls];
      if (p) {
        p.targetVehicles = Math.min(line.schedule.maxVehicles || 4, Math.max(p.targetVehicles || 0, activeCount + 1));
        p.active = p.targetVehicles > 0;
      }
    }
    return { ok: true, vehicle: idle };
  }

  function setLinePreferredModel(lineId, modelId) {
    const line = state.lines.find((l) => l.id === lineId);
    if (!line) return { ok: false, error: '找不到路線' };
    line.preferredModelId = modelId || null;
    return { ok: true, preferredModelId: line.preferredModelId };
  }

  function recallVehicleFromLine(lineId, vehicleId = null, preferredModelId = null) {
    const line = state.lines.find((l) => l.id === lineId);
    let v = null;
    if (vehicleId) {
      v = state.vehicles.find((item) => item.id === vehicleId && item.lineId === lineId && !item.pendingRecall);
    } else if (preferredModelId) {
      v = state.vehicles.find((item) => item.lineId === lineId && item.modelId === preferredModelId && !item.pendingRecall && item.status === 'pulling-out') ||
          state.vehicles.find((item) => item.lineId === lineId && item.modelId === preferredModelId && !item.pendingRecall && item.status === 'in-service');
    } else {
      v = state.vehicles.find((item) => item.lineId === lineId && !item.pendingRecall && (item.status === 'in-service' || item.status === 'pulling-out'));
    }
    if (!v) return { ok: false, error: preferredModelId ? '此路線目前沒有該車型可召回' : '沒有可召回的服役車輛' };
    const res = requestRecallVehicle(v);
    if (res.ok) {
      v.scheduledStandbyLineId = null;
    }
    if (res.ok && line && line.schedule && line.schedule.enabled && window.TransitSim.Demand) {
      const activeCount = state.vehicles.filter((ov) =>
        ov.lineId === lineId && !ov.pendingRecall && (ov.status === 'in-service' || ov.status === 'pulling-out')
      ).length;
      const pCls = window.TransitSim.Demand.getPeriodInfo(state.dayMinutes).cls;
      const p = line.schedule.periods[pCls];
      if (p) {
        p.targetVehicles = Math.max(0, Math.min(p.targetVehicles || 0, activeCount));
        p.active = p.targetVehicles > 0;
      }
    }
    return res;
  }

  function setLineScheduleCap(lineId, newCap) {
    const { Schedule } = window.TransitSim;
    const line = state.lines.find((l) => l.id === lineId);
    if (!line || !Schedule) return null;
    const sched = Schedule.ensureLineSchedule(line);
    const oldCap = sched.maxVehicles || 4;
    const cap = Schedule.applyCapToSchedule(line, newCap, oldCap);
    syncLineScheduleNow(lineId);
    return cap;
  }

  function toggleLineAutoSchedule(lineId, enabled) {
    const { Schedule, Demand } = window.TransitSim;
    const line = state.lines.find((l) => l.id === lineId);
    if (!line || !Schedule) return false;
    const sched = Schedule.ensureLineSchedule(line);
    if (enabled) {
      const curActive = state.vehicles.filter((v) =>
        v.lineId === lineId && !v.pendingRecall && (v.status === 'in-service' || v.status === 'pulling-out')
      ).length;
      const cap = Math.max(1, curActive || sched.maxVehicles || 2);
      sched.maxVehicles = cap;
      sched.enabled = true;
      const pCls = Demand ? Demand.getPeriodInfo(state.dayMinutes).cls : 'midday';
      const mid = Math.max(1, Math.ceil(cap * 0.5));
      sched.periods.morning = { active: true, targetVehicles: cap };
      sched.periods.midday = { active: true, targetVehicles: mid };
      sched.periods.evening = { active: true, targetVehicles: cap };
      sched.periods.night = { active: false, targetVehicles: 0 };
      // Preserve currently running count for the active period so toggling ON never abruptly recalls buses
      if (curActive > 0 && sched.periods[pCls]) {
        sched.periods[pCls].active = true;
        sched.periods[pCls].targetVehicles = curActive;
      }
      syncLineScheduleNow(lineId);
    } else {
      sched.enabled = false;
      for (const v of state.vehicles) {
        if (v.status === 'parked' && v.scheduledStandbyLineId === lineId) {
          v.scheduledStandbyLineId = null;
        }
      }
    }
    return sched.enabled;
  }

  function syncLineScheduleNow(lineId) {
    const { Schedule, Demand } = window.TransitSim;
    const line = state.lines.find((l) => l.id === lineId);
    if (!line || !Schedule || !Demand) return;
    if (!line.schedule || !line.schedule.enabled) return;
    const pCls = Demand.getPeriodInfo(state.dayMinutes).cls;
    Schedule.syncLineSchedule(state, line, pCls, simElapsedSec, {
      dispatchVehicle: (veh, ln) => startPullOut(veh, ln),
      recallVehicle: (veh) => requestRecallVehicle(veh)
    });
  }

  function deleteLine(lineId) {
    for (const v of state.vehicles) {
      if (v.lineId === lineId) {
        v.scheduledStandbyLineId = null;
        v.status = 'parked';
        v.lineId = null;
        v.deadhead = null;
        v.passengers = [];
        v.lat = undefined;
        v.lng = undefined;
      }
    }
    state.lines = state.lines.filter((l) => l.id !== lineId);
    recomputeReachability();
  }

  function toggleAutoSpaceDispatch(lineId) {
    const line = state.lines.find((l) => l.id === lineId);
    if (!line) return null;
    line.autoSpaceDispatch = !(line.autoSpaceDispatch !== false);
    if (line.autoSpaceDispatch) {
      evenOutLineVehicles(lineId);
    }
    return line.autoSpaceDispatch;
  }

  function evenOutLineVehicles(lineId) {
    const line = state.lines.find((l) => l.id === lineId);
    if (!line || !line.geometry) return { ok: false };
    const active = state.vehicles.filter((v) => v.lineId === lineId && v.status === 'in-service' && !v.pendingRecall);
    if (active.length === 0) return { ok: false, error: '此路線目前沒有線上營運車輛' };
    const total = line.geometry.totalMeters;
    const returnTotal = line.geometry.returnGeom ? line.geometry.returnGeom.totalMeters : total;
    const isOneWayLoop = isLoopLine(line) && line.type !== 'metro';
    for (let i = 0; i < active.length; i++) {
      const dir = isOneWayLoop ? 1 : (i % 2 === 0 ? 1 : -1);
      const len = (dir === -1 && line.geometry.returnGeom) ? returnTotal : total;
      active[i].direction = dir;
      active[i].progressMeters = (i / active.length) * len;
      active[i].dwellTimer = 0;
      active[i].lastStationIdx = -1;
    }
    return { ok: true, count: active.length };
  }

  function upgradeBusLane(lineId) {
    const { CONFIG } = window.TransitSim;
    const line = state.lines.find((l) => l.id === lineId);
    if (!line || line.type !== 'bus') return { ok: false, error: '僅公車路線可升級專用道' };
    if (line.hasBusLane) return { ok: false, error: '此路線已擁有公車專用道' };
    const km = line.geometry ? line.geometry.totalMeters / 1000 : 1;
    const cost = state.sandboxMode ? 0 : Math.max(10000, Math.round(km * CONFIG.COSTS.busLanePerKm));
    if (!state.sandboxMode && state.money < cost) {
      return { ok: false, error: `資金不足（公車專用道需 $${cost.toLocaleString()}）` };
    }
    if (!state.sandboxMode) {
      state.money -= cost;
      state.finance.today.stationBuildCost += cost;
    }
    line.hasBusLane = true;
    return { ok: true, cost };
  }

  function recomputeReachability() {
    const { haversineMeters } = window.TransitSim.Router;
    const adj = new Map();
    const transferPairs = new Map();
    const activeIds = new Set();

    for (const line of state.lines) {
      for (let i = 0; i < line.stationIds.length; i++) {
        const sid = line.stationIds[i];
        activeIds.add(sid);
        if (!adj.has(sid)) adj.set(sid, new Set());
      }
      for (let i = 0; i < line.stationIds.length - 1; i++) {
        const a = line.stationIds[i];
        const b = line.stationIds[i + 1];
        if (adj.has(a) && adj.has(b)) {
          adj.get(a).add(b);
          adj.get(b).add(a);
        }
      }
    }

    // O(N) spatial-bucketed 250m transfer linking
    const buckets = new Map();
    for (const s of state.stations) {
      const bx = Math.floor(s.lng / 0.0025);
      const by = Math.floor(s.lat / 0.0023);
      const k = `${bx},${by}`;
      if (!buckets.has(k)) buckets.set(k, []);
      buckets.get(k).push(s);
    }

    const activeSnapshot = Array.from(activeIds);
    for (const sid of activeSnapshot) {
      const a = state.stations.find((s) => s.id === sid);
      if (!a) continue;
      if (!transferPairs.has(a.id)) transferPairs.set(a.id, []);
      const bx = Math.floor(a.lng / 0.0025);
      const by = Math.floor(a.lat / 0.0023);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const list = buckets.get(`${bx + dx},${by + dy}`);
          if (!list) continue;
          for (const b of list) {
            if (b.id === a.id) continue;
            if (haversineMeters(a.lat, a.lng, b.lat, b.lng) <= 250) {
              if (activeIds.has(b.id)) {
                adj.get(a.id).add(b.id);
                adj.get(b.id).add(a.id);
                transferPairs.get(a.id).push(b.id);
              }
            }
          }
        }
      }
    }

    state.transferPairs = transferPairs;
    state.activeStationIds = activeIds;

    // Exact 0-transfer + 1-transfer boardable reachability matching handleStationStop (no hop-0 walk-to-other-station ghosts)
    const linesByStation = new Map();
    for (const line of state.lines) {
      for (const sid of line.stationIds) {
        if (!linesByStation.has(sid)) linesByStation.set(sid, []);
        const arr = linesByStation.get(sid);
        if (!arr.includes(line)) arr.push(line);
      }
    }

    const reach = new Map();
    for (const sid of activeIds) {
      const reachable = new Set();
      const selfTransferSet = new Set([sid, ...(transferPairs.get(sid) || [])]);
      const servingLines = linesByStation.get(sid) || [];
      for (const l1 of servingLines) {
        for (const d of l1.stationIds) {
          if (d !== sid && !selfTransferSet.has(d)) reachable.add(d);
        }
        for (const mid of l1.stationIds) {
          if (mid === sid) continue;
          const cands = [mid, ...(transferPairs.get(mid) || [])];
          for (const tp of cands) {
            const tLines = linesByStation.get(tp) || [];
            for (const l2 of tLines) {
              if (l2.id === l1.id) continue;
              for (const d of l2.stationIds) {
                if (!selfTransferSet.has(d)) reachable.add(d);
              }
            }
          }
        }
      }
      reach.set(sid, reachable);
    }
    state.stationReachability = reach;

    // Prune any stranded passengers whose destinations are no longer boardable from this station
    for (const st of state.stations) {
      if (!st.waiting || st.waiting.length === 0) continue;
      const r = reach.get(st.id);
      if (!r || r.size === 0) {
        st.waiting = [];
      } else {
        st.waiting = st.waiting.filter((p) => r.has(p.destStationId));
      }
    }
    if (window.TransitSim.Depot) window.TransitSim.Depot.clearPathCache();
    if (window.TransitSim.Demand && window.TransitSim.Demand.buildStationDemandProfiles) {
      state.stationProfiles = window.TransitSim.Demand.buildStationDemandProfiles(state.stations, state.demandNodes);
      state.odDestTables = window.TransitSim.Demand.buildStationDestinationTables(
        state.activeStationIds,
        state.stations,
        state.stationReachability,
        state.stationProfiles
      );
    }
  }

  function getStationCoverScore(station) {
    const { haversineMeters } = window.TransitSim.Router;
    let total = 0;
    for (const dn of state.demandNodes) {
      const d = haversineMeters(station.lat, station.lng, dn.lat, dn.lng);
      if (d <= 420) {
        total += dn.weight * (1 - d / 520);
      }
    }
    return total;
  }

  let spawnAccumulator = 0;

  function estimateDailyMaintenance() {
    if (state.sandboxMode) return 0;
    const { Fleet, Depot } = window.TransitSim;
    let total = 0;
    for (const v of state.vehicles) {
      const model = Fleet.getModel(v.modelId, v.type);
      total += v.status === 'parked' ? Math.round(model.dailyMaint * 0.25) : model.dailyMaint;
    }
    for (const d of state.depots || []) {
      total += Depot.getDepotLevelSpec(d).dailyMaint || 0;
    }
    return total;
  }

  function estimateDailyOverhead() {
    if (state.sandboxMode) {
      return { stationOverhead: 0, lineOverhead: 0, driverOverhead: 0, energyCost: 0, total: 0 };
    }
    const { CONFIG } = window.TransitSim;
    const oh = CONFIG.OVERHEAD || {
      stationDaily: { bus: 120, tram: 450, metro: 1400 },
      lineDaily: { bus: 600, tram: 1500, metro: 3500 },
      driverDaily: { bus: 900, tram: 1800, metro: 3200 },
      energyPerKm: { bus: 18, tram: 35, metro: 65 }
    };
    let stationOverhead = 0;
    for (const sid of state.activeStationIds || []) {
      const st = state.stations.find((s) => s.id === sid);
      if (st) stationOverhead += (oh.stationDaily[st.type] || 120);
    }
    let lineOverhead = 0;
    for (const ln of state.lines) {
      if (state.vehicles.some((v) => v.lineId === ln.id && v.status !== 'parked')) {
        lineOverhead += (oh.lineDaily[ln.type] || 600);
      }
    }
    let driverOverhead = 0;
    for (const v of state.vehicles) {
      if (v.status !== 'parked') {
        driverOverhead += (oh.driverDaily[v.type] || 900);
      }
    }
    const energyCost = Math.round(state.finance.today.energyCost || 0);
    return {
      stationOverhead,
      lineOverhead,
      driverOverhead,
      energyCost,
      total: stationOverhead + lineOverhead + driverOverhead + energyCost
    };
  }

  function tick(dtRealSec) {
    if (!state.city || state.speed === 0) return;
    if (!Number.isFinite(dtRealSec) || dtRealSec <= 0) return;
    const { CONFIG, Demand, Router } = window.TransitSim;
    const safeDt = Math.min(dtRealSec, 0.25);
    const dtSim = safeDt * state.speed;
    simElapsedSec += dtSim;
    const TIME_SCALE = 30; // 1:1 synchronized: 1 real sec at 1x = 30 game seconds (0.5 game min)

    const prevDay = state.day;
    state.dayMinutes += (dtSim * TIME_SCALE) / 60;
    while (state.dayMinutes >= 24 * 60) {
      state.dayMinutes -= 24 * 60;
      const finishedDay = state.day;
      state.day += 1;
      // Deduct daily maintenance (active vehicles 100%, parked standby 25%, depots 100%)
      const totalMaint = estimateDailyMaintenance();
      const overhead = estimateDailyOverhead();
      const totalOverhead = overhead.total;
      state.finance.today.operatingCost = totalOverhead;

      // Daily government subsidy based on mode share, satisfaction, and active lines
      const activeLinesCount = state.lines.filter((l) => state.vehicles.some((v) => v.lineId === l.id)).length;
      const subCfg = CONFIG.SUBSIDY || { baseDailyPerActiveLine: 800, modeShareMultiplier: 1200, satisfactionBonusThreshold: 75 };
      const satFactor = (state.cityStats.satisfactionPct || 80) >= subCfg.satisfactionBonusThreshold ? 1.25 : 0.85;
      const dailySubsidy = activeLinesCount > 0
        ? Math.round((activeLinesCount * subCfg.baseDailyPerActiveLine + ((state.cityStats.modeSharePct || 0) / 100) * subCfg.modeShareMultiplier) * satFactor)
        : 0;
      if (!state.sandboxMode && dailySubsidy > 0) {
        state.money += dailySubsidy;
      }
      state.finance.today.grantIncome += dailySubsidy;

      // Process daily loan repayments
      let loanRepay = 0;
      const remainingLoans = [];
      for (const loan of state.loans) {
        const pay = state.sandboxMode ? 0 : loan.dailyPayment;
        loanRepay += pay;
        loan.daysLeft -= 1;
        loan.remainingPrincipal = Math.max(0, Math.round(loan.amount * (loan.daysLeft / (loan.totalDays || 10))));
        if (loan.daysLeft > 0) {
          remainingLoans.push(loan);
        }
      }
      state.loans = remainingLoans;
      state.finance.today.loanRepayment = loanRepay;

      state.dailyCost = totalMaint + totalOverhead + loanRepay;
      if (!state.sandboxMode) {
        state.money -= (totalMaint + totalOverhead + loanRepay);
      }

      const capex = state.finance.today.stationBuildCost + state.finance.today.vehiclePurchaseCost + state.finance.today.tileUnlockCost;
      state.finance.history.unshift({
        day: finishedDay,
        ticketRevenue: state.finance.today.ticketRevenue,
        grantIncome: state.finance.today.grantIncome,
        maintenance: totalMaint,
        operatingCost: totalOverhead,
        loanRepayment: loanRepay,
        capex,
        net: state.finance.today.ticketRevenue + state.finance.today.grantIncome - totalMaint - totalOverhead - loanRepay
      });
      if (state.finance.history.length > 10) state.finance.history.length = 10;

      state.finance.today = emptyTodayFinance();
      state.dailyRevenue = 0;
      for (const l of state.lines) {
        l.todayRevenue = 0;
        l.todayPassengers = 0;
      }
      if (state.day > prevDay) {
        saveCurrentGame();
      }
    }

    // Spawn passengers periodically (~every 1.2 sim seconds) only for active stations on lines
    spawnAccumulator += dtSim;
    if (spawnAccumulator >= 1.2 && state.activeStationIds.size >= 2) {
      spawnAccumulator = 0;
      const period = Demand.getPeriodInfo(state.dayMinutes);

      const demandScale = 1.0;
      const waitCap = 90;
      const perTickCap = 4;

      for (const sid of state.activeStationIds) {
        const st = state.stations.find((s) => s.id === sid);
        if (!st || st.waiting.length >= waitCap) continue;
        const reachable = state.stationReachability.get(st.id);
        if (!reachable || reachable.size === 0) continue;

        const cover = getStationCoverScore(st);
        if (cover <= 0.1) continue;

        // Spawn passengers proportional to nearby demand, time-of-day, and global test demandScale
        const spawnCount = Math.min(perTickCap, Math.floor(cover * period.rate * demandScale * 0.9 + Math.random()));
        if (spawnCount <= 0) continue;

        for (let i = 0; i < spawnCount; i++) {
          const destId = Demand.sampleDestination(state.odDestTables, st.id, period.cls, reachable);
          if (destId) {
            st.waiting.push({ destStationId: destId, spawnAtMin: state.dayMinutes });
          }
        }
      }
    }

    // Rush-hour congestion & mission stats check
    const curPeriod = Demand.getPeriodInfo(state.dayMinutes);
    const isRush = curPeriod.cls === 'morning' || curPeriod.cls === 'evening';
    state.cityStats.isRushTraffic = isRush;

    // Periodic schedule sync (Phase 4)
    const { Fleet, Depot, Schedule, Feedback } = window.TransitSim;
    const simClockSec = state.day * 86400 + state.dayMinutes * 60;
    if (Schedule && Math.floor(simClockSec / 30) !== Math.floor((simClockSec - dtSim * TIME_SCALE) / 30)) {
      for (const ln of state.lines) {
        if (ln.schedule && ln.schedule.enabled) {
          Schedule.syncLineSchedule(state, ln, curPeriod.cls, simElapsedSec, {
            dispatchVehicle: (veh, line) => startPullOut(veh, line),
            recallVehicle: (veh) => requestRecallVehicle(veh)
          });
        }
      }
    }

    // Move vehicles & maintain depots
    for (const v of state.vehicles) {
      const model = Fleet.getModel(v.modelId, v.type);
      const spec = CONFIG.SPECS[v.type] || CONFIG.SPECS.bus;

      // Parked vehicle maintenance / repair inside depot
      if (v.status === 'parked') {
        if (v.condition === undefined) v.condition = 100;
        if (v.condition < 100) {
          const depot = v.depotId ? state.depots.find((d) => d.id === v.depotId) : null;
          const repairRate = depot ? Depot.getDepotLevelSpec(depot).repairRate : 18;
          v.condition = Math.min(100, v.condition + repairRate * ((dtSim * TIME_SCALE) / 3600));
        }
        continue;
      }

      // Deadhead pull-out / pull-in along depot connector path
      if ((v.status === 'pulling-out' || v.status === 'pulling-in') && v.deadhead) {
        if (v.status === 'pulling-out' && v.deadhead.launchDelay > 0) {
          v.deadhead.launchDelay -= dtSim;
          continue;
        }
        const speedMps = (model.speedKmh * 1000) / 3600;
        const moveMeters = speedMps * (state.vehicleSpeedScale || 1.0) * dtSim * TIME_SCALE * 1.1;
        if (!state.sandboxMode && CONFIG.OVERHEAD && CONFIG.OVERHEAD.energyPerKm) {
          state.finance.today.energyCost = (state.finance.today.energyCost || 0) + (moveMeters / 1000) * (CONFIG.OVERHEAD.energyPerKm[v.type] || 18);
        }
        v.deadhead.progressMeters += moveMeters;
        const pos = samplePolyline(v.deadhead.polyline, v.deadhead.progressMeters);
        if (pos) {
          v.lat = pos.lat;
          v.lng = pos.lng;
          v.bearing = pos.bearing;
        }
        if (v.deadhead.progressMeters >= v.deadhead.totalMeters) {
          if (v.status === 'pulling-out') {
            v.status = 'in-service';
            v.progressMeters = v.deadhead.targetProgress || 0;
            v.direction = v.deadhead.targetDirection || 1;
            v.deadhead = null;
          } else {
            v.status = 'parked';
            v.lineId = null;
            v.deadhead = null;
            v.lat = undefined;
            v.lng = undefined;
          }
        }
        continue;
      }

      if (!v.lineId) continue;
      const line = state.lines.find((l) => l.id === v.lineId);
      if (!line || !line.geometry || line.stationIds.length < 2) continue;

      if (v.dwellTimer > 0) {
        v.dwellTimer -= dtSim;
        continue;
      }

      if (v.condition === undefined) v.condition = 100;
      const condFactor = v.condition < 40 ? 0.78 : 1.0;
      if (v.condition < 40 && Feedback) {
        Feedback.recordLowCondition(model.name, line.name, state);
      }

      const speedMps = (model.speedKmh * 1000) / 3600;
      const trafficFactor = (line.type === 'bus' && isRush && !line.hasBusLane) ? 0.68 : 1.0;
      // Exact 1:1 distance-time synchronization with the game clock
      const moveMeters = speedMps * trafficFactor * condFactor * (line.speedScale || 1.0) * (state.vehicleSpeedScale || 1.0) * dtSim * TIME_SCALE;
      v.condition = Math.min(100, Math.max(10, v.condition - moveMeters * 0.00012));
      if (!state.sandboxMode && CONFIG.OVERHEAD && CONFIG.OVERHEAD.energyPerKm) {
        state.finance.today.energyCost = (state.finance.today.energyCost || 0) + (moveMeters / 1000) * (CONFIG.OVERHEAD.energyPerKm[v.type] || 18);
      }
      const hasReturn = Boolean(line.geometry.returnGeom);

      if (hasReturn) {
        const activeGeom = v.direction === -1 ? line.geometry.returnGeom : line.geometry;
        v.usingReturnGeom = v.direction === -1;
        const prevProg = v.progressMeters;
        v.progressMeters += moveMeters;
        const totalMeters = activeGeom.totalMeters;

        const stDists = activeGeom.stationDistances;
        for (let idx = 0; idx < stDists.length; idx++) {
          const sd = stDists[idx];
          const crossed = prevProg < sd && v.progressMeters >= sd;
          const atTerminal = (idx === 0 && prevProg === 0) || (idx === stDists.length - 1 && v.progressMeters >= totalMeters);
          const realIdx = v.direction === -1 ? (line.stationIds.length - 1 - idx) : idx;
          if ((crossed || atTerminal) && v.lastStationIdx !== realIdx) {
            v.lastStationIdx = realIdx;
            v.dwellTimer = spec.dwellSec;
            handleStationStop(v, line, line.stationIds[realIdx], realIdx, model.capacity);
            break;
          }
        }

        if (v.progressMeters >= totalMeters) {
          if (v.pendingRecall) {
            const termId = v.direction === -1 ? line.stationIds[0] : line.stationIds[line.stationIds.length - 1];
            const termSt = state.stations.find((s) => s.id === termId) || null;
            startPullIn(v, termSt);
            continue;
          }
          v.direction = v.direction === 1 ? -1 : 1;
          v.progressMeters = 0;
          v.lastStationIdx = v.direction === -1 ? (line.stationIds.length - 1) : 0;
        }

        const sampleGeom = v.direction === -1 ? line.geometry.returnGeom : line.geometry;
        v.usingReturnGeom = v.direction === -1;
        const pos = Router.samplePositionAlongLine(sampleGeom, v.progressMeters);
        if (pos) {
          v.lat = pos.lat;
          v.lng = pos.lng;
          v.bearing = pos.bearing;
        }
      } else if (isLoopLine(line) && (line.type === 'bus' || line.type === 'tram')) {
        // Continuous forward loop operation (no reversed return corridor)
        v.usingReturnGeom = false;
        v.direction = 1;
        const prevProg = v.progressMeters;
        v.progressMeters += moveMeters;
        const totalMeters = line.geometry.totalMeters;
        const stDists = line.geometry.stationDistances;

        for (let idx = 0; idx < stDists.length; idx++) {
          const sd = stDists[idx];
          const crossed = prevProg < sd && v.progressMeters >= sd;
          const atTerminal = (idx === 0 && prevProg === 0) || (idx === stDists.length - 1 && v.progressMeters >= totalMeters);
          if ((crossed || atTerminal) && v.lastStationIdx !== idx) {
            v.lastStationIdx = idx;
            v.dwellTimer = spec.dwellSec;
            handleStationStop(v, line, line.stationIds[idx], idx, model.capacity);
            break;
          }
        }

        if (v.progressMeters >= totalMeters) {
          if (v.pendingRecall) {
            const termSt = state.stations.find((s) => s.id === line.stationIds[0]) || null;
            startPullIn(v, termSt);
            continue;
          }
          v.progressMeters = 0;
          v.lastStationIdx = -1;
        }

        const pos = Router.samplePositionAlongLine(line.geometry, v.progressMeters);
        if (pos) {
          v.lat = pos.lat;
          v.lng = pos.lng;
          v.bearing = pos.bearing;
        }
      } else {
        v.usingReturnGeom = false;
        const prevProg = v.progressMeters;
        const preFlipDir = v.direction;
        v.progressMeters += moveMeters * preFlipDir;

        const totalMeters = line.geometry.totalMeters;
        let hitTerm = false;
        let nextDir = preFlipDir;
        if (v.progressMeters >= totalMeters) {
          v.progressMeters = totalMeters;
          nextDir = -1;
          hitTerm = true;
        } else if (v.progressMeters <= 0) {
          v.progressMeters = 0;
          nextDir = 1;
          hitTerm = true;
        }

        // Check if vehicle crossed or reached any station along line using pre-flip direction
        const stDists = line.geometry.stationDistances;
        for (let idx = 0; idx < stDists.length; idx++) {
          const sd = stDists[idx];
          const crossedForward = preFlipDir === 1 && prevProg < sd && v.progressMeters >= sd;
          const crossedBackward = preFlipDir === -1 && prevProg > sd && v.progressMeters <= sd;
          const atTerminal = (idx === 0 && (prevProg === 0 || v.progressMeters === 0)) || (idx === stDists.length - 1 && v.progressMeters === totalMeters);

          if ((crossedForward || crossedBackward || atTerminal) && v.lastStationIdx !== idx) {
            v.lastStationIdx = idx;
            v.dwellTimer = spec.dwellSec;
            handleStationStop(v, line, line.stationIds[idx], idx, model.capacity);
            break;
          }
        }

        v.direction = nextDir;

        if (hitTerm && v.pendingRecall) {
          const termId = v.progressMeters === 0 ? line.stationIds[0] : line.stationIds[line.stationIds.length - 1];
          const termSt = state.stations.find((s) => s.id === termId) || null;
          startPullIn(v, termSt);
          continue;
        }

        const pos = Router.samplePositionAlongLine(line.geometry, v.progressMeters);
        if (pos) {
          v.lat = pos.lat;
          v.lng = pos.lng;
          v.bearing = pos.bearing;
        }
      }
    }

    updateCityStatsAndMissions(dtSim);
  }

  let statsAccumulator = 0;
  function updateCityStatsAndMissions(dtSim) {
    statsAccumulator += dtSim;
    if (statsAccumulator < 2.0) return;
    statsAccumulator = 0;

    const { CONFIG, Router } = window.TransitSim;
    const totalPax = state.lines.reduce((s, l) => s + (l.passengersCarried || 0), 0);
    state.cityStats.totalPassengers = totalPax;

    const activeLineStations = new Set();
    let hasBus = false;
    let hasRail = false;
    let hasAnyActive = false;

    for (const line of state.lines) {
      const vCount = state.vehicles.filter((v) => v.lineId === line.id).length;
      if (vCount > 0) {
        hasAnyActive = true;
        if (line.type === 'bus') hasBus = true;
        else hasRail = true;
        line.stationIds.forEach((id) => activeLineStations.add(id));
      }
    }

    let coveredDemand = 0;
    if (state.demandNodes.length > 0 && activeLineStations.size > 0) {
      const activeSts = state.stations.filter((s) => activeLineStations.has(s.id));
      for (const dn of state.demandNodes) {
        if (activeSts.some((st) => Router.haversineMeters(st.lat, st.lng, dn.lat, dn.lng) <= 450)) {
          coveredDemand++;
        }
      }
    }
    const modeSharePct = state.demandNodes.length > 0
      ? Math.round((coveredDemand / state.demandNodes.length) * 100)
      : 0;
    state.cityStats.modeSharePct = modeSharePct;

    if (window.TransitSim.Feedback) {
      if (window.TransitSim.Feedback.updateLiveWaits) {
        window.TransitSim.Feedback.updateLiveWaits(state.stations, state.dayMinutes);
      }
      window.TransitSim.Feedback.evaluate(state, true);
    } else {
      const crowdedCount = state.stations.filter((s) => s.waiting.length > 45).length;
      state.cityStats.satisfactionPct = Math.max(20, Math.min(100, 85 + (modeSharePct >= 25 ? 5 : 0) - crowdedCount * 6));
    }

    const checks = {
      first_line: hasAnyActive,
      pax_200: totalPax >= 200,
      mode_share_25: modeSharePct >= 25,
      multi_modal: hasBus && hasRail,
      pax_1500: totalPax >= 1500,
      expand_15: state.unlockedTiles.size >= 15
    };

    for (const m of CONFIG.MISSIONS) {
      if (!state.completedMissions.includes(m.id) && checks[m.id]) {
        state.completedMissions.push(m.id);
        state.money += m.reward;
        state.finance.today.grantIncome += m.reward;
        state.pendingMissionToasts.push(m);
      }
    }
  }

  function isLoopLine(line) {
    return Boolean(line && Array.isArray(line.stationIds) && line.stationIds.length >= 4 && line.stationIds[0] === line.stationIds[line.stationIds.length - 1]);
  }

  function setLineTurnaround(lineId, stationId) {
    const line = state.lines.find((l) => l.id === lineId);
    if (!line) return { ok: false, error: '找不到路線' };
    line.turnaroundStationId = stationId || null;
    return { ok: true, turnaroundStationId: line.turnaroundStationId };
  }

  function getLineDirectionLabel(line, direction, currentStopIdx = null) {
    if (!line || !line.stationIds || line.stationIds.length < 2) return '';
    const stName = (id) => {
      const s = state.stations.find((st) => st.id === id);
      return s ? s.name : '終點站';
    };
    const firstName = stName(line.stationIds[0]);
    const lastName = stName(line.stationIds[line.stationIds.length - 1]);

    if (!isLoopLine(line)) {
      return direction === -1 ? `往 ${firstName}` : `往 ${lastName}`;
    }

    // Loop line: Bus & Tram with turnaround station display destination toward turnaround / start
    if ((line.type === 'bus' || line.type === 'tram') && line.turnaroundStationId) {
      const turnIdx = line.stationIds.indexOf(line.turnaroundStationId);
      if (turnIdx > 0 && turnIdx < line.stationIds.length - 1) {
        const turnName = stName(line.turnaroundStationId);
        if (currentStopIdx !== null && currentStopIdx >= 0) {
          if (direction === 1) {
            return currentStopIdx < turnIdx ? `往 ${turnName}` : `往 ${firstName}`;
          }
          return currentStopIdx > turnIdx ? `往 ${turnName}` : `往 ${firstName}`;
        }
        return direction === 1 ? `往 ${turnName}` : `往 ${firstName}`;
      }
    }

    // Metro loop OR Bus/Tram loop without turnaround point: clockwise / counter-clockwise via shoelace area
    let signedArea = 0;
    const n = line.stationIds.length - 1;
    for (let i = 0; i < n; i++) {
      const a = state.stations.find((s) => s.id === line.stationIds[i]);
      const b = state.stations.find((s) => s.id === line.stationIds[i + 1]);
      if (!a || !b) continue;
      signedArea += (a.lng * b.lat - b.lng * a.lat);
    }
    const isForwardCW = signedArea < 0;
    const isCW = direction === 1 ? isForwardCW : !isForwardCW;
    return isCW ? '順時針' : '逆時針';
  }

  function getStationWaitingBreakdown(stationId) {
    const station = state.stations.find((s) => s.id === stationId);
    if (!station || !station.waiting || station.waiting.length === 0) return [];

    const serving = state.lines.filter((l) => l.stationIds.includes(stationId));
    if (serving.length === 0) return [];

    const stName = (id) => {
      const s = state.stations.find((st) => st.id === id);
      return s ? s.name : '終點站';
    };

    const buckets = new Map();
    const record = (line, targetId) => {
      const myIdx = line.stationIds.indexOf(stationId);
      const tgtIdx = line.stationIds.indexOf(targetId);
      const isOneWayLoop = isLoopLine(line) && line.type !== 'metro';
      const dir = isOneWayLoop ? 1 : ((tgtIdx !== -1 && tgtIdx < myIdx) ? -1 : 1);
      const terminalId = dir === 1 ? line.stationIds[line.stationIds.length - 1] : line.stationIds[0];
      const dirLabel = getLineDirectionLabel(line, dir, myIdx);
      const key = `${line.id}|${dirLabel}`;
      if (!buckets.has(key)) {
        buckets.set(key, {
          lineId: line.id,
          lineName: line.name,
          lineColor: line.color,
          dir,
          dirLabel,
          terminalName: stName(terminalId),
          count: 0
        });
      }
      buckets.get(key).count += 1;
    };

    for (const pax of station.waiting) {
      const destId = pax.destStationId;
      // 1. Direct line serving both this station and destination
      let chosenLine = serving.find((l) => l.stationIds.includes(destId));
      let chosenTargetId = destId;

      // 2. Transfer: first-leg line sharing a transfer station with another line serving destination
      if (!chosenLine) {
        for (const l1 of serving) {
          for (const midId of l1.stationIds) {
            if (midId === stationId) continue;
            const cands = [midId, ...(state.transferPairs.get(midId) || [])];
            const hasConn = state.lines.some((l2) =>
              l2.id !== l1.id && l2.stationIds.includes(destId) && cands.some((cid) => l2.stationIds.includes(cid))
            );
            if (hasConn) {
              chosenLine = l1;
              chosenTargetId = midId;
              break;
            }
          }
          if (chosenLine) break;
        }
      }

      if (chosenLine) {
        record(chosenLine, chosenTargetId);
      } else {
        const key = '__unrouted__';
        if (!buckets.has(key)) {
          buckets.set(key, {
            lineId: null,
            lineName: '其他／無法抵達',
            lineColor: '#64748b',
            dir: 1,
            dirLabel: '請重新規劃轉乘路線',
            terminalName: '',
            count: 0
          });
        }
        buckets.get(key).count += 1;
      }
    }

    return Array.from(buckets.values()).sort((a, b) => b.count - a.count);
  }

  function findTransferTarget(stationId, destStationId, currentLineId) {
    const candidates = [stationId, ...(state.transferPairs.get(stationId) || [])];
    for (const cid of candidates) {
      const hasOtherLine = state.lines.some((l) => l.id !== currentLineId && l.stationIds.includes(cid) && l.stationIds.includes(destStationId));
      if (hasOtherLine) return cid;
    }
    return null;
  }

  function willVehicleReachTarget(line, stationIdx, targetIdx, direction) {
    if (targetIdx === -1 || targetIdx === stationIdx) return false;
    if (isLoopLine(line)) return true;
    return direction === 1 ? targetIdx > stationIdx : targetIdx < stationIdx;
  }

  function handleStationStop(vehicle, line, stationId, stationIdx, capacity) {
    const station = state.stations.find((s) => s.id === stationId);
    if (!station) return;

    const currentDistKm = (line.geometry && line.geometry.stationDistances && line.geometry.stationDistances[stationIdx] !== undefined)
      ? line.geometry.stationDistances[stationIdx] / 1000
      : 0;
    const baseFare = line.baseFare !== undefined ? line.baseFare : (line.fare || 15);
    const farePerKm = line.farePerKm !== undefined ? line.farePerKm : 5;
    const lineSet = new Set(line.stationIds);

    // 1. Alight passengers destined here OR transferring to a connecting line
    const remaining = [];
    for (const pax of vehicle.passengers) {
      const transferAt = (!lineSet.has(pax.destStationId) && !pax.transferred)
        ? findTransferTarget(stationId, pax.destStationId, line.id)
        : null;

      if (pax.destStationId === stationId || transferAt) {
        const traveledKm = Math.abs(currentDistKm - (pax.boardDistKm || 0));
        const fare = Math.round(baseFare + Math.max(0, traveledKm - 1.0) * farePerKm);
        state.money += fare;
        state.dailyRevenue += fare;
        state.finance.today.ticketRevenue += fare;
        line.revenue += fare;
        line.todayRevenue = (line.todayRevenue || 0) + fare;
        line.passengersCarried += 1;
        line.todayPassengers = (line.todayPassengers || 0) + 1;

        if (transferAt) {
          const targetSt = state.stations.find((s) => s.id === transferAt);
          if (targetSt && targetSt.waiting.length < 110) {
            targetSt.waiting.push({ destStationId: pax.destStationId, transferred: true, spawnAtMin: state.dayMinutes });
            if (window.TransitSim.Feedback) window.TransitSim.Feedback.recordTransfer(targetSt.name);
          }
        }
      } else {
        remaining.push(pax);
      }
    }
    vehicle.passengers = remaining;

    // 2. Board waiting passengers going in this vehicle's direction (direct or 1-transfer)
    // Skip boarding when vehicle is finishing its final trip before returning to depot
    if (vehicle.pendingRecall) return;
    const stillWaiting = [];
    const { Feedback } = window.TransitSim;
    const isLoop = isLoopLine(line);
    let boardDir = vehicle.direction;
    if (!isLoop) {
      if (stationIdx === 0) boardDir = 1;
      else if (stationIdx === line.stationIds.length - 1) boardDir = -1;
    }
    for (const pax of station.waiting) {
      // Drop passengers who are already at their destination
      if (pax.destStationId === stationId) continue;

      let shouldBoard = false;
      if (vehicle.passengers.length < capacity) {
        if (lineSet.has(pax.destStationId)) {
          let destIdx = line.stationIds.indexOf(pax.destStationId);
          if (isLoop && destIdx === stationIdx) {
            destIdx = line.stationIds.indexOf(pax.destStationId, stationIdx + 1);
          }
          shouldBoard = willVehicleReachTarget(line, stationIdx, destIdx, boardDir);
        } else if (!pax.transferred) {
          for (let midIdx = 0; midIdx < line.stationIds.length; midIdx++) {
            const midId = line.stationIds[midIdx];
            if (midId === stationId) continue;
            if (!willVehicleReachTarget(line, stationIdx, midIdx, boardDir)) continue;
            const cands = [midId, ...(state.transferPairs.get(midId) || [])];
            const hasConn = state.lines.some((l2) =>
              l2.id !== line.id && l2.stationIds.includes(pax.destStationId) && cands.some((cid) => l2.stationIds.includes(cid))
            );
            if (hasConn) {
              shouldBoard = true;
              break;
            }
          }
        }
      }

      if (shouldBoard) {
        vehicle.passengers.push({ destStationId: pax.destStationId, boardDistKm: currentDistKm, transferred: Boolean(pax.transferred) });
        if (Feedback && pax.spawnAtMin !== undefined) {
          let waitMin = state.dayMinutes - pax.spawnAtMin;
          if (waitMin < 0) waitMin += 1440;
          Feedback.recordBoarding(waitMin, line.name, station.name, state);
        }
      } else {
        stillWaiting.push(pax);
      }
    }
    station.waiting = stillWaiting;
    if (Feedback && capacity > 0) {
      Feedback.recordCrowding(vehicle.passengers.length / capacity, line.name, state);
    }

    // Anti-bunching headway holding when autoSpaceDispatch is enabled
    if (line.autoSpaceDispatch !== false && line.geometry && line.geometry.totalMeters > 0) {
      const sameDir = state.vehicles.filter((ov) =>
        ov.lineId === line.id && ov.status === 'in-service' && ov.direction === vehicle.direction
      );
      if (sameDir.length >= 2) {
        const totalM = line.geometry.totalMeters;
        const idealGap = totalM / sameDir.length;
        let minAheadGap = Infinity;
        for (const ov of sameDir) {
          if (ov.id === vehicle.id) continue;
          const gap = vehicle.direction === -1 && !line.geometry.returnGeom
            ? (vehicle.progressMeters - ov.progressMeters)
            : (ov.progressMeters - vehicle.progressMeters);
          if (gap > 0 && gap < minAheadGap) minAheadGap = gap;
        }
        if (minAheadGap < idealGap * 0.45) {
          vehicle.dwellTimer = Math.min(3.5, (vehicle.dwellTimer || 0) + 2.5);
        }
      }
    }
  }

  function toggleSandboxMode() {
    state.sandboxMode = !state.sandboxMode;
    return state.sandboxMode;
  }

  function saveCurrentGame() {
    if (!state.city) return false;
    const fleet = getFleetStats();
    const payload = {
      city: state.city,
      money: state.money,
      sandboxMode: state.sandboxMode,
      vehicleSpeedScale: state.vehicleSpeedScale,
      demandScale: state.demandScale || 1.0,
      finance: state.finance,
      loans: state.loans,
      completedMissions: state.completedMissions,
      feedback: window.TransitSim.Feedback && window.TransitSim.Feedback.serialize ? window.TransitSim.Feedback.serialize() : null,
      day: state.day,
      dayMinutes: state.dayMinutes,
      garageBus: fleet.busIdle,
      garageTram: fleet.tramIdle,
      garageMetro: fleet.metroIdle,
      unlockedTiles: Array.from(state.unlockedTiles),
      stations: state.stations.map((s) => ({
        id: s.id,
        name: s.name,
        type: s.type,
        lat: s.lat,
        lng: s.lng,
        isReal: s.isReal,
        realStopId: s.realStopId
      })),
      depots: state.depots.map((d) => ({
        id: d.id,
        name: d.name,
        type: d.type,
        lat: d.lat,
        lng: d.lng,
        roadNodeId: d.roadNodeId || null,
        connectedStationIds: d.connectedStationIds || [],
        connectors: d.connectors || [],
        level: d.level || 1
      })),
      vehicles: state.vehicles.map((v) => ({
        id: v.id,
        lineId: v.lineId || null,
        scheduledStandbyLineId: v.scheduledStandbyLineId || null,
        type: v.type,
        modelId: v.modelId,
        depotId: v.depotId || null,
        livery: v.livery || null,
        status: v.status === 'pulling-in' ? 'parked' : (v.status === 'pulling-out' ? 'in-service' : v.status),
        condition: typeof v.condition === 'number' ? Math.round(v.condition * 10) / 10 : 100,
        progressMeters: v.progressMeters || 0,
        direction: v.direction || 1
      })),
      lines: state.lines.map((l) => ({
        id: l.id,
        name: l.name,
        type: l.type,
        color: l.color,
        stationIds: l.stationIds,
        segmentVias: l.segmentVias,
        baseFare: l.baseFare !== undefined ? l.baseFare : (l.fare || 15),
        farePerKm: l.farePerKm !== undefined ? l.farePerKm : 5,
        speedScale: l.speedScale || 1.0,
        hasBusLane: Boolean(l.hasBusLane),
        autoSpaceDispatch: l.autoSpaceDispatch !== false,
        turnaroundStationId: l.turnaroundStationId || null,
        preferredModelId: l.preferredModelId || null,
        schedule: l.schedule || null,
        passengersCarried: l.passengersCarried,
        revenue: l.revenue,
        todayPassengers: l.todayPassengers || 0,
        todayRevenue: l.todayRevenue || 0,
        vehicleCount: state.vehicles.filter((v) => v.lineId === l.id).length
      }))
    };
    window.TransitSim.Storage.saveGame(payload);
    return payload;
  }

  return {
    state,
    resetForCity,
    applyTileData,
    finalizeTileBatch,
    applyFullTestBundle,
    isLatLngUnlocked,
    addStation,
    moveStation,
    getStationCost,
    calcInfraCost,
    renameStation,
    deleteStation,
    addDepot,
    connectDepotToStation,
    disconnectDepotStation,
    upgradeDepot,
    renameDepot,
    deleteDepot,
    createLine,
    renameLine,
    setLineColor,
    resetLineVias,
    removeStationFromLine,
    appendStationToLine,
    insertStationIntoLine,
    closeLineLoop,
    reverseLine,
    setSegmentVia,
    clearSegmentVia,
    buyVehicle,
    reassignVehicleDepot,
    sellIdleVehicle,
    getFleetStats,
    assignVehicleToLine,
    recallVehicleFromLine,
    setLinePreferredModel,
    setGlobalVehicleSpeed,
    setLineSpeed,
    toggleAutoSpaceDispatch,
    evenOutLineVehicles,
    setLineScheduleCap,
    toggleLineAutoSchedule,
    syncLineScheduleNow,
    upgradeBusLane,
    recordTileUnlockCost,
    takeLoan,
    repayLoanEarly,
    pushUndo,
    canUndo,
    undoLastAction,
    deleteLine,
    recomputeLineGeometry,
    recomputeReachability,
    isLoopLine,
    setLineTurnaround,
    getLineDirectionLabel,
    getStationWaitingBreakdown,
    toggleSandboxMode,
    estimateDailyMaintenance,
    estimateDailyOverhead,
    tick,
    saveCurrentGame
  };
})();
