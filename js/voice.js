/**
 * HK CyclePilot — Strict zh-HK Cantonese TTS, Vibration & Screen Wake Lock Module
 * - Strictly locks to Hong Kong Cantonese voices (zh-HK / yue / Cantonese / Hong Kong / 廣東話 / 粵語)
 * - NEVER falls back to zh-CN (Mandarin) or zh-TW (Taiwanese Mandarin) voice engines
 * - Unlocks mobile browser audio autoplay immediately on user tap
 */

export class VoiceController {
  constructor(callbacks = {}) {
    this.callbacks = callbacks;
    this.voiceEnabled = true;
    this.vibrateEnabled = true;
    this.preferredVoice = null;
    this.hasCantoneseVoice = false;
    this.voicesChecked = false;
    this.warnedMissingVoice = false;

    this.wakeLock = null;
    this.wakeLockWanted = false;
    this.lastSpokenKey = '';
    this.lastSpokenAt = 0;

    this._initVoices();
    this._bindVisibilityListener();
  }

  _initVoices() {
    if (!('speechSynthesis' in window)) return;

    const pickStrictCantoneseVoice = () => {
      const voices = window.speechSynthesis.getVoices();
      if (!voices || voices.length === 0) return;

      this.voicesChecked = true;

      // Priority 1: Exact zh-HK
      // Priority 2: yue / yue-HK
      // Priority 3: Voice name explicitly indicates Cantonese / Hong Kong / 廣東話 / 粵語
      // Strictly EXCLUDE zh-CN (Putonghua) and zh-TW (Taiwanese Mandarin)
      const isMandarin = (v) =>
        /^zh[-_](CN|TW|SG|Hans)/i.test(v.lang || '') &&
        !/cantonese|hong kong|廣東話|粵語|香港/i.test(v.name || '');

      const exactZhHK = voices.find((v) => /^zh[-_]HK$/i.test(v.lang || '') && !isMandarin(v));
      const yueVoice = voices.find((v) => /^yue/i.test(v.lang || '') && !isMandarin(v));
      const namedCantonese = voices.find(
        (v) => /cantonese|hong kong|廣東話|粵語|香港/i.test(v.name || '') && !isMandarin(v)
      );

      this.preferredVoice = exactZhHK || yueVoice || namedCantonese || null;
      this.hasCantoneseVoice = Boolean(this.preferredVoice);

      if (this.preferredVoice) {
        console.log(
          `[HK CyclePilot Voice] 已鎖定純正廣東話語音：${this.preferredVoice.name} (${this.preferredVoice.lang})`
        );
      } else {
        console.warn('[HK CyclePilot Voice] 本機未偵測到廣東話語音包，將強制以 lang="zh-HK" 輸出');
      }

      this.callbacks.onVoiceStatus?.({
        hasCantoneseVoice: this.hasCantoneseVoice,
        voiceName: this.preferredVoice?.name || null
      });
    };

    pickStrictCantoneseVoice();
    window.speechSynthesis.onvoiceschanged = pickStrictCantoneseVoice;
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
   * Synchronously unlock mobile Safari/Chrome Web Speech autoplay on user button tap
   * and announce navigation start in authentic HK Cantonese.
   */
  unlockAndAnnounceStart(extraText = '') {
    const msg = extraText ? `廣東話語音導航開始。${extraText}` : '廣東話語音導航開始';
    this.speak(msg, { key: 'nav-unlock-' + Date.now(), force: true, vibrate: [120, 60, 120] });
    if (this.voicesChecked && !this.hasCantoneseVoice && !this.warnedMissingVoice) {
      this.warnedMissingVoice = true;
      this.callbacks.onMissingCantonese?.();
    }
  }

  /**
   * Speak authentic HK Cantonese navigation prompt with strict zh-HK language lock.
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
      // Strictly force zh-HK regardless of system locale (never zh-CN / zh-TW)
      utter.lang = 'zh-HK';
      if (this.preferredVoice) {
        utter.voice = this.preferredVoice;
      }
      utter.rate = 1.04;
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
    this.speak('前方 50 米轉左入創新路單車徑，前面係落車推車位，請小心行人。', {
      key: 'test-' + Date.now(),
      force: true,
      vibrate: [100, 50, 100]
    });
    if (this.voicesChecked && !this.hasCantoneseVoice) {
      this.callbacks.onMissingCantonese?.();
    }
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
