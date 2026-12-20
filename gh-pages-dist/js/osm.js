window.TransitSim = window.TransitSim || {};

window.TransitSim.OSM = (() => {
  const OVERPASS_ENDPOINTS = [
    'https://overpass.private.coffee/api/interpreter',
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter'
  ];

  function approxDistMeters(lat1, lng1, lat2, lng2) {
    const dy = (lat1 - lat2) * 111320;
    const dx = (lng1 - lng2) * 101000;
    return Math.hypot(dx, dy);
  }

  function buildQuery(bounds) {
    const bbox = `${bounds.south.toFixed(5)},${bounds.west.toFixed(5)},${bounds.north.toFixed(5)},${bounds.east.toFixed(5)}`;
    return `[out:json][timeout:25][bbox:${bbox}];
way["highway"~"^(trunk|primary|secondary|tertiary|unclassified|residential|trunk_link|primary_link|secondary_link)$"]->.roads;
(.roads; >;);
out skel qt;
.roads out body;
(
  node["highway"="bus_stop"];
  way["highway"="bus_stop"];
  node["public_transport"~"^(platform|stop_position)$"]["railway"!~"."];
  way["public_transport"="platform"]["railway"!~"."];
  node["railway"~"^(station|halt|tram_stop)$"];
  way["railway"~"^(station|halt|tram_stop)$"];
  node["public_transport"="station"];
  way["public_transport"="station"];
  node["amenity"~"^(school|university|hospital|marketplace|mall)$"];
  way["amenity"~"^(school|university|hospital|marketplace|mall)$"];
  way["landuse"~"^(residential|commercial|retail|industrial)$"];
  way["building"]["building:levels"];
);
out center;`;
  }

  async function fetchFromOverpass(query) {
    for (const url of OVERPASS_ENDPOINTS) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
          body: 'data=' + encodeURIComponent(query),
          signal: controller.signal
        });
        clearTimeout(timer);
        if (!res.ok) continue;
        const json = await res.json();
        if (json && Array.isArray(json.elements)) {
          return json.elements;
        }
      } catch {
        clearTimeout(timer);
      }
    }
    return null;
  }

  function parseElements(elements) {
    const rawNodes = new Map();
    const roadWays = [];
    const realBusStops = [];
    const realMetroStops = [];
    const demandHints = [];

    const addBusStop = (id, name, lat, lng) => {
      if (!name) return;
      realBusStops.push({ id, name, type: 'bus', lat, lng });
    };

    const addMetroStop = (id, name, lat, lng) => {
      if (!name || /出口|出入口|地下街/.test(name)) return;
      realMetroStops.push({ id, name, type: 'metro', lat, lng });
    };

    for (const el of elements) {
      const tags = el.tags || {};
      const name = tags['name:zh'] || tags['name:zh-Hant'] || tags.name || '';

      if (el.type === 'node') {
        rawNodes.set(el.id, { lat: el.lat, lng: el.lon });

        if ((tags.railway && /^(station|halt|tram_stop)$/.test(tags.railway)) || tags.public_transport === 'station') {
          addMetroStop(`osm-metro-${el.id}`, name, el.lat, el.lon);
        } else if (
          tags.highway === 'bus_stop' ||
          ((tags.public_transport === 'platform' || tags.public_transport === 'stop_position') && !tags.railway)
        ) {
          addBusStop(`osm-bus-${el.id}`, name, el.lat, el.lon);
        } else if (tags.amenity && /^(school|university|hospital|marketplace|mall)$/.test(tags.amenity)) {
          demandHints.push({
            lat: el.lat,
            lng: el.lon,
            kind: 'landmark',
            weight: tags.amenity === 'university' || tags.amenity === 'hospital' ? 1.8 : 1.4,
            label: name || tags.amenity
          });
        }
      } else if (el.type === 'way') {
        const DRIVABLE_HIGHWAYS = new Set([
          'trunk', 'primary', 'secondary', 'tertiary',
          'unclassified', 'residential', 'trunk_link', 'primary_link', 'secondary_link'
        ]);
        if (tags.highway && DRIVABLE_HIGHWAYS.has(tags.highway) && Array.isArray(el.nodes) && el.nodes.length >= 2) {
          const isReverseOneway = tags.oneway === '-1';
          roadWays.push({
            nodes: isReverseOneway ? [...el.nodes].reverse() : el.nodes,
            oneway: tags.oneway === 'yes' || tags.oneway === '1' || isReverseOneway,
            highway: tags.highway
          });
        } else if (el.center) {
          const lat = el.center.lat;
          const lng = el.center.lon;
          if ((tags.railway && /^(station|halt|tram_stop)$/.test(tags.railway)) || tags.public_transport === 'station') {
            addMetroStop(`osm-metro-w-${el.id}`, name, lat, lng);
          } else if (tags.highway === 'bus_stop' || (tags.public_transport === 'platform' && !tags.railway)) {
            addBusStop(`osm-bus-w-${el.id}`, name, lat, lng);
          } else if (tags.landuse === 'residential') {
            demandHints.push({ lat, lng, kind: 'residential', weight: 1.4 });
          } else if (tags.landuse === 'commercial' || tags.landuse === 'retail' || tags.landuse === 'industrial') {
            demandHints.push({ lat, lng, kind: 'commercial', weight: 1.5 });
          } else if (tags.amenity) {
            demandHints.push({
              lat,
              lng,
              kind: 'landmark',
              weight: 1.5,
              label: name || tags.amenity
            });
          } else if (tags.building) {
            const rawLvl = parseFloat(tags['building:levels']);
            const levels = Number.isFinite(rawLvl) ? Math.max(1, Math.min(40, rawLvl)) : 3;
            const b = tags.building;
            if (/^(apartments|residential|dormitory|house)$/.test(b)) {
              demandHints.push({ lat, lng, kind: 'residential', weight: Math.min(3.2, 0.9 + Math.sqrt(levels) * 0.45) });
            } else if (/^(commercial|office|retail|hotel|supermarket)$/.test(b)) {
              demandHints.push({ lat, lng, kind: 'commercial', weight: Math.min(3.5, 1.0 + Math.sqrt(levels) * 0.5) });
            } else if (/^(university|hospital|school|train_station|civic)$/.test(b)) {
              demandHints.push({ lat, lng, kind: 'landmark', weight: Math.min(3.5, 1.3 + Math.sqrt(levels) * 0.45), label: name || b });
            }
          }
        }
      }
    }

    const usedNodes = {};
    const edges = [];

    for (const way of roadWays) {
      for (let i = 0; i < way.nodes.length; i++) {
        const nid = way.nodes[i];
        const coord = rawNodes.get(nid);
        if (!coord) continue;
        usedNodes[nid] = [coord.lat, coord.lng];
        if (i > 0) {
          const prevId = way.nodes[i - 1];
          if (rawNodes.has(prevId)) {
            edges.push([prevId, nid, way.oneway ? 1 : 0]);
          }
        }
      }
    }

    return {
      isFallback: false,
      roads: { nodes: usedNodes, edges },
      realBusStops,
      realMetroStops,
      demandHints: demandHints.slice(0, 80)
    };
  }

  function buildSyntheticFallback(bounds, gx, gy) {
    const nodes = {};
    const edges = [];
    const cols = 6;
    const rows = 6;
    const idPrefix = `syn_${gx}_${gy}_`;

    for (let r = 0; r <= rows; r++) {
      for (let c = 0; c <= cols; c++) {
        const lat = bounds.south + ((bounds.north - bounds.south) * r) / rows;
        const lng = bounds.west + ((bounds.east - bounds.west) * c) / cols;
        const id = `${idPrefix}${r}_${c}`;
        nodes[id] = [lat, lng];
        if (c > 0) edges.push([`${idPrefix}${r}_${c - 1}`, id, 0]);
        if (r > 0) edges.push([`${idPrefix}${r - 1}_${c}`, id, 0]);
      }
    }

    return {
      isFallback: true,
      roads: { nodes, edges },
      realBusStops: [],
      realMetroStops: [],
      demandHints: []
    };
  }

  async function tryFetchPreloadedTile(cityId, gx, gy) {
    if (!window.location.protocol.startsWith('http')) return null;
    try {
      const res = await fetch(`data/${cityId}_${gx}_${gy}.json`);
      if (!res.ok) return null;
      const json = await res.json();
      if (json && json.roads && json.roads.nodes) {
        return { ...json, isFallback: false, source: 'preloaded' };
      }
    } catch {
      // Ignore missing preloaded file and fall through to cache/Overpass
    }
    return null;
  }

  async function fetchTileData(cityId, gx, gy, bounds, options = {}) {
    // 1. Pre-downloaded static city map data
    const preloaded = await tryFetchPreloadedTile(cityId, gx, gy);
    if (preloaded) {
      return preloaded;
    }

    // 2. IndexedDB local cache
    const cacheKey = `${cityId}:${gx}:${gy}`;
    const cached = await window.TransitSim.Storage.getOsmTile(cacheKey);
    if (cached && !cached.isFallback && cached.roads && Object.keys(cached.roads.nodes || {}).length > 0) {
      return { ...cached, source: 'cache' };
    }

    if (options.skipOverpass) {
      return { ...buildSyntheticFallback(bounds, gx, gy), source: 'fallback' };
    }

    // 3. Live Overpass API query
    const query = buildQuery(bounds);
    const elements = await fetchFromOverpass(query);
    if (elements && elements.length > 0) {
      const parsed = parseElements(elements);
      if (Object.keys(parsed.roads.nodes).length > 0) {
        await window.TransitSim.Storage.setOsmTile(cacheKey, parsed);
        return { ...parsed, source: 'overpass' };
      }
    }

    return { ...buildSyntheticFallback(bounds, gx, gy), source: 'fallback' };
  }

  function createEmptyGraph() {
    return {
      nodes: new Map(),
      adj: new Map(),
      nodeBuckets: new Map(),
      onewayEdges: [],
      onewayBuckets: new Map(),
      onewaySeen: new Set()
    };
  }

  function roadBucketKey(lat, lng) {
    return `${Math.floor(lng / 0.005)},${Math.floor(lat / 0.0045)}`;
  }

  function spatialKey(lat, lng) {
    return `${Math.round(lat * 14000)},${Math.round(lng * 14000)}`;
  }

  function mergeRoadGraph(graph, tileRoads) {
    if (!tileRoads || !tileRoads.nodes) return;
    const { haversineMeters } = window.TransitSim.Router;
    const idToSpatial = new Map();

    for (const [rawId, coord] of Object.entries(tileRoads.nodes)) {
      const lat = coord[0];
      const lng = coord[1];
      const sKey = spatialKey(lat, lng);
      idToSpatial.set(String(rawId), sKey);
      if (!graph.nodes.has(sKey)) {
        graph.nodes.set(sKey, { lat, lng });
        graph.adj.set(sKey, []);
        const bk = roadBucketKey(lat, lng);
        if (!graph.nodeBuckets.has(bk)) graph.nodeBuckets.set(bk, []);
        graph.nodeBuckets.get(bk).push({ id: sKey, lat, lng });
      }
    }

    for (const edge of tileRoads.edges) {
      const a = idToSpatial.get(String(edge[0]));
      const b = idToSpatial.get(String(edge[1]));
      const oneway = edge[2] === 1;
      if (!a || !b || a === b) continue;

      const nodeA = graph.nodes.get(a);
      const nodeB = graph.nodes.get(b);
      const dist = Math.max(1, haversineMeters(nodeA.lat, nodeA.lng, nodeB.lat, nodeB.lng));

      const adjA = graph.adj.get(a);
      if (!adjA.some((e) => e.to === b)) {
        adjA.push({ to: b, dist, reverseOneway: false });
      } else if (!oneway) {
        const existing = adjA.find((e) => e.to === b);
        if (existing) existing.reverseOneway = false;
      }

      if (oneway) {
        const adjB = graph.adj.get(b);
        if (!adjB.some((e) => e.to === a)) {
          adjB.push({ to: a, dist, reverseOneway: true });
        }
        const arrowKey = `${a}>${b}`;
        if (dist >= 18 && !graph.onewaySeen.has(arrowKey)) {
          graph.onewaySeen.add(arrowKey);
          const item = { lat1: nodeA.lat, lng1: nodeA.lng, lat2: nodeB.lat, lng2: nodeB.lng };
          graph.onewayEdges.push(item);
          const bk = roadBucketKey((nodeA.lat + nodeB.lat) * 0.5, (nodeA.lng + nodeB.lng) * 0.5);
          if (!graph.onewayBuckets.has(bk)) graph.onewayBuckets.set(bk, []);
          graph.onewayBuckets.get(bk).push(item);
        }
      } else {
        const adjB = graph.adj.get(b);
        const existingB = adjB.find((e) => e.to === a);
        if (!existingB) {
          adjB.push({ to: a, dist, reverseOneway: false });
        } else {
          existingB.reverseOneway = false;
        }
      }
    }
  }

  return {
    fetchTileData,
    createEmptyGraph,
    mergeRoadGraph
  };
})();
