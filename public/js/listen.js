// PodSync Mobile Listener Receiver Controller
document.addEventListener('DOMContentLoaded', () => {
  let ws = null;
  let syncClock = null;
  let audioEngine = null;
  let clientId = 'client_anon';
  let isAudioUnlocked = false;
  let lastSessionState = null;

  // UI Elements
  const unlockOverlay = document.getElementById('unlockOverlay');
  const btnJoinSession = document.getElementById('btnJoinSession');
  const clientIdLabel = document.getElementById('clientIdLabel');
  const syncStatusPill = document.getElementById('syncStatusPill');
  const syncStatusText = document.getElementById('syncStatusText');
  const pulseRing = document.getElementById('pulseRing');

  const listenerTrackTitle = document.getElementById('listenerTrackTitle');
  const listenerTrackStatus = document.getElementById('listenerTrackStatus');
  const pingValue = document.getElementById('pingValue');
  const offsetValue = document.getElementById('offsetValue');
  const btOffsetText = document.getElementById('btOffsetText');
  const fineVal = document.getElementById('fineVal');
  const btFineSlider = document.getElementById('btFineSlider');
  const calibPresetName = document.getElementById('calibPresetName');
  const presetBtns = document.querySelectorAll('.preset-btn');
  const btnTestBeep = document.getElementById('btnTestBeep');
  const volumeSlider = document.getElementById('volumeSlider');

  // Detect Mobile OS / Browser
  function detectDevice() {
    const ua = navigator.userAgent;
    if (/iPhone|iPad|iPod/i.test(ua)) return 'Apple iPhone (iOS)';
    if (/Android/i.test(ua)) return 'Android Device';
    if (/Macintosh/i.test(ua)) return 'Mac (Safari/Chrome)';
    if (/Windows/i.test(ua)) return 'Windows PC';
    return 'Mobile Browser';
  }

  // 1. WebSocket Setup
  const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${wsProtocol}//${window.location.host}`;
  ws = new WebSocket(wsUrl);

  syncClock = new SyncClock(ws);
  audioEngine = new AudioEngine(syncClock);

  // Sync Clock updates
  syncClock.onSyncChange = (stats) => {
    pingValue.textContent = `${stats.rtt} ms`;
    offsetValue.textContent = `${stats.offset > 0 ? '+' : ''}${stats.offset} ms`;

    syncStatusPill.classList.add('synced');
    syncStatusText.textContent = `Synced (${stats.rtt}ms)`;

    // Send telemetry to host
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({
        type: 'listener_telemetry',
        pingMs: stats.rtt,
        btDelayOffsetMs: audioEngine.btDelayOffsetMs,
        volume: parseFloat(volumeSlider.value)
      }));
    }
  };

  ws.onopen = () => {
    console.log('[Listener] WebSocket connected');
    syncClock.startSync(6, 3000);
  };

  ws.onmessage = async (event) => {
    try {
      const msg = JSON.parse(event.data);

      if (msg.type === 'welcome') {
        clientId = msg.clientId;
        clientIdLabel.textContent = clientId;

        // Register client details
        ws.send(JSON.stringify({
          type: 'register',
          role: 'listener',
          deviceType: detectDevice(),
          name: `Listener (${detectDevice().split(' ')[0]})`,
          earbudsProfile: calibPresetName.textContent,
          btDelayOffsetMs: audioEngine.btDelayOffsetMs
        }));

        // Save & apply initial session state
        if (msg.sessionState) {
          lastSessionState = msg.sessionState;
          handleStateSync(msg.sessionState);
        }
      } else if (msg.type === 'time_sync_pong') {
        syncClock.handlePong(msg);
      } else if (msg.type === 'sync_state') {
        lastSessionState = msg.sessionState;
        handleStateSync(msg.sessionState);
      } else if (msg.type === 'live_stream_state') {
        if (msg.active) {
          audioEngine.stop();
          audioEngine.resetLiveStream();
          listenerTrackTitle.textContent = msg.title || 'Live YouTube Stream';
          listenerTrackStatus.textContent = '📺 Streaming Live Tab Audio';
          pulseRing.classList.add('active-pulse');
        } else {
          audioEngine.resetLiveStream();
          listenerTrackStatus.textContent = '⏹ Live Stream Ended';
          pulseRing.classList.remove('active-pulse');
        }
      } else if (msg.type === 'live_audio_chunk') {
        if (isAudioUnlocked) {
          audioEngine.playLivePcmChunk(msg.pcm, msg.sampleRate, msg.timestamp);
        }
      }
    } catch (err) {
      console.error('[Listener] Error parsing WS message:', err);
    }
  };

  async function handleStateSync(sessionState) {
    listenerTrackTitle.textContent = sessionState.trackName || 'Synchronized Audio';

    if (sessionState.playbackState === 'playing') {
      listenerTrackStatus.textContent = '🔊 Streaming synchronized audio';
      pulseRing.classList.add('active-pulse');

      if (isAudioUnlocked) {
        try {
          if (!audioEngine.isLoaded || audioEngine.currentTrackUrl !== sessionState.trackUrl) {
            listenerTrackStatus.textContent = '⏳ Loading audio...';
            await audioEngine.loadTrack(sessionState.trackUrl);
            listenerTrackStatus.textContent = '🔊 Streaming synchronized audio';
          }
          await audioEngine.scheduleSyncPlay(sessionState.startServerTimestamp, sessionState.position);
        } catch (err) {
          listenerTrackStatus.textContent = '❌ Audio decode error: ' + err.message;
        }
      }
    } else {
      listenerTrackStatus.textContent = '⏸ Paused by host';
      pulseRing.classList.remove('active-pulse');
      audioEngine.stop();
    }
  }

  // 2. Audio Gesture Unlock Button
  btnJoinSession.addEventListener('click', async () => {
    try {
      await audioEngine.initAudioContext();
      isAudioUnlocked = true;
      unlockOverlay.classList.add('dismissed');

      // Play soft confirmation beep in earbud
      await audioEngine.playCalibrationBeep();

      // Load active track (or default demo)
      const trackToLoad = (lastSessionState && lastSessionState.trackUrl) || '/media/demo-audio.wav';
      listenerTrackStatus.textContent = '⏳ Loading audio...';
      await audioEngine.loadTrack(trackToLoad);

      // If host is already playing, start synced immediately!
      if (lastSessionState && lastSessionState.playbackState === 'playing') {
        listenerTrackStatus.textContent = '🔊 Streaming synchronized audio';
        await audioEngine.scheduleSyncPlay(lastSessionState.startServerTimestamp, lastSessionState.position);
      } else {
        listenerTrackStatus.textContent = '✅ Ready — waiting for host to press Play';
      }
    } catch (err) {
      alert('Could not start audio engine: ' + err.message);
    }
  });

  // 3. Earbud Presets
  presetBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      presetBtns.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');

      const offset = parseInt(btn.dataset.offset);
      const name = btn.dataset.name;

      calibPresetName.textContent = name;
      btFineSlider.value = offset;
      fineVal.textContent = `${offset} ms`;
      btOffsetText.textContent = `${offset} ms`;

      audioEngine.setBtDelayOffset(offset);

      // Notify host
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({
          type: 'listener_telemetry',
          earbudsProfile: name,
          btDelayOffsetMs: offset
        }));
      }
    });
  });

  // 4. Fine-tune Slider
  btFineSlider.addEventListener('input', (e) => {
    const val = parseInt(e.target.value);
    fineVal.textContent = `${val} ms`;
    btOffsetText.textContent = `${val} ms`;
    calibPresetName.textContent = 'Custom';
    presetBtns.forEach(b => b.classList.remove('active'));

    audioEngine.setBtDelayOffset(val);

    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({
        type: 'listener_telemetry',
        earbudsProfile: 'Custom',
        btDelayOffsetMs: val
      }));
    }
  });

  // 5. Test Earbud Sync Pulse
  btnTestBeep.addEventListener('click', () => {
    if (audioEngine) {
      audioEngine.playCalibrationBeep();
    }
  });

  // 6. Volume Control
  volumeSlider.addEventListener('input', (e) => {
    const vol = parseFloat(e.target.value);
    audioEngine.setVolume(vol);
  });
});
