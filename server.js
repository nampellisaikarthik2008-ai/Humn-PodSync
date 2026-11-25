const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');
const os = require('os');
const fs = require('fs');
const QRCode = require('qrcode');
const { Ytdl, parseVideoId } = require('@distube/ytdl-core');

const ytdl = new Ytdl();

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

const PORT = process.env.PORT || 3000;

// Middleware
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Ensure media directory exists
const mediaDir = path.join(__dirname, 'public', 'media');
if (!fs.existsSync(mediaDir)) {
  fs.mkdirSync(mediaDir, { recursive: true });
}

// Get Local IPv4 Addresses for Hotspot / Wi-Fi
function getLocalIPAddresses() {
  const interfaces = os.networkInterfaces();
  const addresses = [];

  for (const name of Object.keys(interfaces)) {
    for (const net of interfaces[name]) {
      // IPv4 and not internal 127.0.0.1
      if (net.family === 'IPv4' && !net.internal) {
        // Prioritize Hotspot (usually 192.168.137.x on Windows) or common Wi-Fi ranges
        addresses.push({
          interface: name,
          ip: net.address,
          isHotspot: net.address.startsWith('192.168.137')
        });
      }
    }
  }

  // Sort hotspot interfaces first if found
  addresses.sort((a, b) => (b.isHotspot ? 1 : 0) - (a.isHotspot ? 1 : 0));
  return addresses;
}

// Global Playback State
const sessionState = {
  trackName: 'PodSync Audio Sync Demo',
  trackUrl: '/media/demo-audio.wav',
  playbackState: 'paused', // 'playing' | 'paused' | 'stopped'
  position: 0, // In seconds
  startServerTimestamp: 0, // Server epoch ms when current play period started
  videoDelayMs: 300 // Recommended compensation buffer (e.g., 300ms)
};

// Connected Clients tracking
// id -> { ws, id, role: 'host' | 'listener', name, pingMs, btDelayOffsetMs, volume, connectedAt }
const clients = new Map();
let nextClientId = 1;

// API: Server info & Network config
app.get('/api/info', async (req, res) => {
  const ipList = getLocalIPAddresses();
  const primaryIP = ipList.length > 0 ? ipList[0].ip : 'localhost';

  const forwardedHost = req.headers['x-forwarded-host'] || req.headers.host || '';
  const forwardedProto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const isLocalHost = !forwardedHost || /^(localhost|127\.0\.0\.1|192\.168\.|10\.|172\.)/.test(forwardedHost);

  // Use local LAN/Hotspot IP when running locally; use public domain when deployed (e.g. Render / ngrok)
  const listenerUrl = isLocalHost
    ? `http://${primaryIP}:${PORT}/listen.html`
    : `${forwardedProto}://${forwardedHost}/listen.html`;

  let qrCodeDataUrl = '';
  try {
    qrCodeDataUrl = await QRCode.toDataURL(listenerUrl, {
      margin: 2,
      width: 250,
      color: { dark: '#00F0FF', light: '#0d1117' }
    });
  } catch (err) {
    console.error('QR code generation error:', err);
  }

  res.json({
    port: PORT,
    primaryIP: isLocalHost ? primaryIP : forwardedHost,
    interfaces: ipList,
    listenerUrl,
    qrCodeDataUrl,
    sessionState
  });
});

// API: Upload custom audio/video file from Host Dashboard
app.post('/api/upload', express.raw({ type: '*/*', limit: '150mb' }), (req, res) => {
  try {
    const rawName = req.query.filename || `track_${Date.now()}.mp3`;
    const safeName = path.basename(rawName).replace(/[^a-zA-Z0-9._-]/g, '_');
    const destPath = path.join(mediaDir, safeName);
    fs.writeFileSync(destPath, req.body);
    console.log(`[PodSync] Uploaded custom media: ${safeName} (${req.body.length} bytes)`);
    res.json({
      trackName: rawName,
      trackUrl: `/media/${encodeURIComponent(safeName)}`
    });
  } catch (err) {
    console.error('Upload error:', err);
    res.status(500).json({ error: err.message });
  }
});

// API: Direct YouTube Video + Audio extraction via @distube/ytdl-core (Zero external binaries)
app.post('/api/youtube', async (req, res) => {
  const { url } = req.body || {};
  if (!url || !/^https?:\/\/(www\.)?(youtube\.com|youtu\.be|music\.youtube\.com)\//i.test(url)) {
    return res.status(400).json({ error: 'Please provide a valid YouTube URL.' });
  }

  try {
    const info = await ytdl.getInfo(url);
    const videoId = info.videoDetails.videoId || parseVideoId(url) || String(Date.now());
    const title = info.videoDetails.title || 'YouTube Video';

    const audioFile = `yt_${videoId}_a.m4a`;
    const videoFile = `yt_${videoId}_v.mp4`;
    const audioPath = path.join(mediaDir, audioFile);
    const videoPath = path.join(mediaDir, videoFile);

    const downloadToFile = (filterFn, destPath, fallbackFilter) => new Promise(async (resolve, reject) => {
      if (fs.existsSync(destPath) && fs.statSync(destPath).size > 5000) {
        return resolve();
      }
      try {
        let format = info.formats.find(filterFn);
        if (!format && fallbackFilter) format = info.formats.find(fallbackFilter);
        if (!format) return reject(new Error('No compatible stream format found'));

        const stream = await ytdl.download(url, { filter: (f) => f.itag === format.itag });
        const wsFile = fs.createWriteStream(destPath);
        stream.pipe(wsFile);
        wsFile.on('finish', resolve);
        stream.on('error', (e) => { if (fs.existsSync(destPath)) fs.unlinkSync(destPath); reject(e); });
        wsFile.on('error', (e) => { if (fs.existsSync(destPath)) fs.unlinkSync(destPath); reject(e); });
      } catch (e) {
        reject(e);
      }
    });

    console.log(`[PodSync] Fetching YouTube media: ${title}...`);
    await Promise.all([
      downloadToFile(
        f => f.hasAudio && !f.hasVideo && f.container === 'mp4',
        audioPath,
        f => f.hasAudio
      ),
      downloadToFile(
        f => f.hasVideo && !f.hasAudio && f.container === 'mp4' && (f.mimeType || '').includes('avc1'),
        videoPath,
        f => f.hasVideo && f.container === 'mp4'
      )
    ]);

    console.log(`[PodSync] Ready for synced playback: ${title}`);
    res.json({
      trackName: title,
      trackUrl: `/media/${encodeURIComponent(audioFile)}`,
      videoUrl: `/media/${encodeURIComponent(videoFile)}`,
      isVideo: true
    });
  } catch (err) {
    console.error('[PodSync] YouTube error:', err);
    res.status(500).json({ error: `Could not load YouTube video: ${err.message}` });
  }
});

// API: List local media
app.get('/api/media-list', (req, res) => {
  try {
    const files = fs.readdirSync(mediaDir)
      .filter(f => /\.(mp3|wav|ogg|m4a|aac|mp4|webm)$/i.test(f))
      .map(f => ({
        name: f,
        url: `/media/${encodeURIComponent(f)}`,
        isVideo: /\.(mp4|webm)$/i.test(f)
      }));
    res.json(files);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Broadcast helper
function broadcastToAll(message, excludeWs = null) {
  const payload = JSON.stringify(message);
  wss.clients.forEach(client => {
    if (client !== excludeWs && client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  });
}

function broadcastToRole(role, message) {
  const payload = JSON.stringify(message);
  clients.forEach(info => {
    if (info.role === role && info.ws.readyState === WebSocket.OPEN) {
      info.ws.send(payload);
    }
  });
}

function getClientSummaryList() {
  const list = [];
  clients.forEach(c => {
    if (c.role === 'listener') {
      list.push({
        id: c.id,
        name: c.name,
        deviceType: c.deviceType,
        pingMs: c.pingMs || 0,
        btDelayOffsetMs: c.btDelayOffsetMs || 0,
        volume: c.volume !== undefined ? c.volume : 1,
        earbudsProfile: c.earbudsProfile || 'Default'
      });
    }
  });
  return list;
}

function broadcastClientList() {
  const list = getClientSummaryList();
  broadcastToRole('host', {
    type: 'client_list_update',
    clients: list
  });
}

// WebSocket Connection Management
wss.on('connection', (ws) => {
  const clientId = `client_${nextClientId++}`;
  const clientInfo = {
    ws,
    id: clientId,
    role: 'listener',
    name: `Listener ${clientId.split('_')[1]}`,
    deviceType: 'Unknown',
    pingMs: 0,
    btDelayOffsetMs: 150, // Default conservative TWS offset
    volume: 1,
    earbudsProfile: 'Standard TWS',
    connectedAt: Date.now()
  };
  clients.set(clientId, clientInfo);

  // Send initial welcome & registration
  ws.send(JSON.stringify({
    type: 'welcome',
    clientId,
    serverTime: Date.now(),
    sessionState
  }));

  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data);

      switch (msg.type) {
        // High-Precision NTP Clock Sync
        case 'time_sync_ping': {
          const serverRecvTime = Date.now();
          ws.send(JSON.stringify({
            type: 'time_sync_pong',
            clientSendTime: msg.clientSendTime,
            serverRecvTime,
            serverSendTime: Date.now()
          }));
          break;
        }

        // Registration (host vs listener)
        case 'register': {
          clientInfo.role = msg.role || 'listener';
          if (msg.name) clientInfo.name = msg.name;
          if (msg.deviceType) clientInfo.deviceType = msg.deviceType;
          if (msg.earbudsProfile) clientInfo.earbudsProfile = msg.earbudsProfile;
          if (msg.btDelayOffsetMs !== undefined) clientInfo.btDelayOffsetMs = msg.btDelayOffsetMs;

          // Notify host of updated listeners
          broadcastClientList();
          break;
        }

        // Listener telemetry (ping, battery, calibrated latency)
        case 'listener_telemetry': {
          if (msg.pingMs !== undefined) clientInfo.pingMs = msg.pingMs;
          if (msg.btDelayOffsetMs !== undefined) clientInfo.btDelayOffsetMs = msg.btDelayOffsetMs;
          if (msg.volume !== undefined) clientInfo.volume = msg.volume;
          if (msg.earbudsProfile) clientInfo.earbudsProfile = msg.earbudsProfile;
          broadcastClientList();
          break;
        }

        // Host Playback Commands
        case 'host_control': {
          if (clientInfo.role !== 'host') return;

          const { action, position, trackUrl, trackName, videoDelayMs } = msg;

          if (videoDelayMs !== undefined) {
            sessionState.videoDelayMs = videoDelayMs;
          }

          if (trackUrl && trackUrl !== sessionState.trackUrl) {
            sessionState.trackUrl = trackUrl;
            sessionState.trackName = trackName || path.basename(trackUrl);
            sessionState.position = 0;
            sessionState.playbackState = 'paused';
          }

          if (action === 'play') {
            sessionState.playbackState = 'playing';
            sessionState.position = position !== undefined ? position : sessionState.position;
            // Schedule playback to start synchronized in future (e.g. +300ms global lead time)
            sessionState.startServerTimestamp = Date.now() + 300;
          } else if (action === 'pause') {
            sessionState.playbackState = 'paused';
            sessionState.position = position !== undefined ? position : sessionState.position;
            sessionState.startServerTimestamp = 0;
          } else if (action === 'seek') {
            sessionState.position = position || 0;
            if (sessionState.playbackState === 'playing') {
              sessionState.startServerTimestamp = Date.now() + 300;
            }
          }

          // Broadcast updated state to all listeners
          broadcastToAll({
            type: 'sync_state',
            sessionState
          });
          break;
        }

        // Live Tab/System Audio Chunk Relay from Host to Listeners
        case 'live_audio_chunk':
        case 'live_stream_state': {
          if (clientInfo.role !== 'host') return;
          broadcastToRole('listener', msg);
          break;
        }

        // Master Volume / Mute from Host
        case 'host_client_command': {
          if (clientInfo.role !== 'host') return;
          const targetClient = clients.get(msg.targetClientId);
          if (targetClient && targetClient.ws.readyState === WebSocket.OPEN) {
            targetClient.ws.send(JSON.stringify({
              type: 'direct_command',
              command: msg.command,
              value: msg.value
            }));
          }
          break;
        }
      }
    } catch (err) {
      console.error('Error handling WebSocket message:', err);
    }
  });

  ws.on('close', () => {
    clients.delete(clientId);
    broadcastClientList();
  });
});

// Create a synthetic demo audio track so it works out of the box without downloading any files
function generateDemoToneWav(filename) {
  const filePath = path.join(mediaDir, filename);
  if (fs.existsSync(filePath)) return;

  // Generate a smooth relaxing melodic chime 10-second loop WAV file
  const sampleRate = 44100;
  const duration = 15; // 15 seconds
  const numChannels = 2;
  const bytesPerSample = 2;
  const numSamples = sampleRate * duration;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numSamples * blockAlign;
  const buffer = Buffer.alloc(44 + dataSize);

  // RIFF header
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16); // Subchunk1Size (16 for PCM)
  buffer.writeUInt16LE(1, 20);  // AudioFormat (1 = PCM)
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bytesPerSample * 8, 34); // BitsPerSample
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);

  // Generate pleasant chord arpeggio with beat clicks for sync testing
  const chords = [
    [261.63, 329.63, 392.00], // C major (C4, E4, G4)
    [220.00, 261.63, 329.63], // A minor (A3, C4, E4)
    [174.61, 220.00, 261.63], // F major (F3, A3, C4)
    [196.00, 246.94, 293.66]  // G major (G3, B3, D4)
  ];

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const chordIndex = Math.floor((t / (duration / 4))) % 4;
    const currentChord = chords[chordIndex];

    // Synced Metronome Click every 1 second for instant ear test
    const beatPhase = t % 1.0;
    const click = beatPhase < 0.05 ? Math.sin(2 * Math.PI * 1000 * beatPhase) * Math.exp(-beatPhase * 100) * 0.4 : 0;

    // Harmonized Chimes
    let sample = 0;
    currentChord.forEach((freq, idx) => {
      const envelope = Math.exp(-((t * 2) % 1) * 3);
      sample += Math.sin(2 * Math.PI * freq * t) * envelope * 0.15;
    });

    sample += click;
    sample = Math.max(-1, Math.min(1, sample));
    const intSample = Math.floor(sample * 32767);

    // Left channel
    buffer.writeInt16LE(intSample, offset);
    // Right channel
    buffer.writeInt16LE(intSample, offset + 2);
    offset += 4;
  }

  fs.writeFileSync(filePath, buffer);
  console.log(`[PodSync] Generated test audio demo at: ${filePath}`);
}

// Generate demo audio on startup
generateDemoToneWav('demo-audio.wav');

server.listen(PORT, '0.0.0.0', () => {
  const ipList = getLocalIPAddresses();
  console.log(`====================================================`);
  console.log(`  PODSYNC SERVER RUNNING`);
  console.log(`  Host Dashboard (Laptop): http://localhost:${PORT}`);
  if (ipList.length > 0) {
    console.log(`  Listener URL (Phones):   http://${ipList[0].ip}:${PORT}/listen.html`);
  }
  console.log(`====================================================`);
});
