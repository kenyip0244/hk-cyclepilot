/**
 * HK CyclePilot — Voice, Vibration & Screen Wake Lock Module
 * - Web Speech API prioritizing zh-HK Cantonese
 * - Vibration API for turn/hazard tactile feedback
 * - Screen Wake Lock API with visibilitychange auto-reacquire
 */

export class VoiceController {
  constructor() {
    this.voiceEnabled = true;
    this.vibrateEnabled = true;
    this.preferredVoice = null;
    this.wakeLock = null;
    this.wakeLockWanted = false;
    this.lastSpokenKey = '';
    this.lastSpokenAt = 0;

    this._initVoices();
    this._bindVisibilityListener();
  }

  _initVoices() {
    if (!('speechSynthesis' in window)) return;

    const pickBestVoice = () => {
      const voices = window.speechSynthesis.getVoices();
      if (!voices || voices.length === 0) return;

      // Priority: zh-HK Cantonese > yue > zh-TW > zh-CN > any zh
      this.preferredVoice =
        voices.find((v) => /zh[-_]HK/i.test(v.lang)) ||
        voices.find((v) => /yue/i.test(v.lang) || /cantonese|hong kong|粵|香港/i.test(v.name)) ||
        voices.find((v) => /zh[-_]TW/i.test(v.lang)) ||
        voices.find((v) => /zh/i.test(v.lang)) ||
        voices[0];
    };

    pickBestVoice();
    window.speechSynthesis.onvoiceschanged = pickBestVoice;
  }

  _bindVisibilityListener() {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.wakeLockWanted) {
        this.requestWakeLock();
      }
    });
  }

  setVoiceEnabled(enabled) {
    this.voiceEnabled = Boolean(enabled);
    if (!this.voiceEnabled && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }

  setVibrateEnabled(enabled) {
    this.vibrateEnabled = Boolean(enabled);
  }

  vibrate(pattern = [100, 50, 100]) {
    if (!this.vibrateEnabled) return;
    if (typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(pattern);
      } catch (_) {
        // Ignore on unsupported browsers
      }
    }
  }

  /**
   * Speak Cantonese navigation prompt with optional dedup key & vibration.
   * @param {string} text
   * @param {{ key?: string, force?: boolean, vibrate?: number[] | false }} opts
   */
  speak(text, opts = {}) {
    const { key = text, force = false, vibrate = [100, 50, 100] } = opts;
    const now = Date.now();

    if (!force && key === this.lastSpokenKey && now - this.lastSpokenAt < 8000) {
      return false;
    }

    this.lastSpokenKey = key;
    this.lastSpokenAt = now;

    if (vibrate !== false) {
      this.vibrate(vibrate);
    }

    if (!this.voiceEnabled || !('speechSynthesis' in window)) {
      return false;
    }

    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = this.preferredVoice?.lang || 'zh-HK';
      if (this.preferredVoice) {
        utter.voice = this.preferredVoice;
      }
      utter.rate = 1.05;
      utter.pitch = 1.0;
      utter.volume = 1.0;
      window.speechSynthesis.speak(utter);
      return true;
    } catch (err) {
      console.warn('[Voice] Speech failed:', err);
      return false;
    }
  }

  testCantonese() {
    this.speak('前方 50 米左轉入創新路單車徑，請注意前方推車位。', {
      key: 'test-' + Date.now(),
      force: true,
      vibrate: [100, 50, 100]
    });
  }

  async requestWakeLock() {
    this.wakeLockWanted = true;
    if (!('wakeLock' in navigator)) {
      return false;
    }
    try {
      if (this.wakeLock && !this.wakeLock.released) {
        return true;
      }
      this.wakeLock = await navigator.wakeLock.request('screen');
      this.wakeLock.addEventListener('release', () => {
        this.wakeLock = null;
      });
      return true;
    } catch (err) {
      console.warn('[WakeLock] Unable to acquire:', err.message);
      return false;
    }
  }

  async releaseWakeLock() {
    this.wakeLockWanted = false;
    if (this.wakeLock) {
      try {
        await this.wakeLock.release();
      } catch (_) {
        // Ignore
      }
      this.wakeLock = null;
    }
  }
}
