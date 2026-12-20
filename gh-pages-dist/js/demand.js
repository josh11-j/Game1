window.TransitSim = window.TransitSim || {};

window.TransitSim.Demand = (() => {
  function seededRandom(seed) {
    let x = Math.sin(seed) * 10000;
    return x - Math.floor(x);
  }

  function generateDemandNodesForTile(bounds, demandHints, gx, gy) {
    const nodes = [];
    const { haversineMeters } = window.TransitSim.Router;
    const hints = demandHints || [];

    // Cluster/accept hints with minimum spacing of 240m
    for (let i = 0; i < hints.length; i++) {
      const h = hints[i];
      if (h.lat < bounds.south || h.lat > bounds.north || h.lng < bounds.west || h.lng > bounds.east) continue;
      const nearby = nodes.find((n) => haversineMeters(n.lat, n.lng, h.lat, h.lng) < 230);
      if (nearby) {
        nearby.weight = Math.min(5.0, nearby.weight + h.weight * 0.45);
        if (h.kind === 'landmark' && nearby.kind !== 'landmark') {
          nearby.kind = 'landmark';
          nearby.label = h.label || nearby.label;
        }
      } else if (nodes.length < 18) {
        nodes.push({
          id: `dn_${gx}_${gy}_${nodes.length}`,
          lat: h.lat,
          lng: h.lng,
          kind: h.kind,
          weight: h.weight || 1.2,
          label: h.label || (h.kind === 'residential' ? '住宅區' : h.kind === 'commercial' ? '商辦區' : '熱門地標')
        });
      }
    }

    // Ensure at least 12 balanced nodes per tile so gameplay is lively even in sparse OSM areas
    let attempt = 0;
    while (nodes.length < 12 && attempt < 40) {
      attempt++;
      const seed = (gx + 100) * 97 + (gy + 100) * 31 + attempt * 17;
      const r1 = seededRandom(seed);
      const r2 = seededRandom(seed + 7);
      const r3 = seededRandom(seed + 13);

      const lat = bounds.south + (bounds.north - bounds.south) * (0.1 + 0.8 * r1);
      const lng = bounds.west + (bounds.east - bounds.west) * (0.1 + 0.8 * r2);

      const nearby = nodes.find((n) => haversineMeters(n.lat, n.lng, lat, lng) < 260);
      if (nearby) continue;

      const kind = r3 < 0.48 ? 'residential' : r3 < 0.85 ? 'commercial' : 'landmark';
      nodes.push({
        id: `dn_${gx}_${gy}_${nodes.length}`,
        lat,
        lng,
        kind,
        weight: kind === 'landmark' ? 1.5 : 1.0 + r3 * 0.6,
        label: kind === 'residential' ? '住宅聚落' : kind === 'commercial' ? '商業街區' : '社區地標'
      });
    }

    return nodes;
  }

  function recomputeODMatrix(demandNodes) {
    const { haversineMeters } = window.TransitSim.Router;
    const odMap = new Map(); // nodeId -> Array<{ toId, score, toKind }>

    for (let i = 0; i < demandNodes.length; i++) {
      const a = demandNodes[i];
      const targets = [];

      for (let j = 0; j < demandNodes.length; j++) {
        if (i === j) continue;
        const b = demandNodes[j];
        const distKm = Math.max(0.25, haversineMeters(a.lat, a.lng, b.lat, b.lng) / 1000);

        // Complementary landuse attracts more trips
        let pairMult = 1.0;
        if (a.kind === 'residential' && (b.kind === 'commercial' || b.kind === 'landmark')) pairMult = 2.0;
        else if ((a.kind === 'commercial' || a.kind === 'landmark') && b.kind === 'residential') pairMult = 1.8;
        else if (a.kind === 'commercial' && b.kind === 'landmark') pairMult = 1.3;

        const score = (a.weight * b.weight * pairMult) / (Math.pow(distKm, 1.25) + 0.35);
        targets.push({ toId: b.id, score, toKind: b.kind, lat: b.lat, lng: b.lng, label: b.label });
      }

      targets.sort((x, y) => y.score - x.score);
      odMap.set(a.id, targets.slice(0, 5));
    }

    return odMap;
  }

  function getPeriodInfo(dayMinutes) {
    const h = Math.floor(dayMinutes / 60) % 24;
    if (h >= 7 && h < 10) {
      return { label: '早高峰', cls: 'morning', rate: 1.55, resToCom: 1.8, comToRes: 0.45 };
    }
    if (h >= 10 && h < 17) {
      return { label: '日間平峰', cls: 'midday', rate: 0.95, resToCom: 1.0, comToRes: 0.95 };
    }
    if (h >= 17 && h < 20) {
      return { label: '晚高峰', cls: 'evening', rate: 1.65, resToCom: 0.5, comToRes: 1.9 };
    }
    return { label: '夜間', cls: 'night', rate: 0.35, resToCom: 0.6, comToRes: 1.2 };
  }

  function buildStationDemandProfiles(stations, demandNodes) {
    const { haversineMeters } = window.TransitSim.Router;
    const profiles = new Map();
    for (const st of stations) {
      let res = 0, com = 0, land = 0;
      for (const dn of demandNodes) {
        const d = haversineMeters(st.lat, st.lng, dn.lat, dn.lng);
        if (d <= 420) {
          const w = (dn.weight || 1.0) * (1 - d / 520);
          if (dn.kind === 'residential') res += w;
          else if (dn.kind === 'commercial') com += w;
          else land += w;
        }
      }
      const total = res + com + land;
      let primaryKind = 'mixed';
      if (res >= com && res >= land && res > 0.2) primaryKind = 'residential';
      else if (com >= res && com >= land && com > 0.2) primaryKind = 'commercial';
      else if (land > 0.2) primaryKind = 'landmark';
      profiles.set(st.id, { res, com, land, total, primaryKind });
    }
    return profiles;
  }

  function buildStationDestinationTables(activeStationIds, stations, stationReachability, profiles) {
    const { haversineMeters } = window.TransitSim.Router;
    const stMap = new Map();
    for (const s of stations) stMap.set(s.id, s);

    const periods = ['morning', 'midday', 'evening', 'night'];
    const tables = new Map(); // stationId -> { morning: { ids, cumWeights, total }, ... }

    for (const sid of activeStationIds) {
      const origin = stMap.get(sid);
      const reach = stationReachability.get(sid);
      if (!origin || !reach || reach.size === 0) continue;

      const oProf = profiles.get(sid) || { res: 0.4, com: 0.4, land: 0.2, total: 1, primaryKind: 'mixed' };
      const periodMap = {};

      for (const pCls of periods) {
        const ids = [];
        const cumWeights = [];
        let acc = 0;

        for (const did of reach) {
          const dest = stMap.get(did);
          if (!dest) continue;
          const dProf = profiles.get(did) || { res: 0.4, com: 0.4, land: 0.2, total: 1, primaryKind: 'mixed' };
          const distKm = Math.max(0.25, haversineMeters(origin.lat, origin.lng, dest.lat, dest.lng) / 1000);

          let dirMult = 1.0;
          const oIsRes = oProf.primaryKind === 'residential';
          const oIsCom = oProf.primaryKind === 'commercial' || oProf.primaryKind === 'landmark';
          const dIsRes = dProf.primaryKind === 'residential';
          const dIsCom = dProf.primaryKind === 'commercial' || dProf.primaryKind === 'landmark';

          if (pCls === 'morning') {
            if (oIsRes && dIsCom) dirMult = 2.4;
            else if (oIsCom && dIsRes) dirMult = 0.45;
            else if (dIsCom) dirMult = 1.5;
          } else if (pCls === 'evening') {
            if (oIsCom && dIsRes) dirMult = 2.5;
            else if (oIsRes && dIsCom) dirMult = 0.45;
            else if (dIsRes) dirMult = 1.55;
          } else {
            if (oIsRes && dIsCom) dirMult = 1.4;
            else if (oIsCom && dIsRes) dirMult = 1.4;
          }

          const destWeight = Math.max(0.3, dProf.total);
          const score = (destWeight * dirMult) / (Math.pow(distKm, 1.15) + 0.35);
          if (score > 0) {
            acc += score;
            ids.push(did);
            cumWeights.push(acc);
          }
        }

        if (ids.length > 0 && acc > 0) {
          periodMap[pCls] = { ids, cumWeights, total: acc };
        }
      }
      tables.set(sid, periodMap);
    }

    return tables;
  }

  function sampleDestination(tables, stationId, periodCls, fallbackReachSet) {
    const byPeriod = tables && tables.get(stationId);
    const entry = byPeriod && (byPeriod[periodCls] || byPeriod.midday);
    if (entry && entry.ids.length > 0 && entry.total > 0) {
      const target = Math.random() * entry.total;
      let lo = 0;
      let hi = entry.cumWeights.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (entry.cumWeights[mid] < target) lo = mid + 1;
        else hi = mid;
      }
      return entry.ids[lo];
    }
    if (fallbackReachSet && fallbackReachSet.size > 0) {
      const arr = Array.from(fallbackReachSet);
      return arr[Math.floor(Math.random() * arr.length)];
    }
    return null;
  }

  return {
    generateDemandNodesForTile,
    recomputeODMatrix,
    buildStationDemandProfiles,
    buildStationDestinationTables,
    sampleDestination,
    getPeriodInfo
  };
})();
