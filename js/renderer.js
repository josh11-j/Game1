window.TransitSim = window.TransitSim || {};

window.TransitSim.Renderer = (() => {
  let canvas = null;
  let ctx = null;
  let mapRef = null;
  let animPhase = 0;

  const viewState = {
    tool: 'inspect',
    showDemand: false,
    undergroundView: false,
    selectedStationId: null,
    selectedDepotId: null,
    selectedLineId: null,
    previewLineId: null,
    selectedDemandId: null,
    draftLineType: null,
    draftStationIds: [],
    draftTurnaroundId: null,
    draftColor: '#ef4444',
    hoverRealStopId: null,
    hoverLngLat: null,
    draggingHandle: null, // { lineId, segIdx }
    draggingStation: null, // { stationId, lat, lng, cost, type, snapName }
    lowPower: false
  };

  function isCoarsePointer() {
    return Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  }

  function setLowPowerMode(enabled) {
    viewState.lowPower = Boolean(enabled);
    resize();
  }

  function init(canvasEl, map) {
    canvas = canvasEl;
    ctx = canvas.getContext('2d');
    mapRef = map;
    resize();
  }

  function resize() {
    if (!canvas) return;
    const dpr = viewState.lowPower ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(window.innerWidth * dpr);
    canvas.height = Math.floor(window.innerHeight * dpr);
    canvas.style.width = `${window.innerWidth}px`;
    canvas.style.height = `${window.innerHeight}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function project(lng, lat) {
    if (!mapRef || !Number.isFinite(lng) || !Number.isFinite(lat)) {
      return { x: -99999, y: -99999 };
    }
    return mapRef.project([lng, lat]);
  }

  function sampleSegmentMidpoint(seg) {
    if (!seg || seg.length === 0) return null;
    if (seg.length === 1) return seg[0];
    if (seg.length === 2) {
      return [(seg[0][0] + seg[1][0]) * 0.5, (seg[0][1] + seg[1][1]) * 0.5];
    }
    let total = 0;
    const cum = [0];
    for (let i = 1; i < seg.length; i++) {
      const dx = seg[i][0] - seg[i - 1][0];
      const dy = seg[i][1] - seg[i - 1][1];
      total += Math.hypot(dx, dy);
      cum.push(total);
    }
    const half = total * 0.5;
    for (let i = 1; i < seg.length; i++) {
      if (cum[i] >= half || i === seg.length - 1) {
        const span = cum[i] - cum[i - 1];
        const t = span > 0 ? (half - cum[i - 1]) / span : 0;
        return [
          seg[i - 1][0] + (seg[i][0] - seg[i - 1][0]) * t,
          seg[i - 1][1] + (seg[i][1] - seg[i - 1][1]) * t
        ];
      }
    }
    return seg[Math.floor(seg.length / 2)];
  }

  function getLineHandles(line) {
    if (!line.geometry || !line.geometry.segments) return [];
    const handles = [];
    for (let i = 0; i < line.geometry.segments.length; i++) {
      const seg = line.geometry.segments[i];
      if (!seg || seg.length < 2) continue;
      const hasVia = Boolean(line.segmentVias && line.segmentVias[i] && line.segmentVias[i].length > 0);
      const pt = hasVia
        ? line.segmentVias[i][0]
        : sampleSegmentMidpoint(seg);
      if (!pt) continue;
      const screen = project(pt[0], pt[1]);
      handles.push({
        lineId: line.id,
        segIdx: i,
        lng: pt[0],
        lat: pt[1],
        x: screen.x,
        y: screen.y,
        isCustom: hasVia
      });
    }
    return handles;
  }

  function drawCurvedArrow(x1, y1, x2, y2, color, lineWidth = 2, alpha = 0.7) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const dist = Math.hypot(dx, dy);
    if (dist < 18) return;

    const mx = (x1 + x2) * 0.5;
    const my = (y1 + y2) * 0.5;
    const curve = Math.min(38, dist * 0.16);
    const nx = -dy / dist;
    const ny = dx / dist;
    const cx = mx + nx * curve;
    const cy = my + ny * curve;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.quadraticCurveTo(cx, cy, x2, y2);
    ctx.stroke();

    // Tangent at t = 1 pointing from control point (cx, cy) toward (x2, y2)
    const ang = Math.atan2(y2 - cy, x2 - cx);
    const headLen = Math.max(7, lineWidth * 3.1);
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - headLen * Math.cos(ang - Math.PI / 6), y2 - headLen * Math.sin(ang - Math.PI / 6));
    ctx.lineTo(x2 - headLen * Math.cos(ang + Math.PI / 6), y2 - headLen * Math.sin(ang + Math.PI / 6));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function drawDemandLayer(state) {
    const zoom = mapRef.getZoom();
    const radiusScale = Math.max(22, Math.pow(2, zoom - 12) * 16);
    const kindColor = (kind) => kind === 'residential' ? '#60a5fa' : kind === 'commercial' ? '#fbbf24' : '#c084fc';

    // Special semi-transparent dark mask so demand hotspots stand out cleanly in any tool mode
    if (viewState.showDemand) {
      ctx.save();
      ctx.fillStyle = 'rgba(15, 23, 42, 0.36)';
      ctx.fillRect(0, 0, window.innerWidth, window.innerHeight);
      ctx.restore();
    }

    const nodeById = new Map();
    const visibleNodes = [];
    for (const dn of state.demandNodes) {
      nodeById.set(dn.id, dn);
      const p = project(dn.lng, dn.lat);
      if (p.x < -80 || p.y < -80 || p.x > window.innerWidth + 80 || p.y > window.innerHeight + 80) continue;
      visibleNodes.push({ dn, p });

      const r = radiusScale * (0.8 + dn.weight * 0.25);
      const grad = ctx.createRadialGradient(p.x, p.y, 2, p.x, p.y, r);

      if (dn.kind === 'residential') {
        grad.addColorStop(0, 'rgba(59, 130, 246, 0.35)');
        grad.addColorStop(1, 'rgba(59, 130, 246, 0)');
      } else if (dn.kind === 'commercial') {
        grad.addColorStop(0, 'rgba(245, 158, 11, 0.35)');
        grad.addColorStop(1, 'rgba(245, 158, 11, 0)');
      } else {
        grad.addColorStop(0, 'rgba(168, 85, 247, 0.35)');
        grad.addColorStop(1, 'rgba(168, 85, 247, 0)');
      }

      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      if (zoom >= 12.2 || dn.id === viewState.selectedDemandId) {
        ctx.save();
        ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
        ctx.strokeStyle = kindColor(dn.kind);
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }

    // Demand OD direction arrows
    if (!state.odMap || state.odMap.size === 0) return;

    if (viewState.selectedDemandId) {
      const origin = nodeById.get(viewState.selectedDemandId);
      const targets = origin ? (state.odMap.get(origin.id) || []) : [];
      if (origin && targets.length > 0) {
        const op = project(origin.lng, origin.lat);
        const maxScore = Math.max(1, ...targets.map((t) => t.score || 1));
        const col = kindColor(origin.kind);

        for (const t of targets) {
          const dest = nodeById.get(t.toId);
          if (!dest) continue;
          const dp = project(dest.lng, dest.lat);
          const ratio = Math.max(0.25, Math.min(1, (t.score || 1) / maxScore));
          drawCurvedArrow(op.x, op.y, dp.x, dp.y, col, 1.8 + ratio * 2.4, 0.55 + ratio * 0.4);

          ctx.save();
          ctx.fillStyle = kindColor(dest.kind);
          ctx.beginPath();
          ctx.arc(dp.x, dp.y, 5, 0, Math.PI * 2);
          ctx.fill();
          if (dest.label) {
            ctx.font = '600 10.5px sans-serif';
            const tw = ctx.measureText(dest.label).width;
            ctx.fillStyle = 'rgba(10, 14, 22, 0.86)';
            ctx.beginPath();
            ctx.roundRect(dp.x - tw / 2 - 5, dp.y + 8, tw + 10, 16, 5);
            ctx.fill();
            ctx.fillStyle = '#e2e8f0';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(dest.label, dp.x, dp.y + 16);
          }
          ctx.restore();
        }

        // Highlight selected origin node on top
        ctx.save();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.arc(op.x, op.y, 8, 0, Math.PI * 2);
        ctx.stroke();
        if (origin.label) {
          ctx.font = '700 11px sans-serif';
          const tw = ctx.measureText(origin.label).width;
          ctx.fillStyle = 'rgba(10, 14, 22, 0.92)';
          ctx.strokeStyle = col;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.roundRect(op.x - tw / 2 - 6, op.y - 29, tw + 12, 18, 6);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#f8fafc';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(origin.label, op.x, op.y - 20);
        }
        ctx.restore();
      }
      return;
    }

    // Overview mode: draw top outgoing OD flow arrow for visible demand nodes
    if (viewState.showDemand && !viewState.lowPower) {
      let drawn = 0;
      const cap = 35;
      const sortedNodes = [...visibleNodes].sort((a, b) => (b.dn.weight || 0) - (a.dn.weight || 0));
      for (const { dn, p } of sortedNodes) {
        if (drawn >= cap) break;
        const targets = state.odMap.get(dn.id);
        if (!targets || targets.length === 0) continue;
        const best = targets[0];
        const dest = nodeById.get(best.toId);
        if (!dest) continue;
        const dp = project(dest.lng, dest.lat);
        if (Math.hypot(dp.x - p.x, dp.y - p.y) < 35) continue;
        drawCurvedArrow(p.x, p.y, dp.x, dp.y, kindColor(dn.kind), 1.8, 0.48);
        drawn++;
      }
    }
  }

  function drawRealStopGhosts(state) {
    const targetType =
      viewState.tool === 'place-bus-stop' ? 'bus' :
      viewState.tool === 'place-tram-stop' ? 'bus' :
      viewState.tool === 'place-metro-stop' ? 'metro' : null;
    if (!targetType) return;

    const zoom = mapRef.getZoom();
    const b = mapRef.getBounds();
    const minLng = b.getWest() - 0.004, maxLng = b.getEast() + 0.004;
    const minLat = b.getSouth() - 0.004, maxLat = b.getNorth() + 0.004;
    let labelCount = 0;
    let hoveredStop = null;

    for (const rs of state.realStops) {
      if (rs.type !== targetType || rs.builtStationId) continue;
      if (rs.lng < minLng || rs.lng > maxLng || rs.lat < minLat || rs.lat > maxLat) continue;
      const p = project(rs.lng, rs.lat);
      if (p.x < -40 || p.y < -40 || p.x > window.innerWidth + 40 || p.y > window.innerHeight + 40) continue;

      if (rs.id === viewState.hoverRealStopId) {
        hoveredStop = { rs, p };
        continue;
      }

      ctx.save();
      ctx.fillStyle = rs.type === 'metro' ? 'rgba(167, 139, 250, 0.22)' : 'rgba(56, 189, 248, 0.22)';
      ctx.strokeStyle = rs.type === 'metro' ? 'rgba(167, 139, 250, 0.78)' : 'rgba(56, 189, 248, 0.75)';
      ctx.lineWidth = 1.8;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.arc(p.x, p.y, 8.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      const ghostLabelCap = viewState.lowPower ? 15 : 35;
      const showLabel = (rs.type === 'metro' ? zoom >= 13.0 : zoom >= 13.8) && labelCount < ghostLabelCap;
      if (showLabel) {
        labelCount++;
        ctx.setLineDash([]);
        ctx.font = '600 11px sans-serif';
        const tw = ctx.measureText(rs.name).width;
        ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
        ctx.beginPath();
        ctx.roundRect(p.x - tw / 2 - 5, p.y - 25, tw + 10, 17, 5);
        ctx.fill();
        ctx.fillStyle = '#e0f2fe';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(rs.name, p.x, p.y - 16.5);
      }
      ctx.restore();
    }

    // Draw hovered snap target on top with high-contrast glow ring & label
    if (hoveredStop) {
      const { rs, p } = hoveredStop;
      const accent = rs.type === 'metro' ? '#c4b5fd' : '#38bdf8';
      ctx.save();
      ctx.strokeStyle = accent;
      if (!viewState.lowPower) {
        ctx.shadowColor = accent;
        ctx.shadowBlur = 12;
      }
      ctx.lineWidth = 2.8;
      ctx.fillStyle = rs.type === 'metro' ? 'rgba(167, 139, 250, 0.35)' : 'rgba(56, 189, 248, 0.35)';
      ctx.beginPath();
      ctx.arc(p.x, p.y, 12.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.shadowBlur = 0;
      const text = `🧲 吸附：${rs.name}`;
      ctx.font = '700 11.5px sans-serif';
      const tw = ctx.measureText(text).width;
      ctx.fillStyle = 'rgba(10, 14, 22, 0.92)';
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.roundRect(p.x - tw / 2 - 7, p.y - 34, tw + 14, 20, 6);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#f8fafc';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, p.x, p.y - 24);
      ctx.restore();
    }
  }

  function drawLines(state) {
    const previewId = viewState.previewLineId;
    for (const line of state.lines) {
      if (!line.geometry || !line.geometry.fullPolyline || line.geometry.fullPolyline.length < 2) continue;
      const isSelected = line.id === viewState.selectedLineId;
      const isPreview = previewId && line.id === previewId;
      const isDimmed = (previewId && line.id !== previewId) || (viewState.undergroundView && line.type !== 'metro');
      const pts = line.geometry.fullPolyline.map(([lng, lat]) => project(lng, lat));

      ctx.save();
      ctx.globalAlpha = isDimmed ? 0.14 : 1.0;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // Dark casing
      const baseW = line.type === 'metro' ? 6 : 4;
      ctx.strokeStyle = 'rgba(11, 14, 20, 0.85)';
      ctx.lineWidth = baseW + 3;
      ctx.beginPath();
      pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.stroke();

      // Subtle glow pass only when selected or previewed
      if ((isSelected || isPreview) && !viewState.lowPower) {
        ctx.save();
        ctx.globalAlpha = isDimmed ? 0.1 : 0.35;
        ctx.strokeStyle = line.color;
        ctx.lineWidth = baseW + 6;
        ctx.shadowBlur = 8;
        ctx.shadowColor = line.color;
        ctx.beginPath();
        pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
        ctx.stroke();
        ctx.restore();
      }

      // Main colored line
      ctx.strokeStyle = line.color;
      ctx.lineWidth = baseW + (isPreview ? 1.5 : 0);
      if (line.type === 'metro') ctx.setLineDash([]);
      ctx.beginPath();
      pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.stroke();

      // Non-loop lines only: draw dashed strokes ONLY on segments where return path diverges (> 22m) from forward
      const isLoop = window.TransitSim.Simulation && window.TransitSim.Simulation.isLoopLine(line);
      if (!isLoop && line.geometry.returnGeom && line.geometry.returnGeom.fullPolyline && line.geometry.returnGeom.fullPolyline.length >= 2) {
        const retPoly = line.geometry.returnGeom.fullPolyline;
        const fwdPoly = line.geometry.fullPolyline;
        const { Router } = window.TransitSim;
        if (Router) {
          const stepFwd = fwdPoly.length <= 250 ? 1 : Math.floor(fwdPoly.length / 250);
          const isDiv = retPoly.map((rp) => {
            let minD = Infinity;
            for (let i = 0; i < fwdPoly.length; i += stepFwd) {
              const d = Router.haversineMeters(rp[1], rp[0], fwdPoly[i][1], fwdPoly[i][0]);
              if (d < minD) minD = d;
              if (minD <= 22) return false;
            }
            return minD > 22;
          });

          ctx.strokeStyle = line.color;
          ctx.lineWidth = 2.6;
          ctx.setLineDash([6, 4]);
          let run = [];
          const flushRun = () => {
            if (run.length >= 2) {
              ctx.beginPath();
              run.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
              ctx.stroke();
            }
            run = [];
          };
          for (let i = 0; i < retPoly.length; i++) {
            const nearDiv = isDiv[i] || (i > 0 && isDiv[i - 1]) || (i + 1 < retPoly.length && isDiv[i + 1]);
            if (nearDiv) {
              run.push(project(retPoly[i][0], retPoly[i][1]));
            } else if (run.length > 0) {
              flushRun();
            }
          }
          flushRun();
          ctx.setLineDash([]);
        }
      }
      ctx.restore();
    }

    // Draft line preview
    if (viewState.draftStationIds.length > 0) {
      const pts = viewState.draftStationIds
        .map((id) => state.stations.find((s) => s.id === id))
        .filter(Boolean)
        .map((s) => project(s.lng, s.lat));

      if (pts.length >= 2) {
        ctx.save();
        ctx.strokeStyle = viewState.draftColor;
        ctx.lineWidth = 4;
        ctx.setLineDash([8, 6]);
        ctx.beginPath();
        pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  function getFocusStationType(state) {
    if (viewState.undergroundView) return 'metro';
    const tool = viewState.tool;
    if (tool === 'draw-bus-line') return 'bus';
    if (tool === 'draw-tram-line') return 'tram';
    if (tool === 'draw-metro-line') return 'metro';
    if ((tool === 'append-line-stop' || tool === 'insert-line-stop') && viewState.appendLineId) {
      const ln = state.lines.find((l) => l.id === viewState.appendLineId);
      if (ln) return ln.type;
    }
    if (tool === 'connect-depot' && viewState.connectDepotId) {
      const dp = (state.depots || []).find((d) => d.id === viewState.connectDepotId);
      if (dp) return dp.type;
    }
    return null;
  }

  function drawStations(state) {
    const zoom = mapRef.getZoom();
    const b = mapRef.getBounds();
    const minLng = b.getWest() - 0.005, maxLng = b.getEast() + 0.005;
    const minLat = b.getSouth() - 0.005, maxLat = b.getNorth() + 0.005;
    const activeIds = state.activeStationIds || new Set();
    const focusType = getFocusStationType(state);
    const isDrawingBus = focusType === 'bus' || viewState.tool === 'place-bus-stop' || viewState.tool === 'place-tram-stop';
    const previewLine = viewState.previewLineId
      ? state.lines.find((l) => l.id === viewState.previewLineId)
      : null;
    let labelCount = 0;

    const bgStations = [];
    const fgStations = [];
    for (const st of state.stations) {
      if (st.lng < minLng || st.lng > maxLng || st.lat < minLat || st.lat > maxLat) continue;
      const isSelected = st.id === viewState.selectedStationId || viewState.draftStationIds.includes(st.id);
      const isActive = activeIds.has(st.id);
      if (st.type === 'bus' && !isActive && !isSelected && zoom < (isDrawingBus ? 12.8 : 13.5)) continue;
      if (focusType && st.type !== focusType) {
        bgStations.push({ st, isSelected, isActive });
      } else {
        fgStations.push({ st, isSelected, isActive });
      }
    }

    const orderedStations = bgStations.concat(fgStations);
    for (const { st, isSelected, isActive } of orderedStations) {
      const p = project(st.lng, st.lat);

      const previewIdx = previewLine ? previewLine.stationIds.indexOf(st.id) : -1;
      const isPreviewDimmed = Boolean(previewLine) && previewIdx === -1;
      const isTypeDimmed = Boolean(focusType) && st.type !== focusType;
      const isDimmed = isPreviewDimmed || isTypeDimmed;
      const r = st.type === 'metro' ? 9 : st.type === 'tram' ? 8 : 7;

      // Overcrowding pulsing rose halo
      if (st.waiting.length > 45 && !isDimmed) {
        const pulse = 0.5 + 0.5 * Math.sin(animPhase * 4.5);
        ctx.save();
        ctx.strokeStyle = `rgba(244, 63, 94, ${0.45 + pulse * 0.45})`;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r + 5 + pulse * 4, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Walking radius preview when selected
      if (isSelected && !isDimmed) {
        ctx.save();
        ctx.fillStyle = 'rgba(56, 189, 248, 0.12)';
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(24, Math.pow(2, zoom - 13) * 28), 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();

        // Crisp outer selection ring
        ctx.save();
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r + 5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      ctx.save();
      ctx.globalAlpha = isPreviewDimmed ? 0.2 : isTypeDimmed ? 0.32 : 1.0;
      ctx.fillStyle = '#0F141D';
      ctx.strokeStyle = previewIdx !== -1 ? previewLine.color : isSelected ? '#FFFFFF' : st.type === 'metro' ? '#A78BFA' : st.type === 'tram' ? '#2DD4BF' : '#38BDF8';
      ctx.lineWidth = (isSelected || previewIdx !== -1) ? 3.5 : 2.5;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      if (st.type === 'metro' || st.type === 'tram') {
        ctx.fillStyle = st.type === 'metro' ? '#A78BFA' : '#2DD4BF';
        ctx.font = 'bold 9px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(st.type === 'metro' ? 'M' : 'T', p.x, p.y + 0.5);
      }

      // Preview stop sequence badge (1, 2, 3...)
      if (previewIdx !== -1) {
        ctx.fillStyle = previewLine.color;
        ctx.beginPath();
        ctx.arc(p.x - r - 3, p.y - r - 3, 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 10px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(previewIdx + 1), p.x - r - 3, p.y - r - 2.5);
      }

      // Waiting badge
      if (st.waiting.length > 0 && !isDimmed) {
        ctx.fillStyle = st.waiting.length > 35 ? '#F43F5E' : '#F59E0B';
        ctx.beginPath();
        ctx.arc(p.x + r, p.y - r, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#FFFFFF';
        ctx.font = 'bold 9px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(Math.min(99, st.waiting.length), p.x + r, p.y - r + 0.5);
      }

      // Station label (cached text width + rounded pill + max 45 labels/frame)
      const stationLabelCap = viewState.lowPower ? 20 : 45;
      const isPriorityLabel = isSelected || previewIdx !== -1 || isActive || st.type !== 'bus';
      const showLabel = !isDimmed && (isPriorityLabel ? (isSelected || previewIdx !== -1 || (st.type !== 'bus' && zoom >= 12.6) || (isActive && zoom >= 13.0)) : (zoom >= 14.5)) && (isSelected || previewIdx !== -1 || labelCount < stationLabelCap);
      if (showLabel) {
        labelCount++;
        ctx.font = '600 11px sans-serif';
        if (st._tw === undefined || st._twName !== st.name) {
          st._tw = ctx.measureText(st.name).width;
          st._twName = st.name;
        }
        const tw = st._tw;
        ctx.fillStyle = 'rgba(10, 14, 22, 0.78)';
        ctx.beginPath();
        ctx.roundRect(p.x - tw / 2 - 5, p.y + r + 4, tw + 10, 16, 6);
        ctx.fill();
        ctx.fillStyle = '#E6EDF7';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(st.name, p.x, p.y + r + 6);
      }
      ctx.restore();
    }
  }

  function drawDepots(state) {
    if (!state.depots || state.depots.length === 0) return;
    const { Depot } = window.TransitSim;

    // Draw rail yard connector tracks beneath depot icons
    for (const d of state.depots) {
      if (!Array.isArray(d.connectors) || d.connectors.length === 0) continue;
      const isDimmed = viewState.undergroundView && d.type !== 'metro';
      const accent = d.type === 'metro' ? '#a855f7' : '#14b8a6';
      for (const conn of d.connectors) {
        if (!conn.polyline || conn.polyline.length < 2) continue;
        const pts = conn.polyline.map(([lng, lat]) => project(lng, lat));
        ctx.save();
        ctx.globalAlpha = isDimmed ? 0.16 : 0.92;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.72)';
        ctx.lineWidth = 6.5;
        ctx.beginPath();
        pts.forEach((pt, idx) => (idx === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)));
        ctx.stroke();

        ctx.strokeStyle = accent;
        ctx.lineWidth = 3;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        pts.forEach((pt, idx) => (idx === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)));
        ctx.stroke();
        ctx.restore();
      }
    }

    for (const d of state.depots) {
      const p = project(d.lng, d.lat);
      if (p.x < -50 || p.y < -50 || p.x > window.innerWidth + 50 || p.y > window.innerHeight + 50) continue;
      const isSelected = d.id === viewState.selectedDepotId;
      const isDimmed = viewState.undergroundView && d.type !== 'metro';
      const used = Depot.getDepotUsedCount(state, d.id);
      const spec = Depot.getDepotLevelSpec(d);
      const accent = d.type === 'metro' ? '#A78BFA' : d.type === 'tram' ? '#2DD4BF' : '#38BDF8';
      const emoji = d.type === 'metro' ? '🚇' : d.type === 'tram' ? '🚋' : '🏭';

      ctx.save();
      ctx.globalAlpha = isDimmed ? 0.18 : 1.0;
      ctx.fillStyle = 'rgba(17, 24, 39, 0.92)';
      ctx.strokeStyle = isSelected ? '#FFFFFF' : accent;
      ctx.lineWidth = isSelected ? 3 : 2;
      ctx.beginPath();
      ctx.roundRect(p.x - 13, p.y - 13, 26, 26, 6);
      ctx.fill();
      ctx.stroke();

      ctx.font = '13px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(emoji, p.x, p.y + 0.5);

      // Capacity badge
      const badge = `L${spec.level} ${used}/${spec.cap}`;
      ctx.font = 'bold 9px sans-serif';
      const tw = ctx.measureText(badge).width;
      ctx.fillStyle = used >= spec.cap ? '#dc2626' : accent;
      ctx.fillRect(p.x - tw / 2 - 4, p.y + 15, tw + 8, 13);
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(badge, p.x, p.y + 17);
      ctx.restore();
    }
  }

  function drawVehicles(state) {
    const zoom = mapRef.getZoom();
    if (zoom < 11.8) return; // LOD: hide tiny vehicles when zoomed far out
    const { Fleet } = window.TransitSim;

    for (const v of state.vehicles) {
      if (v.status === 'parked' || v.lat === undefined || v.lng === undefined) continue;
      const line = v.lineId ? state.lines.find((l) => l.id === v.lineId) : null;
      const isDeadhead = v.status === 'pulling-out' || v.status === 'pulling-in';

      // Draw faint dashed deadhead connector for pulling-out/in vehicles
      if (isDeadhead && v.deadhead && v.deadhead.polyline && v.deadhead.polyline.length >= 2) {
        const dPts = v.deadhead.polyline.map(([lng, lat]) => project(lng, lat));
        ctx.save();
        ctx.globalAlpha = (viewState.undergroundView && v.type !== 'metro') ? 0.1 : 0.48;
        ctx.strokeStyle = v.status === 'pulling-out' ? 'rgba(125, 211, 252, 0.45)' : 'rgba(148, 163, 184, 0.35)';
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        dPts.forEach((pt, idx) => (idx === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)));
        ctx.stroke();
        ctx.restore();
      }

      const p = project(v.lng, v.lat);
      if (p.x < -40 || p.y < -40 || p.x > window.innerWidth + 40 || p.y > window.innerHeight + 40) continue;

      const model = Fleet.getModel(v.modelId, v.type);
      const colors = Fleet.getVehicleLiveryColors(v, line);
      const ls = model.lengthScale || 1.0;

      ctx.save();
      let alpha = 1.0;
      if (viewState.previewLineId && v.lineId !== viewState.previewLineId) alpha = 0.15;
      if (viewState.undergroundView && v.type !== 'metro') alpha = 0.14;
      if (isDeadhead) alpha *= 0.72;
      ctx.globalAlpha = alpha;
      if (zoom >= 14 && !viewState.lowPower) {
        ctx.shadowBlur = 6;
        ctx.shadowColor = colors.primary;
      }

      ctx.translate(p.x, p.y);
      const angle = v.bearing || 0;
      const dirAngle = (v.direction === -1 && !v.usingReturnGeom && !isDeadhead) ? angle + Math.PI : angle;
      ctx.rotate(dirAngle);

      if (v.type === 'bus') {
        const h = Math.round(20 * ls);
        const w = model.doubleDecker ? 12 : 11;
        ctx.fillStyle = colors.primary;
        ctx.strokeStyle = '#0B0E14';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.roundRect(-w / 2, -h / 2, w, h, 3);
        ctx.fill();
        ctx.stroke();

        // Livery stripe
        ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
        ctx.fillRect(-w / 2 + 1, -2, w - 2, 4);

        // Articulated bellows joint
        if (model.articulated) {
          ctx.fillStyle = '#0B0E14';
          ctx.fillRect(-w / 2 + 0.5, -1, w - 1, 2.5);
        }
        // Double-decker roof highlight
        if (model.doubleDecker) {
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
          ctx.lineWidth = 1;
          ctx.strokeRect(-w / 2 + 2.5, -h / 2 + 6, w - 5, h - 9);
        }

        // Front windshield
        ctx.fillStyle = '#0B0E14';
        ctx.fillRect(-w / 2 + 1.5, -h / 2 + 1.5, w - 3, 3.5);
      } else if (v.type === 'tram') {
        const cars = model.articulated ? 3 : 2;
        const carLen = 9;
        const startY = -((cars - 1) * (carLen + 2)) / 2;
        for (let car = 0; car < cars; car++) {
          const cy = startY + car * (carLen + 2);
          ctx.fillStyle = colors.primary;
          ctx.strokeStyle = '#0B0E14';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.roundRect(-4.5, cy - carLen / 2, 9, carLen, 2);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
          ctx.fillRect(-3.5, cy - 1, 7, 2);
        }
      } else {
        const cars = model.articulated ? 4 : 3;
        const carLen = 9.5;
        const startY = -((cars - 1) * (carLen + 1.5)) / 2;
        for (let car = 0; car < cars; car++) {
          const cy = startY + car * (carLen + 1.5);
          ctx.fillStyle = colors.primary;
          ctx.strokeStyle = '#0B0E14';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.roundRect(-5, cy - carLen / 2, 10, carLen, 2);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
          ctx.fillRect(-4, cy - 1, 8, 2);
        }
      }

      if (isDeadhead) {
        ctx.rotate(-dirAngle);
        ctx.fillStyle = '#0f172a';
        ctx.font = 'bold 9px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('空', 0, -14);
      }

      ctx.restore();
    }
  }

  function metersToPixels(lat, lng, meters) {
    const dLat = meters / 111320;
    const p1 = project(lng, lat);
    const p2 = project(lng, lat + dLat);
    return Math.max(12, Math.abs(p1.y - p2.y));
  }

  function drawTransferCircle(lat, lng, state, excludeStationId = null) {
    const p = project(lng, lat);
    if (p.x < -250 || p.y < -250 || p.x > window.innerWidth + 250 || p.y > window.innerHeight + 250) return;
    const radPx = metersToPixels(lat, lng, 250);
    const { haversineMeters } = window.TransitSim.Router;

    ctx.save();
    ctx.fillStyle = 'rgba(20, 184, 166, 0.11)';
    ctx.strokeStyle = 'rgba(20, 184, 166, 0.78)';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.arc(p.x, p.y, radPx, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Label 250m ring
    ctx.setLineDash([]);
    ctx.font = '600 10px sans-serif';
    ctx.fillStyle = '#5eead4';
    ctx.textAlign = 'center';
    ctx.fillText('換乘 250m', p.x, p.y - radPx - 4);

    // Draw connector lines to reachable transfer partners within 250m
    for (const st of state.stations) {
      if (st.id === excludeStationId) continue;
      if (Math.abs(st.lat - lat) > 0.003 || Math.abs(st.lng - lng) > 0.003) continue;
      if (haversineMeters(lat, lng, st.lat, st.lng) <= 250) {
        const sp = project(st.lng, st.lat);
        ctx.strokeStyle = 'rgba(94, 234, 212, 0.85)';
        ctx.lineWidth = 1.8;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(sp.x, sp.y);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  function drawTransferOverlays(state) {
    const isPlacing = viewState.tool === 'place-bus-stop' || viewState.tool === 'place-tram-stop' || viewState.tool === 'place-metro-stop';
    if (isPlacing) {
      let targetLatLng = viewState.hoverLngLat;
      if (viewState.hoverRealStopId) {
        const rs = state.realStops.find((r) => r.id === viewState.hoverRealStopId);
        if (rs) targetLatLng = { lat: rs.lat, lng: rs.lng };
      }
      if (targetLatLng) {
        drawTransferCircle(targetLatLng.lat, targetLatLng.lng, state);
      }
    }

    if (viewState.selectedStationId) {
      const st = state.stations.find((s) => s.id === viewState.selectedStationId);
      if (st) drawTransferCircle(st.lat, st.lng, state, st.id);
    }

    // Show 250m transfer circles on all stations selected while building or editing a route
    if (viewState.draftStationIds && viewState.draftStationIds.length > 0) {
      for (const sid of viewState.draftStationIds) {
        const st = state.stations.find((s) => s.id === sid);
        if (st) drawTransferCircle(st.lat, st.lng, state, st.id);
      }
    } else if ((viewState.tool === 'append-line-stop' || viewState.tool === 'insert-line-stop') && viewState.appendLineId) {
      const ln = state.lines.find((l) => l.id === viewState.appendLineId);
      if (ln) {
        for (const sid of ln.stationIds) {
          const st = state.stations.find((s) => s.id === sid);
          if (st) drawTransferCircle(st.lat, st.lng, state, st.id);
        }
      }
    }
  }

  function drawSelectedLineHandles(state) {
    if (!viewState.selectedLineId) return;
    const line = state.lines.find((l) => l.id === viewState.selectedLineId);
    if (!line) return;
    const handles = getLineHandles(line);
    for (const h of handles) {
      const isDragging = Boolean(
        viewState.draggingHandle &&
        viewState.draggingHandle.lineId === h.lineId &&
        viewState.draggingHandle.segIdx === h.segIdx
      );
      ctx.save();
      if (isDragging) {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(h.x, h.y, 13, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (!viewState.lowPower) {
        ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
        ctx.shadowBlur = 8;
        ctx.shadowOffsetY = 2;
      }
      ctx.fillStyle = h.isCustom || isDragging ? '#ffffff' : 'rgba(255, 255, 255, 0.94)';
      ctx.strokeStyle = line.color;
      ctx.lineWidth = isDragging ? 3.5 : 3;
      ctx.beginPath();
      ctx.arc(h.x, h.y, isDragging ? 9.5 : (h.isCustom ? 8.5 : 8), 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
      if (!h.isCustom && !isDragging) {
        ctx.fillStyle = line.color;
        ctx.font = 'bold 12px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('+', h.x, h.y + 0.5);
      }
      ctx.restore();
    }
  }

  function hasDivergentReturn(line) {
    const { Router } = window.TransitSim;
    const fwd = line.geometry && line.geometry.fullPolyline;
    const ret = line.geometry && line.geometry.returnGeom && line.geometry.returnGeom.fullPolyline;
    if (!Router || !fwd || !ret || fwd.length < 2 || ret.length < 2) return false;
    const samples = [0.25, 0.5, 0.75];
    for (const frac of samples) {
      const rp = ret[Math.min(ret.length - 1, Math.floor(frac * (ret.length - 1)))];
      let minD = Infinity;
      const step = Math.max(1, Math.floor(fwd.length / 40));
      for (let i = 0; i < fwd.length; i += step) {
        const d = Router.haversineMeters(rp[1], rp[0], fwd[i][1], fwd[i][0]);
        if (d < minD) minD = d;
        if (minD <= 25) break;
      }
      if (minD > 25) return true;
    }
    return false;
  }

  function drawCostBadge(x, y, text, accent = '#38bdf8') {
    ctx.save();
    ctx.font = '700 11.5px sans-serif';
    const tw = ctx.measureText(text).width;
    const bx = x - tw / 2 - 8;
    const by = y - 34;
    ctx.fillStyle = 'rgba(10, 14, 22, 0.92)';
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.roundRect(bx, by, tw + 16, 21, 7);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, by + 10.5);
    ctx.restore();
  }

  function drawPlacementPreviews(state) {
    const { CONFIG, Depot, Router } = window.TransitSim;

    // Dragging an existing station to relocate
    if (viewState.draggingStation) {
      const ds = viewState.draggingStation;
      const p = project(ds.lng, ds.lat);
      const { Simulation } = window.TransitSim;
      const unlocked = !Simulation || !Simulation.isLatLngUnlocked || Simulation.isLatLngUnlocked(ds.lat, ds.lng);
      drawTransferCircle(ds.lat, ds.lng, state, ds.stationId);
      ctx.save();
      const ringColor = !unlocked ? '#f87171' : (ds.snapName ? '#38bdf8' : '#fbbf24');
      ctx.strokeStyle = ringColor;
      ctx.fillStyle = !unlocked
        ? 'rgba(248, 113, 113, 0.25)'
        : (ds.snapName ? 'rgba(56, 189, 248, 0.3)' : 'rgba(251, 191, 36, 0.25)');
      ctx.lineWidth = 2.6;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(p.x, p.y, 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      const costText = ds.cost > 0 ? `-$${ds.cost.toLocaleString()}` : '免費';
      const label = !unlocked
        ? '🚫 請先解鎖此區塊'
        : (ds.snapName ? `🧲 吸附 ${ds.snapName} (${costText})` : `搬遷站點 (${costText})`);
      drawCostBadge(p.x, p.y - 6, label, ringColor);
      return;
    }

    if (!viewState.hoverLngLat) return;
    const { lat, lng } = viewState.hoverLngLat;
    const p = project(lng, lat);

    if (viewState.tool === 'place-bus-stop' || viewState.tool === 'place-tram-stop' || viewState.tool === 'place-metro-stop') {
      const type = viewState.tool === 'place-metro-stop' ? 'metro' : viewState.tool === 'place-tram-stop' ? 'tram' : 'bus';
      const rawCost = type === 'metro' ? CONFIG.COSTS.metroStop : type === 'tram' ? CONFIG.COSTS.tramStop : CONFIG.COSTS.busStop;
      const cost = state.sandboxMode ? 0 : rawCost;
      const name = type === 'metro' ? '地鐵站' : type === 'tram' ? '輕軌站' : '公車站';
      drawCostBadge(p.x, p.y - 16, `建造${name} ${cost > 0 ? '-$' + cost.toLocaleString() : '免費'}`, type === 'metro' ? '#c4b5fd' : type === 'tram' ? '#2dd4bf' : '#38bdf8');
    } else if (viewState.tool === 'place-bus-depot' || viewState.tool === 'place-tram-depot' || viewState.tool === 'place-metro-depot') {
      const type = viewState.tool === 'place-metro-depot' ? 'metro' : viewState.tool === 'place-tram-depot' ? 'tram' : 'bus';
      const spec = Depot.getDepotSpec(type);
      const cost = state.sandboxMode ? 0 : spec.buildCost;
      drawCostBadge(p.x, p.y - 8, `建造${spec.name} ${cost > 0 ? '-$' + cost.toLocaleString() : '免費'}`, '#38bdf8');
    } else if (viewState.tool === 'connect-depot' && viewState.connectDepotId) {
      const dp = (state.depots || []).find((d) => d.id === viewState.connectDepotId);
      if (dp) {
        const dist = Router.haversineMeters(dp.lat, dp.lng, lat, lng);
        const perKm = dp.type === 'metro' ? (CONFIG.COSTS.metroTunnelPerKm || 95000) : (CONFIG.COSTS.tramTrackPerKm || 28000);
        const cost = state.sandboxMode ? 0 : Math.round((dist / 1000) * perKm);
        drawCostBadge(p.x, p.y - 8, `聯絡軌預估 ${cost > 0 ? '-$' + cost.toLocaleString() : '免費'}`, '#a78bfa');
      }
    }
  }

  function render(state, dtSec) {
    if (!ctx || !mapRef) return;
    animPhase += dtSec;
    const W = window.innerWidth;
    const H = window.innerHeight;
    ctx.clearRect(0, 0, W, H);

    // Subtle ambient vignette for Liquid Glass depth & refraction (skipped in low-power mode)
    if (!viewState.lowPower) {
      const vig = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.75);
      vig.addColorStop(0, 'rgba(5, 7, 11, 0)');
      vig.addColorStop(1, 'rgba(5, 7, 11, 0.35)');
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, W, H);
    }

    if (viewState.undergroundView) {
      ctx.save();
      ctx.fillStyle = 'rgba(7, 10, 16, 0.45)';
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }

    if (viewState.showDemand || viewState.selectedDemandId) {
      drawDemandLayer(state);
    }
    drawTransferOverlays(state);
    drawLines(state);
    drawRealStopGhosts(state);
    drawDepots(state);
    drawStations(state);
    drawVehicles(state);
    drawSelectedLineHandles(state);
    drawPlacementPreviews(state);
  }

  // Hit-testing helpers (wider radii on coarse touch screens)
  function hitTestHandle(state, x, y) {
    if (!viewState.selectedLineId) return null;
    const line = state.lines.find((l) => l.id === viewState.selectedLineId);
    if (!line) return null;
    const handles = getLineHandles(line);
    let best = null;
    let bestDist = isCoarsePointer() ? 30 : 20;
    for (const h of handles) {
      const d = Math.hypot(h.x - x, h.y - y);
      if (d <= bestDist) {
        best = h;
        bestDist = d;
      }
    }
    return best;
  }

  function hitTestStation(state, x, y, preferredType = null) {
    const b = mapRef.getBounds();
    const minLng = b.getWest() - 0.003, maxLng = b.getEast() + 0.003;
    const minLat = b.getSouth() - 0.003, maxLat = b.getNorth() + 0.003;
    const coarse = isCoarsePointer();

    let bestPreferred = null;
    let bestPreferredDist = coarse ? 28 : 18;
    let bestFallback = null;
    let bestFallbackDist = coarse ? 24 : 16;

    for (let i = state.stations.length - 1; i >= 0; i--) {
      const st = state.stations[i];
      if (st.lng < minLng || st.lng > maxLng || st.lat < minLat || st.lat > maxLat) continue;
      const p = project(st.lng, st.lat);
      const d = Math.hypot(p.x - x, p.y - y);
      if (preferredType && st.type === preferredType) {
        if (d <= bestPreferredDist) {
          bestPreferred = st;
          bestPreferredDist = d;
        }
      } else if (d <= bestFallbackDist) {
        bestFallback = st;
        bestFallbackDist = d;
      }
    }
    return bestPreferred || bestFallback;
  }

  function hitTestRealStop(state, x, y, type, options = {}) {
    const includeBuilt = Boolean(options.includeBuilt);
    const radius = options.radius || (isCoarsePointer() ? 32 : 26);
    const b = mapRef.getBounds();
    const minLng = b.getWest() - 0.004, maxLng = b.getEast() + 0.004;
    const minLat = b.getSouth() - 0.004, maxLat = b.getNorth() + 0.004;

    let best = null;
    let bestDist = radius;
    for (const rs of state.realStops) {
      if (rs.type !== type) continue;
      if (!includeBuilt && rs.builtStationId) continue;
      if (rs.lng < minLng || rs.lng > maxLng || rs.lat < minLat || rs.lat > maxLat) continue;
      const p = project(rs.lng, rs.lat);
      const d = Math.hypot(p.x - x, p.y - y);
      if (d <= bestDist) {
        best = rs;
        bestDist = d;
      }
    }
    return best;
  }

  function hitTestDemandNode(state, x, y) {
    if (!viewState.showDemand || !mapRef || mapRef.getZoom() < 12.2) return null;
    const b = mapRef.getBounds();
    const minLng = b.getWest() - 0.004;
    const maxLng = b.getEast() + 0.004;
    const minLat = b.getSouth() - 0.004;
    const maxLat = b.getNorth() + 0.004;
    const rad = isCoarsePointer() ? 28 : 20;
    let best = null;
    let bestDist = rad;
    for (const dn of state.demandNodes) {
      if (dn.lng < minLng || dn.lng > maxLng || dn.lat < minLat || dn.lat > maxLat) continue;
      const p = project(dn.lng, dn.lat);
      const d = Math.hypot(p.x - x, p.y - y);
      if (d <= bestDist) {
        best = dn;
        bestDist = d;
      }
    }
    return best;
  }

  function hitTestDepot(state, x, y) {
    const depots = state.depots || [];
    const rad = isCoarsePointer() ? 26 : 18;
    let bestPref = null;
    for (let i = depots.length - 1; i >= 0; i--) {
      const d = depots[i];
      const p = project(d.lng, d.lat);
      if (Math.hypot(p.x - x, p.y - y) <= rad) {
        if (viewState.undergroundView && d.type !== 'metro') {
          if (!bestPref) bestPref = d;
          continue;
        }
        return d;
      }
    }
    return bestPref;
  }

  function hitTestLine(state, x, y) {
    let fallback = null;
    const rad = isCoarsePointer() ? 18 : 12;
    for (const line of state.lines) {
      if (!line.geometry || !line.geometry.fullPolyline) continue;
      const pts = line.geometry.fullPolyline.map(([lng, lat]) => project(lng, lat));
      for (let i = 0; i < pts.length - 1; i++) {
        const d = pointToSegmentDist(x, y, pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y);
        if (d <= rad) {
          if (viewState.undergroundView && line.type !== 'metro') {
            if (!fallback) fallback = line;
            break;
          }
          return line;
        }
      }
    }
    return fallback;
  }

  function pointToSegmentDist(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return Math.hypot(px - x1, py - y1);
    const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  return {
    viewState,
    init,
    resize,
    setLowPowerMode,
    render,
    hitTestHandle,
    hitTestStation,
    hitTestDepot,
    hitTestRealStop,
    hitTestDemandNode,
    hitTestLine
  };
})();
