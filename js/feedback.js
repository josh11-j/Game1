window.TransitSim = window.TransitSim || {};

window.TransitSim.Feedback = (() => {
  const MAX_SAMPLES = 60;
  const MAX_FEED = 30;
  let waitSamples = [];
  let loadSamples = [];
  let transferCount = 0;
  let lastFeedTime = new Map(); // key -> real timestamp ms
  let lastEvalAtSim = 0;
  let lastLiveWaitAvg = 0;
  let feedSeq = 1;

  function reset() {
    waitSamples = [];
    loadSamples = [];
    transferCount = 0;
    lastFeedTime = new Map();
    lastEvalAtSim = 0;
    lastLiveWaitAvg = 0;
  }

  function serialize() {
    return {
      waitSamples: waitSamples.slice(-MAX_SAMPLES),
      loadSamples: loadSamples.slice(-MAX_SAMPLES),
      transferCount,
      feedSeq
    };
  }

  function restore(data) {
    reset();
    if (!data || typeof data !== 'object') return;
    if (Array.isArray(data.waitSamples)) {
      waitSamples = data.waitSamples
        .map((v) => Number(v))
        .filter((v) => Number.isFinite(v))
        .map((v) => Math.max(0, Math.min(120, v)))
        .slice(-MAX_SAMPLES);
    }
    if (Array.isArray(data.loadSamples)) {
      loadSamples = data.loadSamples
        .map((v) => Number(v))
        .filter((v) => Number.isFinite(v))
        .map((v) => Math.max(0, Math.min(1.5, v)))
        .slice(-MAX_SAMPLES);
    }
    if (Number.isFinite(data.transferCount) && data.transferCount >= 0) {
      transferCount = Math.floor(data.transferCount);
    }
    if (Number.isFinite(data.feedSeq) && data.feedSeq >= 1) {
      feedSeq = Math.floor(data.feedSeq);
    }
  }

  function computeLiveWaitAvg(stations, dayMinutes) {
    if (!Array.isArray(stations) || !Number.isFinite(dayMinutes)) return 0;
    let sum = 0;
    let count = 0;
    for (const st of stations) {
      if (!st || !Array.isArray(st.waiting)) continue;
      for (const pax of st.waiting) {
        if (!pax || !Number.isFinite(pax.spawnAtMin)) continue;
        let waitMin = dayMinutes - pax.spawnAtMin;
        if (waitMin < 0) waitMin += 1440;
        const clamped = Math.max(0, Math.min(120, waitMin));
        sum += clamped;
        count++;
      }
    }
    return count > 0 ? sum / count : 0;
  }

  function updateLiveWaits(stations, dayMinutes) {
    lastLiveWaitAvg = computeLiveWaitAvg(stations, dayMinutes);
    return lastLiveWaitAvg;
  }

  function formatGameTime(day, dayMinutes) {
    const h = Math.floor(dayMinutes / 60) % 24;
    const m = Math.floor(dayMinutes % 60);
    return `D${day} ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  function pushFeed(state, key, sentiment, text, cooldownMs = 18000) {
    if (!state) return;
    const now = performance.now();
    const prev = lastFeedTime.get(key) || 0;
    if (now - prev < cooldownMs) return;
    lastFeedTime.set(key, now);

    if (!Array.isArray(state.feedbackFeed)) state.feedbackFeed = [];
    state.feedbackFeed.unshift({
      id: `fb_${feedSeq++}`,
      timeStr: formatGameTime(state.day || 1, state.dayMinutes || 0),
      sentiment,
      text
    });
    if (state.feedbackFeed.length > MAX_FEED) {
      state.feedbackFeed.length = MAX_FEED;
    }
  }

  function recordBoarding(waitMin, lineName, stationName, state) {
    const clamped = Math.max(0, Math.min(120, waitMin));
    waitSamples.push(clamped);
    if (waitSamples.length > MAX_SAMPLES) waitSamples.shift();

    if (clamped >= 18 && stationName) {
      pushFeed(state, `wait_${stationName}`, 'bad', `「${stationName}」等車等了約 ${Math.round(clamped)} 分鐘，${lineName || '路線'}班距太長了！`, 24000);
    } else if (clamped >= 11 && stationName) {
      pushFeed(state, `wait_${stationName}`, 'warn', `「${stationName}」候車時間稍久（約 ${Math.round(clamped)} 分鐘）。`, 30000);
    } else if (clamped <= 4 && waitSamples.length >= 8 && lineName) {
      pushFeed(state, `fast_${lineName}`, 'good', `「${lineName}」班次超密集，幾乎不用等就上車了！`, 45000);
    }
  }

  function recordCrowding(loadRatio, lineName, state) {
    const clamped = Math.max(0, Math.min(1.5, loadRatio));
    loadSamples.push(clamped);
    if (loadSamples.length > MAX_SAMPLES) loadSamples.shift();

    if (clamped >= 0.92 && lineName) {
      pushFeed(state, `crowd_${lineName}`, 'bad', `「${lineName}」車廂快擠爆了，建議加派班次或換大車！`, 22000);
    } else if (clamped >= 0.78 && lineName) {
      pushFeed(state, `crowd_${lineName}`, 'warn', `「${lineName}」尖峰有點擠，差點上不去。`, 30000);
    }
  }

  function recordLowCondition(modelName, lineName, state) {
    pushFeed(state, `cond_${lineName}`, 'warn', `「${lineName}」的${modelName}車況偏低，行駛變慢，請安排回庫保養！`, 32000);
  }

  function recordTransfer(stationName) {
    transferCount += 1;
    void stationName;
  }

  function getMetrics(state) {
    const sampleAvgWait = waitSamples.length
      ? waitSamples.reduce((s, v) => s + v, 0) / waitSamples.length
      : 0;
    const liveWaitAvg = (state && Array.isArray(state.stations) && Number.isFinite(state.dayMinutes))
      ? computeLiveWaitAvg(state.stations, state.dayMinutes)
      : lastLiveWaitAvg;
    const avgWaitMin = Math.max(sampleAvgWait, liveWaitAvg);
    const avgLoadPct = loadSamples.length
      ? Math.round((loadSamples.reduce((s, v) => s + v, 0) / loadSamples.length) * 100)
      : 0;
    let overcrowdedStops = 0;
    if (state && state.stations) {
      for (const st of state.stations) {
        if (st.waiting && st.waiting.length >= 45) overcrowdedStops++;
      }
    }
    return {
      avgWaitMin: Math.round(avgWaitMin * 10) / 10,
      avgLoadPct,
      transferCount,
      overcrowdedStops
    };
  }

  function evaluate(state, force = false) {
    if (!state || !state.cityStats) return;
    const simClock = (state.day || 1) * 1440 + (state.dayMinutes || 0);
    if (!force && simClock - lastEvalAtSim < 1.5) return;
    lastEvalAtSim = simClock;

    const metrics = getMetrics(state);
    let score = 88;

    // Wait time penalty
    if (metrics.avgWaitMin > 5) {
      score -= Math.min(28, (metrics.avgWaitMin - 5) * 1.8);
    } else if (metrics.avgWaitMin > 0 && metrics.avgWaitMin <= 3.5) {
      score += 4;
    }

    // Crowding penalty
    if (metrics.avgLoadPct > 70) {
      score -= Math.min(22, (metrics.avgLoadPct - 70) * 0.75);
    }

    // Overcrowded stations penalty
    if (metrics.overcrowdedStops > 0) {
      score -= Math.min(20, metrics.overcrowdedStops * 3);
    }

    // Low vehicle condition penalty
    let lowCondCount = 0;
    for (const v of state.vehicles || []) {
      if (v.status === 'in-service' && v.condition !== undefined && v.condition < 40) {
        lowCondCount++;
      }
    }
    if (lowCondCount > 0) {
      score -= Math.min(12, lowCondCount * 2.5);
    }

    // Coverage bonus
    if ((state.cityStats.modeSharePct || 0) >= 25) score += 5;
    if ((state.cityStats.modeSharePct || 0) >= 50) score += 4;

    state.cityStats.satisfactionPct = Math.round(Math.max(15, Math.min(100, score)));

    if (metrics.overcrowdedStops >= 2) {
      pushFeed(state, 'sys_overcrowd', 'bad', `目前共有 ${metrics.overcrowdedStops} 個站點嚴重爆滿，請優先擴充運量！`, 35000);
    }
  }

  return {
    reset,
    serialize,
    restore,
    updateLiveWaits,
    recordBoarding,
    recordCrowding,
    recordLowCondition,
    recordTransfer,
    getMetrics,
    evaluate
  };
})();
