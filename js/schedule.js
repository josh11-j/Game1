window.TransitSim = window.TransitSim || {};

window.TransitSim.Schedule = (() => {
  const PERIOD_META = [
    { key: 'morning', label: '早高峰 (07–10)' },
    { key: 'midday', label: '日間平峰 (10–17)' },
    { key: 'evening', label: '晚高峰 (17–20)' },
    { key: 'night', label: '夜間 (20–07)' }
  ];

  const lastDispatchSimSec = new Map(); // lineId -> last sim sec

  function createDefaultSchedule(baseVehicles = 1) {
    const n = Math.max(1, baseVehicles || 1);
    return {
      enabled: false,
      maxVehicles: Math.max(4, n),
      periods: {
        morning: { active: true, targetVehicles: Math.max(2, n) },
        midday: { active: true, targetVehicles: n },
        evening: { active: true, targetVehicles: Math.max(2, n) },
        night: { active: false, targetVehicles: 0 }
      }
    };
  }

  function ensureLineSchedule(line) {
    if (!line.schedule || !line.schedule.periods) {
      line.schedule = createDefaultSchedule(1);
    }
    if (!line.schedule.maxVehicles || line.schedule.maxVehicles < 1) {
      const vals = Object.values(line.schedule.periods).map((p) => (p && p.targetVehicles) || 0);
      line.schedule.maxVehicles = Math.max(4, ...vals);
    }
    return line.schedule;
  }

  function getPeriodTarget(line, periodCls) {
    const sched = ensureLineSchedule(line);
    const p = sched.periods[periodCls] || sched.periods.midday;
    if (!p || !p.active) return 0;
    return Math.max(0, Math.min(sched.maxVehicles, Math.floor(p.targetVehicles || 0)));
  }

  function estimateHeadwayMinutes(line, targetVehicles, state) {
    if (!targetVehicles || targetVehicles <= 0) {
      return { minutes: null, label: '停駛' };
    }
    if (!line || !line.geometry || !line.geometry.totalMeters) {
      return { minutes: null, label: '--' };
    }
    const { CONFIG, Fleet } = window.TransitSim;
    const assigned = (state && state.vehicles || []).filter((v) => v.lineId === line.id || v.scheduledStandbyLineId === line.id);
    let speedKmh = (CONFIG.SPECS[line.type] || CONFIG.SPECS.bus).speedKmh;
    if (assigned.length > 0 && Fleet) {
      const sumSpeed = assigned.reduce((s, v) => s + Fleet.getModel(v.modelId, v.type).speedKmh, 0);
      speedKmh = sumSpeed / assigned.length;
    }
    speedKmh *= (line.speedScale || 1.0) * ((state && state.vehicleSpeedScale) || 1.0);
    const oneWayMeters = line.geometry.totalMeters;
    const roundTripMeters = line.geometry.returnGeom
      ? oneWayMeters + line.geometry.returnGeom.totalMeters
      : oneWayMeters * 2;
    const speedMps = Math.max(2, (speedKmh * 1000) / 3600);
    const dwellTotalMin = ((line.stationIds ? line.stationIds.length : 2) * 2 * ((CONFIG.SPECS[line.type] || CONFIG.SPECS.bus).dwellSec || 0.8)) / 60;
    const roundTripMin = (roundTripMeters / speedMps) / 60 + dwellTotalMin;
    const headway = roundTripMin / targetVehicles;
    return {
      minutes: Math.round(headway * 10) / 10,
      label: `約 ${headway.toFixed(1)} 分/班`
    };
  }

  function applyCapToSchedule(line, newCap, oldCap) {
    const sched = ensureLineSchedule(line);
    const prevCap = oldCap !== undefined ? oldCap : (sched.maxVehicles || 4);
    const clamped = Math.max(1, Math.min(20, Math.floor(newCap || 1)));
    const ratio = prevCap > 0 ? (clamped / prevCap) : 1;
    sched.maxVehicles = clamped;

    for (const pm of PERIOD_META) {
      const p = sched.periods[pm.key];
      if (!p || !p.active || (p.targetVehicles || 0) <= 0) continue;
      const isPeak = pm.key === 'morning' || pm.key === 'evening';

      if (isPeak) {
        if (p.targetVehicles === prevCap || p.targetVehicles > clamped) {
          p.targetVehicles = clamped;
        } else {
          p.targetVehicles = Math.max(1, Math.min(clamped, Math.round(p.targetVehicles * ratio)));
        }
      } else {
        // Low-demand / off-peak periods scale proportionally and stay below peak when reducing cap
        let scaled = Math.max(1, Math.min(clamped, Math.round(p.targetVehicles * ratio)));
        if (clamped < prevCap && clamped >= 2 && scaled >= clamped) {
          scaled = Math.max(1, Math.floor(clamped * 0.6));
        }
        p.targetVehicles = scaled;
      }
      if (p.targetVehicles <= 0) p.active = false;
    }
    return clamped;
  }

  function syncLineSchedule(state, line, periodCls, nowSimSec, hooks) {
    if (!line || !line.schedule || !line.schedule.enabled) return;
    if (!line.geometry || !line.stationIds || line.stationIds.length < 2) return;

    const desired = getPeriodTarget(line, periodCls);
    const active = state.vehicles.filter((v) =>
      v.lineId === line.id && !v.pendingRecall && (v.status === 'in-service' || v.status === 'pulling-out')
    );

    if (desired > active.length) {
      const lastSec = lastDispatchSimSec.get(line.id) || 0;
      const cooldown = Math.min(8, Math.max(2, 18 / Math.max(1, desired)));
      if (nowSimSec - lastSec < cooldown) return;

      // Prefer a parked vehicle previously assigned as standby for this line that can reach this line
      const { Depot } = window.TransitSim;
      const canReach = (v) => {
        if (!v.depotId || !Depot || !Depot.canDepotReachLine) return true;
        const dp = (state.depots || []).find((d) => d.id === v.depotId);
        return Depot.canDepotReachLine(state, dp, line);
      };
      // Prefer the line's chosen preferredModelId first, then standby vehicles, then any reachable parked vehicle
      const prefModel = line.preferredModelId || null;
      const findCand = (matchModel) => {
        const modelOk = (v) => !matchModel || v.modelId === matchModel;
        return state.vehicles.find(
          (v) => v.type === line.type && modelOk(v) && v.status === 'parked' && !v.lineId && v.scheduledStandbyLineId === line.id && canReach(v)
        ) || state.vehicles.find(
          (v) => v.type === line.type && modelOk(v) && v.status === 'parked' && !v.lineId && !v.scheduledStandbyLineId && canReach(v)
        );
      };
      let candidate = prefModel ? findCand(prefModel) : null;
      if (!candidate) {
        candidate = findCand(null);
      }
      if (candidate && hooks && hooks.dispatchVehicle) {
        hooks.dispatchVehicle(candidate, line);
        lastDispatchSimSec.set(line.id, nowSimSec);
      }
    } else if (desired < active.length) {
      // Recall ALL excess vehicles (waiting pulling-out first, then in-service via pendingRecall)
      let excess = active.length - desired;
      const ordered = [
        ...active.filter((v) => v.status === 'pulling-out' && v.deadhead && v.deadhead.launchDelay > 0),
        ...active.filter((v) => v.status === 'pulling-out' && !(v.deadhead && v.deadhead.launchDelay > 0)),
        ...active.filter((v) => v.status === 'in-service')
      ];
      for (const victim of ordered) {
        if (excess <= 0) break;
        if (hooks && hooks.recallVehicle) {
          victim.scheduledStandbyLineId = line.id;
          hooks.recallVehicle(victim, line);
          excess--;
        }
      }
    }
  }

  function reset() {
    lastDispatchSimSec.clear();
  }

  return {
    PERIOD_META,
    createDefaultSchedule,
    ensureLineSchedule,
    applyCapToSchedule,
    getPeriodTarget,
    estimateHeadwayMinutes,
    syncLineSchedule,
    reset
  };
})();
