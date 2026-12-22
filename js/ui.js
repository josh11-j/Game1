window.TransitSim = window.TransitSim || {};

window.TransitSim.UI = (() => {
  const els = {};
  let alertTimer = null;
  let previewTimer = null;
  let searchSeq = 0;
  let resumeCallback = null;
  const selectedBuyDepotByType = { bus: '', tram: '', metro: '' };

  function clearPreviewTimer() {
    if (previewTimer) {
      clearInterval(previewTimer);
      previewTimer = null;
    }
  }

  function cacheDom() {
    els.topHud = document.getElementById('top-hud');
    els.cityName = document.getElementById('hud-city-name');
    els.money = document.getElementById('hud-money');
    els.sandboxBtn = document.getElementById('btn-sandbox');
    els.net = document.getElementById('hud-net');
    els.time = document.getElementById('hud-time');
    els.period = document.getElementById('hud-period');
    els.loadingToast = document.getElementById('loading-toast');
    els.loadingText = document.getElementById('loading-text');
    els.alertToast = document.getElementById('alert-toast');
    els.inspector = document.getElementById('inspector-panel');
    els.inspectorTitle = document.getElementById('inspector-title');
    els.inspectorBody = document.getElementById('inspector-body');
    els.bottomDock = document.getElementById('bottom-dock');
    els.cityModal = document.getElementById('city-modal');
    els.presetCities = document.getElementById('preset-cities');
    els.resumeBtn = document.getElementById('btn-resume-save');
    els.searchInput = document.getElementById('city-search-input');
    els.searchBtn = document.getElementById('city-search-btn');
    els.searchResults = document.getElementById('city-search-results');
  }

  function showAlert(msg) {
    els.alertToast.textContent = msg;
    els.alertToast.classList.remove('hidden');
    clearTimeout(alertTimer);
    alertTimer = setTimeout(() => els.alertToast.classList.add('hidden'), 2800);
  }

  function setLoading(show, text = '正在載入真實路網與車站...') {
    if (show) {
      els.loadingText.textContent = text;
      els.loadingToast.classList.remove('hidden');
    } else {
      els.loadingToast.classList.add('hidden');
    }
  }

  function showGameHud() {
    els.cityModal.classList.add('hidden');
    els.topHud.classList.remove('hidden');
    els.bottomDock.classList.remove('hidden');
  }

  function showCityModal() {
    els.cityModal.classList.remove('hidden');
    if (resumeCallback) {
      els.resumeBtn.onclick = resumeCallback;
    }
    if (window.TransitSim.Storage.hasSave()) {
      els.resumeBtn.classList.remove('hidden');
    } else if (window.TransitSim.Storage.hasSaveAsync) {
      window.TransitSim.Storage.hasSaveAsync().then((exists) => {
        if (exists) {
          els.resumeBtn.classList.remove('hidden');
          if (resumeCallback) els.resumeBtn.onclick = resumeCallback;
        }
      }).catch(() => {});
    }
  }

  function updateHud(state) {
    if (!state.city) return;
    const { Demand, Simulation } = window.TransitSim;
    els.cityName.textContent = state.city.name;
    if (state.sandboxMode) {
      els.money.textContent = '∞ 無限';
      els.sandboxBtn.classList.add('active');
    } else {
      els.money.textContent = `$${Math.round(state.money).toLocaleString()}`;
      els.sandboxBtn.classList.remove('active');
    }

    const undoBtn = document.getElementById('btn-undo');
    if (undoBtn) {
      undoBtn.disabled = !Simulation.canUndo();
      undoBtn.style.opacity = Simulation.canUndo() ? '1' : '0.4';
    }

    const net = Math.round(state.dailyRevenue - state.dailyCost);
    els.net.textContent = `${net >= 0 ? '+' : ''}$${net.toLocaleString()}`;
    els.net.className = `hud-val ${net > 0 ? 'positive' : net < 0 ? 'negative' : 'neutral'}`;

    const hh = String(Math.floor(state.dayMinutes / 60) % 24).padStart(2, '0');
    const mm = String(Math.floor(state.dayMinutes % 60)).padStart(2, '0');
    els.time.textContent = `Day ${state.day} ${hh}:${mm}`;

    const period = Demand.getPeriodInfo(state.dayMinutes);
    els.period.textContent = period.label;
    els.period.className = `period-badge ${period.cls}`;
  }

  function setActiveTool(tool) {
    document.querySelectorAll('.tool-btn[data-tool]').forEach((btn) => {
      if (btn.dataset.tool === 'toggle-demand') return;
      btn.classList.toggle('active', btn.dataset.tool === tool);
    });

    const stopGroupBtn = document.getElementById('btn-dock-group-stop');
    const stopGroupLbl = document.getElementById('lbl-dock-group-stop');
    const lineGroupBtn = document.getElementById('btn-dock-group-line');
    const lineGroupLbl = document.getElementById('lbl-dock-group-line');

    const stopLabels = {
      'place-bus-stop': '公車站 $2k',
      'place-tram-stop': '輕軌站 $8k',
      'place-metro-stop': '地鐵站 $25k'
    };
    const lineLabels = {
      'draw-bus-line': '公車線',
      'draw-tram-line': '輕軌線',
      'draw-metro-line': '地鐵線'
    };

    if (stopGroupBtn) {
      const isStop = Boolean(stopLabels[tool]);
      stopGroupBtn.classList.toggle('active', isStop);
      if (stopGroupLbl) stopGroupLbl.textContent = isStop ? stopLabels[tool] : '新增車站';
    }
    if (lineGroupBtn) {
      const isLine = Boolean(lineLabels[tool]);
      lineGroupBtn.classList.toggle('active', isLine);
      if (lineGroupLbl) lineGroupLbl.textContent = isLine ? lineLabels[tool] : '新增線路';
    }
  }

  function closeInspector() {
    clearPreviewTimer();
    els.inspector.classList.add('hidden');
  }

  function showDraftLineInspector(type, stationIds, color, turnaroundId, onFinish, onCancel, onColor, onUndoStop, onCloseLoop, onTurnaround) {
    clearPreviewTimer();
    const { CONFIG, Simulation, Router } = window.TransitSim;
    const stObjs = stationIds
      .map((id) => Simulation.state.stations.find((s) => s.id === id))
      .filter(Boolean);
    const names = stObjs.map((s) => s.name);

    let estKm = 0;
    if (type === 'tram' && stObjs.length >= 2 && Router.computeBusLineGeometry) {
      const tramGeom = Router.computeBusLineGeometry(Simulation.state.roadGraph, stObjs, []);
      estKm = tramGeom && tramGeom.totalMeters ? tramGeom.totalMeters / 1000 : 0;
    } else {
      for (let i = 1; i < stObjs.length; i++) {
        estKm += Router.haversineMeters(stObjs[i - 1].lat, stObjs[i - 1].lng, stObjs[i].lat, stObjs[i].lng) / 1000;
      }
    }
    const estInfraCost = Simulation.state.sandboxMode ? 0 : Simulation.calcInfraCost(type, estKm * 1000);
    const canCloseLoop = stObjs.length >= 3 && stationIds[0] !== stationIds[stationIds.length - 1];
    let closeExtraKm = 0;
    if (canCloseLoop) {
      const lastSt = stObjs[stObjs.length - 1];
      const firstSt = stObjs[0];
      if (type === 'tram' && Router.computeBusLineGeometry) {
        const closeGeom = Router.computeBusLineGeometry(Simulation.state.roadGraph, [lastSt, firstSt], []);
        closeExtraKm = closeGeom && closeGeom.totalMeters
          ? closeGeom.totalMeters / 1000
          : Router.haversineMeters(lastSt.lat, lastSt.lng, firstSt.lat, firstSt.lng) / 1000;
      } else {
        closeExtraKm = Router.haversineMeters(lastSt.lat, lastSt.lng, firstSt.lat, firstSt.lng) / 1000;
      }
    }
    const closeExtraCost = (canCloseLoop && !Simulation.state.sandboxMode)
      ? Simulation.calcInfraCost(type, closeExtraKm * 1000)
      : 0;
    const isDraftLoop = stationIds.length >= 4 && stationIds[0] === stationIds[stationIds.length - 1];

    const typeLabel = type === 'metro' ? '地鐵' : type === 'tram' ? '輕軌' : '公車';
    els.inspectorTitle.textContent = `新建${typeLabel}路線`;
    els.inspectorBody.innerHTML = `
      <div class="insp-hint">依序點擊地圖上的${typeLabel}站串聯路線（至少 2 站）。</div>
      <div class="insp-row"><span>已選站點 (${names.length})</span><span>約 ${estKm.toFixed(2)} km</span></div>
      <div class="insp-row"><span>預估建設費</span><strong>${estInfraCost > 0 ? '-$' + estInfraCost.toLocaleString() : '免費'}</strong></div>
      <div style="font-size:12px;color:#cbd5e1;line-height:1.5;margin-bottom:8px;">
        ${names.length ? names.map((n) => escapeHtml(n)).join(' ➔ ') : '尚未選擇站點'}
      </div>
      ${isDraftLoop && (type === 'bus' || type === 'tram') ? `
        <div class="insp-row" style="font-size:12px;">
          <span>中間點／折返點</span>
          <select id="sel-draft-turnaround" class="rename-input" style="max-width:170px;padding:4px 6px;font-size:12px;">
            <option value="">未設定（順／逆時針）</option>
            ${stationIds.slice(1, -1).map((sid) => {
              const st = Simulation.state.stations.find((s) => s.id === sid);
              return st ? `<option value="${sid}" ${turnaroundId === sid ? 'selected' : ''}>${escapeHtml(st.name)}</option>` : '';
            }).join('')}
          </select>
        </div>
        <div class="insp-hint" style="margin-top:-2px;">設定後路線會顯示「往 中間點 / 往 起始點」。</div>
      ` : ''}
      <div class="btn-row" style="margin-bottom:8px;">
        <button id="btn-draft-undo" class="secondary-btn" ${names.length === 0 ? 'disabled style="opacity:0.45"' : ''}>↩️ 撤銷上一站</button>
        <button id="btn-draft-loop" class="secondary-btn" ${!canCloseLoop ? 'disabled style="opacity:0.45"' : ''}>🔄 閉合環狀${closeExtraCost > 0 ? ` (+$${closeExtraCost.toLocaleString()})` : ''}</button>
      </div>
      <div class="color-dots">
        ${CONFIG.LINE_COLORS.map((c) => `<button class="color-dot ${c === color ? 'active' : ''}" data-color="${c}" style="background:${c}"></button>`).join('')}
      </div>
      <button id="btn-finish-line" class="primary-btn btn-block" ${names.length < 2 ? 'disabled style="opacity:0.5"' : ''}>完成路線${estInfraCost > 0 ? ` (-$${estInfraCost.toLocaleString()})` : '（免費）'}</button>
      <button id="btn-cancel-line" class="secondary-btn btn-block">取消</button>
    `;
    els.inspector.classList.remove('hidden');

    els.inspectorBody.querySelectorAll('.color-dot').forEach((dot) => {
      dot.onclick = () => onColor(dot.dataset.color);
    });
    const draftTurnSel = document.getElementById('sel-draft-turnaround');
    if (draftTurnSel && onTurnaround) {
      draftTurnSel.onchange = () => onTurnaround(draftTurnSel.value || null);
    }
    const undoBtn = document.getElementById('btn-draft-undo');
    if (undoBtn && onUndoStop) undoBtn.onclick = onUndoStop;
    const loopBtn = document.getElementById('btn-draft-loop');
    if (loopBtn && onCloseLoop) loopBtn.onclick = onCloseLoop;
    const finishBtn = document.getElementById('btn-finish-line');
    if (finishBtn) finishBtn.onclick = onFinish;
    document.getElementById('btn-cancel-line').onclick = onCancel;
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showLineInspector(line, onRefresh, callbacks = {}) {
    clearPreviewTimer();
    const { Simulation, CONFIG, Fleet } = window.TransitSim;
    const allLineVehicles = Simulation.state.vehicles.filter((v) => v.lineId === line.id && v.status !== 'parked');
    const vehicles = allLineVehicles.filter((v) => !v.pendingRecall && (v.status === 'in-service' || v.status === 'pulling-out'));
    const recallingCount = allLineVehicles.filter((v) => v.pendingRecall || v.status === 'pulling-in').length;
    const schedInfo = window.TransitSim.Schedule ? window.TransitSim.Schedule.ensureLineSchedule(line) : null;
    const isAutoSched = Boolean(schedInfo && schedInfo.enabled);
    const fleet = Simulation.getFleetStats();
    const idleCount = line.type === 'metro' ? fleet.metroIdle : line.type === 'tram' ? fleet.tramIdle : fleet.busIdle;
    const crowd = Fleet.computeLineCrowding(Simulation.state, line);
    const typeModels = Fleet.getModelsByType(line.type);
    const modelCounts = {};
    let condSum = 0;
    let deadheadCount = 0;
    for (const v of vehicles) {
      const m = Fleet.getModel(v.modelId, v.type);
      modelCounts[m.shortName] = (modelCounts[m.shortName] || 0) + 1;
      condSum += typeof v.condition === 'number' ? v.condition : 100;
      if (v.status === 'pulling-out' || v.status === 'pulling-in') deadheadCount++;
    }
    const modelSummary = Object.entries(modelCounts).map(([k, c]) => `${k}×${c}`).join('、');
    const avgCond = vehicles.length ? Math.round(condSum / vehicles.length) : 100;
    const idleModelBtns = typeModels.filter((m) => (fleet.byModel && fleet.byModel[m.id] && fleet.byModel[m.id].idle > 0));
    const typeLabel = line.type === 'metro' ? '地鐵' : line.type === 'tram' ? '輕軌' : '公車';
    const kmNum = line.geometry ? line.geometry.totalMeters / 1000 : 0;
    const km = kmNum.toFixed(2);
    const baseSpeed = CONFIG.SPECS[line.type].speedKmh;
    const lineScale = line.speedScale || 1.0;
    const effectiveKmh = Math.round(baseSpeed * lineScale * (Simulation.state.vehicleSpeedScale || 1.0));
    const headwayMin = vehicles.length > 0 && kmNum > 0
      ? Math.max(1, Math.round(((kmNum * 2) / Math.max(10, effectiveKmh)) * 60 / vehicles.length))
      : 0;

    const baseFare = line.baseFare !== undefined ? line.baseFare : 15;
    const farePerKm = line.farePerKm !== undefined ? line.farePerKm : 5;
    const stopList = line.stationIds.map((id, idx) => ({
      idx,
      name: Simulation.state.stations.find((s) => s.id === id)?.name || '未知站'
    }));

    els.inspectorTitle.textContent = line.name;
    els.inspectorBody.innerHTML = `
      <div class="rename-row">
        <input id="inp-line-name" class="rename-input" type="text" maxlength="24" value="${escapeHtml(line.name)}" />
        <button id="btn-line-rename" class="secondary-btn">改名</button>
      </div>
      <div class="insp-row">
        <span style="display:flex;align-items:center;gap:4px;">
          <span class="insp-badge" style="background:${line.color}33;color:#fff;border:1px solid ${line.color}">${typeLabel}</span>
          ${Simulation.isLoopLine(line) ? '<span class="insp-badge">🔄 環狀線</span>' : ''}
        </span>
        <span class="crowd-pill ${crowd.cls}">${crowd.icon} ${crowd.label} ${crowd.pct}%</span>
        <span>${km} km ${headwayMin ? `· 約 ${headwayMin} 分/班` : ''}</span>
      </div>
      ${Simulation.isLoopLine(line) && (line.type === 'bus' || line.type === 'tram') ? `
        <div class="insp-row" style="font-size:12px;">
          <span>中間點／折返點</span>
          <select id="sel-turnaround" class="rename-input" style="max-width:170px;padding:4px 6px;font-size:12px;">
            <option value="">未設定（順／逆時針）</option>
            ${stopList.slice(1, -1).map((st) => `<option value="${line.stationIds[st.idx]}" ${line.turnaroundStationId === line.stationIds[st.idx] ? 'selected' : ''}>${escapeHtml(st.name)}</option>`).join('')}
          </select>
        </div>
        <div class="insp-hint" style="margin-top:-2px;">設定後路線方向會顯示「往 中間點 / 往 起始點」。</div>
      ` : ''}
      <div class="color-dots">
        ${CONFIG.LINE_COLORS.map((c) => `<button class="color-dot ${c === line.color ? 'active' : ''}" data-lcolor="${c}" style="background:${c}"></button>`).join('')}
      </div>
      <div class="insp-hint">
        ${line.type === 'metro'
          ? '💡 地鐵預設直線出站，拖曳中點「+」可拉出平滑彎道。'
          : '💡 拖曳路線上的白色圓點或「+」節點，可自由決定改走哪條道路。'}
      </div>
      <div class="list-card" style="margin-bottom:8px;padding:8px 10px;">
        <div class="list-card-head" style="margin-bottom:6px;">
          <strong>依車型調用車輛</strong>
          <span style="font-size:11px;color:#94a3b8;">在線 ${vehicles.length} · 庫存 ${idleCount}</span>
        </div>
        ${isAutoSched ? `
          <div class="insp-row" style="margin-bottom:6px;">
            <span id="line-dispatch-label">調用車輛上限（在線 ${vehicles.length} / 庫存 ${idleCount}）</span>
            <div class="ctrl-group">
              <button id="btn-v-minus" class="mini-btn" title="調低車輛上限">-</button>
              <strong id="line-dispatch-count">${schedInfo.maxVehicles}</strong>
              <button id="btn-v-plus" class="mini-btn" title="調高車輛上限">+</button>
            </div>
          </div>
          <div class="insp-row" style="font-size:12px;margin-bottom:6px;">
            <span>優先調用車型</span>
            <select id="sel-pref-model" class="rename-input" style="max-width:170px;padding:3px 6px;font-size:12px;">
              <option value="">不限車型（自動選擇）</option>
              ${typeModels.map((m) => {
                const mi = (fleet.byModel[m.id] && fleet.byModel[m.id].idle) || 0;
                return `<option value="${m.id}" ${line.preferredModelId === m.id ? 'selected' : ''}>${escapeHtml(m.shortName)}（${m.capacity}人 · 庫存${mi}）</option>`;
              }).join('')}
            </select>
          </div>
        ` : ''}
        ${typeModels.map((m) => {
          const activeM = vehicles.filter((v) => v.modelId === m.id).length;
          const idleM = (fleet.byModel[m.id] && fleet.byModel[m.id].idle) || 0;
          if (isAutoSched) {
            return `
              <div class="insp-row" style="font-size:11.5px;padding:2px 0;color:#cbd5e1;">
                <span>${escapeHtml(m.shortName)} <span style="color:#94a3b8;">(${m.capacity}人)</span></span>
                <span>在線 ${activeM} / 庫存 ${idleM}</span>
              </div>
            `;
          }
          return `
            <div class="insp-row" style="font-size:12px;padding:4px 0;border-top:1px solid rgba(148,163,184,0.12);">
              <span>${escapeHtml(m.shortName)} <span style="color:#94a3b8;font-size:11px;">(${m.capacity}人 · 庫存 ${idleM})</span></span>
              <div class="ctrl-group">
                <button class="mini-btn btn-recall-model" data-model="${m.id}" ${activeM <= 0 ? 'disabled style="opacity:0.4"' : ''} title="召回 1 輛 ${escapeHtml(m.shortName)}">-</button>
                <strong style="min-width:16px;text-align:center;">${activeM}</strong>
                <button class="mini-btn btn-assign-model" data-model="${m.id}" ${idleM <= 0 ? 'disabled style="opacity:0.4"' : ''} title="加派 1 輛 ${escapeHtml(m.shortName)}">+</button>
              </div>
            </div>
          `;
        }).join('')}
        ${vehicles.length > 0 || recallingCount > 0 ? `<div id="line-dispatch-meta" style="font-size:11px;color:#94a3b8;margin-top:4px;">平均車況 ${avgCond}%${deadheadCount ? ` · 出庫 ${deadheadCount}` : ''}${recallingCount ? ` · 收班/回庫 ${recallingCount}` : ''}</div>` : ''}
        ${idleCount === 0 ? '<button id="btn-go-garage" class="secondary-btn btn-block" style="margin-top:6px;padding:6px 10px;font-size:12px;">🏢 前往車庫買車</button>' : ''}
      </div>
      <div class="insp-row">
        <span>運行速度 (${effectiveKmh} km/h)</span>
        <div class="ctrl-group">
          <button id="btn-spd-minus" class="mini-btn">-</button>
          <strong>${lineScale.toFixed(1)}x</strong>
          <button id="btn-spd-plus" class="mini-btn">+</button>
        </div>
      </div>
      <div class="insp-row">
        <span>起跳票價 (1km內)</span>
        <div class="ctrl-group">
          <button id="btn-bf-minus" class="mini-btn">-</button>
          <strong>$${baseFare}</strong>
          <button id="btn-bf-plus" class="mini-btn">+</button>
        </div>
      </div>
      <div class="insp-row">
        <span>里程加價 ($/km)</span>
        <div class="ctrl-group">
          <button id="btn-kf-minus" class="mini-btn">-</button>
          <strong>$${farePerKm}</strong>
          <button id="btn-kf-plus" class="mini-btn">+</button>
        </div>
      </div>
      <div class="insp-row"><span>今日 / 累計載客</span><strong>${line.todayPassengers || 0} / ${line.passengersCarried} 人</strong></div>
      <div class="insp-row"><span>今日 / 累計票收</span><strong>$${(line.todayRevenue || 0).toLocaleString()} / $${line.revenue.toLocaleString()}</strong></div>
      <div class="btn-row">
        <button id="btn-toggle-autospace" class="${line.autoSpaceDispatch !== false ? 'primary-btn' : 'secondary-btn'}">${line.autoSpaceDispatch !== false ? '✅ 分開發車：開' : '分開發車：關'}</button>
        <button id="btn-even-dispatch" class="secondary-btn" ${vehicles.length < 2 ? 'disabled style="opacity:0.45"' : ''}>⚖️ 立即均勻分佈</button>
      </div>
      <div class="btn-row">
        ${line.type === 'bus'
          ? (line.hasBusLane
              ? '<button class="secondary-btn" disabled style="opacity:0.85;color:#4ade80;">✅ 公車專用道</button>'
              : `<button id="btn-bus-lane" class="primary-btn">🛣️ 專用道 ($${Simulation.state.sandboxMode ? 0 : Math.max(10000, Math.round(kmNum * CONFIG.COSTS.busLanePerKm)).toLocaleString()})</button>`)
          : '<button class="secondary-btn" disabled style="opacity:0.7;">專用路權（不塞車）</button>'}
      </div>
      <div class="btn-row">
        <button id="btn-append-stop" class="${callbacks.isAddingStops ? 'primary-btn' : 'secondary-btn'}">${callbacks.isAddingStops ? '✅ 完成加站' : `➕ 連續加站${line.type === 'bus' || Simulation.state.sandboxMode ? '' : ` ($${(line.type === 'metro' ? CONFIG.COSTS.metroTunnelPerKm : CONFIG.COSTS.tramTrackPerKm).toLocaleString()}/km)`}`}</button>
        ${(() => {
          const canLoop = line.stationIds.length >= 3 && line.stationIds[0] !== line.stationIds[line.stationIds.length - 1];
          let loopCost = 0;
          if (canLoop && !Simulation.state.sandboxMode) {
            const s0 = Simulation.state.stations.find((s) => s.id === line.stationIds[0]);
            const sLast = Simulation.state.stations.find((s) => s.id === line.stationIds[line.stationIds.length - 1]);
            if (s0 && sLast) {
              const { Router } = window.TransitSim;
              let addedMeters = Router.haversineMeters(sLast.lat, sLast.lng, s0.lat, s0.lng);
              if (line.type === 'tram' && Router.computeBusLineGeometry) {
                const closeGeom = Router.computeBusLineGeometry(Simulation.state.roadGraph, [sLast, s0], []);
                if (closeGeom && closeGeom.totalMeters) addedMeters = closeGeom.totalMeters;
              }
              loopCost = Simulation.calcInfraCost(line.type, addedMeters);
            }
          }
          return `<button id="btn-close-loop" class="secondary-btn" ${!canLoop ? 'disabled style="opacity:0.45"' : ''}>🔄 閉合環狀${loopCost > 0 ? ` (~$${loopCost.toLocaleString()})` : ''}</button>`;
        })()}
      </div>
      <div class="btn-row">
        <button id="btn-reverse-line" class="secondary-btn">⇄ 反轉方向</button>
        <button id="btn-reset-vias" class="secondary-btn">↺ 重設改道</button>
      </div>
      ${callbacks.isAddingStops ? '<div class="insp-hint" style="border:1px solid #38bdf8;color:#bae6fd;">正在連續加站模式：請直接點擊地圖上的車站依序加入，完成後再點「✅ 完成加站」。</div>' : ''}
      <div style="display:flex;align-items:center;justify-content:space-between;font-size:12px;color:#94a3b8;margin-top:8px;">
        <span>停靠站序（可插入或刪除站點）：</span>
        <button id="btn-prepend-stop" class="secondary-btn" style="padding:3px 8px;font-size:11px;white-space:nowrap;">⬆️ 在起點前加站</button>
      </div>
      <div class="stop-chain">
        ${stopList.map((st) => `
          <div class="stop-chain-item" style="justify-content:space-between;">
            <span><span class="insp-badge">${st.idx + 1}</span> ${escapeHtml(st.name)}</span>
            <span style="display:flex;gap:4px;">
              <button class="mini-btn btn-ins-after" data-idx="${st.idx}" title="在此站後插入站點" style="min-width:22px;height:22px;font-size:11px;">+</button>
              ${stopList.length > 2 ? `<button class="mini-btn btn-rm-stop" data-idx="${st.idx}" title="移除此站" style="min-width:22px;height:22px;font-size:11px;">✕</button>` : ''}
            </span>
          </div>
        `).join('')}
      </div>
      <button id="btn-preview-line" class="secondary-btn btn-block">👁️ 單一路線預覽</button>
      <button id="btn-del-line" class="danger-btn btn-block">拆除此路線（車輛退回車庫）</button>
    `;
    els.inspector.classList.remove('hidden');

    els.inspectorBody.querySelectorAll('.color-dot[data-lcolor]').forEach((dot) => {
      dot.onclick = () => {
        Simulation.setLineColor(line.id, dot.dataset.lcolor);
        onRefresh();
      };
    });
    document.getElementById('btn-line-rename').onclick = () => {
      const val = document.getElementById('inp-line-name').value;
      const res = Simulation.renameLine(line.id, val);
      if (!res.ok) return showAlert(res.error);
      showAlert(`已更名為「${res.line.name}」`);
      onRefresh();
    };
    const vPlusBtn = document.getElementById('btn-v-plus');
    if (vPlusBtn) {
      vPlusBtn.onclick = () => {
        Simulation.setLineScheduleCap(line.id, (schedInfo.maxVehicles || 1) + 1);
        onRefresh();
      };
    }
    const vMinusBtn = document.getElementById('btn-v-minus');
    if (vMinusBtn) {
      vMinusBtn.onclick = () => {
        Simulation.setLineScheduleCap(line.id, Math.max(1, (schedInfo.maxVehicles || 1) - 1));
        onRefresh();
      };
    }
    const prefModelSel = document.getElementById('sel-pref-model');
    if (prefModelSel) {
      prefModelSel.onchange = () => {
        Simulation.setLinePreferredModel(line.id, prefModelSel.value || null);
        const mName = prefModelSel.value ? Fleet.getModel(prefModelSel.value, line.type).shortName : '不限車型';
        showAlert(`自動排班將優先調用：${mName}`);
        onRefresh();
      };
    }
    els.inspectorBody.querySelectorAll('.btn-assign-model').forEach((btn) => {
      btn.onclick = () => {
        const res = Simulation.assignVehicleToLine(line.id, btn.dataset.model);
        if (!res.ok) showAlert(res.error);
        onRefresh();
      };
    });
    els.inspectorBody.querySelectorAll('.btn-recall-model').forEach((btn) => {
      btn.onclick = () => {
        const res = Simulation.recallVehicleFromLine(line.id, null, btn.dataset.model);
        if (!res.ok) return showAlert(res.error || '目前沒有可召回的該車型車輛');
        showAlert(res.pending ? '已排程召回 1 輛車，將於本趟跑完後返回場站' : '已取消發車並退回場站');
        onRefresh();
      };
    });
    const goGarage = document.getElementById('btn-go-garage');
    if (goGarage && callbacks.onOpenGarage) {
      goGarage.onclick = callbacks.onOpenGarage;
    }
    document.getElementById('btn-spd-plus').onclick = () => {
      Simulation.setLineSpeed(line.id, Math.round((lineScale + 0.2) * 10) / 10);
      onRefresh();
    };
    document.getElementById('btn-spd-minus').onclick = () => {
      Simulation.setLineSpeed(line.id, Math.round((lineScale - 0.2) * 10) / 10);
      onRefresh();
    };
    document.getElementById('btn-bf-plus').onclick = () => {
      line.baseFare = Math.min(100, baseFare + 5);
      onRefresh();
    };
    document.getElementById('btn-bf-minus').onclick = () => {
      line.baseFare = Math.max(5, baseFare - 5);
      onRefresh();
    };
    document.getElementById('btn-kf-plus').onclick = () => {
      line.farePerKm = Math.min(30, farePerKm + 1);
      onRefresh();
    };
    document.getElementById('btn-kf-minus').onclick = () => {
      line.farePerKm = Math.max(0, farePerKm - 1);
      onRefresh();
    };
    document.getElementById('btn-toggle-autospace').onclick = () => {
      const enabled = Simulation.toggleAutoSpaceDispatch(line.id);
      showAlert(enabled ? '已開啟「分開發車」：自動錯開出班並維持班距' : '已關閉自動分開發車');
      onRefresh();
    };
    document.getElementById('btn-even-dispatch').onclick = () => {
      const res = Simulation.evenOutLineVehicles(line.id);
      if (!res.ok) return showAlert(res.error);
      showAlert(`已將 ${res.count} 輛車均勻分散發車！`);
    };
    const busLaneBtn = document.getElementById('btn-bus-lane');
    if (busLaneBtn) {
      busLaneBtn.onclick = () => {
        const res = Simulation.upgradeBusLane(line.id);
        if (!res.ok) return showAlert(res.error);
        showAlert('已升級公車專用道，尖峰時段不再受塞車影響！');
        onRefresh();
      };
    }
    document.getElementById('btn-append-stop').onclick = () => {
      if (callbacks.isAddingStops) {
        if (callbacks.onFinishAddStops) callbacks.onFinishAddStops();
      } else if (callbacks.onAppendStop) {
        callbacks.onAppendStop(line);
      }
    };
    const selTurnaround = document.getElementById('sel-turnaround');
    if (selTurnaround) {
      selTurnaround.onchange = () => {
        Simulation.setLineTurnaround(line.id, selTurnaround.value || null);
        showAlert(selTurnaround.value ? '已設定環狀線折返點，將以該站顯示行駛方向' : '已取消折返點，改顯示順／逆時針');
        onRefresh();
      };
    }
    document.getElementById('btn-close-loop').onclick = () => {
      const res = Simulation.closeLineLoop(line.id);
      if (!res.ok) return showAlert(res.error);
      showAlert('已閉合為環狀路線！');
      onRefresh();
    };
    document.getElementById('btn-reverse-line').onclick = () => {
      Simulation.reverseLine(line.id);
      showAlert('已反轉路線行駛方向');
      onRefresh();
    };
    document.getElementById('btn-reset-vias').onclick = () => {
      Simulation.resetLineVias(line.id);
      showAlert('已重設路線改道為預設路徑');
      onRefresh();
    };
    const prependBtn = document.getElementById('btn-prepend-stop');
    if (prependBtn) {
      prependBtn.onclick = () => {
        if (callbacks.onInsertAfter) callbacks.onInsertAfter(line, 0);
      };
    }
    els.inspectorBody.querySelectorAll('.btn-ins-after').forEach((btn) => {
      btn.onclick = () => {
        if (callbacks.onInsertAfter) callbacks.onInsertAfter(line, Number(btn.dataset.idx) + 1);
      };
    });
    els.inspectorBody.querySelectorAll('.btn-rm-stop').forEach((btn) => {
      btn.onclick = () => {
        const res = Simulation.removeStationFromLine(line.id, Number(btn.dataset.idx));
        if (!res.ok) return showAlert(res.error);
        showAlert('已移除該停靠站');
        onRefresh();
      };
    });
    document.getElementById('btn-preview-line').onclick = () => {
      if (callbacks.onPreview) callbacks.onPreview(line);
    };
    document.getElementById('btn-del-line').onclick = () => {
      Simulation.deleteLine(line.id);
      const vs = window.TransitSim.Renderer.viewState;
      vs.selectedLineId = null;
      vs.previewLineId = null;
      if (vs.appendLineId === line.id) {
        vs.appendLineId = null;
        vs.insertIndex = null;
        if (vs.tool === 'append-line-stop' || vs.tool === 'insert-line-stop') {
          vs.tool = 'inspect';
          setActiveTool('inspect');
        }
      }
      closeInspector();
    };

    // Phase 4: 4-period strategy schedule card
    const { Schedule } = window.TransitSim;
    if (Schedule) {
      const sched = Schedule.ensureLineSchedule(line);
      const schedCard = document.createElement('div');
      schedCard.className = 'list-card';
      schedCard.innerHTML = `
        <div class="list-card-head">
          <strong>🕒 分時段策略排班</strong>
          <label style="font-size:11px;display:flex;align-items:center;gap:4px;cursor:pointer;">
            <input type="checkbox" id="chk-sched-enable" ${sched.enabled ? 'checked' : ''} /> 啟用自動排班
          </label>
        </div>
        ${sched.enabled ? `<div style="font-size:11px;color:#7dd3fc;margin:-2px 0 6px;">已與上方「調用車輛上限 (${sched.maxVehicles} 輛)」連動，多餘車輛會於跑完本趟後回庫。</div>` : ''}
        ${Schedule.PERIOD_META.map((pm) => {
          const p = sched.periods[pm.key] || { active: true, targetVehicles: 1 };
          const effTarget = p.active ? Math.min(sched.maxVehicles, p.targetVehicles || 0) : 0;
          const hw = Schedule.estimateHeadwayMinutes(line, effTarget, Simulation.state);
          return `
            <div class="sched-row">
              <label style="display:flex;align-items:center;gap:4px;cursor:pointer;">
                <input type="checkbox" class="chk-sched-act" data-period="${pm.key}" ${p.active ? 'checked' : ''} />
                <span>${pm.label}</span>
              </label>
              <div class="sched-ctrl">
                <button class="sched-btn btn-sched-dec" data-period="${pm.key}">-</button>
                <span style="min-width:22px;text-align:center;">${effTarget}</span>
                <button class="sched-btn btn-sched-inc" data-period="${pm.key}">+</button>
                <span style="font-size:10px;color:#94a3b8;min-width:58px;text-align:right;">${hw.label}</span>
              </div>
            </div>
          `;
        }).join('')}
        <button id="btn-sched-preset" class="secondary-btn btn-block" style="padding:5px 8px;font-size:11px;">套用：尖峰加密＋夜間停駛</button>
      `;
      els.inspectorBody.appendChild(schedCard);

      schedCard.querySelector('#chk-sched-enable').onchange = (e) => {
        const on = Simulation.toggleLineAutoSchedule(line.id, e.target.checked);
        showAlert(on ? '已啟用自動排班（保留目前車數為基準，上方可調整車輛上限）' : '已切回手動派車模式');
        onRefresh();
      };
      schedCard.querySelectorAll('.chk-sched-act').forEach((chk) => {
        chk.onchange = () => {
          const key = chk.dataset.period;
          sched.periods[key].active = chk.checked;
          if (!chk.checked) sched.periods[key].targetVehicles = 0;
          else if (sched.periods[key].targetVehicles === 0) sched.periods[key].targetVehicles = 1;
          Simulation.syncLineScheduleNow(line.id);
          onRefresh();
        };
      });
      schedCard.querySelectorAll('.btn-sched-dec').forEach((b) => {
        b.onclick = () => {
          const key = b.dataset.period;
          sched.periods[key].targetVehicles = Math.max(0, (sched.periods[key].targetVehicles || 0) - 1);
          sched.periods[key].active = sched.periods[key].targetVehicles > 0;
          Simulation.syncLineScheduleNow(line.id);
          onRefresh();
        };
      });
      schedCard.querySelectorAll('.btn-sched-inc').forEach((b) => {
        b.onclick = () => {
          const key = b.dataset.period;
          sched.periods[key].targetVehicles = Math.min(sched.maxVehicles, (sched.periods[key].targetVehicles || 0) + 1);
          sched.periods[key].active = true;
          Simulation.syncLineScheduleNow(line.id);
          onRefresh();
        };
      });
      schedCard.querySelector('#btn-sched-preset').onclick = () => {
        const cap = Math.max(1, sched.maxVehicles || 4);
        const mid = Math.max(1, Math.ceil(cap * 0.5));
        sched.enabled = true;
        sched.periods.morning = { active: true, targetVehicles: cap };
        sched.periods.midday = { active: true, targetVehicles: mid };
        sched.periods.evening = { active: true, targetVehicles: cap };
        sched.periods.night = { active: false, targetVehicles: 0 };
        Simulation.syncLineScheduleNow(line.id);
        showAlert(`已套用：早晚高峰 ${cap} 輛 / 平峰 ${mid} 輛 / 夜間停駛`);
        onRefresh();
      };
    }

    // Keep dispatch counter fresh when auto-schedule dispatches/recalls asynchronously
    previewTimer = setInterval(() => {
      const cntEl = document.getElementById('line-dispatch-count');
      const lblEl = document.getElementById('line-dispatch-label');
      const curLine = Simulation.state.lines.find((l) => l.id === line.id);
      if (!curLine) return clearPreviewTimer();
      if (!cntEl || !lblEl) return;
      const allV = Simulation.state.vehicles.filter((v) => v.lineId === curLine.id && v.status !== 'parked');
      const actV = allV.filter((v) => !v.pendingRecall && (v.status === 'in-service' || v.status === 'pulling-out'));
      const fl = Simulation.getFleetStats();
      const idle = curLine.type === 'metro' ? fl.metroIdle : curLine.type === 'tram' ? fl.tramIdle : fl.busIdle;
      const curSched = window.TransitSim.Schedule ? window.TransitSim.Schedule.ensureLineSchedule(curLine) : null;
      const curAuto = Boolean(curSched && curSched.enabled);
      cntEl.textContent = curAuto ? String(curSched.maxVehicles) : String(actV.length);
      lblEl.textContent = curAuto
        ? `調用車輛上限（在線 ${actV.length} / 庫存 ${idle}）`
        : `派車（車庫閒置 ${idle} 輛）`;
    }, 1000);
  }

  function showStationInspector(station, onDelete) {
    clearPreviewTimer();
    const { Simulation } = window.TransitSim;
    const serving = Simulation.state.lines.filter((l) => l.stationIds.includes(station.id));

    const renderBreakdownHtml = () => {
      const breakdown = Simulation.getStationWaitingBreakdown(station.id);
      if (breakdown.length > 0) {
        return `
          <div class="list-card" style="margin-top:8px;">
            <div class="list-card-head"><strong>👥 候車乘客去向（線路與方向）</strong></div>
            ${breakdown.map((b) => `
              <div class="insp-row" style="font-size:12px;">
                <span style="display:flex;align-items:center;gap:5px;min-width:0;">
                  <span class="route-dot" style="background:${b.lineColor};flex-shrink:0;"></span>
                  <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(b.lineName)} · ${escapeHtml(b.dirLabel || ('往 ' + b.terminalName))}</span>
                </span>
                <strong>${b.count} 人</strong>
              </div>
            `).join('')}
          </div>
        `;
      }
      return station.waiting.length > 0 ? '<div class="insp-hint">尚無對應路線方向資訊</div>' : '';
    };

    els.inspectorTitle.textContent = station.name;
    els.inspectorBody.innerHTML = `
      <div class="rename-row">
        <input id="inp-st-name" class="rename-input" type="text" maxlength="24" value="${escapeHtml(station.name)}" />
        <button id="btn-st-rename" class="secondary-btn">改名</button>
      </div>
      <div class="insp-row">
        <span class="insp-badge">${station.type === 'metro' ? '地鐵站' : station.type === 'tram' ? '輕軌站' : '公車站'}</span>
        <span>${station.isReal ? '✅ 現實站點' : '自建站點'}</span>
      </div>
      <div class="insp-row"><span>目前候車人數</span><strong id="st-wait-count">${station.waiting.length} 人</strong></div>
      <div class="insp-row"><span>停靠路線</span><strong>${serving.length ? serving.map((l) => escapeHtml(l.name)).join(', ') : '無'}</strong></div>
      <div class="insp-hint">✋ 選取狀態下可直接拖曳地圖上的此站點搬遷（費用：${Simulation.state.sandboxMode ? '免費' : '-$' + Simulation.getStationCost(station.type).toLocaleString()}）。</div>
      <div id="st-breakdown-slot">${renderBreakdownHtml()}</div>
      <button id="btn-del-station" class="danger-btn btn-block">拆除站點</button>
    `;
    els.inspector.classList.remove('hidden');

    previewTimer = setInterval(() => {
      const waitEl = document.getElementById('st-wait-count');
      const bdEl = document.getElementById('st-breakdown-slot');
      const curSt = Simulation.state.stations.find((s) => s.id === station.id);
      if (!waitEl || !bdEl || !curSt) return clearPreviewTimer();
      waitEl.textContent = `${curSt.waiting.length} 人`;
      bdEl.innerHTML = renderBreakdownHtml();
    }, 500);

    document.getElementById('btn-st-rename').onclick = () => {
      const val = document.getElementById('inp-st-name').value;
      const res = Simulation.renameStation(station.id, val);
      if (!res.ok) return showAlert(res.error);
      els.inspectorTitle.textContent = res.station.name;
      showAlert(`站點已更名為「${res.station.name}」`);
    };

    document.getElementById('btn-del-station').onclick = () => {
      const res = Simulation.deleteStation(station.id);
      if (!res.ok) return showAlert(res.error);
      onDelete();
      closeInspector();
    };
  }

  function showGaragePanel(callbacks = {}) {
    clearPreviewTimer();
    const { Simulation, CONFIG, Fleet, Depot } = window.TransitSim;
    const { state } = Simulation;
    const fleet = Simulation.getFleetStats();
    const gScale = state.vehicleSpeedScale || 1.0;
    const isSandbox = state.sandboxMode;

    const depotSummaryHtml = ['bus', 'tram', 'metro'].map((t) => {
      const cap = Depot.getCapacityStats(state, t);
      const spec = Depot.getDepotSpec(t);
      const costText = isSandbox ? '免費' : `$${spec.buildCost.toLocaleString()}`;
      const btnCls = cap.depots.length === 0 ? 'primary-btn' : 'secondary-btn';
      return `
        <div class="insp-row" style="font-size:12px;">
          <span>${spec.name} (${cap.depots.length}座)</span>
          <span style="display:flex;align-items:center;gap:6px;">
            <strong>${cap.used}/${cap.totalCap} 位</strong>
            <button class="${btnCls} btn-build-depot" data-type="${t}" style="padding:3px 7px;font-size:11px;white-space:nowrap;">+ 建造 (${costText})</button>
          </span>
        </div>
      `;
    }).join('');

    const modelGroupHtml = (type, title) => {
      const models = Fleet.getModelsByType(type);
      const typeDepots = (state.depots || []).filter((d) => d.type === type);
      const selDepotId = typeDepots.some((d) => d.id === selectedBuyDepotByType[type]) ? selectedBuyDepotByType[type] : '';
      return `
        <div class="list-card">
          <div class="list-card-head"><strong>${title}</strong></div>
          ${typeDepots.length >= 2 ? `
            <div class="insp-row" style="font-size:11px;margin-bottom:4px;">
              <span style="color:#7dd3fc;">新購停放場站</span>
              <select class="rename-input sel-buy-depot" data-type="${type}" style="max-width:190px;padding:3px 6px;font-size:11px;">
                <option value="">自動分配有空位場站</option>
                ${typeDepots.map((d) => {
                  const u = Depot.getDepotUsedCount(state, d.id);
                  const c = Depot.getDepotLevelSpec(d).cap;
                  return `<option value="${d.id}" ${selDepotId === d.id ? 'selected' : ''} ${u >= c ? 'disabled' : ''}>${escapeHtml(d.name)} (${u}/${c})</option>`;
                }).join('')}
              </select>
            </div>
          ` : ''}
          ${models.map((m) => {
            const st = (fleet.byModel && fleet.byModel[m.id]) || { idle: 0, active: 0 };
            const price = isSandbox ? '免費' : `$${m.cost.toLocaleString()}`;
            return `
              <div style="border-top:1px solid rgba(148,163,184,0.14);padding:6px 0;font-size:12px;">
                <div style="display:flex;justify-content:space-between;align-items:center;">
                  <strong>${m.name} <span style="color:#94a3b8;font-weight:400;">(${m.capacity}人 · ${m.speedKmh}km/h · 日維護 $${m.dailyMaint.toLocaleString()})</span></strong>
                  <span style="font-size:11px;color:#cbd5e1;">閒置 ${st.idle} / 服役 ${st.active}</span>
                </div>
                <div class="btn-row">
                  <button class="primary-btn btn-buy-model" data-model="${m.id}" data-type="${type}">購買 (${price})</button>
                  <button class="secondary-btn btn-sell-model" data-model="${m.id}" ${st.idle === 0 ? 'disabled style="opacity:0.45"' : ''}>出售閒置</button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `;
    };

    els.inspectorTitle.textContent = '🏢 車庫、機廠與多車型採購';
    els.inspectorBody.innerHTML = `
      <div class="list-card">
        <div class="list-card-head"><strong>🏗️ 地圖實體場站（車位上限）</strong></div>
        ${depotSummaryHtml}
      </div>
      ${modelGroupHtml('bus', '🚌 公車車型（4 級）')}
      ${modelGroupHtml('tram', '🚋 輕軌車型（2 級）')}
      ${modelGroupHtml('metro', '🚇 地鐵車型（2 級）')}
      <div class="list-card">
        <div class="list-card-head">
          <strong>⚡ 全體載具運行速度</strong>
          <span>${gScale.toFixed(1)}x</span>
        </div>
        <div class="speed-pills">
          ${[0.5, 1.0, 1.5, 2.0].map((s) => `<button class="speed-pill ${Math.abs(gScale - s) < 0.05 ? 'active' : ''}" data-gspd="${s}">${s}x</button>`).join('')}
        </div>
      </div>
    `;
    els.inspector.classList.remove('hidden');

    els.inspectorBody.querySelectorAll('.btn-build-depot').forEach((btn) => {
      btn.onclick = () => {
        if (callbacks.onStartPlaceDepot) callbacks.onStartPlaceDepot(btn.dataset.type);
      };
    });
    els.inspectorBody.querySelectorAll('.sel-buy-depot').forEach((sel) => {
      sel.onchange = () => {
        selectedBuyDepotByType[sel.dataset.type] = sel.value || '';
      };
    });
    els.inspectorBody.querySelectorAll('.btn-buy-model').forEach((btn) => {
      btn.onclick = () => {
        const prefDepotId = selectedBuyDepotByType[btn.dataset.type] || null;
        const res = Simulation.buyVehicle(btn.dataset.model, null, prefDepotId);
        if (!res.ok) return showAlert(res.error);
        showAlert(`已購買 1 輛「${res.model.name}」並停入「${res.depot.name}」`);
        showGaragePanel(callbacks);
      };
    });
    els.inspectorBody.querySelectorAll('.btn-sell-model').forEach((btn) => {
      btn.onclick = () => {
        const res = Simulation.sellIdleVehicle(btn.dataset.model);
        if (!res.ok) return showAlert(res.error);
        showAlert(`已出售 1 輛閒置車輛 (+$${res.refund.toLocaleString()})`);
        showGaragePanel(callbacks);
      };
    });
    els.inspectorBody.querySelectorAll('.speed-pill[data-gspd]').forEach((btn) => {
      btn.onclick = () => {
        Simulation.setGlobalVehicleSpeed(parseFloat(btn.dataset.gspd));
        showGaragePanel(callbacks);
      };
    });
  }

  function showDepotInspector(depot, onClose, callbacks = {}) {
    clearPreviewTimer();
    const { Simulation, Depot, Fleet } = window.TransitSim;
    const { state } = Simulation;
    const info = Depot.getDepotLevelSpec(depot);
    const vehicles = state.vehicles.filter((v) => v.depotId === depot.id);
    const avgCond = vehicles.length
      ? Math.round(vehicles.reduce((s, v) => s + (typeof v.condition === 'number' ? v.condition : 100), 0) / vehicles.length)
      : 100;
    const isRailDepot = depot.type === 'metro' || depot.type === 'tram';
    const connIds = Array.isArray(depot.connectedStationIds) ? depot.connectedStationIds : [];

    els.inspectorTitle.textContent = `🏗️ ${depot.name}`;
    els.inspectorBody.innerHTML = `
      <div class="rename-row">
        <input id="depot-rename-input" class="rename-input" value="${escapeHtml(depot.name)}" maxlength="24" />
        <button id="btn-depot-rename" class="secondary-btn">改名</button>
      </div>
      <div class="insp-row"><span>場站類型 / 等級</span><strong>${info.name} Lv.${info.level}/${info.maxLevel}</strong></div>
      <div class="insp-row"><span>車位佔用</span><strong>${vehicles.length} / ${info.cap} 輛</strong></div>
      <div class="insp-row"><span>平均車況 / 修復速度</span><strong>${avgCond}% · +${info.repairRate}%/時</strong></div>
      <div class="insp-row"><span>每日場站維護</span><strong>${state.sandboxMode ? '免費' : '-$' + (info.dailyMaint || 0).toLocaleString()}</strong></div>
      ${isRailDepot ? `
        <div class="list-card" style="margin-top:8px;">
          <div class="list-card-head"><strong>🔗 聯絡軌連接 (${connIds.length} 站)</strong></div>
          <div style="font-size:11px;color:#94a3b8;margin-bottom:6px;">${depot.type === 'metro' ? '地鐵' : '輕軌'}機廠須鋪設聯絡軌連接至車站，列車才能進出路線。</div>
          ${connIds.length === 0 ? '<div style="font-size:12px;color:#fbbf24;margin-bottom:6px;">⚠️ 尚未連接任何車站</div>' : connIds.map((sid) => {
            const st = state.stations.find((s) => s.id === sid);
            return `<div class="insp-row" style="font-size:12px;"><span>${escapeHtml(st ? st.name : sid)}</span><button class="mini-btn btn-disconn-depot" data-sid="${sid}" title="拆除聯絡軌" style="min-width:22px;height:22px;font-size:11px;">✕</button></div>`;
          }).join('')}
          <button id="btn-depot-connect" class="primary-btn btn-block">🔗 連接車站（鋪設聯絡軌${state.sandboxMode ? ' · 免費' : ` · $${(depot.type === 'metro' ? (window.TransitSim.CONFIG.COSTS.metroTunnelPerKm || 95000) : (window.TransitSim.CONFIG.COSTS.tramTrackPerKm || 28000)).toLocaleString()}/km`}）</button>
        </div>
      ` : '<div class="insp-hint" style="margin-top:6px;">🛣️ 已連結道路網，公車將沿真實道路進出車庫。</div>'}
      ${info.nextUpgradeCost ? `
        <button id="btn-depot-upgrade" class="primary-btn btn-block">⬆️ 升級至 Lv.${info.level + 1}（${info.nextCap} 車位 · ${state.sandboxMode ? '免費' : '$' + info.nextUpgradeCost.toLocaleString()}）</button>
      ` : '<div class="insp-hint">已達最高場站等級</div>'}
      <div class="list-card" style="margin-top:8px;">
        <div class="list-card-head"><strong>歸屬車輛 (${vehicles.length})</strong></div>
        ${vehicles.length === 0 ? '<div style="font-size:12px;color:#94a3b8;">尚無車輛</div>' : vehicles.map((v) => {
          const m = Fleet.getModel(v.modelId, v.type);
          const sameTypeDepots = (state.depots || []).filter((d) => d.type === depot.type);
          const stLabel = v.status === 'parked'
            ? '庫內保養'
            : v.status === 'pulling-out'
              ? (v.deadhead && v.deadhead.launchDelay > 0 ? `等待發車 (${Math.ceil(v.deadhead.launchDelay)}s)` : '出班中')
              : v.status === 'pulling-in'
                ? '回庫中'
                : (v.pendingRecall ? '即將收班' : '營運中');
          return `
            <div style="border-top:1px solid rgba(148,163,184,0.12);padding:5px 0;font-size:12px;">
              <div class="insp-row"><span>${m.name} (${stLabel})</span><strong>車況 ${Math.round(v.condition ?? 100)}%</strong></div>
              ${sameTypeDepots.length >= 2 ? `
                <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:3px;font-size:11px;">
                  <span style="color:#94a3b8;">調配至場站</span>
                  <select class="rename-input sel-move-depot" data-vid="${v.id}" style="max-width:190px;padding:2px 6px;font-size:11px;">
                    ${sameTypeDepots.map((d) => {
                      const u = Depot.getDepotUsedCount(state, d.id);
                      const c = Depot.getDepotLevelSpec(d).cap;
                      const isCur = d.id === depot.id;
                      return `<option value="${d.id}" ${isCur ? 'selected' : ''} ${!isCur && u >= c ? 'disabled' : ''}>${escapeHtml(d.name)} (${u}/${c})</option>`;
                    }).join('')}
                  </select>
                </div>
              ` : ''}
            </div>
          `;
        }).join('')}
      </div>
      <button id="btn-depot-delete" class="danger-btn btn-block">拆除場站</button>
    `;
    els.inspector.classList.remove('hidden');

    document.getElementById('btn-depot-rename').onclick = () => {
      const res = Simulation.renameDepot(depot.id, document.getElementById('depot-rename-input').value);
      if (!res.ok) return showAlert(res.error);
      showDepotInspector(depot, onClose, callbacks);
    };
    const connBtn = document.getElementById('btn-depot-connect');
    if (connBtn && callbacks.onStartConnectDepot) {
      connBtn.onclick = () => callbacks.onStartConnectDepot(depot);
    }
    els.inspectorBody.querySelectorAll('.btn-disconn-depot').forEach((btn) => {
      btn.onclick = () => {
        Simulation.disconnectDepotStation(depot.id, btn.dataset.sid);
        showAlert('已拆除聯絡軌');
        showDepotInspector(depot, onClose, callbacks);
      };
    });
    const upgBtn = document.getElementById('btn-depot-upgrade');
    if (upgBtn) {
      upgBtn.onclick = () => {
        const res = Simulation.upgradeDepot(depot.id);
        if (!res.ok) return showAlert(res.error);
        showAlert(`已將「${depot.name}」升級至 Lv.${depot.level}！`);
        showDepotInspector(depot, onClose, callbacks);
      };
    }
    els.inspectorBody.querySelectorAll('.sel-move-depot').forEach((sel) => {
      sel.onchange = () => {
        const res = Simulation.reassignVehicleDepot(sel.dataset.vid, sel.value);
        if (!res.ok) {
          showAlert(res.error);
          showDepotInspector(depot, onClose, callbacks);
          return;
        }
        showAlert(`已將車輛調配至「${res.targetDepot.name}」`);
        showDepotInspector(depot, onClose, callbacks);
      };
    });
    document.getElementById('btn-depot-delete').onclick = () => {
      const res = Simulation.deleteDepot(depot.id);
      if (!res.ok) return showAlert(res.error);
      const vs = window.TransitSim.Renderer.viewState;
      if (vs.connectDepotId === depot.id) {
        vs.connectDepotId = null;
        if (vs.tool === 'connect-depot') {
          vs.tool = 'inspect';
          setActiveTool('inspect');
        }
      }
      if (vs.selectedDepotId === depot.id) vs.selectedDepotId = null;
      if (onClose) onClose();
      closeInspector();
    };
  }

  function showFeedbackPanel() {
    clearPreviewTimer();
    const { Simulation, Feedback } = window.TransitSim;
    const { state } = Simulation;
    Feedback.evaluate(state, true);
    const m = Feedback.getMetrics(state);
    const sat = state.cityStats.satisfactionPct ?? 85;
    const satColor = sat >= 75 ? '#4ade80' : sat >= 50 ? '#fbbf24' : '#f87171';
    const feed = state.feedbackFeed || [];

    els.inspectorTitle.textContent = '💬 乘客滿意度與回饋';
    els.inspectorBody.innerHTML = `
      <div class="list-card">
        <div class="list-card-head"><strong>城市滿意度</strong><strong style="font-size:18px;color:${satColor}">${sat}%</strong></div>
        <div class="insp-row"><span>平均候車時間</span><strong>${m.avgWaitMin} 分鐘</strong></div>
        <div class="insp-row"><span>平均車廂載客率</span><strong>${m.avgLoadPct}%</strong></div>
        <div class="insp-row"><span>過載警示站數</span><strong>${m.overcrowdedStops} 站</strong></div>
        <div class="insp-row"><span>累計轉乘人次</span><strong>${(m.transferCount || 0).toLocaleString()} 人次</strong></div>
        <div class="insp-row"><span>運輸覆蓋率 (補助基準)</span><strong>${state.cityStats.modeSharePct || 0}%</strong></div>
      </div>
      <div style="font-size:12px;color:#94a3b8;margin:6px 0;">最新乘客聲音：</div>
      ${feed.length === 0 ? '<div class="insp-hint">尚無回饋紀錄。開始營運路線後，乘客會即時回報候車時間與擁擠狀況。</div>' : feed.map((item) => `
        <div class="fb-item ${item.sentiment}">
          <div class="fb-time">${escapeHtml(item.timeStr)}</div>
          <div>${escapeHtml(item.text)}</div>
        </div>
      `).join('')}
    `;
    els.inspector.classList.remove('hidden');
  }

  let routesFilterType = 'all';
  let routesSortBy = 'ridership';

  function showRoutesOverview(callbacks = {}) {
    clearPreviewTimer();
    const { Simulation, Fleet } = window.TransitSim;
    window.TransitSim.Renderer.viewState.previewLineId = null;
    const allLines = Simulation.state.lines;

    if (allLines.length === 0) {
      els.inspectorTitle.textContent = `📋 路線總覽 (0)`;
      els.inspectorBody.innerHTML = '<div class="insp-hint">尚未建立任何路線。請先放置至少 2 個站點，再使用下方「公車線」或「地鐵線」工具串聯。</div>';
      els.inspector.classList.remove('hidden');
      return;
    }

    const filtered = allLines
      .filter((l) => routesFilterType === 'all' || l.type === routesFilterType)
      .map((line) => ({
        line,
        crowd: Fleet.computeLineCrowding(Simulation.state, line),
        vCount: Simulation.state.vehicles.filter((v) => {
          if (v.lineId !== line.id || v.status === 'parked' || v.status === 'pulling-in') return false;
          if (v.status === 'pulling-out' && v.deadhead && v.deadhead.launchDelay > 0) return false;
          return true;
        }).length
      }));
    els.inspectorTitle.textContent = routesFilterType === 'all'
      ? `📋 路線總覽 (${allLines.length})`
      : `📋 路線總覽 (${filtered.length}/${allLines.length})`;

    filtered.sort((a, b) => {
      if (routesSortBy === 'crowding') return b.crowd.pct - a.crowd.pct;
      if (routesSortBy === 'revenue') return (b.line.todayRevenue || 0) - (a.line.todayRevenue || 0);
      if (routesSortBy === 'name') return a.line.name.localeCompare(b.line.name, 'zh-Hant');
      return (b.line.todayPassengers || 0) - (a.line.todayPassengers || 0) || (b.line.passengersCarried || 0) - (a.line.passengersCarried || 0);
    });

    const filterHtml = `
      <div class="livery-pills" style="margin-bottom:6px;">
        ${[['all', '全部'], ['bus', '🚌 公車'], ['tram', '🚋 輕軌'], ['metro', '🚇 地鐵']].map(([k, lbl]) =>
          `<button class="livery-pill btn-ov-filter ${routesFilterType === k ? 'active' : ''}" data-ftype="${k}">${lbl}</button>`
        ).join('')}
      </div>
      <div class="insp-row" style="font-size:12px;margin-bottom:8px;">
        <span>排序依據</span>
        <select id="sel-ov-sort" class="rename-input" style="max-width:150px;padding:3px 6px;font-size:12px;">
          <option value="ridership" ${routesSortBy === 'ridership' ? 'selected' : ''}>今日人流（高→低）</option>
          <option value="crowding" ${routesSortBy === 'crowding' ? 'selected' : ''}>擁擠程度（高→低）</option>
          <option value="revenue" ${routesSortBy === 'revenue' ? 'selected' : ''}>今日收入（高→低）</option>
          <option value="name" ${routesSortBy === 'name' ? 'selected' : ''}>路線名稱（A→Z）</option>
        </select>
      </div>
    `;

    const cardsHtml = filtered.length === 0
      ? '<div class="insp-hint">此類型目前沒有路線。</div>'
      : filtered.map(({ line, crowd, vCount }) => {
          const km = line.geometry ? (line.geometry.totalMeters / 1000).toFixed(1) : '0.0';
          return `
            <div class="list-card">
              <div class="list-card-head">
                <div class="route-title-wrap">
                  <span class="route-dot" style="background:${line.color}"></span>
                  <span>${escapeHtml(line.name)}</span>
                </div>
                <span style="display:flex;align-items:center;gap:4px;">
                  <span class="crowd-pill ${crowd.cls}">${crowd.icon} ${crowd.pct}%</span>
                  <span class="insp-badge">${line.type === 'metro' ? '地鐵' : line.type === 'tram' ? '輕軌' : '公車'}</span>
                </span>
              </div>
              <div style="font-size:12px;color:#94a3b8;display:flex;justify-content:space-between;gap:6px;">
                <span>${line.stationIds.length} 站 · ${km} km · ${vCount} 輛車</span>
                <span>${(line.todayPassengers || 0).toLocaleString()} 人 · $${(line.todayRevenue || 0).toLocaleString()}</span>
              </div>
              <div class="btn-row">
                <button class="secondary-btn btn-ov-preview" data-id="${line.id}">👁️ 預覽</button>
                <button class="primary-btn btn-ov-manage" data-id="${line.id}">⚙️ 管理</button>
              </div>
            </div>
          `;
        }).join('');

    els.inspectorBody.innerHTML = filterHtml + cardsHtml;
    els.inspector.classList.remove('hidden');

    els.inspectorBody.querySelectorAll('.btn-ov-filter').forEach((btn) => {
      btn.onclick = () => {
        routesFilterType = btn.dataset.ftype;
        showRoutesOverview(callbacks);
      };
    });
    const sortSel = document.getElementById('sel-ov-sort');
    if (sortSel) {
      sortSel.onchange = () => {
        routesSortBy = sortSel.value;
        showRoutesOverview(callbacks);
      };
    }

    els.inspectorBody.querySelectorAll('.btn-ov-preview').forEach((btn) => {
      btn.onclick = () => {
        const line = Simulation.state.lines.find((l) => l.id === btn.dataset.id);
        if (line && callbacks.onPreview) callbacks.onPreview(line);
      };
    });
    els.inspectorBody.querySelectorAll('.btn-ov-manage').forEach((btn) => {
      btn.onclick = () => {
        const line = Simulation.state.lines.find((l) => l.id === btn.dataset.id);
        if (line && callbacks.onManage) callbacks.onManage(line);
      };
    });
  }

  function showRoutePreview(line, callbacks = {}) {
    clearPreviewTimer();
    const { Simulation, CONFIG, Renderer, Fleet } = window.TransitSim;
    Renderer.viewState.previewLineId = line.id;
    Renderer.viewState.selectedLineId = line.id;
    if (callbacks.onFitLine) callbacks.onFitLine(line);

    const km = line.geometry ? (line.geometry.totalMeters / 1000).toFixed(2) : '0.0';
    const effKmh = Math.round(CONFIG.SPECS[line.type].speedKmh * (line.speedScale || 1.0) * (Simulation.state.vehicleSpeedScale || 1.0));

    els.inspectorTitle.textContent = `👁️ 即時監控：${line.name}`;
    els.inspectorBody.innerHTML = `
      <div class="insp-row">
        <span class="insp-badge" style="background:${line.color}33;color:#fff;border:1px solid ${line.color}">${line.type === 'metro' ? '地鐵' : line.type === 'tram' ? '輕軌' : '公車'}</span>
        <span id="prev-crowd-slot"></span>
      </div>
      <div class="insp-row"><span>里程 / 巡航速度</span><strong>${km} km · ${effKmh} km/h</strong></div>
      <div class="insp-row"><span>車上 / 候車總覽</span><strong id="prev-load-slot">--</strong></div>
      <div class="insp-row"><span>今日載客 / 票收</span><strong id="prev-rev-slot">${line.todayPassengers || 0} 人 · $${(line.todayRevenue || 0).toLocaleString()}</strong></div>
      <div style="font-size:12px;color:#94a3b8;margin-top:8px;">各站候車人數與即時車輛位置（每 0.5 秒更新）：</div>
      <div id="prev-live-timeline" class="preview-timeline"></div>
      <div class="btn-row">
        <button id="btn-prev-back" class="secondary-btn">返回總覽</button>
        <button id="btn-prev-manage" class="primary-btn">管理路線</button>
      </div>
      <button id="btn-prev-exit" class="secondary-btn btn-block">結束預覽</button>
    `;
    els.inspector.classList.remove('hidden');

    const updateLive = () => {
      const crowdSlot = document.getElementById('prev-crowd-slot');
      const revSlot = document.getElementById('prev-rev-slot');
      const timeline = document.getElementById('prev-live-timeline');
      const curLine = Simulation.state.lines.find((l) => l.id === line.id);
      if (!timeline || !curLine) {
        if (!curLine) Renderer.viewState.previewLineId = null;
        return clearPreviewTimer();
      }

      const crowd = Fleet.computeLineCrowding(Simulation.state, curLine);
      if (crowdSlot) {
        crowdSlot.innerHTML = `<span class="crowd-pill ${crowd.cls}">${crowd.icon} ${crowd.label} ${crowd.pct}%</span>`;
      }
      const loadSlot = document.getElementById('prev-load-slot');
      if (loadSlot) {
        loadSlot.textContent = `車上 ${crowd.totalPax}/${crowd.totalCap} 人 · 候車 ${crowd.totalWait} 人`;
      }
      if (revSlot) {
        revSlot.textContent = `${curLine.todayPassengers || 0} 人 · $${(curLine.todayRevenue || 0).toLocaleString()}`;
      }

      // Bucket vehicles by segment index between stations
      const vehicles = Simulation.state.vehicles.filter((v) => v.lineId === curLine.id && v.status !== 'parked');
      const segBuckets = Array.from({ length: Math.max(0, curLine.stationIds.length - 1) }, () => []);
      const deadheads = [];
      const stDists = (curLine.geometry && curLine.geometry.stationDistances) || [];
      const retGeom = curLine.geometry && curLine.geometry.returnGeom;
      const retStDists = (retGeom && retGeom.stationDistances) || [];

      for (const v of vehicles) {
        if (v.status === 'pulling-out' || v.status === 'pulling-in') {
          deadheads.push(v);
          continue;
        }
        let segIdx = 0;
        if (v.usingReturnGeom && retGeom && retStDists.length > 1) {
          let revIdx = 0;
          for (let i = 0; i < retStDists.length - 1; i++) {
            if (v.progressMeters >= retStDists[i]) revIdx = i;
          }
          segIdx = Math.max(0, Math.min(segBuckets.length - 1, (curLine.stationIds.length - 2) - revIdx));
        } else {
          for (let i = 0; i < stDists.length - 1; i++) {
            if (v.progressMeters >= stDists[i]) segIdx = i;
          }
        }
        if (segBuckets[segIdx]) segBuckets[segIdx].push(v);
      }

      const icon = curLine.type === 'metro' ? '🚇' : curLine.type === 'tram' ? '🚋' : '🚌';
      let html = '';
      if (deadheads.length > 0) {
        html += `<div class="preview-seg-vehicles" style="border-left-style:dashed;">
          ${deadheads.map((v) => {
            const m = Fleet.getModel(v.modelId, v.type);
            const dhLabel = v.status === 'pulling-out'
              ? (v.deadhead && v.deadhead.launchDelay > 0 ? `等待發車 (${Math.ceil(v.deadhead.launchDelay)}s)` : '空車出班')
              : '空車回庫';
            return `<div class="preview-veh-badge deadhead"><span>${icon} ${m.shortName}</span><span>${dhLabel}</span></div>`;
          }).join('')}
        </div>`;
      }

      for (let i = 0; i < curLine.stationIds.length; i++) {
        const sid = curLine.stationIds[i];
        const st = Simulation.state.stations.find((s) => s.id === sid);
        const name = st ? st.name : '未知站';
        const wait = st && st.waiting ? st.waiting.length : 0;
        const wCls = wait >= 45 ? 'crowded' : wait >= 20 ? 'busy' : 'smooth';
        const hasTransfer = (Simulation.state.transferPairs.get(sid) || []).length > 0;
        const bd = wait > 0 ? Simulation.getStationWaitingBreakdown(sid) : [];
        const thisLineParts = bd
          .filter((b) => b.lineId === curLine.id)
          .map((b) => `${escapeHtml(b.dirLabel || ('往 ' + b.terminalName))} ${b.count}`);
        const otherCount = bd
          .filter((b) => b.lineId !== curLine.id)
          .reduce((sum, b) => sum + b.count, 0);
        if (otherCount > 0) thisLineParts.push(`他線 ${otherCount}`);

        html += `
          <div class="preview-stop-row" style="flex-direction:column;align-items:stretch;gap:2px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
              <div style="display:flex;align-items:center;gap:6px;min-width:0;">
                <span class="insp-badge">${i + 1}</span>
                <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(name)}${hasTransfer ? ' ⇄' : ''}</span>
              </div>
              <span class="crowd-pill ${wCls}">${wait} 人</span>
            </div>
            ${thisLineParts.length > 0 ? `<div style="font-size:10px;color:#94a3b8;padding-left:24px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${thisLineParts.join(' · ')} 人</div>` : ''}
          </div>
        `;
        if (i < segBuckets.length && segBuckets[i].length > 0) {
          html += `<div class="preview-seg-vehicles">
            ${segBuckets[i].map((v) => {
              const m = Fleet.getModel(v.modelId, v.type);
              const dirLabel = Simulation.getLineDirectionLabel(curLine, v.direction, v.direction === -1 ? i + 1 : i);
              return `<div class="preview-veh-badge${v.pendingRecall ? ' deadhead' : ''}"><span>${icon} ${m.shortName} · ${escapeHtml(dirLabel)}${v.pendingRecall ? ' (即將收班)' : ''}</span><strong>${(v.passengers || []).length}/${m.capacity}</strong></div>`;
            }).join('')}
          </div>`;
        }
      }
      timeline.innerHTML = html;
    };

    updateLive();
    previewTimer = setInterval(updateLive, 500);

    document.getElementById('btn-prev-back').onclick = () => {
      clearPreviewTimer();
      Renderer.viewState.previewLineId = null;
      if (callbacks.onBackOverview) callbacks.onBackOverview();
    };
    document.getElementById('btn-prev-manage').onclick = () => {
      clearPreviewTimer();
      Renderer.viewState.previewLineId = null;
      if (callbacks.onManage) callbacks.onManage(line);
    };
    document.getElementById('btn-prev-exit').onclick = () => {
      clearPreviewTimer();
      Renderer.viewState.previewLineId = null;
      Renderer.viewState.selectedLineId = null;
      closeInspector();
    };
  }

  function showFinancePanel(callbacks = {}) {
    clearPreviewTimer();
    const { Simulation, CONFIG } = window.TransitSim;
    const { state } = Simulation;
    const today = state.finance.today;
    const fleet = Simulation.getFleetStats();
    const estMaint = Simulation.estimateDailyMaintenance();
    const overhead = Simulation.estimateDailyOverhead();
    const estLoanPay = state.sandboxMode
      ? 0
      : state.loans.reduce((sum, l) => sum + l.dailyPayment, 0);
    const capex = today.stationBuildCost + today.vehiclePurchaseCost + today.tileUnlockCost;
    const opNet = today.ticketRevenue + (today.grantIncome || 0) - estMaint - overhead.total - estLoanPay;

    els.inspectorTitle.textContent = '💰 詳細收支與銀行貸款';
    els.inspectorBody.innerHTML = `
      <div class="list-card">
        <div class="list-card-head"><strong>Day ${state.day} 即時收支</strong><strong style="color:${opNet >= 0 ? '#4ade80' : '#f87171'}">${opNet >= 0 ? '+' : ''}$${opNet.toLocaleString()}</strong></div>
        <div class="insp-row"><span>票券收入</span><strong style="color:#4ade80">+$${today.ticketRevenue.toLocaleString()}</strong></div>
        ${today.grantIncome ? `<div class="insp-row"><span>政府補助收入</span><strong style="color:#4ade80">+$${today.grantIncome.toLocaleString()}</strong></div>` : ''}
        <div class="insp-row"><span>預估今日營運成本（Overhead）</span><strong style="color:#f87171">-$${overhead.total.toLocaleString()}</strong></div>
        <div style="font-size:10px;color:#94a3b8;margin:-2px 0 4px;">站務 $${overhead.stationOverhead.toLocaleString()} · 調度/人事 $${(overhead.lineOverhead + overhead.driverOverhead).toLocaleString()} · 油電 $${overhead.energyCost.toLocaleString()}</div>
        <div class="insp-row"><span>預估今日維護（車隊＋場站）</span><strong style="color:#f87171">-$${estMaint.toLocaleString()}</strong></div>
        <div class="insp-row"><span>預估今日貸款還款 (${state.loans.length}筆)</span><strong style="color:#f87171">-$${estLoanPay.toLocaleString()}</strong></div>
        <div class="insp-row"><span>建站 / 購車 / 解鎖投資</span><span>-$${capex.toLocaleString()}</span></div>
      </div>

      <div class="list-card">
        <div class="list-card-head"><strong>🏦 銀行貸款 (${state.loans.length}/3)</strong></div>
        ${state.loans.map((l) => `
          <div style="border-bottom:1px solid rgba(148,163,184,0.14);padding:6px 0;font-size:12px;">
            <div style="display:flex;justify-content:space-between;">
              <strong>${escapeHtml(l.name)}</strong>
              <span>剩 ${l.daysLeft} 天 · 日還 $${l.dailyPayment.toLocaleString()}</span>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:4px;">
              <span>剩餘本金 $${l.remainingPrincipal.toLocaleString()}</span>
              <button class="secondary-btn btn-repay-loan" data-id="${l.id}" style="padding:4px 8px;font-size:11px;">提前清償</button>
            </div>
          </div>
        `).join('')}
        <div style="display:flex;flex-direction:column;gap:6px;margin-top:6px;">
          ${CONFIG.LOANS.map((opt) => `
            <button class="primary-btn btn-take-loan" data-id="${opt.id}" style="padding:7px 10px;font-size:12px;text-align:left;" ${state.loans.length >= 3 ? 'disabled style="opacity:0.45"' : ''}>
              ${opt.name}：+$${opt.amount.toLocaleString()}（${opt.days}天，日還 $${opt.dailyPayment.toLocaleString()}）
            </button>
          `).join('')}
        </div>
      </div>

      <div class="list-card">
        <div class="list-card-head"><strong>各路線今日表現</strong></div>
        ${state.lines.length === 0 ? '<div style="font-size:12px;color:#94a3b8;">尚無路線</div>' : `
          <table class="finance-table">
            <thead><tr><th>路線</th><th>載客</th><th>票收</th></tr></thead>
            <tbody>
              ${state.lines.map((l) => `
                <tr class="fin-line-row" data-id="${l.id}" style="cursor:pointer">
                  <td><span class="route-dot" style="display:inline-block;background:${l.color};margin-right:4px"></span>${escapeHtml(l.name)}</td>
                  <td>${l.todayPassengers || 0}</td>
                  <td>$${(l.todayRevenue || 0).toLocaleString()}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        `}
      </div>

      ${state.finance.history.length > 0 ? `
        <div class="list-card">
          <div class="list-card-head"><strong>歷史每日結算</strong></div>
          <table class="finance-table">
            <thead><tr><th>日</th><th>收入</th><th>營運/維護/還款</th><th>營運淨利</th></tr></thead>
            <tbody>
              ${state.finance.history.map((h) => `
                <tr>
                  <td>D${h.day}</td>
                  <td>$${(h.ticketRevenue + (h.grantIncome || 0)).toLocaleString()}</td>
                  <td>$${((h.operatingCost || 0) + (h.maintenance || 0) + (h.loanRepayment || 0)).toLocaleString()}</td>
                  <td style="color:${h.net >= 0 ? '#4ade80' : '#f87171'}">${h.net >= 0 ? '+' : ''}$${h.net.toLocaleString()}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      ` : ''}
    `;
    els.inspector.classList.remove('hidden');

    els.inspectorBody.querySelectorAll('.btn-take-loan').forEach((btn) => {
      btn.onclick = () => {
        const res = Simulation.takeLoan(btn.dataset.id);
        if (!res.ok) return showAlert(res.error);
        showAlert(`貸款核撥 +$${res.loan.amount.toLocaleString()}！`);
        updateHud(Simulation.state);
        showFinancePanel(callbacks);
      };
    });
    els.inspectorBody.querySelectorAll('.btn-repay-loan').forEach((btn) => {
      btn.onclick = () => {
        const res = Simulation.repayLoanEarly(btn.dataset.id);
        if (!res.ok) return showAlert(res.error);
        showAlert('已提前清償該筆貸款！');
        updateHud(Simulation.state);
        showFinancePanel(callbacks);
      };
    });
    els.inspectorBody.querySelectorAll('.fin-line-row').forEach((row) => {
      row.onclick = () => {
        const line = Simulation.state.lines.find((l) => l.id === row.dataset.id);
        if (line && callbacks.onInspectLine) callbacks.onInspectLine(line);
      };
    });
  }

  function showShortcutsPanel() {
    clearPreviewTimer();
    const groups = [
      {
        title: '⏱️ 模擬速度',
        items: [
          ['Space', '暫停 / 繼續'],
          ['1 / 2 / 3 / 4', '切換 1x / 2x / 4x / 8x']
        ]
      },
      {
        title: '🛠️ 建造工具',
        items: [
          ['Esc', '關閉面板 / 取消目前工具'],
          ['Q', '檢視模式'],
          ['B / T / M', '建造公車站 / 輕軌站 / 地鐵站'],
          ['Shift + B / T / M', '繪製公車線 / 輕軌線 / 地鐵線']
        ]
      },
      {
        title: '📊 視角與管理面板',
        items: [
          ['D', '切換需求熱區遮罩'],
          ['U', '切換地面 / 地下層視角'],
          ['G', '車庫、機廠與多車型採購'],
          ['R', '路線總覽'],
          ['F', '收支報表與貸款'],
          ['E', '乘客滿意度與回饋'],
          ['V', '城市任務']
        ]
      },
      {
        title: '💾 系統操作',
        items: [
          ['Ctrl + Z', '復原上一步'],
          ['Ctrl + S', '立即存檔'],
          ['H / ?', '開啟此快捷鍵說明']
        ]
      }
    ];

    els.inspectorTitle.textContent = '⌨️ 鍵盤快捷鍵';
    els.inspectorBody.innerHTML = groups.map((g) => `
      <div class="list-card">
        <div class="list-card-head"><strong>${g.title}</strong></div>
        ${g.items.map(([k, desc]) => `
          <div class="insp-row" style="font-size:12px;">
            <span style="color:#cbd5e1;">${desc}</span>
            <kbd style="background:rgba(15,23,42,0.9);border:1px solid rgba(148,163,184,0.4);border-radius:6px;padding:2px 7px;font-size:11px;color:#7dd3fc;font-family:monospace;white-space:nowrap;">${k}</kbd>
          </div>
        `).join('')}
      </div>
    `).join('');
    els.inspector.classList.remove('hidden');
  }

  function showMissionsPanel() {
    clearPreviewTimer();
    const { Simulation, CONFIG } = window.TransitSim;

    els.inspectorTitle.textContent = '🏆 城市評級與任務';
    els.inspectorBody.innerHTML = '<div id="missions-live-body"></div>';
    els.inspector.classList.remove('hidden');

    const updateLive = () => {
      const container = document.getElementById('missions-live-body');
      if (!container || els.inspector.classList.contains('hidden')) return clearPreviewTimer();
      const { state } = Simulation;
      const stats = state.cityStats;
      const satColor = stats.satisfactionPct >= 75 ? '#4ade80' : stats.satisfactionPct >= 50 ? '#f59e0b' : '#f87171';
      container.innerHTML = `
        <div class="list-card">
          <div class="list-card-head"><strong>城市運輸指標</strong><span class="insp-badge">${stats.isRushTraffic ? '🚦 尖峰塞車中' : '✅ 路況順暢'}</span></div>
          <div class="insp-row"><span>運輸覆蓋率 (Mode Share)</span><strong>${stats.modeSharePct}%</strong></div>
          <div class="insp-row"><span>市民滿意度</span><strong style="color:${satColor}">${stats.satisfactionPct}%</strong></div>
          <div class="insp-row"><span>累計總運量</span><strong>${stats.totalPassengers.toLocaleString()} 人次</strong></div>
          <div class="insp-hint">相鄰 250m 內的站點可免費步行轉乘（公車 ⇄ 輕軌 ⇄ 地鐵）。</div>
        </div>
        <div class="list-card">
          <div class="list-card-head"><strong>城市建設任務 (${state.completedMissions.length}/${CONFIG.MISSIONS.length})</strong></div>
          ${CONFIG.MISSIONS.map((m) => {
            const done = state.completedMissions.includes(m.id);
            return `
              <div style="border-bottom:1px solid rgba(148,163,184,0.14);padding:7px 0;font-size:12px;">
                <div style="display:flex;justify-content:space-between;align-items:center;">
                  <strong>${done ? '✅' : '⏳'} ${m.title}</strong>
                  <span style="color:${done ? '#4ade80' : '#fbbf24'};font-weight:700;">+$${m.reward.toLocaleString()}</span>
                </div>
                <div style="color:#94a3b8;margin-top:2px;">${m.desc}</div>
              </div>
            `;
          }).join('')}
        </div>
      `;
    };

    updateLive();
    previewTimer = setInterval(updateLive, 1000);
  }

  function showUnlockTileInspector(tileInfo, onUnlock, onUnlockRing, ringCount = 0, ringCost = 0) {
    clearPreviewTimer();
    const isSandbox = window.TransitSim.Simulation.state.sandboxMode;
    els.inspectorTitle.textContent = `未解鎖區塊 (${tileInfo.gx}, ${tileInfo.gy})`;
    els.inspectorBody.innerHTML = `
      <div class="insp-hint">解鎖此 1.5 km × 1.5 km 區塊後，將載入真實道路、現實站牌與新的通勤需求。</div>
      <div class="insp-row"><span>單格解鎖費用</span><strong>${isSandbox ? '免費（沙盒模式）' : '$' + tileInfo.cost.toLocaleString()}</strong></div>
      <button id="btn-unlock-tile" class="primary-btn btn-block">解鎖此區塊</button>
      ${ringCount > 1 && onUnlockRing ? `<button id="btn-unlock-ring" class="secondary-btn btn-block">⚡ 一次解鎖整圈 (${ringCount} 格 · ${isSandbox ? '免費' : '$' + ringCost.toLocaleString()})</button>` : ''}
    `;
    els.inspector.classList.remove('hidden');

    document.getElementById('btn-unlock-tile').onclick = () => onUnlock(tileInfo);
    const ringBtn = document.getElementById('btn-unlock-ring');
    if (ringBtn && onUnlockRing) ringBtn.onclick = onUnlockRing;
  }

  function showSavePanel({ onSaveNow, onExport, onImportClick, powerMode, onTogglePower, dockMode = 'auto', onToggleDockMode }) {
    clearPreviewTimer();
    const isLow = powerMode === 'low';
    const cityName = window.TransitSim.Simulation.state.city ? window.TransitSim.Simulation.state.city.name : '未選取';
    const dockModeLabel = dockMode === 'compact' ? '精簡 3 鍵' : dockMode === 'expanded' ? '展開全部' : '自動依螢幕';
    els.inspectorTitle.textContent = '💾 存檔與效能設定';
    els.inspectorBody.innerHTML = `
      <div class="list-card">
        <div class="list-card-head"><strong>進度儲存（IndexedDB 自動存檔）</strong></div>
        <div class="insp-row"><span>目前城市</span><strong>${escapeHtml(cityName)}</strong></div>
        <div class="insp-hint">系統每 45 秒及切離分頁／鎖屏時自動儲存至本機 IndexedDB（無 5 MB 限制）。如需電腦與手機互通，可使用下方匯出／匯入功能。</div>
        <div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;">
          <button id="btn-panel-save-now" class="primary-btn btn-block">💾 立即存檔</button>
          <div style="display:flex;gap:8px;">
            <button id="btn-panel-export" class="secondary-btn" style="flex:1;">📤 匯出 (.json)</button>
            <button id="btn-panel-import" class="secondary-btn" style="flex:1;">📥 匯入存檔</button>
          </div>
        </div>
      </div>
      <div class="list-card">
        <div class="list-card-head"><strong>渲染效能模式</strong><span class="insp-badge">${isLow ? '🔋 低耗能' : '⚡ 普通'}</span></div>
        <div class="insp-hint">${isLow ? '已停用背景模糊、發光與暗角，並限制 30 FPS 與 1× 解析度，降低手機發熱與耗電。' : '完整開啟 Liquid Glass 毛玻璃模糊、微發光與高解析度渲染。'}</div>
        <div style="display:flex;gap:8px;margin-top:8px;">
          <button id="btn-panel-power-normal" class="${!isLow ? 'primary-btn' : 'secondary-btn'}" style="flex:1;">⚡ 普通模式</button>
          <button id="btn-panel-power-low" class="${isLow ? 'primary-btn' : 'secondary-btn'}" style="flex:1;">🔋 低耗能模式</button>
        </div>
      </div>
      <div class="list-card">
        <div class="list-card-head"><strong>底部工具列圖標模式</strong><span class="insp-badge">${dockModeLabel}</span></div>
        <div class="insp-hint">「自動」在窄螢幕／手機會切換為「檢視 / 新增車站 / 新增線路」精簡 3 鍵模式。</div>
        <div style="display:flex;gap:6px;margin-top:8px;">
          <button class="${dockMode === 'auto' ? 'primary-btn' : 'secondary-btn'} btn-dock-mode" data-dmode="auto" style="flex:1;padding:6px 4px;font-size:12px;">自動</button>
          <button class="${dockMode === 'compact' ? 'primary-btn' : 'secondary-btn'} btn-dock-mode" data-dmode="compact" style="flex:1;padding:6px 4px;font-size:12px;">精簡 3 鍵</button>
          <button class="${dockMode === 'expanded' ? 'primary-btn' : 'secondary-btn'} btn-dock-mode" data-dmode="expanded" style="flex:1;padding:6px 4px;font-size:12px;">展開全部</button>
        </div>
      </div>
    `;
    els.inspector.classList.remove('hidden');

    document.getElementById('btn-panel-save-now').onclick = () => {
      if (onSaveNow) onSaveNow();
    };
    document.getElementById('btn-panel-export').onclick = () => {
      if (onExport) onExport();
    };
    document.getElementById('btn-panel-import').onclick = () => {
      if (onImportClick) onImportClick();
    };
    document.getElementById('btn-panel-power-normal').onclick = () => {
      if (onTogglePower) onTogglePower('normal');
      showSavePanel({ onSaveNow, onExport, onImportClick, powerMode: 'normal', onTogglePower, dockMode, onToggleDockMode });
    };
    document.getElementById('btn-panel-power-low').onclick = () => {
      if (onTogglePower) onTogglePower('low');
      showSavePanel({ onSaveNow, onExport, onImportClick, powerMode: 'low', onTogglePower, dockMode, onToggleDockMode });
    };
    els.inspectorBody.querySelectorAll('.btn-dock-mode').forEach((btn) => {
      btn.onclick = () => {
        const nextMode = btn.dataset.dmode;
        if (onToggleDockMode) onToggleDockMode(nextMode);
        showSavePanel({ onSaveNow, onExport, onImportClick, powerMode, onTogglePower, dockMode: nextMode, onToggleDockMode });
      };
    });
  }

  function renderCityPicker(onSelectCity, onResume, onImportClick) {
    const { CONFIG } = window.TransitSim;
    els.presetCities.innerHTML = CONFIG.TAIWAN_CITIES.map((c) => `
      <button class="city-card" data-id="${c.id}">
        <div class="name">${c.name}</div>
        <div class="desc">${c.subtitle}</div>
      </button>
    `).join('');

    els.presetCities.querySelectorAll('.city-card').forEach((card) => {
      card.onclick = () => {
        const city = CONFIG.TAIWAN_CITIES.find((c) => c.id === card.dataset.id);
        if (city) onSelectCity(city);
      };
    });

    const importModalBtn = document.getElementById('btn-import-save-modal');
    if (importModalBtn && onImportClick) {
      importModalBtn.onclick = onImportClick;
    }

    resumeCallback = onResume;
    const revealResume = () => {
      els.resumeBtn.classList.remove('hidden');
      els.resumeBtn.onclick = onResume;
    };

    if (window.TransitSim.Storage.hasSave()) {
      revealResume();
    } else if (window.TransitSim.Storage.hasSaveAsync) {
      window.TransitSim.Storage.hasSaveAsync().then((exists) => {
        if (exists) revealResume();
      }).catch(() => {});
    }

    const doSearch = async () => {
      const q = els.searchInput.value.trim();
      if (!q) return;
      const mySeq = ++searchSeq;
      els.searchResults.classList.remove('hidden');
      els.searchResults.innerHTML = '<div class="search-item">搜尋台灣地點中...</div>';
      try {
        const url = `https://nominatim.openstreetmap.org/search?format=json&countrycodes=tw&accept-language=zh-TW&limit=5&q=${encodeURIComponent(q)}`;
        const res = await fetch(url);
        const list = await res.json();
        if (mySeq !== searchSeq) return;
        if (!Array.isArray(list) || list.length === 0) {
          els.searchResults.innerHTML = '<div class="search-item">找不到符合的台灣地點，請換個關鍵字。</div>';
          return;
        }
        els.searchResults.innerHTML = list.map((item, idx) => `
          <button class="search-item" data-idx="${idx}">${escapeHtml(item.display_name)}</button>
        `).join('');
        els.searchResults.querySelectorAll('.search-item').forEach((btn) => {
          btn.onclick = () => {
            const picked = list[Number(btn.dataset.idx)];
            onSelectCity({
              id: `custom_${Date.now()}`,
              name: q,
              subtitle: picked.display_name,
              lat: parseFloat(picked.lat),
              lng: parseFloat(picked.lon),
              zoom: 14.3
            });
          };
        });
      } catch {
        if (mySeq !== searchSeq) return;
        els.searchResults.innerHTML = '<div class="search-item">搜尋服務暫時無法連線，請直接選擇下方熱門城市。</div>';
      }
    };

    els.searchBtn.onclick = doSearch;
    els.searchInput.onkeydown = (e) => {
      if (e.key === 'Enter') doSearch();
    };
  }

  return {
    cacheDom,
    showAlert,
    setLoading,
    showGameHud,
    showCityModal,
    updateHud,
    setActiveTool,
    closeInspector,
    showDraftLineInspector,
    showLineInspector,
    showStationInspector,
    showGaragePanel,
    showDepotInspector,
    showFeedbackPanel,
    showRoutesOverview,
    showRoutePreview,
    showFinancePanel,
    showShortcutsPanel,
    showMissionsPanel,
    showUnlockTileInspector,
    showSavePanel,
    renderCityPicker
  };
})();
