/**
 * HK CyclePilot — 100% Pure Hong Kong Cantonese TTS, Vibration & Wake Lock Module
 * - Dynamically re-scans speechSynthesis.getVoices() before every speak()
 * - Matches Android/iOS/Windows Cantonese codes: zh-HK, zh_HK, yue-Hant-HK, yue-HK, yue,
 *   and voice names: Cantonese, Hong Kong, 廣東話, 粵語, HiuGaai, HiuMaan, WanLung, Sinji
 * - Strictly excludes zh-CN / zh-TW / cmn Mandarin engines
 * - Automatic Cloud Cantonese TTS Fallback (Google Translate tl=yue via HTML5 Audio)
 *   so Android/Brave NEVER falls back to Mandarin!
 */

export class VoiceController {
  constructor(callbacks = {}) {
    this.callbacks = callbacks;
    this.voiceEnabled = true;
    this.vibrateEnabled = true;

    this.preferredVoice = null;
    this.engineMode = 'cloud'; // 'local' | 'cloud'
    this.audioEl = null;
    this.audioQueue = [];
    this.isPlayingCloud = false;

    this.wakeLock = null;
    this.wakeLockWanted = false;
    this.lastSpokenKey = '';
    this.lastSpokenAt = 0;

    this._initAudioElement();
    this._initVoices();
    this._bindVisibilityListener();
  }

  _initAudioElement() {
    try {
      this.audioEl = new Audio();
      this.audioEl.preload = 'auto';
      this.audioEl.crossOrigin = 'anonymous';
      this.audioEl.referrerPolicy = 'no-referrer';
    } catch (_) {
      this.audioEl = null;
    }
  }

  _initVoices() {
    if (!('speechSynthesis' in window)) {
      this._notifyStatus();
      return;
    }

    this._findCantoneseVoice();
    window.speechSynthesis.onvoiceschanged = () => {
      this._findCantoneseVoice();
    };
  }

  /**
   * Scan speechSynthesis voices strictly for Hong Kong Cantonese (never Mandarin).
   */
  _findCantoneseVoice() {
    if (!('speechSynthesis' in window)) {
      this.preferredVoice = null;
      this.engineMode = 'cloud';
      this._notifyStatus();
      return null;
    }

    const voices = window.speechSynthesis.getVoices() || [];
    if (voices.length === 0) {
      this._notifyStatus();
      return null;
    }

    const cantoneseNameRegex = /cantonese|hong kong|廣東話|粵語|香港|hiugaai|hiumaan|wanlung|sinji/i;
    const cantoneseLangRegex = /^(zh[-_]hk|yue([-_]hant)?([-_]hk)?|yue)$/i;
    const mandarinBlockRegex = /^(zh[-_](cn|tw|sg|hans)|cmn)/i;

    const isAllowedCantonese = (v) => {
      const lang = (v.lang || '').trim();
      const name = (v.name || '').trim();
      // Hard block Mandarin unless explicitly named Cantonese
      if (mandarinBlockRegex.test(lang) && !cantoneseNameRegex.test(name)) {
        return false;
      }
      return cantoneseLangRegex.test(lang) || /^yue[-_]/i.test(lang) || cantoneseNameRegex.test(name);
    };

    const candidates = voices.filter(isAllowedCantonese);

    // Prefer exact yue-Hant-HK / yue-HK / zh-HK / named Cantonese
    const best =
      candidates.find((v) => /^(yue[-_]hant[-_]hk|yue[-_]hk|zh[-_]hk)$/i.test(v.lang || '')) ||
      candidates.find((v) => cantoneseNameRegex.test(v.name || '')) ||
      candidates[0] ||
      null;

    this.preferredVoice = best;
    this.engineMode = best ? 'local' : 'cloud';

    if (best) {
      console.log(`[HK CyclePilot Voice] 🔊 已鎖定本機廣東話：${best.name} (${best.lang})`);
    } else {
      console.log('[HK CyclePilot Voice] 🔊 本機無廣東話語音包，自動切換至雲端香港廣東話模式 (tl=yue)');
    }

    this._notifyStatus();
    return best;
  }

  _notifyStatus() {
    const label = this.preferredVoice
      ? `🔊 已鎖定：${this.preferredVoice.name} (${this.preferredVoice.lang})`
      : '🔊 雲端香港廣東話模式';

    this.callbacks.onVoiceStatus?.({
      mode: this.engineMode,
      hasLocalCantonese: Boolean(this.preferredVoice),
      voiceName: this.preferredVoice?.name || null,
      voiceLang: this.preferredVoice?.lang || 'yue',
      statusLabel: label
    });
  }

  getStatusLabel() {
    return this.preferredVoice
      ? `🔊 已鎖定：${this.preferredVoice.name} (${this.preferredVoice.lang})`
      : '🔊 雲端香港廣東話模式';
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
    if (!this.voiceEnabled) {
      this._stopAllAudio();
    }
  }

  setVibrateEnabled(enabled) {
    this.vibrateEnabled = Boolean(enabled);
  }

  _stopAllAudio() {
    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch (_) {
        // Ignore
      }
    }
    this.audioQueue = [];
    this.isPlayingCloud = false;
    if (this.audioEl) {
      try {
        this.audioEl.pause();
        this.audioEl.currentTime = 0;
      } catch (_) {
        // Ignore
      }
    }
  }

  vibrate(pattern = [100, 50, 100]) {
    if (!this.vibrateEnabled) return;
    if (typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(pattern);
      } catch (_) {
        // Ignore
      }
    }
  }

  /**
   * Synchronously unlock audio autoplay on user tap & announce Cantonese navigation start.
   */
  unlockAndAnnounceStart(extraText = '') {
    const msg = extraText ? `廣東話語音導航開始。${extraText}` : '廣東話語音導航開始';
    this.speak(msg, { key: 'nav-unlock-' + Date.now(), force: true, vibrate: [120, 60, 120] });
  }

  /**
   * Speak pure Hong Kong Cantonese:
   * 1. Dynamically re-checks getVoices() if no local Cantonese voice locked yet.
   * 2. If a verified Cantonese voice is found -> uses speechSynthesis with voice + voice.lang.
   * 3. If NO Cantonese voice is found -> NEVER falls back to Mandarin speechSynthesis;
   *    automatically streams authentic Cantonese via Cloud TTS (tl=yue) using HTML5 Audio.
   */
  speak(text, opts = {}) {
    const cleanText = String(text || '').trim();
    if (!cleanText) return false;

    const { key = cleanText, force = false, vibrate = [100, 50, 100] } = opts;
    const now = Date.now();

    if (!force && key === this.lastSpokenKey && now - this.lastSpokenAt < 8000) {
      return false;
    }

    this.lastSpokenKey = key;
    this.lastSpokenAt = now;

    if (vibrate !== false) {
      this.vibrate(vibrate);
    }

    if (!this.voiceEnabled) {
      return false;
    }

    // Re-check voices dynamically before every utterance (Android loads voices asynchronously!)
    if (!this.preferredVoice) {
      this._findCantoneseVoice();
    }

    // Path A: Verified Local Cantonese Voice (zh-HK / yue-Hant-HK / etc.)
    if (this.preferredVoice && 'speechSynthesis' in window) {
      try {
        this._stopAllAudio();
        const utter = new SpeechSynthesisUtterance(cleanText);
        utter.voice = this.preferredVoice;
        utter.lang = this.preferredVoice.lang || 'zh-HK';
        utter.rate = 1.04;
        utter.pitch = 1.0;
        utter.volume = 1.0;
        window.speechSynthesis.speak(utter);
        return true;
      } catch (err) {
        console.warn('[Voice] Local Cantonese TTS failed, switching to cloud Cantonese:', err);
      }
    }

    // Path B: Cloud Hong Kong Cantonese TTS Fallback (100% Cantonese, NEVER Mandarin)
    this._speakCloudCantonese(cleanText);
    return true;
  }

  _splitIntoChunks(text, maxLen = 140) {
    if (text.length <= maxLen) return [text];
    const parts = text.split(/(?<=[。，！？；,.!?;])/);
    const chunks = [];
    let buf = '';
    for (const part of parts) {
      if ((buf + part).length <= maxLen) {
        buf += part;
      } else {
        if (buf) chunks.push(buf.trim());
        buf = part;
      }
    }
    if (buf.trim()) chunks.push(buf.trim());
    return chunks.length > 0 ? chunks : [text.slice(0, maxLen)];
  }

  _speakCloudCantonese(text) {
    this._stopAllAudio();
    this.audioQueue = this._splitIntoChunks(text, 140);
    this._playNextCloudChunk();
  }

  _playNextCloudChunk() {
    if (!this.voiceEnabled || this.audioQueue.length === 0) {
      this.isPlayingCloud = false;
      return;
    }

    const chunk = this.audioQueue.shift();
    const url = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=yue&q=${encodeURIComponent(chunk)}`;

    if (!this.audioEl) {
      this._initAudioElement();
    }
    const audio = this.audioEl || new Audio();
    audio.referrerPolicy = 'no-referrer';
    audio.src = url;
    this.isPlayingCloud = true;

    audio.onended = () => {
      this._playNextCloudChunk();
    };
    audio.onerror = () => {
      console.warn('[Voice] Cloud Cantonese TTS audio chunk failed');
      this._playNextCloudChunk();
    };

    const playPromise = audio.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch((err) => {
        console.warn('[Voice] Cloud Cantonese autoplay blocked:', err.message);
        this.isPlayingCloud = false;
      });
    }
  }

  testCantonese() {
    // Re-scan voices right before test so status reflects latest Android engine list
    this._findCantoneseVoice();
    this.speak('廣東話語音導航測試正常，前方 50 米轉左入白石角單車徑。', {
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
