window.TransitSim = window.TransitSim || {};

window.TransitSim.CONFIG = {
  TAIWAN_CITIES: [
    { id: 'taipei', name: '台北', subtitle: '⚡ 已離線預載 25×25（大台北核心路網）', lat: 25.0478, lng: 121.5170, zoom: 13.2 },
    { id: 'banqiao', name: '新北（板橋）', subtitle: '⚡ 已離線預載 7×7（49格新北板橋）', lat: 25.0143, lng: 121.4637, zoom: 13.2 },
    { id: 'taoyuan', name: '桃園', subtitle: '桃園車站 / 藝文區', lat: 24.9892, lng: 121.3135, zoom: 13.2 },
    { id: 'hsinchu', name: '新竹', subtitle: '新竹車站 / 竹科', lat: 24.8016, lng: 120.9716, zoom: 13.2 },
    { id: 'taichung', name: '台中', subtitle: '台中車站 / 一中勤美', lat: 24.1373, lng: 120.6869, zoom: 13.2 },
    { id: 'tainan', name: '台南', subtitle: '台南車站 / 中西區', lat: 22.9971, lng: 120.2129, zoom: 13.2 },
    { id: 'kaohsiung', name: '高雄', subtitle: '美麗島 / 高雄車站', lat: 22.6314, lng: 120.3019, zoom: 13.2 },
    { id: 'hualien', name: '花蓮', subtitle: '花蓮車站 / 東大門', lat: 23.9927, lng: 121.6012, zoom: 13.2 }
  ],
  TAIWAN_BOUNDS: [[118.2, 21.6], [122.3, 25.5]],
  GRID_SIZE_KM: 1.5,
  COSTS: {
    startingMoney: 200000,
    busStop: 2000,
    realStationDiscount: 0,
    tramStop: 8000,
    metroStop: 25000,
    busVehicle: 25000,
    tramVehicle: 75000,
    metroVehicle: 180000,
    busDailyMaint: 1600,
    tramDailyMaint: 4200,
    metroDailyMaint: 9000,
    busLanePerKm: 15000,
    tramTrackPerKm: 28000,
    metroTunnelPerKm: 95000,
    tileUnlockBase: 25000,
    tileUnlockStep: 15000
  },
  SUBSIDY: {
    baseDailyPerActiveLine: 400,
    modeShareMultiplier: 800,
    satisfactionBonusThreshold: 75
  },
  OVERHEAD: {
    stationDaily: { bus: 120, tram: 450, metro: 1400 },
    lineDaily: { bus: 600, tram: 1500, metro: 3500 },
    driverDaily: { bus: 900, tram: 1800, metro: 3200 },
    energyPerKm: { bus: 18, tram: 35, metro: 65 }
  },
  DEPOTS: {
    bus: {
      name: '公車車庫',
      buildCost: 45000,
      levels: [
        { cap: 6, upgradeCost: 0, repairRate: 18, dailyMaint: 800 },
        { cap: 14, upgradeCost: 60000, repairRate: 28, dailyMaint: 1500 },
        { cap: 26, upgradeCost: 110000, repairRate: 40, dailyMaint: 2500 }
      ]
    },
    tram: {
      name: '輕軌機廠',
      buildCost: 90000,
      levels: [
        { cap: 4, upgradeCost: 0, repairRate: 18, dailyMaint: 1600 },
        { cap: 10, upgradeCost: 110000, repairRate: 28, dailyMaint: 3000 },
        { cap: 18, upgradeCost: 190000, repairRate: 40, dailyMaint: 5000 }
      ]
    },
    metro: {
      name: '地鐵機廠',
      buildCost: 180000,
      levels: [
        { cap: 4, upgradeCost: 0, repairRate: 20, dailyMaint: 3200 },
        { cap: 10, upgradeCost: 200000, repairRate: 30, dailyMaint: 6000 },
        { cap: 18, upgradeCost: 340000, repairRate: 45, dailyMaint: 10000 }
      ]
    }
  },
  VEHICLE_MODELS: {
    bus_mini: { id: 'bus_mini', type: 'bus', name: '小巴', shortName: '小巴', capacity: 20, speedKmh: 34, cost: 14000, dailyMaint: 950, lengthScale: 0.78 },
    bus_std: { id: 'bus_std', type: 'bus', name: '標準公車', shortName: '公車', capacity: 45, speedKmh: 30, cost: 26000, dailyMaint: 1600, lengthScale: 1.0 },
    bus_artic: { id: 'bus_artic', type: 'bus', name: '雙節公車', shortName: '雙節', capacity: 85, speedKmh: 27, cost: 48000, dailyMaint: 2800, lengthScale: 1.38, articulated: true },
    bus_dd: { id: 'bus_dd', type: 'bus', name: '雙層公車', shortName: '雙層', capacity: 95, speedKmh: 26, cost: 56000, dailyMaint: 3200, lengthScale: 1.12, doubleDecker: true },
    tram_single: { id: 'tram_single', type: 'tram', name: '單組輕軌', shortName: '單輕', capacity: 95, speedKmh: 45, cost: 75000, dailyMaint: 4200, lengthScale: 1.15 },
    tram_coupled: { id: 'tram_coupled', type: 'tram', name: '雙聯輕軌', shortName: '雙輕', capacity: 180, speedKmh: 43, cost: 135000, dailyMaint: 7200, lengthScale: 1.55, articulated: true },
    metro_med: { id: 'metro_med', type: 'metro', name: '中運量列車', shortName: '中運', capacity: 180, speedKmh: 68, cost: 165000, dailyMaint: 9000, lengthScale: 1.25 },
    metro_high: { id: 'metro_high', type: 'metro', name: '高運量列車', shortName: '高運', capacity: 320, speedKmh: 76, cost: 280000, dailyMaint: 14500, lengthScale: 1.65, articulated: true }
  },
  SPECS: {
    bus: { capacity: 45, speedKmh: 30, baseFare: 15, farePerKm: 5, dwellSec: 0.8 },
    tram: { capacity: 95, speedKmh: 45, baseFare: 20, farePerKm: 6, dwellSec: 0.9 },
    metro: { capacity: 180, speedKmh: 68, baseFare: 20, farePerKm: 8, dwellSec: 1.0 }
  },
  MISSIONS: [
    { id: 'first_line', title: '開啟大眾運輸', desc: '建立並派車營運第 1 條路線', reward: 15000 },
    { id: 'pax_200', title: '初具規模', desc: '累計載客突破 200 人次', reward: 25000 },
    { id: 'mode_share_25', title: '綠色通勤城', desc: '城市運輸覆蓋率達到 25%', reward: 40000 },
    { id: 'multi_modal', title: '複合運輸網', desc: '同時有公車及輕軌／地鐵營運中', reward: 50000 },
    { id: 'pax_1500', title: '都會大動脈', desc: '累計載客突破 1,500 人次', reward: 80000 },
    { id: 'expand_15', title: '大都會擴張', desc: '解鎖地圖區塊達到 15 格', reward: 60000 }
  ],
  LOANS: [
    { id: 'small', name: '小額周轉貸款', amount: 50000, days: 10, dailyPayment: 5500 },
    { id: 'medium', name: '路線擴張貸款', amount: 150000, days: 15, dailyPayment: 11200 },
    { id: 'large', name: '捷運建設貸款', amount: 500000, days: 25, dailyPayment: 23000 }
  ],
  LINE_COLORS: [
    '#ef4444', // Red
    '#3b82f6', // Blue
    '#10b981', // Emerald
    '#f59e0b', // Amber
    '#a855f7', // Purple
    '#06b6d4', // Cyan
    '#ec4899', // Pink
    '#84cc16', // Lime
    '#6366f1', // Indigo
    '#f97316'  // Orange
  ],
  STYLE_URL: 'https://tiles.openfreemap.org/styles/positron',
  SAVE_KEY: 'transitSim_save_v1'
};
