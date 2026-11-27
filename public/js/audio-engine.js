/**
 * PodSync Audio Engine
 * High-precision Web Audio API playback scheduler with Bluetooth TWS latency offset compensation
 */
class AudioEngine {
  constructor(syncClock) {
    this.syncClock = syncClock;
    this.audioCtx = null;
    this.gainNode = null;
    this.currentSource = null;
    this.audioBuffer = null;
    this.currentTrackUrl = null;
    this.isLoaded = false;
    this.isLoading = false;

    // Earbuds latency offset in milliseconds
    // e.g. 150ms for AirPods, 260ms for boAt/budget TWS
    this.btDelayOffsetMs = 150; 

    // Global target playback lead time (e.g., 350ms headroom)
    this.targetLeadTimeMs = 350;

    // State tracking
    this.isPlaying = false;
    this.scheduledTimer = null;
    this.wakeLock = null;
    this.nextLivePlayTime = 0;

    // Streaming HTML5 Audio mode for large MP4/WebM files (avoids decodeAudioData OOM)
    this.streamAudioEl = new Audio();
    this.streamAudioEl.preload = 'auto';
    this.streamAudioEl.playsInline = true;
    this.useStreamMode = false;
    this.pllInterval = null;
    this.streamTimer = null;
  }

  async initAudioContext() {
    if (!this.audioCtx) {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      this.audioCtx = new AudioContextClass();
      this.gainNode = this.audioCtx.createGain();
      this.gainNode.connect(this.audioCtx.destination);
    }

    if (this.audioCtx.state === 'suspended') {
      await this.audioCtx.resume();
    }

    // Unlock HTML5 streaming audio element on iOS/Android user gesture
    if (this.streamAudioEl && !this.streamAudioEl.src) {
      this.streamAudioEl.src = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';
      this.streamAudioEl.play().then(() => this.streamAudioEl.pause()).catch(() => {});
    }

    // Request screen wake lock if available
    try {
      if ('wakeLock' in navigator) {
        this.wakeLock = await navigator.wakeLock.request('screen');
      }
    } catch (e) {
      console.log('Wake Lock not supported or denied');
    }

    return this.audioCtx;
  }

  setVolume(val) {
    if (this.gainNode) {
      this.gainNode.gain.setValueAtTime(val, this.audioCtx.currentTime);
    }
    if (this.streamAudioEl) {
      this.streamAudioEl.volume = val;
    }
  }

  setBtDelayOffset(ms) {
    this.btDelayOffsetMs = ms;
    console.log(`[AudioEngine] Set Bluetooth offset: ${ms}ms`);
  }

  async loadTrack(url) {
    if (this.currentTrackUrl === url && this.isLoaded) {
      return this.audioBuffer || true;
    }

    this.isLoading = true;
    this.isLoaded = false;
    this.currentTrackUrl = url;
    this.audioBuffer = null;

    // Check if video container (.mp4/.webm/.mov) or large file (>10MB) -> stream via HTTP Range
    let shouldStream = /\.(mp4|webm|mov|m4v)(\?|$)/i.test(url);
    if (!shouldStream) {
      try {
        const headRes = await fetch(url, { method: 'HEAD' });
        const len = parseInt(headRes.headers.get('content-length') || '0', 10);
        if (len > 10 * 1024 * 1024) shouldStream = true;
      } catch (e) {}
    }

    if (shouldStream) {
      return this._loadStreamTrack(url);
    }

    try {
      const response = await fetch(url);
      const arrayBuffer = await response.arrayBuffer();
      await this.initAudioContext();
      this.audioBuffer = await this.audioCtx.decodeAudioData(arrayBuffer);
      this.useStreamMode = false;
      this.isLoaded = true;
      this.isLoading = false;
      return this.audioBuffer;
    } catch (err) {
      console.warn('[AudioEngine] decodeAudioData failed, falling back to streaming <audio>:', err.message);
      return this._loadStreamTrack(url);
    }
  }

  _loadStreamTrack(url) {
    return new Promise((resolve, reject) => {
      this.useStreamMode = true;
      this.streamAudioEl.src = url;
      this.streamAudioEl.load();

      const onReady = () => {
        cleanup();
        this.isLoaded = true;
        this.isLoading = false;
        resolve(true);
      };
      const onErr = () => {
        cleanup();
        this.isLoading = false;
        reject(new Error('Failed to load streaming media'));
      };
      const cleanup = () => {
        this.streamAudioEl.removeEventListener('canplay', onReady);
        this.streamAudioEl.removeEventListener('loadedmetadata', onReady);
        this.streamAudioEl.removeEventListener('error', onErr);
      };

      this.streamAudioEl.addEventListener('canplay', onReady);
      this.streamAudioEl.addEventListener('loadedmetadata', onReady);
      this.streamAudioEl.addEventListener('error', onErr);
    });
  }

  /**
   * Synchronized Playback Function
   * @param {number} startServerTimestamp - Server epoch ms when track begins
   * @param {number} startPositionSec - Offset position inside the track (seconds)
   */
  async scheduleSyncPlay(startServerTimestamp, startPositionSec = 0) {
    if (!this.isLoaded) {
      console.warn('Cannot schedule play: Track not loaded yet');
      return;
    }

    if (this.useStreamMode) {
      return this._scheduleStreamSyncPlay(startServerTimestamp, startPositionSec);
    }

    if (!this.audioBuffer || !this.audioCtx) {
      console.warn('Cannot schedule play: AudioBuffer not loaded yet');
      return;
    }

    if (this.audioCtx.state === 'suspended') {
      await this.audioCtx.resume();
    }

    this.stop();

    const serverNow = this.syncClock.getServerTime();
    const isDemoLoop = this.currentTrackUrl && this.currentTrackUrl.includes('demo-audio');
    
    // Physical earbud sound should reach ear at:
    // T_sound = startServerTimestamp
    // Since Bluetooth transmits with delay (this.btDelayOffsetMs),
    // phone must push audio to OS sound driver EARLIER by btDelayOffsetMs!
    const effectiveDispatchServerTime = startServerTimestamp - this.btDelayOffsetMs;
    const msUntilDispatch = effectiveDispatchServerTime - serverNow;

    if (msUntilDispatch > 0) {
      // Future start
      const delayInAudioSeconds = msUntilDispatch / 1000;
      const targetAudioCtxTime = this.audioCtx.currentTime + delayInAudioSeconds;

      this.currentSource = this.audioCtx.createBufferSource();
      this.currentSource.buffer = this.audioBuffer;
      this.currentSource.loop = isDemoLoop;
      this.currentSource.connect(this.gainNode);
      this.currentSource.start(targetAudioCtxTime, startPositionSec % this.audioBuffer.duration);
      this.isPlaying = true;

      console.log(`[Sync] Play scheduled in ${Math.round(msUntilDispatch)}ms at position ${startPositionSec.toFixed(2)}s`);
    } else {
      // We are slightly past dispatch time - compensate by advancing track position
      const elapsedSec = Math.abs(msUntilDispatch) / 1000;
      let compensatedPosition = startPositionSec + elapsedSec;
      if (isDemoLoop) {
        compensatedPosition = compensatedPosition % this.audioBuffer.duration;
      }

      if (compensatedPosition < this.audioBuffer.duration) {
        this.currentSource = this.audioCtx.createBufferSource();
        this.currentSource.buffer = this.audioBuffer;
        this.currentSource.loop = isDemoLoop;
        this.currentSource.connect(this.gainNode);
        this.currentSource.start(this.audioCtx.currentTime, compensatedPosition);
        this.isPlaying = true;
        console.log(`[Sync] Catch-up play: jumped forward to ${compensatedPosition.toFixed(2)}s`);
      } else {
        console.log('[Sync] Track already finished during catch-up window');
      }
    }
  }

  _scheduleStreamSyncPlay(startServerTimestamp, startPositionSec = 0) {
    this.stop();

    const getExpectedPos = () => {
      const serverNow = this.syncClock.getServerTime();
      const effectiveDispatch = startServerTimestamp - this.btDelayOffsetMs;
      return startPositionSec + ((serverNow - effectiveDispatch) / 1000);
    };

    const startStreamNow = () => {
      const targetPos = Math.max(0, getExpectedPos());
      this.streamAudioEl.currentTime = targetPos;
      this.streamAudioEl.playbackRate = 1.0;
      this.streamAudioEl.play().catch(err => console.warn('[StreamPlay]', err));
      this.isPlaying = true;

      // PLL drift correction loop
      this.pllInterval = setInterval(() => {
        if (!this.isPlaying || this.streamAudioEl.paused) return;
        const expected = getExpectedPos();
        const drift = this.streamAudioEl.currentTime - expected;
        if (Math.abs(drift) > 0.25) {
          this.streamAudioEl.currentTime = Math.max(0, expected);
          this.streamAudioEl.playbackRate = 1.0;
        } else if (drift > 0.035) {
          this.streamAudioEl.playbackRate = 0.97;
        } else if (drift < -0.035) {
          this.streamAudioEl.playbackRate = 1.03;
        } else {
          this.streamAudioEl.playbackRate = 1.0;
        }
      }, 250);
    };

    const initialPos = getExpectedPos();
    if (initialPos < 0) {
      this.streamTimer = setTimeout(startStreamNow, Math.abs(initialPos) * 1000);
    } else {
      startStreamNow();
    }
  }

  stop() {
    if (this.streamTimer) {
      clearTimeout(this.streamTimer);
      this.streamTimer = null;
    }
    if (this.pllInterval) {
      clearInterval(this.pllInterval);
      this.pllInterval = null;
    }
    if (this.streamAudioEl) {
      try {
        this.streamAudioEl.pause();
        this.streamAudioEl.playbackRate = 1.0;
      } catch (e) {}
    }
    if (this.currentSource) {
      try {
        this.currentSource.stop();
        this.currentSource.disconnect();
      } catch (e) {}
      this.currentSource = null;
    }
    this.isPlaying = false;
  }

  resetLiveStream() {
    this.nextLivePlayTime = 0;
  }

  /**
   * Play a live PCM16 chunk from Host's YouTube/Tab capture
   */
  async playLivePcmChunk(pcmBase64, sampleRate, serverTimestamp) {
    if (!this.audioCtx) return;
    if (this.audioCtx.state === 'suspended') {
      await this.audioCtx.resume();
    }

    const binary = atob(pcmBase64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const int16 = new Int16Array(bytes.buffer);
    const float32 = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) {
      float32[i] = int16[i] / 32768.0;
    }

    const buffer = this.audioCtx.createBuffer(1, float32.length, sampleRate);
    buffer.getChannelData(0).set(float32);

    const source = this.audioCtx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.gainNode);

    const now = this.audioCtx.currentTime;
    // Schedule with Bluetooth earbud compensation on first chunk or after drift
    if (this.nextLivePlayTime < now || this.nextLivePlayTime > now + 0.35) {
      const serverNow = this.syncClock.getServerTime();
      const targetLocalDelaySec = Math.max(0.02, (serverTimestamp - this.btDelayOffsetMs - serverNow) / 1000);
      this.nextLivePlayTime = now + targetLocalDelaySec;
    }

    source.start(this.nextLivePlayTime);
    this.nextLivePlayTime += buffer.duration;
  }

  // Calibration metronome beep for setting earbud delay
  async playCalibrationBeep() {
    if (!this.audioCtx) return;
    if (this.audioCtx.state === 'suspended') {
      await this.audioCtx.resume();
    }
    const osc = this.audioCtx.createOscillator();
    const gain = this.audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, this.audioCtx.currentTime); // A5 tone
    gain.gain.setValueAtTime(0.5, this.audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, this.audioCtx.currentTime + 0.1);
    osc.connect(gain);
    gain.connect(this.audioCtx.destination);
    osc.start();
    osc.stop(this.audioCtx.currentTime + 0.1);
  }
}

window.AudioEngine = AudioEngine;
