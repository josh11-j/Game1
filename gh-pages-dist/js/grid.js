window.TransitSim = window.TransitSim || {};

window.TransitSim.Grid = (() => {
  function tileKey(gx, gy) {
    return `${gx},${gy}`;
  }

  function parseTileKey(key) {
    if (typeof key !== 'string') return { gx: 0, gy: 0 };
    const parts = key.split(',');
    if (parts.length !== 2) return { gx: 0, gy: 0 };
    const gx = Number(parts[0]);
    const gy = Number(parts[1]);
    if (!Number.isFinite(gx) || !Number.isFinite(gy)) return { gx: 0, gy: 0 };
    return { gx, gy };
  }

  function degPerTile(centerLat) {
    const km = window.TransitSim.CONFIG.GRID_SIZE_KM;
    const dLat = km / 111.32;
    const dLng = km / (111.32 * Math.cos((centerLat * Math.PI) / 180));
    return { dLat, dLng };
  }

  function tileToBounds(centerLat, centerLng, gx, gy) {
    const { dLat, dLng } = degPerTile(centerLat);
    const south = centerLat + (gy - 0.5) * dLat;
    const north = centerLat + (gy + 0.5) * dLat;
    const west = centerLng + (gx - 0.5) * dLng;
    const east = centerLng + (gx + 0.5) * dLng;
    return {
      south,
      west,
      north,
      east,
      centerLat: (south + north) / 2,
      centerLng: (west + east) / 2
    };
  }

  function latLngToTile(centerLat, centerLng, lat, lng) {
    const { dLat, dLng } = degPerTile(centerLat);
    const gx = Math.round((lng - centerLng) / dLng);
    const gy = Math.round((lat - centerLat) / dLat);
    return { gx, gy };
  }

  function tileUnlockCost(gx, gy) {
    const { tileUnlockBase, tileUnlockStep } = window.TransitSim.CONFIG.COSTS;
    const dist = Math.abs(gx) + Math.abs(gy);
    return Math.min(120000, tileUnlockBase + Math.max(0, dist - 1) * tileUnlockStep);
  }

  function getAdjacentLockedTiles(centerLat, centerLng, unlockedSet) {
    const adjMap = new Map();
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (const key of unlockedSet) {
      const { gx, gy } = parseTileKey(key);
      for (const [dx, dy] of dirs) {
        const nx = gx + dx;
        const ny = gy + dy;
        const nKey = tileKey(nx, ny);
        if (!unlockedSet.has(nKey) && !adjMap.has(nKey)) {
          adjMap.set(nKey, {
            gx: nx,
            gy: ny,
            key: nKey,
            cost: tileUnlockCost(nx, ny),
            bounds: tileToBounds(centerLat, centerLng, nx, ny)
          });
        }
      }
    }
    return Array.from(adjMap.values());
  }

  function boundsToRing(b) {
    return [
      [b.west, b.south],
      [b.east, b.south],
      [b.east, b.north],
      [b.west, b.north],
      [b.west, b.south]
    ];
  }

  function buildFogGeoJSON(centerLat, centerLng, unlockedSet) {
    if (unlockedSet.size >= 600) {
      let minX = 0, maxX = 0, minY = 0, maxY = 0, first = true;
      for (const key of unlockedSet) {
        const { gx, gy } = parseTileKey(key);
        if (first) { minX = maxX = gx; minY = maxY = gy; first = false; }
        else {
          if (gx < minX) minX = gx; if (gx > maxX) maxX = gx;
          if (gy < minY) minY = gy; if (gy > maxY) maxY = gy;
        }
      }
      const b0 = tileToBounds(centerLat, centerLng, minX, minY);
      const b1 = tileToBounds(centerLat, centerLng, maxX, maxY);
      const ring = [[b0.west, b0.south], [b1.east, b0.south], [b1.east, b1.north], [b0.west, b1.north], [b0.west, b0.south]];
      return {
        type: 'FeatureCollection',
        features: [{ type: 'Feature', properties: { kind: 'unlocked' }, geometry: { type: 'Polygon', coordinates: [ring] } }]
      };
    }

    const features = [];
    const adjacentMap = new Map();
    for (const t of getAdjacentLockedTiles(centerLat, centerLng, unlockedSet)) {
      adjacentMap.set(t.key, t);
    }

    let minX = 0, maxX = 0, minY = 0, maxY = 0;
    let first = true;
    for (const key of unlockedSet) {
      const { gx, gy } = parseTileKey(key);
      if (first) {
        minX = maxX = gx;
        minY = maxY = gy;
        first = false;
      } else {
        if (gx < minX) minX = gx;
        if (gx > maxX) maxX = gx;
        if (gy < minY) minY = gy;
        if (gy > maxY) maxY = gy;
      }
    }

    const PAD = unlockedSet.size > 50 ? 4 : 10;
    for (let gy = minY - PAD; gy <= maxY + PAD; gy++) {
      for (let gx = minX - PAD; gx <= maxX + PAD; gx++) {
        const key = tileKey(gx, gy);
        const b = tileToBounds(centerLat, centerLng, gx, gy);
        const ring = boundsToRing(b);

        if (unlockedSet.has(key)) {
          features.push({
            type: 'Feature',
            properties: { kind: 'unlocked', key, gx, gy },
            geometry: { type: 'Polygon', coordinates: [ring] }
          });
        } else if (adjacentMap.has(key)) {
          const adj = adjacentMap.get(key);
          features.push({
            type: 'Feature',
            properties: { kind: 'adjacent', key, gx, gy, cost: adj.cost },
            geometry: { type: 'Polygon', coordinates: [ring] }
          });
        } else {
          features.push({
            type: 'Feature',
            properties: { kind: 'fog-mask', key, gx, gy },
            geometry: { type: 'Polygon', coordinates: [ring] }
          });
        }
      }
    }

    return {
      type: 'FeatureCollection',
      features
    };
  }

  return {
    tileKey,
    parseTileKey,
    tileToBounds,
    latLngToTile,
    tileUnlockCost,
    getAdjacentLockedTiles,
    buildFogGeoJSON
  };
})();
