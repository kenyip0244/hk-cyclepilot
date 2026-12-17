/**
 * HK CyclePilot — Main Application Controller
 * - Full-HK IndexedDB 7-Day Preload & Sync Progress Modal + Manual Sync
 * - Google Maps Style Full-Screen Search Overlay + Recent History + Center Crosshair Map-Pick
 * - Multi-waypoint routing, Dynamic Traveled/Remaining Route Highlight, URL Deep Links
 * - 3-State Draggable Bottom Sheet, Live GPS Navigation & Indoor Demo Simulation
 */

import { CycleMapEngine, clearAllGeoCaches, SEVEN_DAYS_MS } from './map.js';
import {
  HK_QUICK_SUGGESTIONS,
  searchHKPlaces,
  reverseGeocodeHK,
  resolveUniversalGateLocation,
  calculateMultiWaypointRoute,
  haversineMeters,
  computeBearing,
  formatDistanceHK,
  formatShortKm
} from './routing.js';
import { VoiceController } from './voice.js';

const MODE_LABELS = {
  cycle_track: '🛤️ 純單車徑',
  delivery_fast: '⚡ 外賣極速',
  flat_route: '⛰️ 避斜護腿'
};

const RECENT_SEARCH_KEY = 'hkcp_recent_searches_v1';

class CyclePilotApp {
  constructor() {
    this.voice = new VoiceController({
      onVoiceStatus: ({ statusLabel }) => {
        if (this.dom?.settingsVoiceStatus) {
          this.dom.settingsVoiceStatus.textContent = statusLabel;
        }
      }
    });
    this.mapEngine = null;

    this.state = {
      theme: localStorage.getItem('hkcp_theme') || 'light',
      cruiseSpeedKmh: Number(localStorage.getItem('hkcp_speed')) || 16,
      routeMode: 'cycle_track',
      is3D: false,
      showParking: true,
      showSupplyPOIs: false,
      sheetState: 'half',
      userLocation: { lat: 22.4264, lng: 114.2108, heading: 0, speedKmh: 0, isRealGps: false },
      waypoints: [
        { id: this._uid(), name: '我的目前 GPS 位置', lat: 22.4264, lng: 114.2108, isGps: true },
        { id: this._uid(), name: '', lat: null, lng: null, isGps: false }
      ],
      searchTargetIdx: null,
      pickingIndex: null,
      pickingGateMode: false,
      pickedCenterCoords: null,
      pickedCenterName: '',
      syncDismissedToBg: false,
      activeRoute: null,
      isNavigating: false,
      isSimulating: false,
      currentStepIdx: 0,
      announcedSteps: new Set(),
      announcedHazards: new Set()
    };

    this.gpsWatchId = null;
    this.simIntervalId = null;
    this.searchDebounceTimer = null;
    this.pinReverseTimer = null;

    this._cacheDom();
    this._applyTheme(this.state.theme, false);
    this._initMap();
    this._bindEvents();
    this._initBottomSheetDrag();
    this._setSheetState('half');
    this._renderWaypoints();
    this._initGeolocation();
    this._registerServiceWorker();
    this._parseUrlDeepLinks();
  }

  _uid() {
    return 'wp_' + Math.random().toString(36).slice(2, 9);
  }

  _cacheDom() {
    this.dom = {
      topMiniBar: document.getElementById('top-mini-bar'),
      btnStatusLegend: document.getElementById('btn-status-legend'),
      legendPopover: document.getElementById('legend-popover'),
      btnQuickSync: document.getElementById('btn-quick-sync'),
      dataStatusBadge: document.getElementById('data-status-badge'),
      waypointsContainer: document.getElementById('waypoints-container'),
      btnAddWaypoint: document.getElementById('btn-add-waypoint'),
      btnSwapEndpoints: document.getElementById('btn-swap-endpoints'),
      btnCalcRoute: document.getElementById('btn-calc-route'),
      modePills: document.querySelectorAll('.mode-pill'),
      quickChips: document.querySelectorAll('.quick-chip'),
      btnPoiToggle: document.getElementById('btn-poi-toggle'),
      btnSettings: document.getElementById('btn-settings'),

      navBanner: document.getElementById('nav-banner'),
      navArrowIcon: document.getElementById('nav-arrow-icon'),
      navStepDist: document.getElementById('nav-step-dist'),
      navStepRoad: document.getElementById('nav-step-road'),
      navHazardAlert: document.getElementById('nav-hazard-alert'),
      navHazardText: document.getElementById('nav-hazard-text'),
      navNextPreview: document.getElementById('nav-next-preview'),
      btnVoiceToggle: document.getElementById('btn-voice-toggle'),

      // Center Crosshair Map-Pick UI
      centerPinOverlay: document.getElementById('center-pin-overlay'),
      centerPinBar: document.getElementById('center-pin-bar'),
      pinBarRole: document.getElementById('pin-bar-role'),
      pinBarAddress: document.getElementById('pin-bar-address'),
      btnCancelPick: document.getElementById('btn-cancel-pick'),
      btnConfirmPick: document.getElementById('btn-confirm-pick'),

      // Full-Screen Search Overlay
      searchOverlay: document.getElementById('search-overlay'),
      searchOverlayForm: document.getElementById('search-overlay-form'),
      btnSearchBack: document.getElementById('btn-search-back'),
      searchOverlayInput: document.getElementById('search-overlay-input'),
      btnSearchClear: document.getElementById('btn-search-clear'),
      btnSearchSubmit: document.getElementById('btn-search-submit'),
      btnSearchMyGps: document.getElementById('btn-search-my-gps'),
      btnSearchPickMap: document.getElementById('btn-search-pick-map'),
      searchResultsArea: document.getElementById('search-results-area'),

      // Full-Screen Sync Overlay (visible by default on launch)
      syncModal: document.getElementById('sync-overlay'),
      syncStatusText: document.getElementById('sync-status-text'),
      syncProgressFill: document.getElementById('sync-progress-fill'),
      syncProgressPct: document.getElementById('sync-progress-pct'),
      syncDetailCount: document.getElementById('sync-detail-count'),
      btnSyncBg: document.getElementById('btn-sync-bg'),

      // Right FABs
      rightFabStack: document.getElementById('right-fab-stack'),
      btnViewMode: document.getElementById('btn-view-mode'),
      viewModeLabel: document.getElementById('view-mode-label'),
      btnParkingLayer: document.getElementById('btn-parking-layer'),
      btnThemeToggle: document.getElementById('btn-theme-toggle'),
      themeIcon: document.getElementById('theme-icon'),
      btnGpsCenter: document.getElementById('btn-gps-center'),

      // Bottom Sheet (Planner + Preview + Navigating)
      bottomSheet: document.getElementById('bottom-sheet'),
      sheetHandle: document.getElementById('sheet-handle'),
      sheetPlanner: document.getElementById('sheet-planner'),
      btnQuickDemoRoute: document.getElementById('btn-quick-demo-route'),

      sheetPreview: document.getElementById('sheet-preview'),
      btnEditPlan: document.getElementById('btn-edit-plan'),
      previewDuration: document.getElementById('preview-duration'),
      previewDistance: document.getElementById('preview-distance'),
      previewModeBadge: document.getElementById('preview-mode-badge'),
      previewCoverage: document.getElementById('preview-coverage'),
      previewElevation: document.getElementById('preview-elevation'),
      previewSpeed: document.getElementById('preview-speed'),
      segmentPills: document.getElementById('segment-pills'),
      btnToggleEntrance: document.getElementById('btn-toggle-entrance'),
      btnAdjustGate: document.getElementById('btn-adjust-gate'),
      btnStartNav: document.getElementById('btn-start-nav'),
      btnSimNav: document.getElementById('btn-sim-nav'),
      stepsCountBadge: document.getElementById('steps-count-badge'),
      stepsList: document.getElementById('steps-list'),

      sheetNavigating: document.getElementById('sheet-navigating'),
      navSpeedVal: document.getElementById('nav-speed-val'),
      navEtaTime: document.getElementById('nav-eta-time'),
      simModeTag: document.getElementById('sim-mode-tag'),
      navRemDist: document.getElementById('nav-rem-dist'),
      navRemMin: document.getElementById('nav-rem-min'),
      btnStopNav: document.getElementById('btn-stop-nav'),
      navWakelockStatus: document.getElementById('nav-wakelock-status'),
      navWaypointProgress: document.getElementById('nav-waypoint-progress'),

      // Settings Modal
      settingsModal: document.getElementById('settings-modal'),
      btnCloseSettings: document.getElementById('btn-close-settings'),
      settingsLastUpdated: document.getElementById('settings-last-updated'),
      settingsDataCounts: document.getElementById('settings-data-counts'),
      btnManualSync: document.getElementById('btn-manual-sync'),
      inputCruiseSpeed: document.getElementById('input-cruise-speed'),
      labelCruiseSpeed: document.getElementById('label-cruise-speed'),
      toggleVoiceSetting: document.getElementById('toggle-voice-setting'),
      settingsVoiceStatus: document.getElementById('settings-voice-status'),
      toggleVibrateSetting: document.getElementById('toggle-vibrate-setting'),
      btnTestVoice: document.getElementById('btn-test-voice'),
      btnClearCache: document.getElementById('btn-clear-cache'),

      toastContainer: document.getElementById('toast-container')
    };

    this.dom.inputCruiseSpeed.value = String(this.state.cruiseSpeedKmh);
    this.dom.labelCruiseSpeed.textContent = `${this.state.cruiseSpeedKmh} km/h`;
    if (this.dom.settingsVoiceStatus) {
      this.dom.settingsVoiceStatus.textContent = this.voice.getStatusLabel();
    }
  }

  _initMap() {
    this.mapEngine = new CycleMapEngine('map', {
      onMapClick: (coords) => this._handleMapClick(coords),
      onMapCenterMove: (coords) => this._handleCenterPinMove(coords),
      onSyncProgress: (info) => this._handleSyncProgress(info),
      onStatusUpdate: (stats) => this._handleDataStatusUpdate(stats),
      onQuickAction: async (action, payload) => {
        const resolved = await resolveUniversalGateLocation(payload.lat, payload.lng, {
          officialTracksGeoJSON: this.mapEngine?.officialTracksGeoJSON,
          sharedTracksGeoJSON: this.mapEngine?.osmSharedGeoJSON
        });
        if (resolved.clampedFromWater) {
          this.showToast('🌊 該位置位於水域或無道路區域，已自動吸附至最近岸邊單車徑');
        }
        const name = payload.name || (await reverseGeocodeHK(resolved.lat, resolved.lng));
        if (action === 'set_dest') {
          const endIdx = this.state.waypoints.length - 1;
          this.state.waypoints[endIdx] = {
            ...this.state.waypoints[endIdx],
            name,
            lat: resolved.lat,
            lng: resolved.lng,
            centerLat: payload.lat,
            centerLng: payload.lng,
            entranceLat: resolved.aligned ? resolved.lat : null,
            entranceLng: resolved.aligned ? resolved.lng : null,
            usingEntrance: resolved.aligned,
            entranceLabel: resolved.label,
            isGps: false
          };
          this._renderWaypoints();
          this._updateEntranceBadgeUI();
          this.calculateAndDisplayRoute();
        } else if (action === 'add_mid') {
          const insertIdx = Math.max(1, this.state.waypoints.length - 1);
          this.state.waypoints.splice(insertIdx, 0, {
            id: this._uid(),
            name,
            lat: resolved.lat,
            lng: resolved.lng,
            isGps: false
          });
          this._renderWaypoints();
          this.showToast(`已新增中途點：${name}`);
          if (this._hasValidEndpoints()) this.calculateAndDisplayRoute();
        }
      }
    });
    this.mapEngine.theme = this.state.theme;
    this.mapEngine.init();
  }

  _handleSyncProgress(info) {
    if (!info) return;
    if (info.visible && !this.state.syncDismissedToBg) {
      this.dom.syncModal.classList.remove('hidden', 'fade-out');
    }
    if (typeof info.percent === 'number') {
      this.dom.syncProgressFill.style.width = `${Math.min(100, Math.max(0, info.percent))}%`;
      this.dom.syncProgressPct.textContent = `${Math.round(info.percent)}%`;
    }
    if (info.status) {
      this.dom.syncStatusText.textContent = info.status;
    }
    if (info.detail) {
      this.dom.syncDetailCount.textContent = info.detail;
    }
    if (info.fastDone) {
      // Cached < 7 days: flash 100% and dismiss within 0.4s
      setTimeout(() => {
        this.dom.syncModal.classList.add('fade-out');
        setTimeout(() => {
          this.dom.syncModal.classList.add('hidden');
          this.dom.syncModal.classList.remove('fade-out');
        }, 250);
      }, 150);
    } else if (info.done) {
      setTimeout(() => {
        this.dom.syncModal.classList.add('fade-out');
        setTimeout(() => {
          this.dom.syncModal.classList.add('hidden');
          this.dom.syncModal.classList.remove('fade-out');
          this.state.syncDismissedToBg = false;
        }, 350);
      }, 450);
      this.showToast('✅ 全港單車徑離線圖資已更新完成');
    } else if (info.visible === false) {
      this.dom.syncModal.classList.add('hidden');
    }
  }

  _handleDataStatusUpdate(stats) {
    const totalTracks = stats.officialTrackCount + stats.sharedCount;
    if (stats.loading) {
      this.dom.dataStatusBadge.textContent = `同步全港中…（${totalTracks} 條）`;
    } else {
      this.dom.dataStatusBadge.textContent = `全港 ${totalTracks} 條單車徑 · ${stats.parkingCount} 泊位`;
    }

    // Update Settings modal sync metadata
    this.dom.settingsDataCounts.textContent = `單車徑：${totalTracks} 條 · 單車泊位：${stats.parkingCount} 個 · 推車提示：${stats.hazardCount} 個`;
    if (stats.lastUpdated) {
      const d = new Date(stats.lastUpdated);
      const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const daysLeft = Math.max(0, Math.ceil((SEVEN_DAYS_MS - (Date.now() - stats.lastUpdated)) / 86400000));
      this.dom.settingsLastUpdated.textContent = `上次更新：${ymd}（距下次自動更新還有 ${daysLeft} 天）`;
    } else {
      this.dom.settingsLastUpdated.textContent = '上次更新：正在初始化…';
    }
  }

  _bindEvents() {
    // Toggle quick legend popover from Top Mini Capsule
    this.dom.btnStatusLegend.addEventListener('click', () => {
      this.dom.legendPopover.classList.toggle('hidden');
    });

    // Return from Route Preview back to Bottom Sheet Planner to edit waypoints
    this.dom.btnEditPlan.addEventListener('click', () => {
      this.dom.sheetPreview.classList.add('hidden');
      this.dom.sheetPlanner.classList.remove('hidden');
      this._setSheetState('half');
    });

    // Entrance-First Toggle (Main Entrance <-> Building Center)
    this.dom.btnToggleEntrance.addEventListener('click', () => {
      const endIdx = this.state.waypoints.length - 1;
      const dest = this.state.waypoints[endIdx];
      if (!dest || !Number.isFinite(dest.entranceLat) || !Number.isFinite(dest.centerLat)) return;

      dest.usingEntrance = !dest.usingEntrance;
      if (dest.usingEntrance) {
        dest.lat = dest.entranceLat;
        dest.lng = dest.entranceLng;
        this.showToast(`🚪 已切換至大門位置（${dest.entranceLabel || '正門'}）`);
      } else {
        dest.lat = dest.centerLat;
        dest.lng = dest.centerLng;
        this.showToast('📍 已切換回建築物中心點');
      }
      this._updateEntranceBadgeUI();
      this.calculateAndDisplayRoute();
    });

    // Manual "🚪 微調大門" button -> crosshair pin centered on destination at zoom 17.5
    this.dom.btnAdjustGate.addEventListener('click', () => {
      const endIdx = this.state.waypoints.length - 1;
      const dest = this.state.waypoints[endIdx];
      if (!dest || !Number.isFinite(dest.lat)) return;
      this.mapEngine.flyTo(dest.lat, dest.lng, 17.5);
      this._enterCenterPinMode(endIdx, { gateMode: true });
    });

    // Quick Manual Full-HK Sync button in header & Settings modal
    const triggerManualSync = () => {
      this.dom.settingsModal.classList.add('hidden');
      this.state.syncDismissedToBg = false;
      this.dom.syncModal.classList.remove('hidden', 'fade-out');
      this.dom.syncProgressFill.style.width = '2%';
      this.dom.syncProgressPct.textContent = '0%';
      this.mapEngine.syncFullHKCycleData({ force: true });
    };
    this.dom.btnQuickSync.addEventListener('click', triggerManualSync);
    this.dom.btnManualSync.addEventListener('click', triggerManualSync);

    this.dom.btnSyncBg.addEventListener('click', () => {
      this.state.syncDismissedToBg = true;
      this.dom.syncModal.classList.add('hidden');
      this.showToast('已轉至背景下載全港單車徑');
    });

    // Add intermediate waypoint -> immediately open Full-Screen Search for it!
    this.dom.btnAddWaypoint.addEventListener('click', () => {
      if (this.state.waypoints.length >= 8) {
        this.showToast('最多支援 6 個中途點');
        return;
      }
      const insertIdx = this.state.waypoints.length - 1;
      this.state.waypoints.splice(insertIdx, 0, {
        id: this._uid(),
        name: '',
        lat: null,
        lng: null,
        isGps: false
      });
      this._renderWaypoints();
      this._openSearchOverlay(insertIdx);
    });

    // Swap Start & End
    this.dom.btnSwapEndpoints.addEventListener('click', () => {
      const last = this.state.waypoints.length - 1;
      const tmp = this.state.waypoints[0];
      this.state.waypoints[0] = this.state.waypoints[last];
      this.state.waypoints[last] = tmp;
      this._renderWaypoints();
      if (this._hasValidEndpoints()) this.calculateAndDisplayRoute();
    });

    // Calculate Route
    this.dom.btnCalcRoute.addEventListener('click', () => this.calculateAndDisplayRoute());

    // 3 Route Modes
    this.dom.modePills.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.dom.modePills.forEach((b) => {
          b.classList.remove('active');
          b.setAttribute('aria-checked', 'false');
        });
        btn.classList.add('active');
        btn.setAttribute('aria-checked', 'true');
        this.state.routeMode = btn.dataset.mode;
        if (this._hasValidEndpoints()) this.calculateAndDisplayRoute();
      });
    });

    // Quick Destination Chips -> dynamically resolve via Nominatim + Universal Spatial Pipeline
    this.dom.quickChips.forEach((chip) => {
      chip.addEventListener('click', async () => {
        const query = chip.dataset.query || chip.textContent.trim();
        this.showToast(`🔍 正在定位「${query}」大門…`);
        const results = await searchHKPlaces(query);
        if (!results || results.length === 0) {
          this.showToast(`找不到「${query}」，請重試`);
          return;
        }
        const first = results[0];
        const last = this.state.waypoints.length - 1;
        await this._applyResolvedPlaceToWaypoint(last, { ...first, name: chip.dataset.name || first.name });
        if (this._hasValidEndpoints()) this.calculateAndDisplayRoute();
      });
    });

    // Quick Demo Route -> resolves Science Park & Tai Po Waterfront dynamically via Universal Pipeline
    this.dom.btnQuickDemoRoute.addEventListener('click', async () => {
      this.showToast('🔍 正在定位示範路線大門…');
      const [sRes, dRes] = await Promise.all([
        searchHKPlaces('香港科學園 1W'),
        searchHKPlaces('大埔海濱公園')
      ]);
      if (!sRes?.[0] || !dRes?.[0]) {
        this.showToast('示範地點搜尋失敗，請檢查網絡');
        return;
      }
      this.state.waypoints = [
        { id: this._uid(), name: '香港科學園 1W 大樓', lat: sRes[0].lat, lng: sRes[0].lng, isGps: false },
        { id: this._uid(), name: '大埔海濱公園', lat: dRes[0].lat, lng: dRes[0].lng, isGps: false }
      ];
      await this._applyResolvedPlaceToWaypoint(0, { ...sRes[0], name: '香港科學園 1W 大樓' });
      await this._applyResolvedPlaceToWaypoint(1, { ...dRes[0], name: '大埔海濱公園' });
      this.calculateAndDisplayRoute();
    });

    // Supply POIs Toggle
    this.dom.btnPoiToggle.addEventListener('click', () => {
      this.state.showSupplyPOIs = !this.state.showSupplyPOIs;
      this.dom.btnPoiToggle.classList.toggle('active', this.state.showSupplyPOIs);
      this.dom.btnPoiToggle.setAttribute('aria-pressed', String(this.state.showSupplyPOIs));
      this.mapEngine.setSupplyPOIsVisible(this.state.showSupplyPOIs);
      this.showToast(this.state.showSupplyPOIs ? '已顯示沿途補給（公廁／飲水機／便利店）' : '已隱藏補給設施');
    });

    // Full-Screen Search Overlay Controls (Explicit Tap-to-Search / Enter Trigger)
    this.dom.btnSearchBack.addEventListener('click', () => this._closeSearchOverlay());
    this.dom.btnSearchClear.addEventListener('click', () => {
      this.dom.searchOverlayInput.value = '';
      this.dom.btnSearchClear.classList.add('hidden');
      this.dom.searchOverlayInput.focus();
      this._renderSearchDefaultLists();
    });

    // Only toggle clear button on typing; DO NOT fire API requests on every keystroke
    this.dom.searchOverlayInput.addEventListener('input', (e) => {
      const val = e.target.value;
      this.dom.btnSearchClear.classList.toggle('hidden', val.length === 0);
      if (!val.trim()) {
        this._renderSearchDefaultLists();
      }
    });

    // Explicit search on "🔍 搜尋" button click or mobile keyboard Enter/Search key
    this.dom.searchOverlayForm.addEventListener('submit', (e) => {
      e.preventDefault();
      this._executeManualSearch();
    });

    this.dom.btnSearchMyGps.addEventListener('click', () => {
      const idx = this.state.searchTargetIdx;
      if (idx === null) return;
      this.state.waypoints[idx] = {
        ...this.state.waypoints[idx],
        name: '我的目前 GPS 位置',
        lat: this.state.userLocation.lat,
        lng: this.state.userLocation.lng,
        isGps: true
      };
      this._closeSearchOverlay();
      this._renderWaypoints();
      this._requestSingleGps(false);
      if (this._hasValidEndpoints()) this.calculateAndDisplayRoute();
    });

    this.dom.btnSearchPickMap.addEventListener('click', () => {
      const idx = this.state.searchTargetIdx;
      this._closeSearchOverlay();
      if (idx !== null) this._enterCenterPinMode(idx);
    });

    // Center Crosshair Pin Controls
    this.dom.btnCancelPick.addEventListener('click', () => this._exitCenterPinMode());
    this.dom.btnConfirmPick.addEventListener('click', () => this._confirmCenterPin());

    // Right FAB 1: 2D / 3D Toggle
    this.dom.btnViewMode.addEventListener('click', () => {
      this.state.is3D = !this.state.is3D;
      this.dom.btnViewMode.classList.toggle('active', this.state.is3D);
      this.dom.viewModeLabel.textContent = this.state.is3D ? '3D' : '2D';
      this.mapEngine.setViewMode3D(
        this.state.is3D,
        this.state.isNavigating ? this.state.userLocation : null,
        this.state.userLocation.heading || 0
      );
      this.showToast(this.state.is3D ? '已切換 3D 傾斜跟隨視角 (55°)' : '已切換 2D 北上視角');
    });

    // Right FAB 2: Bicycle Parking Layer Toggle
    this.dom.btnParkingLayer.addEventListener('click', () => {
      this.state.showParking = !this.state.showParking;
      this.dom.btnParkingLayer.classList.toggle('active', this.state.showParking);
      this.dom.btnParkingLayer.setAttribute('aria-pressed', String(this.state.showParking));
      this.mapEngine.setParkingVisible(this.state.showParking);
      this.showToast(this.state.showParking ? '已顯示合法單車泊位 (P)' : '已隱藏單車泊位');
    });

    // Right FAB 3: Day / Night Theme Toggle
    this.dom.btnThemeToggle.addEventListener('click', () => {
      const next = this.state.theme === 'dark' ? 'light' : 'dark';
      this._applyTheme(next, true);
    });

    // Right FAB 4: GPS Re-center
    this.dom.btnGpsCenter.addEventListener('click', () => {
      this.mapEngine.flyTo(this.state.userLocation.lat, this.state.userLocation.lng, 16);
      this._requestSingleGps(true);
    });

    // Navigation & Simulation Controls
    this.dom.btnStartNav.addEventListener('click', () => this.startNavigation({ simulate: false }));
    this.dom.btnSimNav.addEventListener('click', () => this.startNavigation({ simulate: true }));
    this.dom.btnStopNav.addEventListener('click', () => this.stopNavigation());

    this.dom.btnVoiceToggle.addEventListener('click', () => {
      const next = !this.voice.voiceEnabled;
      this.voice.setVoiceEnabled(next);
      this.dom.toggleVoiceSetting.checked = next;
      this.dom.btnVoiceToggle.textContent = next ? '🔊' : '🔇';
      this.showToast(next ? '已開啟粵語語音播報' : '已靜音語音播報');
    });

    // Settings Modal
    this.dom.btnSettings.addEventListener('click', () => {
      this.dom.settingsModal.classList.remove('hidden');
    });
    this.dom.btnCloseSettings.addEventListener('click', () => {
      this.dom.settingsModal.classList.add('hidden');
    });
    this.dom.settingsModal.addEventListener('click', (e) => {
      if (e.target === this.dom.settingsModal) this.dom.settingsModal.classList.add('hidden');
    });

    this.dom.inputCruiseSpeed.addEventListener('input', (e) => {
      const val = Number(e.target.value);
      this.state.cruiseSpeedKmh = val;
      localStorage.setItem('hkcp_speed', String(val));
      this.dom.labelCruiseSpeed.textContent = `${val} km/h`;
      if (this.state.activeRoute) this._refreshRouteDurationWithSpeed();
    });

    this.dom.toggleVoiceSetting.addEventListener('change', (e) => {
      this.voice.setVoiceEnabled(e.target.checked);
      this.dom.btnVoiceToggle.textContent = e.target.checked ? '🔊' : '🔇';
    });

    this.dom.toggleVibrateSetting.addEventListener('change', (e) => {
      this.voice.setVibrateEnabled(e.target.checked);
    });

    this.dom.btnTestVoice.addEventListener('click', () => {
      this.voice.testCantonese();
      this.showToast(this.voice.getStatusLabel());
    });

    this.dom.btnClearCache.addEventListener('click', async () => {
      await clearAllGeoCaches();
      this.showToast('已清除 IndexedDB 及本地快取，下次開啟將重新同步');
    });
  }

  _applyTheme(theme, updateMap = true) {
    this.state.theme = theme;
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('hkcp_theme', theme);
    this.dom.themeIcon.textContent = theme === 'dark' ? '☀️' : '🌙';
    if (updateMap && this.mapEngine) {
      this.mapEngine.setTheme(theme);
    }
  }

  /* ==========================================================================
     MULTI-WAYPOINT TRIGGER LIST (Tap -> Full-Screen Search Overlay)
     ========================================================================== */
  _renderWaypoints() {
    const container = this.dom.waypointsContainer;
    container.innerHTML = '';

    const total = this.state.waypoints.length;

    this.state.waypoints.forEach((wp, idx) => {
      const isStart = idx === 0;
      const isEnd = idx === total - 1;
      const badgeCls = isStart ? 'start' : isEnd ? 'end' : 'mid';
      const badgeText = isStart ? '起' : isEnd ? '終' : String(idx);
      const placeholder = isStart
        ? '選擇起點或使用 GPS'
        : isEnd
        ? '搜尋香港目的地／屋苑／單車徑'
        : `選擇中途點 ${idx}（例：海日灣）`;

      const row = document.createElement('div');
      row.className = 'wp-row';
      row.setAttribute('role', 'listitem');

      row.innerHTML = `
        <span class="wp-badge ${badgeCls}">${badgeText}</span>
        <button type="button" class="wp-trigger-btn" aria-label="${placeholder}">
          <span class="wp-trigger-text ${wp.name ? '' : 'is-placeholder'}">${this._escapeHtml(wp.name || placeholder)}</span>
          <span class="wp-trigger-chevron">🔍</span>
        </button>
        <div class="wp-controls">
          ${
            !isStart && !isEnd
              ? `
                <button type="button" class="wp-ctrl-btn" data-move="up" ${idx <= 1 ? 'disabled' : ''} title="上移">↑</button>
                <button type="button" class="wp-ctrl-btn" data-move="down" ${idx >= total - 2 ? 'disabled' : ''} title="下移">↓</button>
                <button type="button" class="wp-ctrl-btn danger" data-remove="1" title="刪除中途點">×</button>
              `
              : ''
          }
        </div>
      `;

      row.querySelector('.wp-trigger-btn').addEventListener('click', () => {
        this._openSearchOverlay(idx);
      });

      row.querySelector('[data-move="up"]')?.addEventListener('click', () => {
        if (idx > 1) {
          [this.state.waypoints[idx - 1], this.state.waypoints[idx]] = [
            this.state.waypoints[idx],
            this.state.waypoints[idx - 1]
          ];
          this._renderWaypoints();
          if (this._hasValidEndpoints()) this.calculateAndDisplayRoute();
        }
      });

      row.querySelector('[data-move="down"]')?.addEventListener('click', () => {
        if (idx < total - 2) {
          [this.state.waypoints[idx + 1], this.state.waypoints[idx]] = [
            this.state.waypoints[idx],
            this.state.waypoints[idx + 1]
          ];
          this._renderWaypoints();
          if (this._hasValidEndpoints()) this.calculateAndDisplayRoute();
        }
      });

      row.querySelector('[data-remove="1"]')?.addEventListener('click', () => {
        this.state.waypoints.splice(idx, 1);
        this._renderWaypoints();
        if (this._hasValidEndpoints()) this.calculateAndDisplayRoute();
      });

      container.appendChild(row);
    });
  }

  /* ==========================================================================
     GOOGLE MAPS STYLE FULL-SCREEN SEARCH OVERLAY
     ========================================================================== */
  _getRoleLabel(idx) {
    if (idx === 0) return '起點';
    if (idx === this.state.waypoints.length - 1) return '終點';
    return `中途點 ${idx}`;
  }

  _openSearchOverlay(wpIdx) {
    this.state.searchTargetIdx = wpIdx;
    const roleLabel = this._getRoleLabel(wpIdx);
    const current = this.state.waypoints[wpIdx];

    this.dom.searchOverlayInput.placeholder = `設定${roleLabel} — 搜尋香港地點、屋苑、單車徑…`;
    this.dom.searchOverlayInput.value = current && !current.isGps ? current.name || '' : '';
    this.dom.btnSearchClear.classList.toggle('hidden', this.dom.searchOverlayInput.value.length === 0);

    this.dom.searchOverlay.classList.remove('hidden');
    // Always show default hotspots + recent searches until user taps "🔍 搜尋" or presses Search
    this._renderSearchDefaultLists();

    setTimeout(() => this.dom.searchOverlayInput.focus(), 60);
  }

  async _executeManualSearch() {
    const query = this.dom.searchOverlayInput.value.trim();
    if (!query) {
      this._renderSearchDefaultLists();
      this.showToast('請輸入香港地點、屋苑或單車徑名稱');
      return;
    }

    this.dom.searchOverlayInput.blur();
    this.dom.btnSearchSubmit.disabled = true;
    this.dom.btnSearchSubmit.textContent = '搜尋中…';
    this.dom.searchResultsArea.innerHTML = `<div class="search-loading-state">🔍 正在搜尋香港「${this._escapeHtml(query)}」…</div>`;

    try {
      const results = await searchHKPlaces(query);
      this._renderSearchQueryResults(results, query);
    } finally {
      this.dom.btnSearchSubmit.disabled = false;
      this.dom.btnSearchSubmit.textContent = '🔍 搜尋';
    }
  }

  _closeSearchOverlay() {
    this.dom.searchOverlay.classList.add('hidden');
    this.dom.searchOverlayInput.blur();
  }

  _getRecentSearches() {
    try {
      const arr = JSON.parse(localStorage.getItem(RECENT_SEARCH_KEY) || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch (_) {
      return [];
    }
  }

  _saveRecentSearch(place) {
    if (!place || !place.name || !Number.isFinite(place.lat)) return;
    const list = this._getRecentSearches().filter((item) => item.name !== place.name);
    list.unshift({
      name: place.name,
      sub: place.sub || '香港',
      lat: place.lat,
      lng: place.lng,
      category: place.category || 'landmark'
    });
    try {
      localStorage.setItem(RECENT_SEARCH_KEY, JSON.stringify(list.slice(0, 8)));
    } catch (_) {
      // Ignore
    }
  }

  _renderSearchDefaultLists() {
    const area = this.dom.searchResultsArea;
    area.innerHTML = '';

    // 1. Popular HK Cycling Hotspots (Query-only -> runs live Nominatim + Universal Spatial Pipeline)
    const hotHeader = document.createElement('div');
    hotHeader.className = 'search-section-header';
    hotHeader.innerHTML = '<span>⭐ 常用單車熱點</span>';
    area.appendChild(hotHeader);
    area.appendChild(this._buildPlaceListElement(HK_QUICK_SUGGESTIONS, false));

    // 2. Recent Searches
    const recents = this._getRecentSearches();
    if (recents.length > 0) {
      const secHeader = document.createElement('div');
      secHeader.className = 'search-section-header';
      secHeader.innerHTML = `
        <span>🕒 近期搜尋紀錄</span>
        <button type="button" class="search-clear-history-btn">清除紀錄</button>
      `;
      secHeader.querySelector('.search-clear-history-btn').addEventListener('click', () => {
        localStorage.removeItem(RECENT_SEARCH_KEY);
        this._renderSearchDefaultLists();
      });
      area.appendChild(secHeader);
      area.appendChild(this._buildPlaceListElement(recents, true));
    }
  }

  _renderSearchQueryResults(results, query) {
    const area = this.dom.searchResultsArea;
    area.innerHTML = '';

    if (!results || results.length === 0) {
      area.innerHTML = `<div class="search-empty-state">找不到「${this._escapeHtml(query)}」的香港地點，請嘗試其他關鍵字或使用「在地圖上點選」。</div>`;
      return;
    }

    const header = document.createElement('div');
    header.className = 'search-section-header';
    header.innerHTML = `<span>🔍 香港搜尋建議（${results.length}）</span>`;
    area.appendChild(header);
    area.appendChild(this._buildPlaceListElement(results, false));
  }

  _buildPlaceListElement(items, isRecent) {
    const ul = document.createElement('ul');
    ul.className = 'search-list';

    items.forEach((item) => {
      const iconEmoji = isRecent
        ? '🕒'
        : item.category === 'cycle'
        ? '🚲'
        : item.category === 'estate'
        ? '🏢'
        : '📍';
      const iconCls = isRecent ? 'cat-recent' : item.category === 'estate' ? 'cat-estate' : '';

      const li = document.createElement('li');
      li.className = 'search-list-item';
      li.innerHTML = `
        <div class="sli-icon ${iconCls}">${iconEmoji}</div>
        <div class="sli-body">
          <div class="sli-title">${this._escapeHtml(item.name)}</div>
          <div class="sli-sub">${this._escapeHtml(item.sub || '香港')}</div>
        </div>
      `;
      li.addEventListener('click', () => this._selectSearchPlace(item));
      ul.appendChild(li);
    });

    return ul;
  }

  async _selectSearchPlace(place) {
    const idx = this.state.searchTargetIdx;
    if (idx === null) return;

    // If user tapped a query-only hotspot suggestion, resolve via Nominatim first
    let targetPlace = place;
    if (!Number.isFinite(place.lat) && place.query) {
      this.dom.searchResultsArea.innerHTML = `<div class="search-loading-state">🔍 正在定位「${this._escapeHtml(place.name)}」建築物大門…</div>`;
      const found = await searchHKPlaces(place.query);
      if (!found || found.length === 0) {
        this.showToast(`找不到「${place.name}」，請嘗試其他關鍵字`);
        this._renderSearchDefaultLists();
        return;
      }
      targetPlace = { ...found[0], name: place.name };
    }

    this._closeSearchOverlay();
    await this._applyResolvedPlaceToWaypoint(idx, targetPlace);
    this._saveRecentSearch({
      ...targetPlace,
      lat: this.state.waypoints[idx].lat,
      lng: this.state.waypoints[idx].lng
    });

    if (this._hasValidEndpoints()) {
      this.calculateAndDisplayRoute();
    } else {
      this.mapEngine.flyTo(this.state.waypoints[idx].lat, this.state.waypoints[idx].lng, 16);
    }
  }

  /**
   * Run Universal 4-Step Spatial Pipeline (OSM Entrance / Building Edge / Anti-Ocean & Anti-Highway Clamp)
   * on ANY selected waypoint across Hong Kong.
   */
  async _applyResolvedPlaceToWaypoint(wpIdx, place) {
    const resolved = await resolveUniversalGateLocation(place.lat, place.lng, {
      officialTracksGeoJSON: this.mapEngine?.officialTracksGeoJSON,
      sharedTracksGeoJSON: this.mapEngine?.osmSharedGeoJSON
    });

    this.state.waypoints[wpIdx] = {
      ...this.state.waypoints[wpIdx],
      name: place.name,
      lat: resolved.lat,
      lng: resolved.lng,
      centerLat: place.lat,
      centerLng: place.lng,
      entranceLat: resolved.aligned ? resolved.lat : null,
      entranceLng: resolved.aligned ? resolved.lng : null,
      usingEntrance: resolved.aligned,
      entranceLabel: resolved.label || '',
      isGps: false
    };

    this._renderWaypoints();
    this._updateEntranceBadgeUI();

    if (resolved.clampedFromWater) {
      this.showToast('🌊 該位置位於水域或無道路區域，已自動吸附至最近岸邊單車徑');
    } else if (resolved.aligned && wpIdx === this.state.waypoints.length - 1) {
      this.showToast(`🚪 已自動對齊「${place.name}」${resolved.label || '臨路大門'}`);
    }
  }

  _updateEntranceBadgeUI() {
    const dest = this.state.waypoints[this.state.waypoints.length - 1];
    const btn = this.dom.btnToggleEntrance;
    if (!btn) return;

    if (dest && Number.isFinite(dest.entranceLat)) {
      btn.classList.remove('hidden');
      if (dest.usingEntrance) {
        btn.classList.remove('is-center');
        btn.textContent = `🚪 已自動對齊屋苑／大廈大門（點擊切回中心點）`;
      } else {
        btn.classList.add('is-center');
        btn.textContent = `📍 目前使用中心點（點擊切回大門）`;
      }
    } else {
      btn.classList.add('hidden');
    }
  }

  /* ==========================================================================
     CENTER CROSSHAIR PIN MODE (Drag Map -> Confirm Exact Location / Gate)
     ========================================================================== */
  _enterCenterPinMode(wpIdx, { gateMode = false } = {}) {
    this.state.pickingIndex = wpIdx;
    this.state.pickingGateMode = gateMode;
    this.dom.pinBarRole.textContent = gateMode ? '🚪 微調大門／閘口位置' : `設定${this._getRoleLabel(wpIdx)}`;
    this.dom.btnConfirmPick.textContent = gateMode ? '✓ 確認大門位置' : '✓ 確認此位置';
    this.dom.centerPinOverlay.classList.remove('hidden');
    this.dom.centerPinBar.classList.remove('hidden');

    // Temporarily hide top mini bar & bottom sheet for unobstructed map aiming
    this.dom.topMiniBar.classList.add('hidden');
    this.dom.legendPopover.classList.add('hidden');
    this.dom.bottomSheet.classList.add('hidden');

    const center = this.mapEngine.map?.getCenter();
    if (center) {
      this._handleCenterPinMove({ lat: center.lat, lng: center.lng });
    }
  }

  _exitCenterPinMode() {
    this.state.pickingIndex = null;
    this.state.pickingGateMode = false;
    this.dom.btnConfirmPick.textContent = '✓ 確認此位置';
    this.dom.centerPinOverlay.classList.add('hidden');
    this.dom.centerPinBar.classList.add('hidden');
    this.dom.topMiniBar.classList.remove('hidden');
    this.dom.bottomSheet.classList.remove('hidden');
  }

  _handleCenterPinMove({ lat, lng }) {
    if (this.state.pickingIndex === null) return;
    this.state.pickedCenterCoords = { lat, lng };
    this.dom.pinBarAddress.textContent = `${lat.toFixed(5)}, ${lng.toFixed(5)}（解析地址中…）`;

    clearTimeout(this.pinReverseTimer);
    this.pinReverseTimer = setTimeout(async () => {
      const name = await reverseGeocodeHK(lat, lng);
      if (this.state.pickingIndex !== null) {
        this.state.pickedCenterName = name;
        this.dom.pinBarAddress.textContent = this.state.pickingGateMode
          ? `大門座標：${name} (${lat.toFixed(5)}, ${lng.toFixed(5)})`
          : name;
      }
    }, 350);
  }

  async _confirmCenterPin() {
    const idx = this.state.pickingIndex;
    const coords = this.state.pickedCenterCoords;
    const isGateMode = this.state.pickingGateMode;
    if (idx === null || !coords) {
      this._exitCenterPinMode();
      return;
    }

    // Apply Universal Anti-Ocean & Anti-Highway Land Clamp to manual crosshair pins too!
    const resolved = await resolveUniversalGateLocation(coords.lat, coords.lng, {
      officialTracksGeoJSON: this.mapEngine?.officialTracksGeoJSON,
      sharedTracksGeoJSON: this.mapEngine?.osmSharedGeoJSON
    });
    const finalLat = resolved.clampedFromWater ? resolved.lat : coords.lat;
    const finalLng = resolved.clampedFromWater ? resolved.lng : coords.lng;

    if (resolved.clampedFromWater) {
      this.showToast('🌊 該位置位於水域或無道路區域，已自動吸附至最近岸邊單車徑');
    }

    if (isGateMode) {
      const wp = this.state.waypoints[idx];
      wp.centerLat = wp.centerLat ?? wp.lat;
      wp.centerLng = wp.centerLng ?? wp.lng;
      wp.entranceLat = finalLat;
      wp.entranceLng = finalLng;
      wp.entranceLabel = resolved.clampedFromWater ? '最近岸邊單車徑' : '自訂大門／閘口';
      wp.usingEntrance = true;
      wp.lat = finalLat;
      wp.lng = finalLng;
      this._exitCenterPinMode();
      this._updateEntranceBadgeUI();
      if (!resolved.clampedFromWater) {
        this.showToast(`🚪 已更新「${wp.name}」大門位置，重新規劃路線`);
      }
      if (this._hasValidEndpoints()) this.calculateAndDisplayRoute();
      return;
    }

    const name = this.state.pickedCenterName || `${finalLat.toFixed(4)}, ${finalLng.toFixed(4)}`;
    this.state.waypoints[idx] = {
      ...this.state.waypoints[idx],
      name,
      lat: finalLat,
      lng: finalLng,
      centerLat: coords.lat,
      centerLng: coords.lng,
      entranceLat: resolved.aligned ? finalLat : null,
      entranceLng: resolved.aligned ? finalLng : null,
      usingEntrance: resolved.aligned,
      entranceLabel: resolved.label || '',
      isGps: false
    };
    this._saveRecentSearch({ name, sub: '地圖選點', lat: finalLat, lng: finalLng, category: 'landmark' });
    this._exitCenterPinMode();
    this._renderWaypoints();
    if (!resolved.clampedFromWater) this.showToast(`已選定：${name}`);
    if (this._hasValidEndpoints()) this.calculateAndDisplayRoute();
  }

  _handleMapClick({ lat, lng }) {
    if (this.state.isNavigating || this.state.pickingIndex !== null) return;
    this.mapEngine.showMapClickPopup(lat, lng);
  }

  _hasValidEndpoints() {
    const start = this.state.waypoints[0];
    const end = this.state.waypoints[this.state.waypoints.length - 1];
    return Number.isFinite(start?.lat) && Number.isFinite(end?.lat);
  }

  /* ==========================================================================
     ROUTE CALCULATION & PREVIEW UI
     ========================================================================== */
  async calculateAndDisplayRoute() {
    if (!this._hasValidEndpoints()) {
      this.showToast('請先選擇目的地或點選熱門快捷地點');
      return;
    }

    this.dom.btnCalcRoute.textContent = '計算中…';
    this.dom.btnCalcRoute.disabled = true;

    try {
      const route = await calculateMultiWaypointRoute(this.state.waypoints, {
        mode: this.state.routeMode,
        cruiseSpeedKmh: this.state.cruiseSpeedKmh,
        officialTracksGeoJSON: this.mapEngine.officialTracksGeoJSON,
        sharedTracksGeoJSON: this.mapEngine.osmSharedGeoJSON
      });

      this.state.activeRoute = route;
      this.mapEngine.renderRoute(route);
      this._renderRoutePreview(route);
      this._setSheetState('half');
      this.showToast(`路線已規劃：${formatShortKm(route.totalDistanceMeters)} · 單車徑覆蓋 ${route.cycleCoveragePct}%`);
      return route;
    } catch (err) {
      this.showToast(err.message || '路線規劃失敗，請重試');
      return null;
    } finally {
      this.dom.btnCalcRoute.textContent = '規劃路線';
      this.dom.btnCalcRoute.disabled = false;
    }
  }

  _refreshRouteDurationWithSpeed() {
    const r = this.state.activeRoute;
    if (!r) return;
    const effective =
      r.mode === 'delivery_fast'
        ? Math.min(30, this.state.cruiseSpeedKmh * 1.12)
        : r.mode === 'flat_route'
        ? Math.max(10, this.state.cruiseSpeedKmh * 0.96)
        : this.state.cruiseSpeedKmh;
    r.effectiveSpeedKmh = Math.round(effective);
    r.estimatedMinutes = Math.max(1, Math.round((r.totalDistanceMeters / 1000 / effective) * 60));
    this.dom.previewDuration.textContent = `${r.estimatedMinutes} 分鐘`;
    this.dom.previewSpeed.textContent = `${r.effectiveSpeedKmh} km/h`;
  }

  _renderRoutePreview(route) {
    this.dom.sheetPlanner.classList.add('hidden');
    this.dom.sheetNavigating.classList.add('hidden');
    this.dom.sheetPreview.classList.remove('hidden');
    this.dom.bottomSheet.classList.remove('nav-compact');

    this.dom.previewDuration.textContent = `${route.estimatedMinutes} 分鐘`;
    this.dom.previewDistance.textContent = formatShortKm(route.totalDistanceMeters);
    this.dom.previewModeBadge.textContent = MODE_LABELS[route.mode] || '🛤️ 純單車徑';
    this.dom.previewCoverage.textContent = `${route.cycleCoveragePct}%`;
    this.dom.previewElevation.textContent = `+${route.elevationGainM} m`;
    this.dom.previewSpeed.textContent = `${route.effectiveSpeedKmh} km/h`;

    this.dom.segmentPills.innerHTML = route.legSummaries
      .map(
        (leg) =>
          `<span class="segment-pill">${leg.fromLabel} → ${leg.toLabel}：${formatShortKm(leg.distanceMeters)}</span>`
      )
      .join('');

    this._updateEntranceBadgeUI();

    this.dom.stepsCountBadge.textContent = `${route.steps.length} 步`;
    this.dom.stepsList.innerHTML = route.steps
      .map(
        (s) => `
        <li class="step-item">
          <div class="step-icon">${s.emoji}</div>
          <div class="step-body">
            <div class="step-text">${this._escapeHtml(s.instruction)}</div>
            <div class="step-meta">${s.distanceMeters > 0 ? formatDistanceHK(s.distanceMeters) : '到達點'}</div>
          </div>
        </li>
      `
      )
      .join('');
  }

  /* ==========================================================================
     LIVE NAVIGATION & INDOOR DEMO SIMULATION MODE
     ========================================================================== */
  async startNavigation({ simulate = false } = {}) {
    const route = this.state.activeRoute;
    if (!route || !route.coordinates || route.coordinates.length < 2) {
      this.showToast('請先規劃路線');
      return;
    }

    this.state.isNavigating = true;
    this.state.isSimulating = simulate;
    this.state.currentStepIdx = 0;
    this.state.announcedSteps = new Set();
    this.state.announcedHazards = new Set();

    this.dom.topMiniBar.classList.add('hidden');
    this.dom.legendPopover.classList.add('hidden');
    this.dom.navBanner.classList.remove('hidden');

    this.dom.sheetPlanner.classList.add('hidden');
    this.dom.sheetPreview.classList.add('hidden');
    this.dom.sheetNavigating.classList.remove('hidden');
    this.dom.bottomSheet.classList.add('nav-compact');
    this.dom.simModeTag.classList.toggle('hidden', !simulate);
    this._setSheetState('collapsed');

    this.state.is3D = true;
    this.dom.btnViewMode.classList.add('active');
    this.dom.viewModeLabel.textContent = '3D';

    // Synchronously unlock mobile audio autoplay on click BEFORE any await!
    const firstStep = route.steps[0];
    this._updateNavBanner(firstStep, route.steps[1], firstStep?.distanceMeters || 0);
    const destName = route.waypoints[route.waypoints.length - 1]?.name || '目的地';
    this.voice.unlockAndAnnounceStart(`前往${destName}。${firstStep?.instruction || ''}`);

    const wakeOk = await this.voice.requestWakeLock();
    this.dom.navWakelockStatus.textContent = wakeOk ? '🔆 螢幕常亮保護中' : 'ℹ️ 瀏覽器未支援常亮鎖';

    if (simulate) {
      this._startSimulationLoop(route);
    } else {
      this._startLiveGpsTracking();
    }
  }

  stopNavigation() {
    this.state.isNavigating = false;
    this.state.isSimulating = false;

    if (this.simIntervalId) {
      clearInterval(this.simIntervalId);
      this.simIntervalId = null;
    }

    this.voice.releaseWakeLock();

    this.dom.navBanner.classList.add('hidden');
    this.dom.navHazardAlert.classList.add('hidden');
    this.dom.topMiniBar.classList.remove('hidden');
    this.dom.bottomSheet.classList.remove('nav-compact');

    if (this.state.activeRoute) {
      this.dom.sheetNavigating.classList.add('hidden');
      this.dom.sheetPreview.classList.remove('hidden');
      this._setSheetState('half');
    } else {
      this.dom.sheetNavigating.classList.add('hidden');
      this.dom.sheetPlanner.classList.remove('hidden');
      this._setSheetState('half');
    }

    this.mapEngine.resetRouteProgress();
    this.mapEngine.setViewMode3D(false);
    this.state.is3D = false;
    this.dom.btnViewMode.classList.remove('active');
    this.dom.viewModeLabel.textContent = '2D';
    this.showToast('已結束導航');
  }

  _startSimulationLoop(route) {
    const coords = route.coordinates;
    const cumDist = [0];
    for (let i = 1; i < coords.length; i++) {
      cumDist.push(
        cumDist[i - 1] + haversineMeters(coords[i - 1][1], coords[i - 1][0], coords[i][1], coords[i][0])
      );
    }
    const totalMeters = cumDist[cumDist.length - 1];
    const simSpeedKmh = Math.max(18, this.state.cruiseSpeedKmh + 4);
    const metersPerTick = ((simSpeedKmh * 1000) / 3600) * 0.5;

    let traveled = 0;

    const tick = () => {
      if (!this.state.isNavigating || !this.state.isSimulating) return;

      traveled = Math.min(totalMeters, traveled + metersPerTick);

      let segIdx = 0;
      while (segIdx < cumDist.length - 2 && cumDist[segIdx + 1] < traveled) {
        segIdx++;
      }
      const segLen = Math.max(0.001, cumDist[segIdx + 1] - cumDist[segIdx]);
      const frac = Math.min(1, Math.max(0, (traveled - cumDist[segIdx]) / segLen));

      const p1 = coords[segIdx];
      const p2 = coords[segIdx + 1];
      const lat = p1[1] + (p2[1] - p1[1]) * frac;
      const lng = p1[0] + (p2[0] - p1[0]) * frac;
      const heading = computeBearing(p1[1], p1[0], p2[1], p2[0]);

      const jitterSpeed = Math.round(simSpeedKmh + (Math.random() * 2 - 1));
      this._onNavigationPositionUpdate({
        lat,
        lng,
        heading,
        speedKmh: jitterSpeed,
        remainingMeters: Math.max(0, totalMeters - traveled)
      });

      if (traveled >= totalMeters) {
        const destName = route.waypoints[route.waypoints.length - 1]?.name || '目的地';
        this.voice.speak(`已經到達目的地${destName}大門附近，模擬導航完成。`, {
          key: 'arrived-final',
          force: true,
          vibrate: [150, 80, 150, 80, 200]
        });
        this.showToast(`🏁 已經到達目的地大門附近：${destName}`);
        setTimeout(() => {
          if (this.state.isSimulating) this.stopNavigation();
        }, 2500);
      }
    };

    tick();
    this.simIntervalId = setInterval(tick, 500);
  }

  _onNavigationPositionUpdate({ lat, lng, heading, speedKmh, remainingMeters = null }) {
    const route = this.state.activeRoute;
    if (!route) return;

    this.state.userLocation = { ...this.state.userLocation, lat, lng, heading, speedKmh };
    this.mapEngine.updateUserLocation(lat, lng, heading, true);
    const routeProgress = this.mapEngine.updateRouteProgress(lat, lng);

    // Unified single-source-of-truth remaining & traveled distance from fullRouteCoordinates
    const endPt = route.waypoints[route.waypoints.length - 1];
    const remDist =
      routeProgress !== null
        ? routeProgress.remainingMeters
        : remainingMeters !== null
        ? remainingMeters
        : haversineMeters(lat, lng, endPt.lat, endPt.lng);
    const traveledDist =
      routeProgress !== null
        ? routeProgress.traveledMeters
        : Math.max(0, (route.totalDistanceMeters || 0) - remDist);

    // Find next upcoming step along the exact same unified polyline distance
    const steps = route.steps || [];
    let upcomingIdx = steps.length - 1;
    for (let i = 1; i < steps.length; i++) {
      const stepAt = Number.isFinite(steps[i].routeDistMeters) ? steps[i].routeDistMeters : Infinity;
      if (stepAt > traveledDist + 12) {
        upcomingIdx = i;
        break;
      }
    }
    this.state.currentStepIdx = Math.max(0, upcomingIdx - 1);

    const activeStep = steps[upcomingIdx] || steps[steps.length - 1];
    const afterStep = steps[upcomingIdx + 1] || null;

    // Guarantee: distance to next turn is ALWAYS <= total remaining distance!
    const rawStepDist = Number.isFinite(activeStep?.routeDistMeters)
      ? Math.max(0, activeStep.routeDistMeters - traveledDist)
      : remDist;
    const distToActive = Math.min(remDist, rawStepDist);

    // Voice prompt within 55m of upcoming turn / waypoint
    if (activeStep && distToActive <= 55 && !this.state.announcedSteps.has(upcomingIdx)) {
      this.state.announcedSteps.add(upcomingIdx);
      const spokenDist = distToActive < 20 ? '前方' : `前方 ${Math.round(distToActive / 10) * 10} 米`;
      this.voice.speak(`${spokenDist}${activeStep.instruction}`, {
        key: `step-${upcomingIdx}`,
        vibrate: [100, 50, 100]
      });
    }

    this._updateNavBanner(activeStep, afterStep, distToActive);

    const hazard = this.mapEngine.findNearestHazard(lat, lng, 50);
    if (hazard) {
      this.dom.navHazardAlert.classList.remove('hidden');
      this.dom.navHazardText.textContent = `${hazard.title}（約 ${hazard.distance} 米）`;
      const hKey = `${hazard.title}_${Math.round(lat * 1000)}_${Math.round(lng * 1000)}`;
      if (!this.state.announcedHazards.has(hKey)) {
        this.state.announcedHazards.add(hKey);
        const cantoneseHazard =
          hazard.kind === 'ramp'
            ? `前面 ${hazard.distance} 米設有單車斜道，請減慢車速。`
            : `前面係落車推車位，請小心行人。`;
        this.voice.speak(cantoneseHazard, {
          key: hKey,
          vibrate: [180, 60, 180]
        });
      }
    } else {
      this.dom.navHazardAlert.classList.add('hidden');
    }

    const speedForEta = Math.max(10, speedKmh > 4 ? speedKmh : this.state.cruiseSpeedKmh);
    const remMin = Math.max(1, Math.round((remDist / 1000 / speedForEta) * 60));
    const etaDate = new Date(Date.now() + remMin * 60000);
    const etaStr = `${String(etaDate.getHours()).padStart(2, '0')}:${String(etaDate.getMinutes()).padStart(2, '0')}`;

    this.dom.navSpeedVal.textContent = String(Math.max(0, Math.round(speedKmh)));
    this.dom.navRemDist.textContent = formatDistanceHK(remDist);
    this.dom.navRemMin.textContent = `${remMin} 分鐘`;
    this.dom.navEtaTime.textContent = etaStr;
    this.dom.navWaypointProgress.textContent = `前往：${endPt.name || '終點'}`;
  }

  _updateNavBanner(step, nextStep, distMeters) {
    if (!step) return;
    this.dom.navArrowIcon.innerHTML = step.svg;
    this.dom.navStepDist.textContent = formatDistanceHK(distMeters);
    this.dom.navStepRoad.textContent = step.instruction;
    this.dom.navNextPreview.textContent = nextStep ? nextStep.instruction : '即將到達目的地';
  }

  /* ==========================================================================
     GEOLOCATION
     ========================================================================== */
  _initGeolocation() {
    this._requestSingleGps(false);
  }

  _requestSingleGps(centerMap = false) {
    if (!('geolocation' in navigator)) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude: lat, longitude: lng, heading, speed } = pos.coords;
        this.state.userLocation = {
          lat,
          lng,
          heading: heading || 0,
          speedKmh: speed ? speed * 3.6 : 0,
          isRealGps: true
        };
        this.mapEngine.updateUserLocation(lat, lng, heading || 0, false);

        if (this.state.waypoints[0]?.isGps) {
          this.state.waypoints[0].lat = lat;
          this.state.waypoints[0].lng = lng;
        }
        if (centerMap) {
          this.mapEngine.flyTo(lat, lng, 16);
          this.showToast('已定位至你的目前 GPS 位置');
        }
      },
      () => {
        if (centerMap) this.showToast('未能取得 GPS，已定位至香港科學園');
      },
      { enableHighAccuracy: true, timeout: 6000, maximumAge: 15000 }
    );
  }

  _startLiveGpsTracking() {
    if (!('geolocation' in navigator)) {
      this.showToast('此裝置不支援 GPS，建議使用「模擬導航」');
      return;
    }
    if (this.gpsWatchId !== null) navigator.geolocation.clearWatch(this.gpsWatchId);
    this.gpsWatchId = navigator.geolocation.watchPosition(
      (pos) => {
        if (!this.state.isNavigating || this.state.isSimulating) return;
        const { latitude: lat, longitude: lng, heading, speed } = pos.coords;
        const speedKmh = speed && speed > 0 ? speed * 3.6 : 0;
        this._onNavigationPositionUpdate({
          lat,
          lng,
          heading: heading || this.state.userLocation.heading || 0,
          speedKmh
        });
      },
      (err) => {
        console.warn('[GPS] Watch error:', err.message);
      },
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 10000 }
    );
  }

  /* ==========================================================================
     DRAGGABLE 3-STATE BOTTOM SHEET
     ========================================================================== */
  _initBottomSheetDrag() {
    const sheet = this.dom.bottomSheet;
    const handle = this.dom.sheetHandle;
    let dragging = false;
    let startY = 0;
    let startHeight = 0;

    const getPxHeights = () => {
      const vh = window.innerHeight;
      return {
        collapsed: sheet.classList.contains('nav-compact') ? 112 : 154,
        half: Math.round(vh * 0.44),
        full: Math.round(vh * 0.78)
      };
    };

    const onStart = (clientY) => {
      dragging = true;
      startY = clientY;
      startHeight = sheet.getBoundingClientRect().height;
      sheet.classList.add('is-dragging');
    };

    const onMove = (clientY) => {
      if (!dragging) return;
      const delta = startY - clientY;
      const h = getPxHeights();
      const clamped = Math.max(h.collapsed - 10, Math.min(h.full + 16, startHeight + delta));
      sheet.style.height = `${clamped}px`;
    };

    const onEnd = () => {
      if (!dragging) return;
      dragging = false;
      sheet.classList.remove('is-dragging');
      const currentH = sheet.getBoundingClientRect().height;
      const h = getPxHeights();
      sheet.style.height = '';

      const diffs = [
        { state: 'collapsed', d: Math.abs(currentH - h.collapsed) },
        { state: 'half', d: Math.abs(currentH - h.half) },
        { state: 'full', d: Math.abs(currentH - h.full) }
      ];
      diffs.sort((a, b) => a.d - b.d);
      this._setSheetState(diffs[0].state);
    };

    handle.addEventListener('pointerdown', (e) => {
      handle.setPointerCapture(e.pointerId);
      onStart(e.clientY);
    });
    handle.addEventListener('pointermove', (e) => onMove(e.clientY));
    handle.addEventListener('pointerup', () => onEnd());
    handle.addEventListener('pointercancel', () => onEnd());

    handle.addEventListener('dblclick', () => {
      const next =
        this.state.sheetState === 'collapsed'
          ? 'half'
          : this.state.sheetState === 'half'
          ? 'full'
          : 'collapsed';
      this._setSheetState(next);
    });
  }

  _setSheetState(nextState) {
    this.state.sheetState = nextState;
    const sheet = this.dom.bottomSheet;
    sheet.classList.remove('state-collapsed', 'state-half', 'state-full');
    sheet.classList.add(`state-${nextState}`);

    if (nextState === 'collapsed') {
      this.dom.rightFabStack.style.bottom = sheet.classList.contains('nav-compact')
        ? 'calc(132px + env(safe-area-inset-bottom))'
        : 'calc(176px + env(safe-area-inset-bottom))';
    } else if (nextState === 'half') {
      this.dom.rightFabStack.style.bottom = 'calc(46dvh + env(safe-area-inset-bottom))';
    } else {
      this.dom.rightFabStack.style.bottom = 'calc(80dvh + env(safe-area-inset-bottom))';
    }
  }

  /* ==========================================================================
     URL DEEP LINK PARSER
     ========================================================================== */
  async _parseUrlDeepLinks() {
    const params = new URLSearchParams(window.location.search);
    const destLat = parseFloat(params.get('dest_lat'));
    const destLng = parseFloat(params.get('dest_lng'));
    const destName = params.get('dest_name');
    const startLat = parseFloat(params.get('start_lat'));
    const startLng = parseFloat(params.get('start_lng'));
    const startName = params.get('start_name');
    const modeParam = params.get('mode');
    const autoStart = params.get('autostart') === '1' || params.get('autostart') === 'true';
    const rawWaypoints = params.get('waypoints');

    if (modeParam && MODE_LABELS[modeParam]) {
      this.state.routeMode = modeParam;
      this.dom.modePills.forEach((b) => {
        const active = b.dataset.mode === modeParam;
        b.classList.toggle('active', active);
        b.setAttribute('aria-checked', String(active));
      });
    }

    let hasDeepLink = false;

    if (Number.isFinite(startLat) && Number.isFinite(startLng)) {
      this.state.waypoints[0] = {
        id: this._uid(),
        name: startName || `${startLat.toFixed(4)}, ${startLng.toFixed(4)}`,
        lat: startLat,
        lng: startLng,
        isGps: false
      };
      hasDeepLink = true;
    }

    if (rawWaypoints) {
      const mids = rawWaypoints
        .split('|')
        .map((seg) => seg.split(','))
        .filter(
          (parts) =>
            parts.length >= 2 && Number.isFinite(parseFloat(parts[0])) && Number.isFinite(parseFloat(parts[1]))
        )
        .map((parts, idx) => ({
          id: this._uid(),
          name: parts[2] ? decodeURIComponent(parts[2]) : `中途點 ${idx + 1}`,
          lat: parseFloat(parts[0]),
          lng: parseFloat(parts[1]),
          isGps: false
        }));
      if (mids.length > 0) {
        this.state.waypoints.splice(1, 0, ...mids);
        hasDeepLink = true;
      }
    }

    if (Number.isFinite(destLat) && Number.isFinite(destLng)) {
      const last = this.state.waypoints.length - 1;
      this.state.waypoints[last] = {
        ...this.state.waypoints[last],
        name: destName || `${destLat.toFixed(4)}, ${destLng.toFixed(4)}`,
        lat: destLat,
        lng: destLng,
        isGps: false
      };
      hasDeepLink = true;
    }

    if (hasDeepLink) {
      this._renderWaypoints();
      setTimeout(async () => {
        const route = await this.calculateAndDisplayRoute();
        if (route && autoStart) {
          this.startNavigation({ simulate: false });
        }
      }, 900);
    }
  }

  _registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      let refreshing = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (refreshing) return;
        refreshing = true;
        window.location.reload();
      });

      window.addEventListener('load', () => {
        navigator.serviceWorker
          .register('./sw.js', { updateViaCache: 'none' })
          .then((reg) => reg.update().catch(() => {}))
          .catch((err) => {
            console.warn('[SW] Registration failed:', err);
          });
      });
    }
  }

  showToast(message) {
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.textContent = message;
    this.dom.toastContainer.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transition = 'opacity 0.25s ease';
      setTimeout(() => toast.remove(), 260);
    }, 2800);
  }

  _escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }
}

// Bootstrap app
window.hkCyclePilot = new CyclePilotApp();
