window.TransitSim = window.TransitSim || {};

window.TransitSim.Storage = (() => {
  const DB_NAME = 'TransitSimDB_v2';
  const DB_VERSION = 2;
  const STORE_NAME = 'osmTiles';
  const SAVE_STORE = 'gameSaves';
  const SAVE_KEY_IDB = 'latest';
  const POWER_MODE_KEY = 'taiwan_transit_sim_power_mode';
  const DOCK_MODE_KEY = 'taiwan_transit_sim_dock_mode';
  let dbPromise = null;
  let cachedDb = null;

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      if (!window.indexedDB) {
        dbPromise = null;
        cachedDb = null;
        resolve(null);
        return;
      }
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME);
          }
          if (!db.objectStoreNames.contains(SAVE_STORE)) {
            db.createObjectStore(SAVE_STORE);
          }
        };
        req.onsuccess = () => {
          cachedDb = req.result;
          resolve(req.result);
        };
        req.onerror = () => {
          dbPromise = null;
          cachedDb = null;
          resolve(null);
        };
      } catch {
        dbPromise = null;
        cachedDb = null;
        resolve(null);
      }
    });
    return dbPromise;
  }

  async function getOsmTile(key) {
    const db = await openDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async function setOsmTile(key, data) {
    const db = await openDb();
    if (!db) return;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(data, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  function saveGameToIdb(saveObj) {
    const write = (db) => {
      if (!db || !db.objectStoreNames.contains(SAVE_STORE)) return;
      try {
        const tx = db.transaction(SAVE_STORE, 'readwrite');
        tx.objectStore(SAVE_STORE).put(saveObj, SAVE_KEY_IDB);
      } catch {}
    };
    if (cachedDb) {
      write(cachedDb);
    } else {
      openDb().then(write);
    }
  }

  function saveGame(saveObj) {
    saveGameToIdb(saveObj);
    try {
      localStorage.setItem(window.TransitSim.CONFIG.SAVE_KEY, JSON.stringify(saveObj));
    } catch {
      // Ignore QuotaExceededError on large cities; IndexedDB holds full save
    }
    return true;
  }

  function loadGame() {
    try {
      const raw = localStorage.getItem(window.TransitSim.CONFIG.SAVE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  async function loadGameAsync() {
    const db = await openDb();
    if (db && db.objectStoreNames.contains(SAVE_STORE)) {
      const idbSave = await new Promise((resolve) => {
        try {
          const tx = db.transaction(SAVE_STORE, 'readonly');
          const req = tx.objectStore(SAVE_STORE).get(SAVE_KEY_IDB);
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
      if (idbSave) return idbSave;
    }
    return loadGame();
  }

  function hasSave() {
    try {
      return Boolean(localStorage.getItem(window.TransitSim.CONFIG.SAVE_KEY));
    } catch {
      return false;
    }
  }

  async function hasSaveAsync() {
    const saved = await loadGameAsync();
    return Boolean(saved && saved.city);
  }

  function exportSaveJson(saveObj) {
    return JSON.stringify(saveObj, null, 2);
  }

  function parseImportedSave(jsonText) {
    try {
      const data = JSON.parse(jsonText);
      if (!data || typeof data !== 'object') {
        return { ok: false, error: '存檔格式錯誤：必須為 JSON 物件' };
      }
      if (!data.city || !data.city.id || !data.city.name || !Number.isFinite(data.city.lat) || !Number.isFinite(data.city.lng)) {
        return { ok: false, error: '存檔缺少有效的城市資料' };
      }
      if (!Array.isArray(data.stations) || !Array.isArray(data.lines)) {
        return { ok: false, error: '存檔缺少站點或路線陣列' };
      }
      const cfg = window.TransitSim && window.TransitSim.CONFIG;
      const defaultMoney = (cfg && Number.isFinite(cfg.START_MONEY)) ? cfg.START_MONEY : 100000;
      const emptyBucket = () => ({
        ticketRevenue: 0,
        grantIncome: 0,
        stationBuildCost: 0,
        vehiclePurchaseCost: 0,
        maintenanceCost: 0,
        overheadCost: 0,
        energyCost: 0,
        loanRepayment: 0
      });
      const rawCity = data.city;
      const normalizedCity = {
        ...rawCity,
        zoom: Number.isFinite(rawCity.zoom) ? Math.max(8, Math.min(20, rawCity.zoom)) : 14
      };
      const rawFin = (data.finance && typeof data.finance === 'object') ? data.finance : {};
      const normalizedToday = Object.assign(emptyBucket(), (rawFin.today && typeof rawFin.today === 'object') ? rawFin.today : {});
      const normalizedFinance = {
        today: normalizedToday,
        history: Array.isArray(rawFin.history) ? rawFin.history : []
      };
      const normalized = {
        ...data,
        city: normalizedCity,
        money: Number.isFinite(data.money) ? data.money : defaultMoney,
        day: (Number.isFinite(data.day) && data.day >= 1) ? Math.floor(data.day) : 1,
        dayMinutes: Number.isFinite(data.dayMinutes) ? ((data.dayMinutes % 1440) + 1440) % 1440 : 480,
        finance: normalizedFinance,
        depots: Array.isArray(data.depots) ? data.depots : [],
        vehicles: Array.isArray(data.vehicles) ? data.vehicles : [],
        loans: Array.isArray(data.loans) ? data.loans : [],
        completedMissions: Array.isArray(data.completedMissions) ? data.completedMissions : []
      };
      return { ok: true, save: normalized };
    } catch {
      return { ok: false, error: '無法解析 JSON 存檔檔，請確認檔案完整' };
    }
  }

  function getPowerMode() {
    try {
      const saved = localStorage.getItem(POWER_MODE_KEY);
      if (saved === 'low' || saved === 'normal') return saved;
    } catch {}
    const isCoarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    return isCoarse ? 'low' : 'normal';
  }

  function setPowerMode(mode) {
    const normalized = mode === 'low' ? 'low' : 'normal';
    try {
      localStorage.setItem(POWER_MODE_KEY, normalized);
    } catch {}
    return normalized;
  }

  function getDockMode() {
    try {
      const saved = localStorage.getItem(DOCK_MODE_KEY);
      if (saved === 'auto' || saved === 'compact' || saved === 'expanded') return saved;
    } catch {}
    return 'auto';
  }

  function setDockMode(mode) {
    const normalized = (mode === 'compact' || mode === 'expanded') ? mode : 'auto';
    try {
      localStorage.setItem(DOCK_MODE_KEY, normalized);
    } catch {}
    return normalized;
  }

  return {
    getOsmTile,
    setOsmTile,
    saveGame,
    loadGame,
    loadGameAsync,
    hasSave,
    hasSaveAsync,
    exportSaveJson,
    parseImportedSave,
    getPowerMode,
    setPowerMode,
    getDockMode,
    setDockMode
  };
})();
