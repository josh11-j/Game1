window.TransitSim = window.TransitSim || {};

window.TransitSim.Fleet = (() => {
  function defaultModelId(type) {
    if (type === 'metro') return 'metro_med';
    if (type === 'tram') return 'tram_single';
    return 'bus_std';
  }

  function getModel(modelId, fallbackType = 'bus') {
    const { CONFIG } = window.TransitSim;
    const models = CONFIG.VEHICLE_MODELS || {};
    if (modelId && models[modelId]) return models[modelId];
    const defId = defaultModelId(fallbackType);
    if (models[defId]) return models[defId];
    const spec = CONFIG.SPECS[fallbackType] || CONFIG.SPECS.bus;
    return {
      id: defId,
      type: fallbackType,
      name: fallbackType === 'metro' ? '中運量列車' : fallbackType === 'tram' ? '單組輕軌' : '標準公車',
      shortName: fallbackType === 'metro' ? '中運量' : fallbackType === 'tram' ? '輕軌' : '公車',
      capacity: spec.capacity,
      speedKmh: spec.speedKmh,
      cost: CONFIG.COSTS[`${fallbackType}Vehicle`] || 25000,
      dailyMaint: CONFIG.COSTS[`${fallbackType}DailyMaint`] || 350,
      lengthScale: 1.0
    };
  }

  function getModelsByType(type) {
    const { CONFIG } = window.TransitSim;
    return Object.values(CONFIG.VEHICLE_MODELS || {}).filter((m) => m.type === type);
  }

  function getVehicleLiveryColors(vehicle, line) {
    const fallback = (line && line.color) || (vehicle.type === 'metro' ? '#7c3aed' : vehicle.type === 'tram' ? '#0d9488' : '#0284c7');
    if (vehicle && vehicle.livery && vehicle.livery.primary) {
      return {
        primary: vehicle.livery.primary,
        stripe: vehicle.livery.stripe || '#f8fafc'
      };
    }
    return { primary: fallback, stripe: '#ffffff' };
  }

  function migrateLegacyVehicles(save) {
    if (Array.isArray(save.vehicles) && save.vehicles.length > 0) {
      return save.vehicles.map((v, i) => {
        const model = getModel(v.modelId, v.type || 'bus');
        const rawStatus = v.status || (v.lineId ? 'in-service' : 'parked');
        const normalizedStatus = (rawStatus === 'pulling-out' || rawStatus === 'pulling-in')
          ? (v.lineId ? 'in-service' : 'parked')
          : rawStatus;
        return {
          id: v.id || `vh_mig_${i}`,
          lineId: v.lineId || null,
          scheduledStandbyLineId: v.scheduledStandbyLineId || null,
          type: model.type,
          modelId: model.id,
          depotId: v.depotId || null,
          livery: v.livery || null,
          status: normalizedStatus,
          condition: typeof v.condition === 'number' ? v.condition : 100,
          deadhead: null,
          progressMeters: v.progressMeters || 0,
          direction: v.direction || (i % 2 === 0 ? 1 : -1),
          dwellTimer: 0,
          lastStationIdx: -1,
          passengers: []
        };
      });
    }

    const out = [];
    const pushLegacy = (count, type, prefix) => {
      const mId = defaultModelId(type);
      for (let i = 0; i < (count || 0); i++) {
        out.push({
          id: `${prefix}_${i}`,
          lineId: null,
          scheduledStandbyLineId: null,
          type,
          modelId: mId,
          depotId: null,
          livery: null,
          status: 'parked',
          condition: 100,
          deadhead: null,
          progressMeters: 0,
          direction: 1,
          dwellTimer: 0,
          lastStationIdx: -1,
          passengers: []
        });
      }
    };
    pushLegacy(save.garageBus, 'bus', 'vh_idle_b');
    pushLegacy(save.garageTram, 'tram', 'vh_idle_t');
    pushLegacy(save.garageMetro, 'metro', 'vh_idle_m');

    for (const l of save.lines || []) {
      const mId = defaultModelId(l.type);
      const vCount = l.vehicleCount || 0;
      for (let i = 0; i < vCount; i++) {
        out.push({
          id: `vh_res_${l.id}_${i}`,
          lineId: l.id,
          scheduledStandbyLineId: null,
          type: l.type,
          modelId: mId,
          depotId: null,
          livery: null,
          status: 'in-service',
          condition: 100,
          deadhead: null,
          progressMeters: ((i * 0.37) % 1) * 800,
          direction: i % 2 === 0 ? 1 : -1,
          dwellTimer: 0,
          lastStationIdx: -1,
          passengers: []
        });
      }
    }
    return out;
  }

  function computeLineCrowding(state, line) {
    const activeVehicles = (state.vehicles || []).filter((v) => {
      if (v.lineId !== line.id || v.status === 'parked') return false;
      if (v.status === 'pulling-in') return false;
      if (v.status === 'pulling-out' && v.deadhead && v.deadhead.launchDelay > 0) return false;
      return true;
    });
    let totalPax = 0;
    let totalCap = 0;
    for (const v of activeVehicles) {
      const model = getModel(v.modelId, v.type);
      totalPax += (v.passengers ? v.passengers.length : 0);
      totalCap += model.capacity;
    }
    const avgLoadPct = totalCap > 0 ? Math.round((totalPax / totalCap) * 100) : 0;

    let totalWait = 0;
    let maxWait = 0;
    for (const sid of line.stationIds || []) {
      const st = state.stations.find((s) => s.id === sid);
      const w = st && st.waiting ? st.waiting.length : 0;
      totalWait += w;
      if (w > maxWait) maxWait = w;
    }

    const waitPressure = line.stationIds && line.stationIds.length > 0
      ? Math.min(100, Math.round((totalWait / (line.stationIds.length * 35)) * 100))
      : 0;
    const pct = totalCap > 0
      ? Math.min(100, Math.round(avgLoadPct * 0.65 + waitPressure * 0.35))
      : (totalWait > 0 ? Math.min(100, Math.max(60, waitPressure)) : 0);

    let label = '順暢';
    let cls = 'smooth';
    let icon = '🟢';
    if (pct >= 85 || (totalCap === 0 && totalWait > 0)) {
      label = '擁擠';
      cls = 'crowded';
      icon = '🔴';
    } else if (pct >= 60) {
      label = '繁忙';
      cls = 'busy';
      icon = '🟡';
    }

    return {
      pct,
      label,
      cls,
      icon,
      avgLoadPct,
      totalPax,
      totalCap,
      totalWait,
      maxWait,
      vehicleCount: activeVehicles.length
    };
  }

  return {
    defaultModelId,
    getModel,
    getModelsByType,
    getVehicleLiveryColors,
    migrateLegacyVehicles,
    computeLineCrowding
  };
})();
