// PodSync Host Dashboard Controller
document.addEventListener('DOMContentLoaded', async () => {
  let ws = null;
  let syncClock = null;
  let serverInfo = null;

  // UI Elements
  const fileProtocolWarning = document.getElementById('fileProtocolWarning');
  const activeIp = document.getElementById('activeIp');
  const networkDot = document.getElementById('networkDot');
  const qrCodeImg = document.getElementById('qrCodeImg');
  const qrCanvas = document.getElementById('qrCanvas');
  const listenerUrl = document.getElementById('listenerUrl');
  const copyUrlBtn = document.getElementById('copyUrlBtn');
  const clientCount = document.getElementById('clientCount');
  const listenerList = document.getElementById('listenerList');
  const emptyClientsMsg = document.getElementById('emptyClientsMsg');

  const masterPlayBtn = document.getElementById('masterPlayBtn');
  const playIcon = document.getElementById('playIcon');
  const pauseIcon = document.getElementById('pauseIcon');
  const rewindBtn = document.getElementById('rewindBtn');
  const forwardBtn = document.getElementById('forwardBtn');
  const seekSlider = document.getElementById('seekSlider');
  const currentTime = document.getElementById('currentTime');
  const totalDuration = document.getElementById('totalDuration');
  const beatIndicator = document.getElementById('beatIndicator');
  const currentTrackTitle = document.getElementById('currentTrackTitle');

  const videoDelaySlider = document.getElementById('videoDelaySlider');
  const videoDelayDisplay = document.getElementById('videoDelayDisplay');
  const mediaFileInput = document.getElementById('mediaFileInput');
  const btnDemoSource = document.getElementById('btnDemoSource');

  // Video Bar & YouTube Elements
  const videoBarWrapper = document.getElementById('videoBarWrapper');
  const hostVideoPlayer = document.getElementById('hostVideoPlayer');
  const delayedVideoCanvas = document.getElementById('delayedVideoCanvas');
  const videoPlaceholder = document.getElementById('videoPlaceholder');
  const videoModeTag = document.getElementById('videoModeTag');
  const btnFullscreenVideo = document.getElementById('btnFullscreenVideo');
  const btnShareTab = document.getElementById('btnShareTab');
  const ytUrlInput = document.getElementById('ytUrlInput');
  const btnLoadYt = document.getElementById('btnLoadYt');
  const ytStatusMsg = document.getElementById('ytStatusMsg');

  // Live Tab Capture state
  let liveStream = null;
  let liveAudioCtx = null;
  let liveProcessor = null;
  let hasVideoFileLoaded = false;
  let videoPlayTimer = null;
  let liveDelayRaf = null;
  let liveFrameQueue = [];

  // Playback state
  let isPlaying = false;
  let currentPosition = 0;
  let duration = 15; // default 15s demo loop
  let progressInterval = null;

  // Check if opened via file:// protocol
  if (window.location.protocol === 'file:') {
    if (fileProtocolWarning) fileProtocolWarning.classList.remove('hidden');
    activeIp.textContent = 'Offline (file://)';
    if (networkDot) networkDot.style.background = '#ef4444';
    
    // Provide fallback QR code pointing to default hotspot/localhost address
    const fallbackTarget = 'http://localhost:3000/listen.html';
    listenerUrl.textContent = fallbackTarget;
    renderFallbackQR(fallbackTarget);
    return;
  }

  function renderFallbackQR(url) {
    if (window.QRCode && qrCanvas) {
      QRCode.toCanvas(qrCanvas, url, {
        width: 120,
        margin: 1,
        color: { dark: '#00F0FF', light: '#182030' }
      }, (err) => {
        if (!err) {
          qrCodeImg.classList.add('hidden');
          qrCanvas.classList.remove('hidden');
        } else {
          useOnlineQrApi(url);
        }
      });
    } else {
      useOnlineQrApi(url);
    }
  }

  function useOnlineQrApi(url) {
    qrCodeImg.src = `https://api.qrserver.com/v1/create-qr-code/?size=150x150&data=${encodeURIComponent(url)}&bgcolor=18-20-30&color=0-240-255`;
    qrCodeImg.classList.remove('hidden');
    if (qrCanvas) qrCanvas.classList.add('hidden');
  }

  // 1. Fetch Server Info (IP, QR Code, Listener URL)
  try {
    const res = await fetch('/api/info');
    serverInfo = await res.json();

    activeIp.textContent = `${serverInfo.primaryIP}:${serverInfo.port}`;
    listenerUrl.textContent = serverInfo.listenerUrl;

    if (serverInfo.qrCodeDataUrl) {
      qrCodeImg.src = serverInfo.qrCodeDataUrl;
      qrCodeImg.classList.remove('hidden');
      if (qrCanvas) qrCanvas.classList.add('hidden');
    } else {
      renderFallbackQR(serverInfo.listenerUrl);
    }
  } catch (err) {
    console.error('Failed to load server info:', err);
    activeIp.textContent = 'Server Unreachable';
    renderFallbackQR(`http://${window.location.hostname || 'localhost'}:3000/listen.html`);
  }

  // Copy Listener URL
  copyUrlBtn.addEventListener('click', () => {
    const target = serverInfo?.listenerUrl || listenerUrl.textContent;
    if (target) {
      navigator.clipboard.writeText(target);
      copyUrlBtn.textContent = 'Copied!';
      setTimeout(() => copyUrlBtn.textContent = 'Copy', 2000);
    }
  });

  // 2. Setup WebSocket Connection
  const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${wsProtocol}//${window.location.host}`;
  ws = new WebSocket(wsUrl);

  syncClock = new SyncClock(ws);

  ws.onopen = () => {
    console.log('[Host] WebSocket connected');
    ws.send(JSON.stringify({
      type: 'register',
      role: 'host',
      name: 'Host Laptop'
    }));

    syncClock.startSync();
  };

  ws.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);

      if (msg.type === 'time_sync_pong') {
        syncClock.handlePong(msg);
      } else if (msg.type === 'client_list_update') {
        updateClientList(msg.clients);
      } else if (msg.type === 'sync_state') {
        handleStateSync(msg.sessionState);
      }
    } catch (err) {
      console.error('[Host] Error processing WS message:', err);
    }
  };

  function updateClientList(clients) {
    clientCount.textContent = clients.length;

    if (clients.length === 0) {
      listenerList.innerHTML = '';
      listenerList.appendChild(emptyClientsMsg);
      return;
    }

    listenerList.innerHTML = '';
    clients.forEach((c, index) => {
      const card = document.createElement('div');
      card.className = 'listener-card';
      card.innerHTML = `
        <div class="client-main">
          <div class="client-avatar">P${index + 1}</div>
          <div class="client-info">
            <h4>${c.name} <span class="badge-profile">${c.earbudsProfile || 'TWS'}</span></h4>
            <p>${c.deviceType || 'Smartphone'}</p>
          </div>
        </div>
        <div class="client-telemetry">
          <div class="ping-tag">
            <span class="status-dot"></span>
            ${c.pingMs}ms Wi-Fi
          </div>
          <div class="offset-tag">BT: +${c.btDelayOffsetMs}ms</div>
        </div>
      `;
      listenerList.appendChild(card);
    });
  }

  function handleStateSync(state) {
    isPlaying = state.playbackState === 'playing';
    currentPosition = state.position || 0;
    currentTrackTitle.textContent = state.trackName || 'Audio Stream';

    if (videoPlayTimer) {
      clearTimeout(videoPlayTimer);
      videoPlayTimer = null;
    }

    if (hasVideoFileLoaded && !liveStream) {
      if (isPlaying) {
        hostVideoPlayer.currentTime = currentPosition;
        // startServerTimestamp is already the target ear-arrival time;
        // slider (default 300ms) acts as a fine-tune trim (-300ms to +500ms)
        const leadMs = Math.max(0, state.startServerTimestamp - syncClock.getServerTime());
        const trimMs = (parseInt(videoDelaySlider.value) || 300) - 300;
        const waitMs = Math.max(0, leadMs + trimMs);
        videoPlayTimer = setTimeout(() => {
          hostVideoPlayer.play().catch(() => {});
        }, waitMs);
      } else {
        hostVideoPlayer.pause();
        hostVideoPlayer.currentTime = currentPosition;
      }
    }

    if (isPlaying) {
      playIcon.classList.add('hidden');
      pauseIcon.classList.remove('hidden');
      startLocalProgressTicker();
    } else {
      playIcon.classList.remove('hidden');
      pauseIcon.classList.add('hidden');
      stopLocalProgressTicker();
    }
    updateTimeDisplay();
  }

  // Playback Control Triggers
  function sendHostControl(action, pos, extra = {}) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({
        type: 'host_control',
        action,
        position: pos !== undefined ? pos : currentPosition,
        videoDelayMs: parseInt(videoDelaySlider.value),
        ...extra
      }));
    }
  }

  masterPlayBtn.addEventListener('click', () => {
    if (isPlaying) {
      sendHostControl('pause', currentPosition);
    } else {
      sendHostControl('play', currentPosition);
    }
  });

  rewindBtn.addEventListener('click', () => {
    currentPosition = Math.max(0, currentPosition - 5);
    sendHostControl('seek', currentPosition);
  });

  forwardBtn.addEventListener('click', () => {
    currentPosition = Math.min(duration, currentPosition + 5);
    sendHostControl('seek', currentPosition);
  });

  seekSlider.addEventListener('input', (e) => {
    currentPosition = (parseFloat(e.target.value) / 100) * duration;
    updateTimeDisplay();
  });

  seekSlider.addEventListener('change', () => {
    sendHostControl('seek', currentPosition);
  });

  // Video Delay Slider
  videoDelaySlider.addEventListener('input', (e) => {
    videoDelayDisplay.textContent = `${e.target.value} ms`;
    sendHostControl('update_delay');
  });

  // Fullscreen Video Bar
  btnFullscreenVideo.addEventListener('click', () => {
    if (document.fullscreenElement) {
      document.exitFullscreen();
    } else if (videoBarWrapper.requestFullscreen) {
      videoBarWrapper.requestFullscreen();
    }
  });

  function stopDelayedVideoLoop() {
    if (liveDelayRaf) {
      cancelAnimationFrame(liveDelayRaf);
      liveDelayRaf = null;
    }
    liveFrameQueue = [];
    delayedVideoCanvas.classList.add('hidden');
    hostVideoPlayer.classList.remove('hidden');
  }

  function startDelayedVideoLoop() {
    stopDelayedVideoLoop();
    const ctx = delayedVideoCanvas.getContext('2d');
    let lastCaptureTime = 0;

    function tick(now) {
      if (!liveStream) return;
      const delayMs = parseInt(videoDelaySlider.value) || 0;

      if (delayMs === 0) {
        delayedVideoCanvas.classList.add('hidden');
        hostVideoPlayer.classList.remove('hidden');
        liveFrameQueue = [];
      } else {
        hostVideoPlayer.classList.add('hidden');
        delayedVideoCanvas.classList.remove('hidden');

        if (hostVideoPlayer.videoWidth > 0 && now - lastCaptureTime >= 30) {
          lastCaptureTime = now;
          const offscreen = document.createElement('canvas');
          offscreen.width = hostVideoPlayer.videoWidth;
          offscreen.height = hostVideoPlayer.videoHeight;
          offscreen.getContext('2d').drawImage(hostVideoPlayer, 0, 0);
          liveFrameQueue.push({ time: now, canvas: offscreen });
        }

        // Draw frame that matches target delay
        const targetTime = now - delayMs;
        let frameToDraw = null;
        while (liveFrameQueue.length > 0 && liveFrameQueue[0].time <= targetTime) {
          frameToDraw = liveFrameQueue.shift();
        }
        if (frameToDraw) {
          if (delayedVideoCanvas.width !== frameToDraw.canvas.width) {
            delayedVideoCanvas.width = frameToDraw.canvas.width;
            delayedVideoCanvas.height = frameToDraw.canvas.height;
          }
          ctx.drawImage(frameToDraw.canvas, 0, 0);
        }
      }
      liveDelayRaf = requestAnimationFrame(tick);
    }
    liveDelayRaf = requestAnimationFrame(tick);
  }

  function stopLiveTabShare() {
    stopDelayedVideoLoop();
    if (liveProcessor) {
      liveProcessor.disconnect();
      liveProcessor = null;
    }
    if (liveAudioCtx) {
      liveAudioCtx.close().catch(() => {});
      liveAudioCtx = null;
    }
    if (liveStream) {
      liveStream.getTracks().forEach(t => t.stop());
      liveStream = null;
    }
    hostVideoPlayer.srcObject = null;
    btnShareTab.classList.remove('streaming');
    btnShareTab.textContent = '📺 Share YouTube Tab (Live)';
    if (!hasVideoFileLoaded) {
      videoPlaceholder.classList.remove('hidden');
      videoModeTag.classList.add('hidden');
    }
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'live_stream_state', active: false }));
    }
  }

  // Share YouTube / Browser Tab (Live Video + Audio Stream)
  btnShareTab.addEventListener('click', async () => {
    if (liveStream) {
      stopLiveTabShare();
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: 30 },
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false
        }
      });

      const audioTracks = stream.getAudioTracks();
      if (audioTracks.length === 0) {
        stream.getTracks().forEach(t => t.stop());
        alert('No audio was shared! Please select a Chrome/Edge tab (e.g. YouTube) and make sure "Also share tab audio" is checked.');
        return;
      }

      liveStream = stream;
      hasVideoFileLoaded = false;
      hostVideoPlayer.src = '';
      hostVideoPlayer.srcObject = stream;
      hostVideoPlayer.muted = true; // Play sound only on phones' TWS earbuds
      hostVideoPlayer.play().catch(() => {});

      videoPlaceholder.classList.add('hidden');
      videoModeTag.textContent = 'LIVE YOUTUBE TAB';
      videoModeTag.classList.remove('hidden');
      btnDemoSource.classList.remove('active');
      btnShareTab.classList.add('streaming');
      btnShareTab.textContent = '⏹ Stop Tab Share';
      currentTrackTitle.textContent = 'Live YouTube / Tab Stream';
      startDelayedVideoLoop();

      // Notify phones that live stream started
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({
          type: 'live_stream_state',
          active: true,
          title: 'Live YouTube / Tab Stream'
        }));
      }

      // Capture PCM audio and stream to phones (1024 samples = ~21ms ultra-low latency)
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      liveAudioCtx = new AudioContextClass();
      const source = liveAudioCtx.createMediaStreamSource(stream);
      liveProcessor = liveAudioCtx.createScriptProcessor(1024, 1, 1);

      liveProcessor.onaudioprocess = (e) => {
        if (!ws || ws.readyState !== WebSocket.OPEN) return;
        const float32 = e.inputBuffer.getChannelData(0);
        const int16 = new Int16Array(float32.length);
        for (let i = 0; i < float32.length; i++) {
          const s = Math.max(-1, Math.min(1, float32[i]));
          int16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
        }
        // Convert Int16Array bytes to base64
        const bytes = new Uint8Array(int16.buffer);
        let binary = '';
        for (let i = 0; i < bytes.byteLength; i++) {
          binary += String.fromCharCode(bytes[i]);
        }
        ws.send(JSON.stringify({
          type: 'live_audio_chunk',
          sampleRate: liveAudioCtx.sampleRate,
          timestamp: syncClock.getServerTime() + 60,
          pcm: btoa(binary)
        }));
      };

      // Keep processor alive via silent gain
      const silentGain = liveAudioCtx.createGain();
      silentGain.gain.value = 0;
      source.connect(liveProcessor);
      liveProcessor.connect(silentGain);
      silentGain.connect(liveAudioCtx.destination);

      stream.getVideoTracks()[0]?.addEventListener('ended', stopLiveTabShare);
    } catch (err) {
      console.error('Tab share error:', err);
    }
  });

  // Load YouTube URL directly (Node extractor)
  ytUrlInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') btnLoadYt.click();
  });

  btnLoadYt.addEventListener('click', async () => {
    const url = ytUrlInput.value.trim();
    if (!url) return;

    ytStatusMsg.classList.remove('hidden');
    ytStatusMsg.textContent = '⏳ Fetching YouTube video...';
    btnLoadYt.disabled = true;

    try {
      const res = await fetch('/api/youtube', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url })
      });
      const data = await res.json();
      if (!res.ok) {
        ytStatusMsg.textContent = `⚠️ ${data.error}`;
        return;
      }

      stopLiveTabShare();
      hasVideoFileLoaded = true;
      hostVideoPlayer.src = data.videoUrl || data.trackUrl;
      hostVideoPlayer.onloadedmetadata = () => {
        if (isFinite(hostVideoPlayer.duration)) {
          duration = hostVideoPlayer.duration;
          updateTimeDisplay();
        }
      };
      videoPlaceholder.classList.add('hidden');
      videoModeTag.textContent = 'SYNCED YOUTUBE';
      videoModeTag.classList.remove('hidden');
      btnDemoSource.classList.remove('active');
      ytStatusMsg.textContent = '✅ Loaded! Playing synced across earbuds.';

      sendHostControl('play', 0, {
        trackUrl: data.trackUrl,
        trackName: data.trackName
      });
    } catch (err) {
      ytStatusMsg.textContent = '❌ Failed to load YouTube URL: ' + err.message;
    } finally {
      btnLoadYt.disabled = false;
    }
  });

  // Custom File Upload
  mediaFileInput.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    stopLiveTabShare();
    currentTrackTitle.textContent = `Uploading ${file.name}...`;
    btnDemoSource.classList.remove('active');

    try {
      const res = await fetch(`/api/upload?filename=${encodeURIComponent(file.name)}`, {
        method: 'POST',
        body: file
      });
      const data = await res.json();
      if (data.trackUrl) {
        const isVideo = file.type.startsWith('video/') || /\.(mp4|webm|mov)$/i.test(file.name);
        if (isVideo) {
          hasVideoFileLoaded = true;
          hostVideoPlayer.src = data.trackUrl;
          videoPlaceholder.classList.add('hidden');
          videoModeTag.textContent = 'LIP-SYNCED VIDEO';
          videoModeTag.classList.remove('hidden');
        } else {
          hasVideoFileLoaded = false;
          hostVideoPlayer.src = '';
          videoPlaceholder.classList.remove('hidden');
          videoModeTag.classList.add('hidden');
        }

        // Measure track duration locally
        const tempAudio = new Audio(URL.createObjectURL(file));
        tempAudio.onloadedmetadata = () => {
          if (isFinite(tempAudio.duration)) {
            duration = tempAudio.duration;
            updateTimeDisplay();
          }
        };
        currentTrackTitle.textContent = data.trackName;
        sendHostControl('play', 0, {
          trackUrl: data.trackUrl,
          trackName: data.trackName
        });
      }
    } catch (err) {
      console.error('Upload failed:', err);
      currentTrackTitle.textContent = 'Upload failed';
    }
  });

  btnDemoSource.addEventListener('click', () => {
    stopLiveTabShare();
    hasVideoFileLoaded = false;
    hostVideoPlayer.src = '';
    videoPlaceholder.classList.remove('hidden');
    videoModeTag.classList.add('hidden');
    btnDemoSource.classList.add('active');
    duration = 15;
    sendHostControl('seek', 0, {
      trackUrl: '/media/demo-audio.wav',
      trackName: 'PodSync Audio Sync Demo'
    });
  });

  // Progress ticker & Beat Flash Animation
  function startLocalProgressTicker() {
    stopLocalProgressTicker();
    progressInterval = setInterval(() => {
      currentPosition += 0.1;
      if (currentPosition >= duration) {
        currentPosition = 0; // loop demo
      }
      seekSlider.value = (currentPosition / duration) * 100;
      updateTimeDisplay();

      // Beat flash every 1 second (1000ms metronome sync test)
      if (Math.floor(currentPosition * 10) % 10 === 0) {
        beatIndicator.classList.add('beat-hit');
        setTimeout(() => beatIndicator.classList.remove('beat-hit'), 120);
      }
    }, 100);
  }

  function stopLocalProgressTicker() {
    if (progressInterval) {
      clearInterval(progressInterval);
      progressInterval = null;
    }
  }

  function formatTime(sec) {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  }

  function updateTimeDisplay() {
    currentTime.textContent = formatTime(currentPosition);
    totalDuration.textContent = formatTime(duration);
  }
});
