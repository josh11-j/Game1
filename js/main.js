window.TransitSim = window.TransitSim || {};

(() => {
  const { CONFIG, Grid, OSM, Simulation, Renderer, UI, Storage } = window.TransitSim;

  let map = null;
  let lastFrameTime = performance.now();
  let lastRenderTime = 0;
  let hudAccumulator = 0;
  let autoSaveAccumulator = 0;
  let missionToastCooldown = 0;
  let cityLoadGen = 0;
  let powerMode = 'normal';
  let dockMode = 'auto';

  function applyDockMode(mode, notify = false) {
    dockMode = Storage.setDockMode ? Storage.setDockMode(mode) : mode;
    document.body.classList.toggle('dock-compact', dockMode === 'compact');
    document.body.classList.toggle('dock-expanded', dockMode === 'expanded');
    closeDockSubpicker();
    if (notify) {
      const label = dockMode === 'compact' ? '精簡 3 鍵模式' : dockMode === 'expanded' ? '展開全部圖標' : '自動依螢幕寬度';
      UI.showAlert(`底部工具列已切換為：${label}`);
    }
  }

  function closeDockSubpicker() {
    const sub = document.getElementById('dock-subpicker');
    if (sub) sub.classList.add('hidden');
  }

  function toggleDockSubpicker(group) {
    const sub = document.getElementById('dock-subpicker');
    if (!sub) return;
    const targetPanel = sub.querySelector(`[data-subpanel="${group}"]`);
    const isAlreadyOpen = !sub.classList.contains('hidden') && targetPanel && !targetPanel.classList.contains('hidden');
    if (isAlreadyOpen) {
      sub.classList.add('hidden');
      return;
    }
    sub.querySelectorAll('.subpicker-panel').forEach((p) => {
      p.classList.toggle('hidden', p.dataset.subpanel !== group);
    });
    sub.classList.remove('hidden');
  }

  function applyPowerMode(mode, notify = false) {
    powerMode = Storage.setPowerMode(mode);
    const isLow = powerMode === 'low';
    document.body.classList.toggle('low-power', isLow);
    if (Renderer.setLowPowerMode) Renderer.setLowPowerMode(isLow);

    const desktopBtn = document.getElementById('btn-power-mode');
    if (desktopBtn) {
      desktopBtn.classList.toggle('toggle-on', isLow);
      desktopBtn.innerHTML = isLow
        ? '🔋 <span class="hide-xs">低耗能</span>'
        : '⚡ <span class="hide-xs">普通</span>';
    }
    const mobileBtn = document.getElementById('mobile-btn-power');
    if (mobileBtn) {
      mobileBtn.classList.toggle('toggle-on', isLow);
      mobileBtn.innerHTML = isLow
        ? '🔋<span>低耗能</span>'
        : '⚡<span>普通模式</span>';
    }
    if (notify) {
      UI.showAlert(isLow ? '🔋 已切換為低耗能模式（30 FPS / 省電無模糊）' : '⚡ 已切換為普通模式（完整玻璃視覺）');
    }
  }

  function exportCurrentSave() {
    if (!Simulation.state.city) {
      UI.showAlert('尚未選擇城市，無法匯出存檔');
      return;
    }
    const saveObj = Simulation.saveCurrentGame();
    if (!saveObj || typeof saveObj !== 'object') {
      UI.showAlert('匯出失敗：無法產生有效存檔資料');
      return;
    }
    const json = Storage.exportSaveJson(saveObj);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeCity = (Simulation.state.city.id || 'city').replace(/[^a-zA-Z0-9_-]/g, '');
    const day = Math.floor(Simulation.state.day || 1);
    a.href = url;
    a.download = `transit-sim-${safeCity}-day${day}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    UI.showAlert('📤 已匯出 JSON 存檔檔，可傳送至手機或電腦匯入');
  }

  function triggerImportSaveFile() {
    const input = document.getElementById('import-save-file');
    if (!input) return;
    input.value = '';
    input.click();
  }

  function openSavePanelUI() {
    closeDockSubpicker();
    if (Simulation.state.city) {
      Simulation.saveCurrentGame();
    }
    UI.showSavePanel({
      powerMode,
      dockMode,
      onSaveNow: () => {
        if (!Simulation.state.city) return UI.showAlert('尚未開始遊戲');
        Simulation.saveCurrentGame();
        UI.showAlert('💾 已儲存目前城市進度至 IndexedDB');
      },
      onExport: exportCurrentSave,
      onImportClick: triggerImportSaveFile,
      onTogglePower: (mode) => applyPowerMode(mode, true),
      onToggleDockMode: (mode) => applyDockMode(mode, true)
    });
  }

  function resetViewState() {
    closeDockSubpicker();
    const vs = Renderer.viewState;
    vs.tool = 'inspect';
    vs.draftStationIds = [];
    vs.draftTurnaroundId = null;
    vs.selectedStationId = null;
    vs.selectedDepotId = null;
    vs.selectedLineId = null;
    vs.previewLineId = null;
    vs.selectedDemandId = null;
    vs.appendLineId = null;
    vs.insertIndex = null;
    vs.connectDepotId = null;
    vs.hoverRealStopId = null;
    vs.hoverLngLat = null;
    vs.draggingHandle = null;
    vs.draggingStation = null;
    UI.setActiveTool('inspect');
  }

  function initMap(centerLat, centerLng, zoom) {
    if (map) {
      map.jumpTo({ center: [centerLng, centerLat], zoom });
      return;
    }

    map = new maplibregl.Map({
      container: 'map',
      style: CONFIG.STYLE_URL,
      center: [centerLng, centerLat],
      zoom: zoom || 13.2,
      minZoom: 9.8,
      maxZoom: 17.5,
      maxBounds: CONFIG.TAIWAN_BOUNDS,
      attributionControl: false
    });

    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');

    map.on('style.load', () => {
      simplifyMapStyle();
      ensureFogLayers();
      refreshFog();
      refreshOneWayLayer();
    });

    map.on('resize', () => Renderer.resize());

    Renderer.init(document.getElementById('game-canvas'), map);
    setupInteractions();
  }

  let detectedFont = ['Noto Sans Regular'];

  function simplifyMapStyle() {
    const safePaint = (id, prop, val) => {
      try { map.setPaintProperty(id, prop, val); } catch {}
    };
    const layers = map.getStyle().layers || [];
    for (const layer of layers) {
      const id = layer.id || '';
      const srcLayer = layer['source-layer'] || '';

      if (layer.type === 'symbol' && layer.layout && Array.isArray(layer.layout['text-font'])) {
        detectedFont = layer.layout['text-font'];
      }
      // Remove noisy commercial POI icons & house numbers
      if (id.includes('poi') || id.includes('housenumber')) {
        map.setLayoutProperty(id, 'visibility', 'none');
        continue;
      }
      // Show only major road names (hide minor/residential/service/path/link road labels)
      if (srcLayer === 'transportation_name') {
        if (/minor|residential|service|path|pedestrian|track|link|alley/i.test(id)) {
          map.setLayoutProperty(id, 'visibility', 'none');
          continue;
        } else {
          const majorFilter = ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary']]];
          const existing = map.getFilter(id);
          if (existing) {
            map.setFilter(id, ['all', existing, majorFilter]);
          } else {
            map.setFilter(id, majorFilter);
          }
        }
      }

      // Dark charcoal/slate map theme recoloring with strong road vs building contrast
      if (layer.type === 'background') {
        safePaint(id, 'background-color', '#11151E');
      } else if (layer.type === 'fill-extrusion') {
        safePaint(id, 'fill-extrusion-color', '#1C2230');
        safePaint(id, 'fill-extrusion-opacity', 0.85);
      } else if (layer.type === 'fill') {
        if (srcLayer === 'water' || /water/i.test(id)) {
          safePaint(id, 'fill-color', '#0D1829');
        } else if (srcLayer === 'building' || /building/i.test(id)) {
          safePaint(id, 'fill-color', '#1C2230');
          safePaint(id, 'fill-opacity', 0.92);
          safePaint(id, 'fill-outline-color', '#2A3448');
        } else if (/park|landcover|grass|wood|forest|green|cemetery/i.test(id) || srcLayer === 'park' || srcLayer === 'landcover') {
          safePaint(id, 'fill-color', '#162420');
          safePaint(id, 'fill-opacity', 0.92);
        } else if (/aeroway|airport|runway|apron/i.test(id) || srcLayer === 'aeroway') {
          safePaint(id, 'fill-color', '#1A2130');
          safePaint(id, 'fill-opacity', 0.95);
        } else if (srcLayer === 'landuse' || /landuse/i.test(id)) {
          if (/residential/i.test(id)) {
            safePaint(id, 'fill-color', '#141923');
            safePaint(id, 'fill-opacity', 1);
          } else if (/commercial|retail|industrial/i.test(id)) {
            safePaint(id, 'fill-color', '#171D29');
            safePaint(id, 'fill-opacity', 1);
          } else {
            safePaint(id, 'fill-color', '#141923');
            safePaint(id, 'fill-opacity', 1);
          }
        } else {
          // Catch-all so no Positron fill layer stays pure white
          safePaint(id, 'fill-color', '#151B26');
          safePaint(id, 'fill-opacity', 0.95);
        }
      } else if (layer.type === 'line') {
        if (srcLayer === 'transportation' && /footway|pedestrian|cycleway|steps|sidewalk|bridleway|path/i.test(id)) {
          map.setLayoutProperty(id, 'visibility', 'none');
          continue;
        }
        if (srcLayer === 'waterway' || /waterway/i.test(id)) {
          safePaint(id, 'line-color', '#122238');
        } else if (/boundary/i.test(id) || srcLayer === 'boundary') {
          safePaint(id, 'line-color', '#475569');
          safePaint(id, 'line-opacity', 0.45);
        } else if (/rail|transit/i.test(id) && srcLayer === 'transportation') {
          safePaint(id, 'line-color', '#3B465E');
          safePaint(id, 'line-opacity', 0.78);
        } else if (/casing/i.test(id)) {
          safePaint(id, 'line-color', '#0A0D14');
        } else if (/motorway|trunk/i.test(id)) {
          safePaint(id, 'line-color', '#6A82A8');
        } else if (/primary/i.test(id)) {
          safePaint(id, 'line-color', '#566A8A');
        } else if (/secondary|tertiary/i.test(id)) {
          safePaint(id, 'line-color', '#465672');
        } else if (/minor|service|street|residential|link/i.test(id)) {
          safePaint(id, 'line-color', '#333E52');
        } else if (srcLayer === 'transportation') {
          safePaint(id, 'line-color', '#3C4A63');
        } else if (/aeroway|runway/i.test(id)) {
          safePaint(id, 'line-color', '#333E52');
        }
      } else if (layer.type === 'symbol') {
        if (srcLayer === 'place' || /place/i.test(id)) {
          safePaint(id, 'text-color', '#C3CCDA');
        } else {
          safePaint(id, 'text-color', '#8A96AB');
        }
        safePaint(id, 'text-halo-color', '#0D1118');
        safePaint(id, 'text-halo-width', 1.3);
        safePaint(id, 'icon-opacity', 0.45);
      }
    }
  }

  function ensureFogLayers() {
    if (!map.getSource('oneway-arrows')) {
      map.addSource('oneway-arrows', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] }
      });
      map.addLayer({
        id: 'oneway-arrows-layer',
        type: 'symbol',
        source: 'oneway-arrows',
        minzoom: 13.5,
        layout: {
          'symbol-placement': 'line',
          'symbol-spacing': 110,
          'text-field': '→',
          'text-size': 13,
          'text-font': detectedFont,
          'text-keep-upright': false,
          'text-allow-overlap': false,
          'text-rotation-alignment': 'map'
        },
        paint: {
          'text-color': '#5B6578',
          'text-halo-color': '#11151D',
          'text-halo-width': 1.0,
          'text-opacity': 0.7
        }
      });
    }

    if (map.getSource('grid-fog')) return;
    map.addSource('grid-fog', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] }
    });

    map.addLayer({
      id: 'fog-mask-fill',
      type: 'fill',
      source: 'grid-fog',
      filter: ['==', ['get', 'kind'], 'fog-mask'],
      paint: {
        'fill-color': '#0B0E14',
        'fill-opacity': 0.62
      }
    });

    map.addLayer({
      id: 'fog-adjacent-fill',
      type: 'fill',
      source: 'grid-fog',
      filter: ['==', ['get', 'kind'], 'adjacent'],
      paint: {
        'fill-color': '#38BDF8',
        'fill-opacity': 0.06
      }
    });

    map.addLayer({
      id: 'fog-adjacent-border',
      type: 'line',
      source: 'grid-fog',
      filter: ['==', ['get', 'kind'], 'adjacent'],
      paint: {
        'line-color': '#38BDF8',
        'line-width': 1.25,
        'line-dasharray': [4, 3],
        'line-opacity': 0.55
      }
    });

    map.addLayer({
      id: 'unlocked-border',
      type: 'line',
      source: 'grid-fog',
      filter: ['==', ['get', 'kind'], 'unlocked'],
      paint: {
        'line-color': '#5EEAD4',
        'line-width': 1,
        'line-opacity': 0.18
      }
    });
  }

  function refreshFog() {
    if (!map || !map.getSource('grid-fog') || !Simulation.state.city) return;
    const { city, unlockedTiles } = Simulation.state;
    const geo = Grid.buildFogGeoJSON(city.lat, city.lng, unlockedTiles);
    map.getSource('grid-fog').setData(geo);
  }

  function refreshOneWayLayer() {
    if (!map || !map.getSource('oneway-arrows') || !Simulation.state.roadGraph) return;
    const edges = Simulation.state.roadGraph.onewayEdges || [];
    const features = edges.map((e) => ({
      type: 'Feature',
      geometry: {
        type: 'LineString',
        coordinates: [[e.lng1, e.lat1], [e.lng2, e.lat2]]
      }
    }));
    map.getSource('oneway-arrows').setData({ type: 'FeatureCollection', features });
  }

  async function startNewCity(city) {
    const gen = ++cityLoadGen;
    UI.showGameHud();
    UI.closeInspector();
    resetViewState();
    Simulation.resetForCity(city);
    initMap(city.lat, city.lng, city.zoom);

    UI.setLoading(true, `正在載入 ${city.name} 3×3 核心區域（4.5×4.5 km）...`);
    try {
      const coords = [];
      for (let gy = -1; gy <= 1; gy++) {
        for (let gx = -1; gx <= 1; gx++) {
          coords.push({ gx, gy, bounds: Grid.tileToBounds(city.lat, city.lng, gx, gy) });
        }
      }
      const results = await Promise.all(
        coords.map((c) => OSM.fetchTileData(city.id, c.gx, c.gy, c.bounds))
      );
      if (gen !== cityLoadGen) return;

      let preloadedCount = 0;
      results.forEach((tileData, i) => {
        const c = coords[i];
        if (tileData.source === 'preloaded') preloadedCount++;
        Simulation.applyTileData(c.gx, c.gy, c.bounds, tileData, { deferOD: true });
      });
      Simulation.finalizeTileBatch();
      refreshFog();
      refreshOneWayLayer();

      const busCount = Simulation.state.realStops.filter((s) => s.type === 'bus').length;
      const metroCount = Simulation.state.realStops.filter((s) => s.type === 'metro').length;
      const srcLabel = preloadedCount > 0 ? '已預載離線地圖' : '已載入真實地圖';
      UI.showAlert(`${city.name} ${srcLabel}（9格）：${busCount} 個公車站、${metroCount} 個捷運/車站`);
      UI.updateHud(Simulation.state);
    } finally {
      if (gen === cityLoadGen) UI.setLoading(false);
    }
  }

  async function resumeSavedGame(explicitSave = null) {
    const save = explicitSave || (Storage.loadGameAsync ? await Storage.loadGameAsync() : Storage.loadGame());
    if (!save || !save.city) return false;

    const gen = ++cityLoadGen;
    UI.showGameHud();
    UI.closeInspector();
    resetViewState();
    Simulation.resetForCity(save.city);
    initMap(save.city.lat, save.city.lng, save.city.zoom);

    const savedTileKeys = save.unlockedTiles || ['0,0'];
    UI.setLoading(true, `正在恢復 ${save.city.name} 存檔...`);

    const loadTileKeysInChunks = async (keys) => {
      const CHUNK_SIZE = 8;
      for (let i = 0; i < keys.length; i += CHUNK_SIZE) {
        if (gen !== cityLoadGen) return false;
        const chunk = keys.slice(i, i + CHUNK_SIZE);
        UI.setLoading(true, `正在恢復 ${save.city.name} 存檔 (${Math.min(i + chunk.length, keys.length)}/${keys.length})...`);
        const chunkItems = chunk.map((key) => {
          const { gx, gy } = Grid.parseTileKey(key);
          return { gx, gy, bounds: Grid.tileToBounds(save.city.lat, save.city.lng, gx, gy) };
        });
        const results = await Promise.all(
          chunkItems.map((c) => OSM.fetchTileData(save.city.id, c.gx, c.gy, c.bounds, { skipOverpass: true }))
        );
        if (gen !== cityLoadGen) return false;
        results.forEach((tileData, idx) => {
          const c = chunkItems[idx];
          Simulation.applyTileData(c.gx, c.gy, c.bounds, tileData, { deferOD: true });
        });
      }
      Simulation.finalizeTileBatch();
      return true;
    };

    try {
      let bundleLoaded = false;
      if (save.city.id === 'taipei' && window.location.protocol.startsWith('http') && savedTileKeys.length >= 400) {
        try {
          const res = await fetch('data/taipei_full_test.json');
          if (gen !== cityLoadGen) return false;
          if (res.ok) {
            const bundle = await res.json();
            if (gen !== cityLoadGen) return false;
            const inBundleKeys = [];
            const extraKeys = [];
            for (const key of savedTileKeys) {
              const { gx, gy } = Grid.parseTileKey(key);
              if (Math.abs(gx) <= 12 && Math.abs(gy) <= 12) {
                inBundleKeys.push(key);
              } else {
                extraKeys.push(key);
              }
            }
            Simulation.applyFullTestBundle(bundle, 12, { buildStations: false, unlockedTileKeys: inBundleKeys });
            if (extraKeys.length > 0) {
              const ok = await loadTileKeysInChunks(extraKeys);
              if (!ok || gen !== cityLoadGen) return false;
            }
            bundleLoaded = true;
          }
        } catch {
          if (gen !== cityLoadGen) return false;
          // Fall through to parallel chunked tile loading
        }
      }

      if (!bundleLoaded) {
        const ok = await loadTileKeysInChunks(savedTileKeys);
        if (!ok || gen !== cityLoadGen) return false;
      }

      Simulation.state.money = save.money;
      Simulation.state.sandboxMode = Boolean(save.sandboxMode);
      Simulation.state.vehicleSpeedScale = save.vehicleSpeedScale || 1.0;
      Simulation.state.demandScale = save.demandScale || 1.0;
      if (save.finance) {
        Simulation.state.finance = save.finance;
        const td = save.finance.today || {};
        Simulation.state.dailyRevenue = (td.ticketRevenue || 0) + (td.grantIncome || 0);
        Simulation.state.dailyCost = td.loanRepayment || 0;
      }
      Simulation.state.loans = save.loans || [];
      Simulation.state.completedMissions = save.completedMissions || [];
      Simulation.state.day = save.day;
      Simulation.state.dayMinutes = save.dayMinutes;

      const realStopById = new Map();
      for (const r of Simulation.state.realStops) {
        realStopById.set(r.id, r);
      }
      for (const s of save.stations || []) {
        Simulation.state.stations.push({ ...s, waiting: [] });
        if (s.realStopId) {
          const rs = realStopById.get(s.realStopId);
          if (rs) rs.builtStationId = s.id;
        }
      }

      Simulation.state.depots = Array.isArray(save.depots)
        ? save.depots.map((d) => ({
            ...d,
            connectedStationIds: Array.isArray(d.connectedStationIds) ? d.connectedStationIds : [],
            connectors: Array.isArray(d.connectors) ? d.connectors : []
          }))
        : [];

      for (const l of save.lines || []) {
        const line = {
          id: l.id,
          name: l.name,
          type: l.type,
          color: l.color,
          stationIds: l.stationIds,
          segmentVias: l.segmentVias || [],
          geometry: null,
          baseFare: l.baseFare !== undefined ? l.baseFare : (l.fare || 15),
          farePerKm: l.farePerKm !== undefined ? l.farePerKm : 5,
          speedScale: l.speedScale || 1.0,
          hasBusLane: Boolean(l.hasBusLane),
          autoSpaceDispatch: l.autoSpaceDispatch !== false,
          turnaroundStationId: l.turnaroundStationId || null,
          preferredModelId: l.preferredModelId || null,
          schedule: l.schedule || (window.TransitSim.Schedule ? window.TransitSim.Schedule.createDefaultSchedule(l.vehicleCount || 1) : null),
          passengersCarried: l.passengersCarried || 0,
          revenue: l.revenue || 0,
          todayPassengers: l.todayPassengers || 0,
          todayRevenue: l.todayRevenue || 0
        };
        Simulation.recomputeLineGeometry(line);
        Simulation.state.lines.push(line);
      }

      // Restore full vehicle array or migrate legacy saves
      Simulation.state.vehicles = window.TransitSim.Fleet.migrateLegacyVehicles(save);

      // Ensure legacy saves with vehicles have at least 1 starter depot per used type
      for (const t of ['bus', 'tram', 'metro']) {
        const typeVehicles = Simulation.state.vehicles.filter((v) => v.type === t);
        if (typeVehicles.length > 0 && !Simulation.state.depots.some((d) => d.type === t)) {
          const firstSt = Simulation.state.stations.find((s) => s.type === t) || { lat: save.city.lat, lng: save.city.lng };
          const spec = window.TransitSim.Depot.getDepotSpec(t);
          const starter = {
            id: `dp_starter_${t}`,
            name: `${spec.name} 1`,
            type: t,
            lat: firstSt.lat + 0.0012,
            lng: firstSt.lng + 0.0012,
            connectedStationIds: [],
            connectors: [],
            level: Math.max(1, typeVehicles.length > 14 ? 3 : typeVehicles.length > 6 ? 2 : 1)
          };
          Simulation.state.depots.push(starter);
          if ((t === 'metro' || t === 'tram') && firstSt.id) {
            const geom = window.TransitSim.Depot.buildConnectorGeometry(Simulation.state, starter, firstSt);
            starter.connectedStationIds.push(firstSt.id);
            starter.connectors.push({ stationId: firstSt.id, polyline: geom.polyline, totalMeters: geom.totalMeters });
          }
          for (const v of typeVehicles) {
            if (!v.depotId) v.depotId = starter.id;
          }
        }
      }

      Simulation.recomputeReachability();
      if (save.feedback && window.TransitSim.Feedback && typeof window.TransitSim.Feedback.restore === 'function') {
        window.TransitSim.Feedback.restore(save.feedback);
      }
      refreshFog();
      refreshOneWayLayer();
      UI.updateHud(Simulation.state);
      UI.showAlert(`已讀取 ${save.city.name} 存檔`);
      return true;
    } finally {
      if (gen === cityLoadGen) UI.setLoading(false);
    }
  }

  async function unlockTile(tileInfo) {
    const { state } = Simulation;
    const gen = cityLoadGen;
    if (!state.sandboxMode && state.money < tileInfo.cost) {
      UI.showAlert(`資金不足，解鎖需要 $${tileInfo.cost.toLocaleString()}`);
      return;
    }
    if (!state.sandboxMode) {
      state.money -= tileInfo.cost;
      Simulation.recordTileUnlockCost(tileInfo.cost);
    }
    UI.closeInspector();
    UI.setLoading(true, `正在載入新區塊 (${tileInfo.gx}, ${tileInfo.gy})...`);
    try {
      const tileData = await OSM.fetchTileData(state.city.id, tileInfo.gx, tileInfo.gy, tileInfo.bounds);
      if (gen !== cityLoadGen) return;
      Simulation.applyTileData(tileInfo.gx, tileInfo.gy, tileInfo.bounds, tileData);
      refreshFog();
      refreshOneWayLayer();
      UI.updateHud(state);
      UI.showAlert('新區塊解鎖成功！真實道路與站點已接軌');
    } finally {
      if (gen === cityLoadGen) UI.setLoading(false);
    }
  }

  async function unlockAdjacentRing() {
    const { state } = Simulation;
    const gen = cityLoadGen;
    const adj = Grid.getAdjacentLockedTiles(state.city.lat, state.city.lng, state.unlockedTiles);
    if (adj.length === 0) return;
    const totalCost = state.sandboxMode ? 0 : adj.reduce((s, t) => s + t.cost, 0);
    if (!state.sandboxMode && state.money < totalCost) {
      return UI.showAlert(`資金不足，整圈解鎖需要 $${totalCost.toLocaleString()}`);
    }
    if (!state.sandboxMode) {
      state.money -= totalCost;
      Simulation.recordTileUnlockCost(totalCost);
    }
    UI.closeInspector();
    UI.setLoading(true, `正在一次解鎖整圈 ${adj.length} 個區塊...`);
    try {
      const results = await Promise.all(
        adj.map((t) => OSM.fetchTileData(state.city.id, t.gx, t.gy, t.bounds))
      );
      if (gen !== cityLoadGen) return;
      results.forEach((tileData, i) => {
        Simulation.applyTileData(adj[i].gx, adj[i].gy, adj[i].bounds, tileData, { deferOD: true });
      });
      Simulation.finalizeTileBatch();
      refreshFog();
      refreshOneWayLayer();
      UI.updateHud(state);
      UI.showAlert(`已一次解鎖整圈 ${adj.length} 個區塊！`);
    } finally {
      if (gen === cityLoadGen) UI.setLoading(false);
    }
  }

  function fitMapToLine(line) {
    if (!map || !line || !line.geometry || !line.geometry.fullPolyline || line.geometry.fullPolyline.length === 0) return;
    let minLng = Infinity, minLat = Infinity, maxLng = -Infinity, maxLat = -Infinity;
    for (const [lng, lat] of line.geometry.fullPolyline) {
      if (lng < minLng) minLng = lng;
      if (lat < minLat) minLat = lat;
      if (lng > maxLng) maxLng = lng;
      if (lat > maxLat) maxLat = lat;
    }
    map.fitBounds([[minLng, minLat], [maxLng, maxLat]], { padding: 85, maxZoom: 15.5, duration: 600 });
  }

  function openDepotInspectorUI(depot) {
    closeDockSubpicker();
    Renderer.viewState.selectedDepotId = depot.id;
    UI.showDepotInspector(depot, () => {
      Renderer.viewState.selectedDepotId = null;
      Renderer.viewState.connectDepotId = null;
    }, {
      onStartConnectDepot: (dp) => {
        Renderer.viewState.tool = 'connect-depot';
        Renderer.viewState.connectDepotId = dp.id;
        UI.showAlert(`請點擊要與「${dp.name}」鋪設聯絡軌的${dp.type === 'metro' ? '地鐵站' : '輕軌站'}`);
      }
    });
  }

  function openGarageUI() {
    closeDockSubpicker();
    Renderer.viewState.previewLineId = null;
    UI.showGaragePanel({
      onStartPlaceDepot: (type) => {
        setTool(`place-${type}-depot`);
        UI.closeInspector();
        const label = type === 'metro' ? '地鐵機廠' : type === 'tram' ? '輕軌機廠' : '公車車庫';
        UI.showAlert(`請點擊已解鎖區域放置「${label}」`);
      }
    });
  }

  function openLineInspectorUI(line) {
    closeDockSubpicker();
    Renderer.viewState.previewLineId = null;
    Renderer.viewState.selectedLineId = line.id;
    const isAddingStops = Renderer.viewState.tool === 'append-line-stop' && Renderer.viewState.appendLineId === line.id;
    UI.showLineInspector(line, () => openLineInspectorUI(line), {
      isAddingStops,
      onPreview: (ln) => openRoutePreviewUI(ln),
      onOpenGarage: openGarageUI,
      onAppendStop: (ln) => {
        Renderer.viewState.tool = 'append-line-stop';
        Renderer.viewState.appendLineId = ln.id;
        openLineInspectorUI(ln);
        const typeLabel = ln.type === 'metro' ? '地鐵站' : ln.type === 'tram' ? '輕軌站' : '公車站';
        UI.showAlert(`連續加站中：請依序點擊要加入「${ln.name}」的${typeLabel}`);
      },
      onFinishAddStops: () => {
        Renderer.viewState.tool = 'inspect';
        Renderer.viewState.appendLineId = null;
        openLineInspectorUI(line);
      },
      onInsertAfter: (ln, insertIdx) => {
        Renderer.viewState.tool = 'insert-line-stop';
        Renderer.viewState.appendLineId = ln.id;
        Renderer.viewState.insertIndex = insertIdx;
        const typeLabel = ln.type === 'metro' ? '地鐵站' : ln.type === 'tram' ? '輕軌站' : '公車站';
        if (insertIdx === 0) {
          UI.showAlert(`請點擊要加在起始站之前的新起點站（${typeLabel}）`);
        } else {
          UI.showAlert(`請點擊要插入第 ${insertIdx} 站之後的${typeLabel}`);
        }
      }
    });
  }

  function openRoutesOverviewUI() {
    closeDockSubpicker();
    UI.showRoutesOverview({
      onPreview: (ln) => openRoutePreviewUI(ln),
      onManage: (ln) => openLineInspectorUI(ln)
    });
  }

  function openRoutePreviewUI(line) {
    UI.showRoutePreview(line, {
      onFitLine: fitMapToLine,
      onBackOverview: openRoutesOverviewUI,
      onManage: (ln) => openLineInspectorUI(ln)
    });
  }

  function openFinanceUI() {
    closeDockSubpicker();
    UI.showFinancePanel({
      onInspectLine: (ln) => openRoutePreviewUI(ln)
    });
  }

  function setupInteractions() {
    const mapCanvas = map.getCanvas();
    const { viewState } = Renderer;
    let pointerDownPos = null;
    let isDraggingHandle = false;
    let isDraggingStation = false;
    let dragHandleStart = null;
    let dragStationStart = null;
    let dragPrevVias = null;
    let lastDragRouteTime = 0;

    const getCanvasXY = (e) => {
      const rect = mapCanvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };

    const applyHandleDragAt = (clientX, clientY) => {
      if (!viewState.draggingHandle) return;
      const rect = mapCanvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      const lngLat = map.unproject([x, y]);
      const line = Simulation.state.lines.find((l) => l.id === viewState.draggingHandle.lineId);
      if (!line) return;
      let target = [lngLat.lng, lngLat.lat];
      if (line.type === 'bus' || line.type === 'tram') {
        const snap = window.TransitSim.Router.findNearestRoadNode(Simulation.state.roadGraph, lngLat.lat, lngLat.lng, 350);
        if (snap) target = [snap.coord.lng, snap.coord.lat];
      }
      Simulation.setSegmentVia(line.id, viewState.draggingHandle.segIdx, target);
    };

    const cancelHandleDrag = () => {
      if (!isDraggingHandle && !viewState.draggingHandle && !isDraggingStation && !viewState.draggingStation) return;
      isDraggingHandle = false;
      isDraggingStation = false;
      dragHandleStart = null;
      dragStationStart = null;
      dragPrevVias = null;
      viewState.draggingHandle = null;
      viewState.draggingStation = null;
      pointerDownPos = null;
      mapCanvas.style.cursor = '';
      map.dragPan.enable();
    };

    // Touch gesture guard: allow pinch-to-zoom while supporting single-finger handle drag
    mapCanvas.addEventListener('touchstart', (e) => {
      if (e.touches && e.touches.length >= 2) {
        pointerDownPos = null;
        cancelHandleDrag();
        return;
      }
      if (e.touches && e.touches.length === 1) {
        const touch = e.touches[0];
        const rect = mapCanvas.getBoundingClientRect();
        const x = touch.clientX - rect.left;
        const y = touch.clientY - rect.top;
        const isOnHandle = Boolean(Renderer.hitTestHandle(Simulation.state, x, y));
        const selSt = (viewState.tool === 'inspect' && viewState.selectedStationId)
          ? Renderer.hitTestStation(Simulation.state, x, y)
          : null;
        const isOnSelectedSt = Boolean(selSt && selSt.id === viewState.selectedStationId);
        if (isOnHandle || isOnSelectedSt) {
          e.preventDefault();
          e.stopPropagation();
        }
      }
    }, { capture: true, passive: false });

    // Intercept mousedown in capture phase so MapLibre GL dragPan never hijacks a handle or station drag
    mapCanvas.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const { x, y } = getCanvasXY(e);
      const isOnHandle = Boolean(Renderer.hitTestHandle(Simulation.state, x, y));
      const selSt = (viewState.tool === 'inspect' && viewState.selectedStationId)
        ? Renderer.hitTestStation(Simulation.state, x, y)
        : null;
      if (isOnHandle || (selSt && selSt.id === viewState.selectedStationId)) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, { capture: true });

    mapCanvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const { x, y } = getCanvasXY(e);

      // Check if user grabbed a line's draggable waypoint handle
      const handle = Renderer.hitTestHandle(Simulation.state, x, y);
      if (handle) {
        isDraggingHandle = true;
        pointerDownPos = null;
        dragHandleStart = { x, y };
        viewState.draggingHandle = handle;
        const ln = Simulation.state.lines.find((l) => l.id === handle.lineId);
        dragPrevVias = ln && ln.segmentVias && ln.segmentVias[handle.segIdx]
          ? ln.segmentVias[handle.segIdx].map((p) => [...p])
          : [];
        lastDragRouteTime = 0;
        map.dragPan.disable();
        mapCanvas.style.cursor = 'grabbing';
        e.preventDefault();
        e.stopPropagation();
        return;
      }

      // Check if user grabbed the currently selected station in inspect mode to relocate it
      if (viewState.tool === 'inspect' && viewState.selectedStationId) {
        const hitSt = Renderer.hitTestStation(Simulation.state, x, y);
        if (hitSt && hitSt.id === viewState.selectedStationId) {
          isDraggingStation = true;
          pointerDownPos = null;
          dragStationStart = { x, y };
          const rawCost = Simulation.getStationCost(hitSt.type);
          const cost = Simulation.state.sandboxMode ? 0 : rawCost;
          viewState.draggingStation = {
            stationId: hitSt.id,
            lat: hitSt.lat,
            lng: hitSt.lng,
            cost,
            type: hitSt.type,
            snapRealStopId: null,
            snapName: null
          };
          map.dragPan.disable();
          mapCanvas.style.cursor = 'grabbing';
          e.preventDefault();
          e.stopPropagation();
          return;
        }
      }

      pointerDownPos = { x, y, time: performance.now() };
    }, { capture: true });

    window.addEventListener('pointermove', (e) => {
      if (isDraggingStation && viewState.draggingStation) {
        const { x, y } = getCanvasXY(e);
        const lngLat = map.unproject([x, y]);
        const ds = viewState.draggingStation;
        const snapType = ds.type === 'metro' ? 'metro' : 'bus';
        const rs = Renderer.hitTestRealStop(Simulation.state, x, y, snapType);
        if (rs && rs.type === ds.type) {
          ds.lat = rs.lat;
          ds.lng = rs.lng;
          ds.snapRealStopId = rs.id;
          ds.snapName = rs.name;
        } else {
          ds.lat = lngLat.lat;
          ds.lng = lngLat.lng;
          ds.snapRealStopId = null;
          ds.snapName = null;
        }
        return;
      }
      if (!isDraggingHandle || !viewState.draggingHandle) return;
      const now = performance.now();
      const line = Simulation.state.lines.find((l) => l.id === viewState.draggingHandle.lineId);
      const minInterval = (line && line.type === 'metro') ? 16 : 80;
      if (now - lastDragRouteTime < minInterval) return;
      lastDragRouteTime = now;
      applyHandleDragAt(e.clientX, e.clientY);
    });

    mapCanvas.addEventListener('pointermove', (e) => {
      if (isDraggingHandle || isDraggingStation) return;
      const { x, y } = getCanvasXY(e);

      // Hover feedback for real stops & 250m transfer radius preview
      if (viewState.tool === 'place-bus-stop' || viewState.tool === 'place-tram-stop' || viewState.tool === 'place-metro-stop') {
        const t = viewState.tool === 'place-metro-stop' ? 'metro' : 'bus';
        const rs = Renderer.hitTestRealStop(Simulation.state, x, y, t);
        viewState.hoverRealStopId = rs ? rs.id : null;
        viewState.hoverLngLat = map.unproject([x, y]);
        mapCanvas.style.cursor = rs ? 'pointer' : 'crosshair';
      } else if (viewState.tool === 'place-bus-depot' || viewState.tool === 'place-tram-depot' || viewState.tool === 'place-metro-depot' || viewState.tool === 'connect-depot') {
        viewState.hoverRealStopId = null;
        viewState.hoverLngLat = map.unproject([x, y]);
        mapCanvas.style.cursor = 'crosshair';
      } else {
        viewState.hoverRealStopId = null;
        viewState.hoverLngLat = null;
        const h = Renderer.hitTestHandle(Simulation.state, x, y);
        const selSt = (viewState.tool === 'inspect' && viewState.selectedStationId)
          ? Renderer.hitTestStation(Simulation.state, x, y)
          : null;
        mapCanvas.style.cursor = (h || (selSt && selSt.id === viewState.selectedStationId)) ? 'grab' : '';
      }
    });

    mapCanvas.addEventListener('pointerleave', () => {
      viewState.hoverRealStopId = null;
      viewState.hoverLngLat = null;
    });

    window.addEventListener('pointercancel', cancelHandleDrag);
    window.addEventListener('blur', cancelHandleDrag);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) cancelHandleDrag();
    });

    window.addEventListener('pointerup', (e) => {
      if (isDraggingStation && viewState.draggingStation) {
        const { x, y } = getCanvasXY(e);
        const moved = dragStationStart ? Math.hypot(x - dragStationStart.x, y - dragStationStart.y) : 0;
        const ds = { ...viewState.draggingStation };
        cancelHandleDrag();
        if (moved > 8) {
          const res = Simulation.moveStation(ds.stationId, ds.lat, ds.lng, ds.snapRealStopId);
          if (!res.ok) {
            UI.showAlert(res.error);
          } else {
            const costMsg = res.cost > 0 ? ` (-$${res.cost.toLocaleString()})` : ' (免費)';
            UI.showAlert(`已搬遷「${res.station.name}」${ds.snapName ? '並吸附「' + ds.snapName + '」' : ''}${costMsg}`);
            UI.updateHud(Simulation.state);
            UI.showStationInspector(res.station, () => { viewState.selectedStationId = null; });
          }
        }
        return;
      }
      if (isDraggingHandle) {
        let draggedLineId = null;
        let didDragHandle = false;
        if (viewState.draggingHandle) {
          const { x, y } = getCanvasXY(e);
          const moved = dragHandleStart ? Math.hypot(x - dragHandleStart.x, y - dragHandleStart.y) : 0;
          if (moved > 4) {
            didDragHandle = true;
            draggedLineId = viewState.draggingHandle.lineId;
            applyHandleDragAt(e.clientX, e.clientY);
            Simulation.pushUndo({
              type: 'setSegmentVia',
              lineId: draggedLineId,
              segIdx: viewState.draggingHandle.segIdx,
              prevVias: dragPrevVias || []
            });
          }
        }
        cancelHandleDrag();
        if (didDragHandle && draggedLineId && viewState.selectedLineId === draggedLineId && !viewState.previewLineId) {
          const insp = document.getElementById('inspector-panel');
          if (insp && !insp.classList.contains('hidden')) {
            const line = Simulation.state.lines.find((l) => l.id === draggedLineId);
            if (line) openLineInspectorUI(line);
          }
        }
        return;
      }
      if (!pointerDownPos) return;
      const { x, y } = getCanvasXY(e);
      const moved = Math.hypot(x - pointerDownPos.x, y - pointerDownPos.y);
      pointerDownPos = null;
      if (moved > 8) return; // Was a map pan, not a click/tap

      handleMapTap(x, y);
    });
  }

  function handleMapTap(x, y) {
    closeDockSubpicker();
    const { viewState } = Renderer;
    const { state } = Simulation;
    const lngLat = map.unproject([x, y]);

    // 1. Place Bus, Tram or Metro Stop
    if (viewState.tool === 'place-bus-stop' || viewState.tool === 'place-tram-stop' || viewState.tool === 'place-metro-stop') {
      const type = viewState.tool === 'place-metro-stop' ? 'metro' : viewState.tool === 'place-tram-stop' ? 'tram' : 'bus';
      const snapType = type === 'metro' ? 'metro' : 'bus';
      let realStop = Renderer.hitTestRealStop(state, x, y, snapType);

      if (!realStop) {
        const existingReal = Renderer.hitTestRealStop(state, x, y, snapType, { includeBuilt: true, radius: 22 });
        if (existingReal) {
          if (type === snapType && existingReal.builtStationId) {
            const builtSt = state.stations.find((s) => s.id === existingReal.builtStationId);
            if (builtSt) {
              viewState.selectedStationId = builtSt.id;
              viewState.selectedLineId = null;
              viewState.selectedDemandId = null;
              UI.showStationInspector(builtSt, () => { viewState.selectedStationId = null; });
              UI.showAlert(`「${existingReal.name}」真實站點已存在，已為您選取（可直接用於建線）`);
              return;
            }
          } else if (type === 'tram') {
            realStop = existingReal;
          }
        }
      }

      const targetLat = realStop ? realStop.lat : lngLat.lat;
      const targetLng = realStop ? realStop.lng : lngLat.lng;

      if (!Simulation.isLatLngUnlocked(targetLat, targetLng)) {
        return UI.showAlert('請先解鎖該區塊，才能在此處建站');
      }

      const res = Simulation.addStation({
        name: realStop ? realStop.name : null,
        type,
        lat: targetLat,
        lng: targetLng,
        realStopId: (realStop && type === snapType) ? realStop.id : null
      });
      if (!res.ok) return UI.showAlert(res.error);
      UI.showAlert(`已建造${realStop ? '現實站點「' + realStop.name + '」' : res.station.name} (-$${res.cost.toLocaleString()})`);
      UI.updateHud(state);
      return;
    }

    // 1b. Place Bus/Tram/Metro Depot
    if (viewState.tool === 'place-bus-depot' || viewState.tool === 'place-tram-depot' || viewState.tool === 'place-metro-depot') {
      const type = viewState.tool === 'place-metro-depot' ? 'metro' : viewState.tool === 'place-tram-depot' ? 'tram' : 'bus';
      if (!Simulation.isLatLngUnlocked(lngLat.lat, lngLat.lng)) {
        return UI.showAlert('請先解鎖該區塊，才能在此處建造車庫／機廠');
      }
      const res = Simulation.addDepot({ type, lat: lngLat.lat, lng: lngLat.lng });
      if (!res.ok) return UI.showAlert(res.error);
      UI.showAlert(`已建造「${res.depot.name}」(-$${res.cost.toLocaleString()})`);
      setTool('inspect');
      openDepotInspectorUI(res.depot);
      UI.updateHud(state);
      return;
    }

    // 1c. Connect Rail Depot to Station
    if (viewState.tool === 'connect-depot' && viewState.connectDepotId) {
      const dp = (state.depots || []).find((d) => d.id === viewState.connectDepotId);
      if (!dp) {
        viewState.tool = 'inspect';
        viewState.connectDepotId = null;
        return;
      }
      const st = Renderer.hitTestStation(state, x, y, dp.type);
      if (!st) return UI.showAlert(`請點擊要連接的${dp.type === 'metro' ? '地鐵站' : '輕軌站'}`);
      const res = Simulation.connectDepotToStation(dp.id, st.id);
      if (!res.ok) return UI.showAlert(res.error);
      viewState.tool = 'inspect';
      viewState.connectDepotId = null;
      openDepotInspectorUI(dp);
      UI.showAlert(`已鋪設聯絡軌連接「${st.name}」${res.cost ? ` (-$${res.cost.toLocaleString()})` : ''}`);
      UI.updateHud(state);
      return;
    }

    // 2. Append or Insert stop on existing line
    if (viewState.tool === 'append-line-stop' && viewState.appendLineId) {
      const targetLine = state.lines.find((l) => l.id === viewState.appendLineId);
      const st = Renderer.hitTestStation(state, x, y, targetLine ? targetLine.type : null);
      if (!st) return UI.showAlert('請點擊要延伸加入的站點');
      const res = Simulation.appendStationToLine(viewState.appendLineId, st.id);
      if (!res.ok) return UI.showAlert(res.error);
      const ln = state.lines.find((l) => l.id === viewState.appendLineId);
      if (ln) openLineInspectorUI(ln);
      UI.showAlert(`已將「${st.name}」加入路線！（可繼續點擊下一站）`);
      return;
    }

    if (viewState.tool === 'insert-line-stop' && viewState.appendLineId) {
      const targetLine = state.lines.find((l) => l.id === viewState.appendLineId);
      const st = Renderer.hitTestStation(state, x, y, targetLine ? targetLine.type : null);
      if (!st) return UI.showAlert('請點擊要插入的站點');
      const res = Simulation.insertStationIntoLine(viewState.appendLineId, viewState.insertIndex || 0, st.id);
      if (!res.ok) return UI.showAlert(res.error);
      const ln = state.lines.find((l) => l.id === viewState.appendLineId);
      viewState.tool = 'inspect';
      viewState.appendLineId = null;
      viewState.insertIndex = null;
      if (ln) openLineInspectorUI(ln);
      UI.showAlert(`已插入「${st.name}」至路線！`);
      return;
    }

    // 3. Draw Bus, Tram or Metro Line
    if (viewState.tool === 'draw-bus-line' || viewState.tool === 'draw-tram-line' || viewState.tool === 'draw-metro-line') {
      const targetType = viewState.tool === 'draw-metro-line' ? 'metro' : viewState.tool === 'draw-tram-line' ? 'tram' : 'bus';
      const typeLabel = targetType === 'metro' ? '地鐵站' : targetType === 'tram' ? '輕軌站' : '公車站';
      const st = Renderer.hitTestStation(state, x, y, targetType);
      if (!st) return UI.showAlert(`請點擊已建造的${typeLabel}`);
      if (st.type !== targetType) return UI.showAlert(`此路線僅能連接${typeLabel}`);

      const lastId = viewState.draftStationIds[viewState.draftStationIds.length - 1];
      if (lastId === st.id) return;
      viewState.draftStationIds.push(st.id);
      refreshDraftInspector(targetType);
      return;
    }

    // 3. Check adjacent locked tiles (in unlock-mode OR when tapping outside unlocked area)
    if (!Simulation.isLatLngUnlocked(lngLat.lat, lngLat.lng) || viewState.tool === 'unlock-mode') {
      const adj = Grid.getAdjacentLockedTiles(state.city.lat, state.city.lng, state.unlockedTiles);
      const hitTile = adj.find((t) =>
        lngLat.lat >= t.bounds.south && lngLat.lat <= t.bounds.north &&
        lngLat.lng >= t.bounds.west && lngLat.lng <= t.bounds.east
      );
      if (hitTile) {
        const ringCost = adj.reduce((s, t) => s + t.cost, 0);
        UI.showUnlockTileInspector(hitTile, unlockTile, unlockAdjacentRing, adj.length, ringCost);
        return;
      }
      if (viewState.tool === 'unlock-mode') {
        UI.showAlert('請點擊緊鄰已解鎖區域的藍色虛線方格');
        return;
      }
    }

    // 4. Inspect mode: Depot -> Station -> Demand Node -> Line
    const dp = Renderer.hitTestDepot(state, x, y);
    if (dp) {
      viewState.selectedStationId = null;
      viewState.selectedLineId = null;
      viewState.selectedDemandId = null;
      openDepotInspectorUI(dp);
      return;
    }

    const st = Renderer.hitTestStation(state, x, y);
    if (st) {
      viewState.selectedStationId = st.id;
      viewState.selectedDepotId = null;
      viewState.selectedLineId = null;
      viewState.selectedDemandId = null;
      UI.showStationInspector(st, () => { viewState.selectedStationId = null; });
      return;
    }

    const dn = Renderer.hitTestDemandNode(state, x, y);
    if (dn) {
      viewState.selectedDemandId = dn.id;
      viewState.selectedStationId = null;
      viewState.selectedDepotId = null;
      viewState.selectedLineId = null;
      UI.showAlert(`顯示「${dn.label}」主要通勤去向箭頭`);
      return;
    }

    const line = Renderer.hitTestLine(state, x, y);
    if (line) {
      viewState.selectedStationId = null;
      viewState.selectedDepotId = null;
      viewState.selectedDemandId = null;
      openLineInspectorUI(line);
      return;
    }

    // Empty tap clears selection
    viewState.selectedStationId = null;
    viewState.selectedDepotId = null;
    viewState.selectedLineId = null;
    viewState.previewLineId = null;
    viewState.selectedDemandId = null;
    UI.closeInspector();
  }

  function refreshDraftInspector(type) {
    const { viewState } = Renderer;
    UI.showDraftLineInspector(
      type,
      viewState.draftStationIds,
      viewState.draftColor,
      viewState.draftTurnaroundId,
      () => {
        const res = Simulation.createLine({
          type,
          stationIds: viewState.draftStationIds,
          color: viewState.draftColor,
          turnaroundStationId: viewState.draftTurnaroundId
        });
        if (!res.ok) return UI.showAlert(res.error);
        viewState.draftStationIds = [];
        viewState.draftTurnaroundId = null;
        setTool('inspect');
        openLineInspectorUI(res.line);
        UI.showAlert(`已開通 ${res.line.name}！請從車庫派車上線`);
      },
      () => {
        viewState.draftStationIds = [];
        viewState.draftTurnaroundId = null;
        setTool('inspect');
        UI.closeInspector();
      },
      (newColor) => {
        viewState.draftColor = newColor;
        refreshDraftInspector(type);
      },
      () => {
        viewState.draftStationIds.pop();
        if (!viewState.draftStationIds.slice(1, -1).includes(viewState.draftTurnaroundId)) {
          viewState.draftTurnaroundId = null;
        }
        refreshDraftInspector(type);
      },
      () => {
        if (viewState.draftStationIds.length >= 3) {
          viewState.draftStationIds.push(viewState.draftStationIds[0]);
          refreshDraftInspector(type);
        }
      },
      (turnaroundId) => {
        viewState.draftTurnaroundId = turnaroundId || null;
      }
    );
  }

  function toggleDemandOverlay() {
    const { viewState } = Renderer;
    viewState.showDemand = !viewState.showDemand;
    const dockDemand = document.getElementById('btn-toggle-demand');
    if (dockDemand) dockDemand.classList.toggle('toggle-on', viewState.showDemand);
    document.getElementById('btn-hud-demand').classList.toggle('toggle-on', viewState.showDemand);
    document.getElementById('demand-legend').classList.toggle('hidden', !viewState.showDemand);
    if (!viewState.showDemand) viewState.selectedDemandId = null;
  }

  function setTool(tool) {
    const { viewState } = Renderer;
    if (tool === 'toggle-demand') {
      toggleDemandOverlay();
      return;
    }

    closeDockSubpicker();
    viewState.tool = tool;
    viewState.draftStationIds = [];
    viewState.draftTurnaroundId = null;
    viewState.previewLineId = null;
    viewState.appendLineId = null;
    viewState.insertIndex = null;
    viewState.hoverLngLat = null;
    UI.setActiveTool(tool);

    if (tool === 'draw-bus-line' || tool === 'draw-tram-line' || tool === 'draw-metro-line') {
      const type = tool === 'draw-metro-line' ? 'metro' : tool === 'draw-tram-line' ? 'tram' : 'bus';
      viewState.draftColor = CONFIG.LINE_COLORS[Simulation.state.lines.length % CONFIG.LINE_COLORS.length];
      refreshDraftInspector(type);
    } else if (tool === 'unlock-mode') {
      UI.closeInspector();
      UI.showAlert('點擊藍色虛線相鄰四邊形即可解鎖擴張地圖');
    } else if (tool === 'place-bus-stop' || tool === 'place-tram-stop' || tool === 'place-metro-stop') {
      UI.closeInspector();
    }
  }

  function bindGlobalControls() {
    let lastActiveSpeed = 1;
    const setSimSpeed = (speed) => {
      const s = Number(speed);
      if (s > 0) lastActiveSpeed = s;
      Simulation.state.speed = s;
      document.querySelectorAll('.speed-btn').forEach((b) => {
        b.classList.toggle('active', Number(b.dataset.speed) === s);
      });
    };

    document.querySelectorAll('.tool-btn[data-tool]').forEach((btn) => {
      btn.onclick = () => setTool(btn.dataset.tool);
    });

    const stopGroupBtn = document.getElementById('btn-dock-group-stop');
    if (stopGroupBtn) stopGroupBtn.onclick = () => toggleDockSubpicker('stop');
    const lineGroupBtn = document.getElementById('btn-dock-group-line');
    if (lineGroupBtn) lineGroupBtn.onclick = () => toggleDockSubpicker('line');

    document.querySelectorAll('.speed-btn').forEach((btn) => {
      btn.onclick = () => setSimSpeed(btn.dataset.speed);
    });

    const closeCurrentToolOrPanel = () => {
      closeDockSubpicker();
      Renderer.viewState.selectedLineId = null;
      Renderer.viewState.previewLineId = null;
      Renderer.viewState.selectedStationId = null;
      Renderer.viewState.selectedDepotId = null;
      Renderer.viewState.connectDepotId = null;
      Renderer.viewState.appendLineId = null;
      Renderer.viewState.insertIndex = null;
      Renderer.viewState.draftStationIds = [];
      UI.closeInspector();
      if (Renderer.viewState.tool !== 'inspect') setTool('inspect');
    };

    document.getElementById('inspector-close').onclick = closeCurrentToolOrPanel;

    const toggleUnderground = () => {
      Renderer.viewState.undergroundView = !Renderer.viewState.undergroundView;
      const ugEl = document.getElementById('btn-underground');
      if (ugEl) ugEl.classList.toggle('toggle-on', Renderer.viewState.undergroundView);
      UI.showAlert(Renderer.viewState.undergroundView ? '🚇 已切換至地下層視角（突顯地鐵路網）' : '已切回地面全覽視角');
    };

    document.getElementById('btn-hud-demand').onclick = toggleDemandOverlay;
    const ugBtn = document.getElementById('btn-underground');
    if (ugBtn) ugBtn.onclick = toggleUnderground;
    const fbBtn = document.getElementById('btn-feedback');
    if (fbBtn) {
      fbBtn.onclick = () => {
        closeDockSubpicker();
        Renderer.viewState.previewLineId = null;
        UI.showFeedbackPanel();
      };
    }
    const scBtn = document.getElementById('btn-shortcuts');
    if (scBtn) {
      scBtn.onclick = () => {
        closeDockSubpicker();
        Renderer.viewState.previewLineId = null;
        UI.showShortcutsPanel();
      };
    }
    document.getElementById('btn-missions').onclick = () => {
      closeDockSubpicker();
      Renderer.viewState.previewLineId = null;
      UI.showMissionsPanel();
    };
    document.getElementById('btn-finance').onclick = openFinanceUI;
    document.getElementById('hud-net-btn').onclick = openFinanceUI;
    document.getElementById('btn-garage').onclick = openGarageUI;
    document.getElementById('btn-routes').onclick = openRoutesOverviewUI;

    document.getElementById('btn-sandbox').onclick = () => {
      const enabled = Simulation.toggleSandboxMode();
      UI.updateHud(Simulation.state);
      UI.showAlert(enabled ? '已開啟無限金錢（沙盒）模式' : '已關閉沙盒模式，恢復正常經濟');
    };

    const triggerUndo = () => {
      const res = Simulation.undoLastAction();
      if (!res.ok) return UI.showAlert(res.error);
      Renderer.viewState.selectedStationId = null;
      Renderer.viewState.selectedDepotId = null;
      Renderer.viewState.selectedLineId = null;
      Renderer.viewState.previewLineId = null;
      UI.closeInspector();
      UI.updateHud(Simulation.state);
      UI.showAlert(res.message);
    };

    document.getElementById('btn-undo').onclick = triggerUndo;
    document.getElementById('btn-save').onclick = openSavePanelUI;

    const powerBtn = document.getElementById('btn-power-mode');
    if (powerBtn) {
      powerBtn.onclick = () => applyPowerMode(powerMode === 'low' ? 'normal' : 'low', true);
    }

    const mobileMenuBtn = document.getElementById('btn-mobile-menu');
    const mobileDrawer = document.getElementById('mobile-menu-drawer');
    const closeMobileDrawer = () => {
      if (mobileDrawer) mobileDrawer.classList.add('hidden');
    };
    if (mobileMenuBtn && mobileDrawer) {
      mobileMenuBtn.onclick = (e) => {
        e.stopPropagation();
        mobileDrawer.classList.toggle('hidden');
      };
      mobileDrawer.querySelectorAll('.mobile-menu-btn').forEach((btn) => {
        btn.onclick = () => {
          const action = btn.dataset.action;
          closeMobileDrawer();
          if (action === 'demand') toggleDemandOverlay();
          else if (action === 'underground') toggleUnderground();
          else if (action === 'routes') openRoutesOverviewUI();
          else if (action === 'garage') openGarageUI();
          else if (action === 'finance') openFinanceUI();
          else if (action === 'missions') { closeDockSubpicker(); Renderer.viewState.previewLineId = null; UI.showMissionsPanel(); }
          else if (action === 'feedback') { closeDockSubpicker(); Renderer.viewState.previewLineId = null; UI.showFeedbackPanel(); }
          else if (action === 'sandbox') {
            const enabled = Simulation.toggleSandboxMode();
            UI.updateHud(Simulation.state);
            UI.showAlert(enabled ? '已開啟無限金錢（沙盒）模式' : '已關閉沙盒模式，恢復正常經濟');
          } else if (action === 'power') {
            applyPowerMode(powerMode === 'low' ? 'normal' : 'low', true);
          } else if (action === 'save-panel') {
            openSavePanelUI();
          } else if (action === 'import') {
            triggerImportSaveFile();
          } else if (action === 'undo') {
            triggerUndo();
          }
        };
      });
    }

    const importInput = document.getElementById('import-save-file');
    if (importInput) {
      importInput.onchange = async () => {
        const file = importInput.files && importInput.files[0];
        if (!file) return;
        try {
          const text = await file.text();
          const parsed = Storage.parseImportedSave(text);
          if (!parsed.ok) {
            UI.showAlert(`匯入失敗：${parsed.error}`);
            return;
          }
          const ok = await resumeSavedGame(parsed.save);
          if (ok === true) {
            Storage.saveGame(parsed.save);
            UI.showAlert(`📥 已匯入「${parsed.save.city.name}」存檔進度`);
          }
        } catch {
          UI.showAlert('無法讀取選取的存檔檔案');
        }
      };
    }

    // Auto-save when tab is backgrounded, locked, or closed
    const autoSaveNow = () => {
      if (Simulation.state.city) {
        Simulation.saveCurrentGame();
      }
    };
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) autoSaveNow();
    });
    window.addEventListener('pagehide', autoSaveNow);
    window.addEventListener('beforeunload', autoSaveNow);

    window.addEventListener('keydown', (e) => {
      const cityModal = document.getElementById('city-modal');
      const modalOpen = cityModal && !cityModal.classList.contains('hidden');
      if (modalOpen) {
        if (e.key === 'Escape' && Simulation.state.city) {
          UI.showGameHud();
        }
        return;
      }
      const tag = (document.activeElement && document.activeElement.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (!Simulation.state.city) return;
      if (e.altKey) return;

      const key = e.key.toLowerCase();
      if (e.ctrlKey || e.metaKey) {
        if (e.shiftKey) return;
        if (key === 'z') {
          e.preventDefault();
          triggerUndo();
        } else if (key === 's') {
          e.preventDefault();
          Simulation.saveCurrentGame();
          UI.showAlert('已儲存目前城市進度');
        }
        return;
      }

      if (e.key === 'Escape') { closeCurrentToolOrPanel(); return; }
      if (e.code === 'Space') {
        e.preventDefault();
        setSimSpeed(Simulation.state.speed === 0 ? lastActiveSpeed : 0);
        return;
      }
      if (key === '1') { setSimSpeed(1); return; }
      if (key === '2') { setSimSpeed(2); return; }
      if (key === '3') { setSimSpeed(4); return; }
      if (key === '4') { setSimSpeed(8); return; }

      if (key === 'q') { setTool('inspect'); return; }
      if (key === 'b') { setTool(e.shiftKey ? 'draw-bus-line' : 'place-bus-stop'); return; }
      if (key === 't') { setTool(e.shiftKey ? 'draw-tram-line' : 'place-tram-stop'); return; }
      if (key === 'm') { setTool(e.shiftKey ? 'draw-metro-line' : 'place-metro-stop'); return; }

      if (key === 'd') { toggleDemandOverlay(); return; }
      if (key === 'u') { toggleUnderground(); return; }
      if (key === 'g') { openGarageUI(); return; }
      if (key === 'r') { openRoutesOverviewUI(); return; }
      if (key === 'f') { openFinanceUI(); return; }
      if (key === 'e') { closeDockSubpicker(); Renderer.viewState.previewLineId = null; UI.showFeedbackPanel(); return; }
      if (key === 'v') { closeDockSubpicker(); Renderer.viewState.previewLineId = null; UI.showMissionsPanel(); return; }
      if (key === 'h' || e.key === '?') { closeDockSubpicker(); Renderer.viewState.previewLineId = null; UI.showShortcutsPanel(); }
    });

    document.getElementById('btn-switch-city').onclick = () => {
      Simulation.saveCurrentGame();
      UI.showCityModal();
    };
  }

  function gameLoop(now) {
    const dt = Math.min(0.1, (now - lastFrameTime) / 1000);
    lastFrameTime = now;

    try {
      Simulation.tick(dt);
      const isLow = powerMode === 'low';
      if (!isLow || now - lastRenderTime >= 33) {
        lastRenderTime = now;
        Renderer.render(Simulation.state, dt);
      }

      if (missionToastCooldown > 0) {
        missionToastCooldown = Math.max(0, missionToastCooldown - dt);
      } else if (Simulation.state.pendingMissionToasts.length > 0) {
        const m = Simulation.state.pendingMissionToasts.shift();
        UI.showAlert(`🏆 達成任務「${m.title}」！獲得補助 +$${m.reward.toLocaleString()}`);
        missionToastCooldown = 2.8;
      }

      hudAccumulator += dt;
      if (hudAccumulator >= 0.25) {
        hudAccumulator = 0;
        UI.updateHud(Simulation.state);
      }

      if (Simulation.state.city) {
        autoSaveAccumulator += dt;
        if (autoSaveAccumulator >= 45) {
          autoSaveAccumulator = 0;
          Simulation.saveCurrentGame();
        }
      }
    } catch (err) {
      console.error('gameLoop error:', err);
    }
    requestAnimationFrame(gameLoop);
  }

  window.addEventListener('DOMContentLoaded', () => {
    if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
    UI.cacheDom();
    applyPowerMode(Storage.getPowerMode(), false);
    applyDockMode(Storage.getDockMode ? Storage.getDockMode() : 'auto', false);
    bindGlobalControls();
    UI.renderCityPicker(startNewCity, () => resumeSavedGame(), triggerImportSaveFile);
    requestAnimationFrame(gameLoop);
  });
})();
