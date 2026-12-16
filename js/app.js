/**
 * HK CyclePilot — Main Application Controller
 * - Multi-waypoint state & Nominatim autocomplete UI
 * - URL Query Deep Link (?dest_lat=...&dest_lng=...&dest_name=...&autostart=1 & multi-waypoints)
 * - 3-State Draggable Bottom Sheet (Collapsed / Half / Full)
 * - Live GPS Navigation & Indoor Demo Simulation Controller
 */

import { CycleMapEngine, clearAllGeoCaches } from './map.js';
import {
  searchHKPlaces,
  reverseGeocodeHK,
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

class CyclePilotApp {
  constructor() {
    this.voice = new VoiceController();
    this.mapEngine = null;

    this.state = {
      theme: localStorage.getItem('hkcp_theme') || 'light',
      cruiseSpeedKmh: Number(localStorage.getItem('hkcp_speed')) || 16,
      routeMode: 'cycle_track',
      is3D: false,
      showParking: true,
      showSupplyPOIs: false,
      sheetState: 'collapsed', // 'collapsed' | 'half' | 'full'
      userLocation: { lat: 22.4264, lng: 114.2108, heading: 0, speedKmh: 0, isRealGps: false },
      waypoints: [
        { id: this._uid(), name: '我的目前 GPS 位置', lat: 22.4264, lng: 114.2108, isGps: true },
        { id: this._uid(), name: '', lat: null, lng: null, isGps: false }
      ],
      pickingIndex: null,
      activeRoute: null,
      isNavigating: false,
      isSimulating: false,
      currentStepIdx: 0,
      announcedSteps: new Set(),
      announcedHazards: new Set()
    };

    this.gpsWatchId = null;
    this.simIntervalId = null;
    this.simState = null;
    this.searchDebounceMap = new Map();

    this._cacheDom();
    this._applyTheme(this.state.theme, false);
    this._initMap();
    this._bindEvents();
    this._initBottomSheetDrag();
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
      planningPanel: document.getElementById('planning-panel'),
      btnCollapsePlan: document.getElementById('btn-collapse-plan'),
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

      mapPickBanner: document.getElementById('map-pick-banner'),
      mapPickText: document.getElementById('map-pick-text'),
      btnCancelPick: document.getElementById('btn-cancel-pick'),

      rightFabStack: document.getElementById('right-fab-stack'),
      btnViewMode: document.getElementById('btn-view-mode'),
      viewModeLabel: document.getElementById('view-mode-label'),
      btnParkingLayer: document.getElementById('btn-parking-layer'),
      btnThemeToggle: document.getElementById('btn-theme-toggle'),
      themeIcon: document.getElementById('theme-icon'),
      btnGpsCenter: document.getElementById('btn-gps-center'),

      bottomSheet: document.getElementById('bottom-sheet'),
      sheetHandle: document.getElementById('sheet-handle'),
      sheetIdle: document.getElementById('sheet-idle'),
      idleLayerStats: document.getElementById('idle-layer-stats'),
      btnQuickDemoRoute: document.getElementById('btn-quick-demo-route'),

      sheetPreview: document.getElementById('sheet-preview'),
      previewDuration: document.getElementById('preview-duration'),
      previewDistance: document.getElementById('preview-distance'),
      previewModeBadge: document.getElementById('preview-mode-badge'),
      previewCoverage: document.getElementById('preview-coverage'),
      previewElevation: document.getElementById('preview-elevation'),
      previewSpeed: document.getElementById('preview-speed'),
      segmentPills: document.getElementById('segment-pills'),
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

      settingsModal: document.getElementById('settings-modal'),
      btnCloseSettings: document.getElementById('btn-close-settings'),
      inputCruiseSpeed: document.getElementById('input-cruise-speed'),
      labelCruiseSpeed: document.getElementById('label-cruise-speed'),
      toggleVoiceSetting: document.getElementById('toggle-voice-setting'),
      toggleVibrateSetting: document.getElementById('toggle-vibrate-setting'),
      btnTestVoice: document.getElementById('btn-test-voice'),
      btnClearCache: document.getElementById('btn-clear-cache'),

      toastContainer: document.getElementById('toast-container')
    };

    this.dom.inputCruiseSpeed.value = String(this.state.cruiseSpeedKmh);
    this.dom.labelCruiseSpeed.textContent = `${this.state.cruiseSpeedKmh} km/h`;
  }

  _initMap() {
    this.mapEngine = new CycleMapEngine('map', {
      onMapClick: (coords) => this._handleMapClick(coords),
      onStatusUpdate: (stats) => {
        const totalTracks = stats.officialTrackCount + stats.sharedCount;
        if (stats.loading) {
          this.dom.dataStatusBadge.textContent = `載入真實單車徑中…（已載入 ${totalTracks} 條）`;
        } else {
          this.dom.dataStatusBadge.textContent = `已載入 ${totalTracks} 條真實單車徑、${stats.parkingCount} 個單車泊位`;
        }
        this.dom.idleLayerStats.textContent = `已載入 ${totalTracks} 條真實單車徑、${stats.parkingCount} 個單車泊位及 ${stats.hazardCount} 個推車提示`;
      },
      onQuickAction: async (action, payload) => {
        const name = payload.name || (await reverseGeocodeHK(payload.lat, payload.lng));
        if (action === 'set_dest') {
          const endIdx = this.state.waypoints.length - 1;
          this.state.waypoints[endIdx] = {
            ...this.state.waypoints[endIdx],
            name,
            lat: payload.lat,
            lng: payload.lng,
            isGps: false
          };
          this._renderWaypoints();
          this.calculateAndDisplayRoute();
        } else if (action === 'add_mid') {
          const insertIdx = Math.max(1, this.state.waypoints.length - 1);
          this.state.waypoints.splice(insertIdx, 0, {
            id: this._uid(),
            name,
            lat: payload.lat,
            lng: payload.lng,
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

  _bindEvents() {
    // Collapse / Expand top planning card
    this.dom.btnCollapsePlan.addEventListener('click', () => {
      const collapsed = this.dom.planningPanel.classList.toggle('collapsed');
      this.dom.btnCollapsePlan.textContent = collapsed ? '▼' : '▲';
    });

    // Add intermediate waypoint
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
    this.dom.btnCalcRoute.addEventListener('click', () => {
      this.calculateAndDisplayRoute();
    });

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
        if (this._hasValidEndpoints()) {
          this.calculateAndDisplayRoute();
        }
      });
    });

    // Quick Destination Chips
    this.dom.quickChips.forEach((chip) => {
      chip.addEventListener('click', () => {
        const lat = parseFloat(chip.dataset.lat);
        const lng = parseFloat(chip.dataset.lng);
        const name = chip.dataset.name;
        const last = this.state.waypoints.length - 1;
        this.state.waypoints[last] = {
          ...this.state.waypoints[last],
          name,
          lat,
          lng,
          isGps: false
        };
        this._renderWaypoints();
        this.calculateAndDisplayRoute();
      });
    });

    // Quick Demo Multi-Waypoint Route (科學園 1W → 海日灣 → 大埔海濱公園)
    this.dom.btnQuickDemoRoute.addEventListener('click', () => {
      this.state.waypoints = [
        { id: this._uid(), name: '香港科學園 1W 大樓', lat: 22.4268, lng: 114.2121, isGps: false },
        { id: this._uid(), name: '海日灣 (Centra Horizon)', lat: 22.4316, lng: 114.2016, isGps: false },
        { id: this._uid(), name: '大埔海濱公園', lat: 22.4508, lng: 114.1795, isGps: false }
      ];
      this._renderWaypoints();
      this.calculateAndDisplayRoute();
    });

    // Supply POIs Toggle (Toilets, Water, Convenience Stores)
    this.dom.btnPoiToggle.addEventListener('click', () => {
      this.state.showSupplyPOIs = !this.state.showSupplyPOIs;
      this.dom.btnPoiToggle.classList.toggle('active', this.state.showSupplyPOIs);
      this.dom.btnPoiToggle.setAttribute('aria-pressed', String(this.state.showSupplyPOIs));
      this.mapEngine.setSupplyPOIsVisible(this.state.showSupplyPOIs);
      this.showToast(this.state.showSupplyPOIs ? '已顯示沿途補給（公廁／飲水機／便利店）' : '已隱藏補給設施');
    });

    // Cancel map pick mode
    this.dom.btnCancelPick.addEventListener('click', () => this._exitMapPickMode());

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

    // Start Live Navigation & Demo Simulation
    this.dom.btnStartNav.addEventListener('click', () => this.startNavigation({ simulate: false }));
    this.dom.btnSimNav.addEventListener('click', () => this.startNavigation({ simulate: true }));
    this.dom.btnStopNav.addEventListener('click', () => this.stopNavigation());

    // Voice mute/unmute during nav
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
      if (this.state.activeRoute) {
        this._refreshRouteDurationWithSpeed();
      }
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
    });

    this.dom.btnClearCache.addEventListener('click', () => {
      clearAllGeoCaches();
      this.showToast('已清除本地單車路網及搜尋快取');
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
     MULTI-WAYPOINT LIST RENDERING & AUTOCOMPLETE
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
        ? '輸入起點或使用 GPS'
        : isEnd
        ? '輸入香港目的地／屋苑／單車徑'
        : `輸入中途點 ${idx}（例：海日灣）`;

      const row = document.createElement('div');
      row.className = 'wp-row';
      row.setAttribute('role', 'listitem');

      row.innerHTML = `
        <span class="wp-badge ${badgeCls}">${badgeText}</span>
        <div class="wp-input-wrap">
          <input
            type="text"
            class="wp-input"
            value="${this._escapeAttr(wp.name)}"
            placeholder="${placeholder}"
            autocomplete="off"
          />
          <button
            type="button"
            class="wp-pick-btn ${this.state.pickingIndex === idx ? 'picking' : ''}"
            title="在地圖上選點"
            aria-label="在地圖上選點"
          >🎯</button>
          <ul class="autocomplete-dropdown hidden"></ul>
        </div>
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

      const input = row.querySelector('.wp-input');
      const dropdown = row.querySelector('.autocomplete-dropdown');
      const pickBtn = row.querySelector('.wp-pick-btn');

      // Debounced HK place search
      input.addEventListener('input', (e) => {
        const val = e.target.value;
        wp.name = val;
        wp.isGps = false;
        if (!val.trim()) {
          wp.lat = null;
          wp.lng = null;
          dropdown.classList.add('hidden');
          return;
        }
        clearTimeout(this.searchDebounceMap.get(wp.id));
        const timer = setTimeout(async () => {
          const results = await searchHKPlaces(val);
          this._renderAutocomplete(dropdown, results, idx);
        }, 280);
        this.searchDebounceMap.set(wp.id, timer);
      });

      input.addEventListener('focus', async () => {
        if (wp.isGps) input.select();
        if (input.value.trim().length >= 1 && !wp.isGps) {
          const results = await searchHKPlaces(input.value);
          this._renderAutocomplete(dropdown, results, idx);
        }
      });

      input.addEventListener('blur', () => {
        setTimeout(() => dropdown.classList.add('hidden'), 180);
      });

      pickBtn.addEventListener('click', () => {
        this._enterMapPickMode(idx, isStart ? '起點' : isEnd ? '終點' : `中途點 ${idx}`);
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

  _renderAutocomplete(dropdown, results, wpIdx) {
    if (!results || results.length === 0) {
      dropdown.classList.add('hidden');
      return;
    }
    dropdown.innerHTML = '';
    results.forEach((item) => {
      const li = document.createElement('li');
      li.className = 'autocomplete-item';
      li.innerHTML = `<span class="ac-title">${this._escapeHtml(item.name)}</span><span class="ac-sub">${this._escapeHtml(item.sub)}</span>`;
      li.addEventListener('mousedown', (e) => {
        e.preventDefault();
        this.state.waypoints[wpIdx] = {
          ...this.state.waypoints[wpIdx],
          name: item.name,
          lat: item.lat,
          lng: item.lng,
          isGps: false
        };
        dropdown.classList.add('hidden');
        this._renderWaypoints();
        if (this._hasValidEndpoints()) {
          this.calculateAndDisplayRoute();
        }
      });
      dropdown.appendChild(li);
    });
    dropdown.classList.remove('hidden');
  }

  _enterMapPickMode(idx, label) {
    this.state.pickingIndex = idx;
    this.dom.mapPickText.textContent = `請在地圖上點選「${label}」位置`;
    this.dom.mapPickBanner.classList.remove('hidden');
    this.dom.planningPanel.classList.add('collapsed');
    this.dom.btnCollapsePlan.textContent = '▼';
  }

  _exitMapPickMode() {
    this.state.pickingIndex = null;
    this.dom.mapPickBanner.classList.add('hidden');
    this.dom.planningPanel.classList.remove('collapsed');
    this.dom.btnCollapsePlan.textContent = '▲';
  }

  async _handleMapClick({ lat, lng }) {
    if (this.state.isNavigating) return;

    if (this.state.pickingIndex !== null) {
      const idx = this.state.pickingIndex;
      this._exitMapPickMode();
      const name = await reverseGeocodeHK(lat, lng);
      this.state.waypoints[idx] = {
        ...this.state.waypoints[idx],
        name,
        lat,
        lng,
        isGps: false
      };
      this._renderWaypoints();
      this.showToast(`已選定：${name}`);
      if (this._hasValidEndpoints()) this.calculateAndDisplayRoute();
      return;
    }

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
    this.dom.sheetIdle.classList.add('hidden');
    this.dom.sheetNavigating.classList.add('hidden');
    this.dom.sheetPreview.classList.remove('hidden');
    this.dom.bottomSheet.classList.remove('nav-compact');

    this.dom.previewDuration.textContent = `${route.estimatedMinutes} 分鐘`;
    this.dom.previewDistance.textContent = formatShortKm(route.totalDistanceMeters);
    this.dom.previewModeBadge.textContent = MODE_LABELS[route.mode] || '🛤️ 純單車徑';
    this.dom.previewCoverage.textContent = `${route.cycleCoveragePct}%`;
    this.dom.previewElevation.textContent = `+${route.elevationGainM} m`;
    this.dom.previewSpeed.textContent = `${route.effectiveSpeedKmh} km/h`;

    // Segment distance pills
    this.dom.segmentPills.innerHTML = route.legSummaries
      .map(
        (leg) =>
          `<span class="segment-pill">${leg.fromLabel} → ${leg.toLabel}：${formatShortKm(leg.distanceMeters)}</span>`
      )
      .join('');

    // Turn-by-turn steps list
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

    // Switch Top Bar to Turn-by-Turn Nav Banner
    this.dom.planningPanel.classList.add('hidden');
    this.dom.navBanner.classList.remove('hidden');

    // Switch Bottom Sheet to Compact Speedometer Bar
    this.dom.sheetIdle.classList.add('hidden');
    this.dom.sheetPreview.classList.add('hidden');
    this.dom.sheetNavigating.classList.remove('hidden');
    this.dom.bottomSheet.classList.add('nav-compact');
    this.dom.simModeTag.classList.toggle('hidden', !simulate);
    this._setSheetState('collapsed');

    // Enable 3D heading-up view automatically
    this.state.is3D = true;
    this.dom.btnViewMode.classList.add('active');
    this.dom.viewModeLabel.textContent = '3D';

    // Screen Wake Lock
    const wakeOk = await this.voice.requestWakeLock();
    this.dom.navWakelockStatus.textContent = wakeOk ? '🔆 螢幕常亮保護中' : 'ℹ️ 瀏覽器未支援常亮鎖';

    const firstStep = route.steps[0];
    this._updateNavBanner(firstStep, route.steps[1], firstStep?.distanceMeters || 0);

    const destName = route.waypoints[route.waypoints.length - 1]?.name || '目的地';
    this.voice.speak(
      `${simulate ? '開始模擬單車導航' : '開始單車導航'}，前往${destName}。${firstStep?.instruction || ''}`,
      { key: 'nav-start', force: true }
    );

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

    // Restore Planning UI
    this.dom.navBanner.classList.add('hidden');
    this.dom.navHazardAlert.classList.add('hidden');
    this.dom.planningPanel.classList.remove('hidden');
    this.dom.bottomSheet.classList.remove('nav-compact');

    if (this.state.activeRoute) {
      this.dom.sheetNavigating.classList.add('hidden');
      this.dom.sheetPreview.classList.remove('hidden');
      this._setSheetState('half');
    } else {
      this.dom.sheetNavigating.classList.add('hidden');
      this.dom.sheetIdle.classList.remove('hidden');
      this._setSheetState('collapsed');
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
    // Build cumulative distance array for smooth interpolation
    const cumDist = [0];
    for (let i = 1; i < coords.length; i++) {
      cumDist.push(
        cumDist[i - 1] + haversineMeters(coords[i - 1][1], coords[i - 1][0], coords[i][1], coords[i][0])
      );
    }
    const totalMeters = cumDist[cumDist.length - 1];
    const simSpeedKmh = Math.max(18, this.state.cruiseSpeedKmh + 4);
    const metersPerTick = (simSpeedKmh * 1000) / 3600 * 0.5; // 500ms tick

    let traveled = 0;

    const tick = () => {
      if (!this.state.isNavigating || !this.state.isSimulating) return;

      traveled = Math.min(totalMeters, traveled + metersPerTick);

      // Find current segment along polyline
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
        this.voice.speak(`已到達終點${destName}，模擬導航完成。`, {
          key: 'arrived-final',
          force: true,
          vibrate: [150, 80, 150, 80, 200]
        });
        this.showToast(`🏁 已到達終點：${destName}`);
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
    const projectedRemDist = this.mapEngine.updateRouteProgress(lat, lng);

    // Advance step index when passing maneuver location
    const steps = route.steps;
    let idx = this.state.currentStepIdx;
    if (idx < steps.length - 1) {
      const nextStep = steps[idx + 1];
      const distToNext = haversineMeters(lat, lng, nextStep.location.lat, nextStep.location.lng);

      // Voice prompt within 50m of upcoming turn / waypoint
      if (distToNext <= 55 && !this.state.announcedSteps.has(idx + 1)) {
        this.state.announcedSteps.add(idx + 1);
        const spokenDist = distToNext < 20 ? '前方' : `前方 ${Math.round(distToNext / 10) * 10} 米`;
        this.voice.speak(`${spokenDist}${nextStep.instruction}`, {
          key: `step-${idx + 1}`,
          vibrate: [100, 50, 100]
        });
      }

      if (distToNext <= 18) {
        this.state.currentStepIdx = idx + 1;
        idx = this.state.currentStepIdx;
      }
    }

    const activeStep = steps[Math.min(idx + 1, steps.length - 1)] || steps[idx];
    const afterStep = steps[Math.min(idx + 2, steps.length - 1)];
    const distToActive = haversineMeters(lat, lng, activeStep.location.lat, activeStep.location.lng);

    this._updateNavBanner(activeStep, afterStep !== activeStep ? afterStep : null, distToActive);

    // Check nearby dismount zone / ramp hazard
    const hazard = this.mapEngine.findNearestHazard(lat, lng, 50);
    if (hazard) {
      this.dom.navHazardAlert.classList.remove('hidden');
      this.dom.navHazardText.textContent = `${hazard.title}（約 ${hazard.distance} 米）`;
      const hKey = `${hazard.title}_${Math.round(lat * 1000)}_${Math.round(lng * 1000)}`;
      if (!this.state.announcedHazards.has(hKey)) {
        this.state.announcedHazards.add(hKey);
        this.voice.speak(`請注意，前方 ${hazard.distance} 米${hazard.title}`, {
          key: hKey,
          vibrate: [180, 60, 180]
        });
      }
    } else {
      this.dom.navHazardAlert.classList.add('hidden');
    }

    // Update Speedometer & ETA HUD
    const endPt = route.waypoints[route.waypoints.length - 1];
    const remDist =
      remainingMeters !== null
        ? remainingMeters
        : projectedRemDist !== null
        ? projectedRemDist
        : haversineMeters(lat, lng, endPt.lat, endPt.lng);
    const speedForEta = Math.max(10, speedKmh > 4 ? speedKmh : this.state.cruiseSpeedKmh);
    const remMin = Math.max(1, Math.round((remDist / 1000 / speedForEta) * 60));
    const etaDate = new Date(Date.now() + remMin * 60000);
    const etaStr = `${String(etaDate.getHours()).padStart(2, '0')}:${String(etaDate.getMinutes()).padStart(2, '0')}`;

    this.dom.navSpeedVal.textContent = String(Math.max(0, Math.round(speedKmh)));
    this.dom.navRemDist.textContent = formatShortKm(remDist);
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

        // Update Start waypoint if still set to GPS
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
     DRAGGABLE 3-STATE BOTTOM SHEET (Collapsed / Half / Full)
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

    // Tap on handle cycles collapsed -> half -> full -> collapsed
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

    // Keep right FAB stack clear of bottom sheet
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
     URL DEEP LINK PARSER (HK Walker Copilot Interop)
     Supports: ?dest_lat=...&dest_lng=...&dest_name=...&autostart=1
     Also supports: &waypoints=lat,lng,name|lat,lng,name&mode=delivery_fast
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
        .filter((parts) => parts.length >= 2 && Number.isFinite(parseFloat(parts[0])) && Number.isFinite(parseFloat(parts[1])))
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
      // Wait briefly for map layers to initialize before plotting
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
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').catch((err) => {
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

  _escapeAttr(str) {
    return this._escapeHtml(str).replace(/"/g, '&quot;');
  }
}

// Bootstrap app
window.hkCyclePilot = new CyclePilotApp();
