/**
 * PodSync High-Precision NTP Clock Sync Client
 * Implements Cristian's Algorithm over WebSockets to calculate accurate clock offset & RTT
 */
class SyncClock {
  constructor(socket) {
    this.socket = socket;
    this.offset = 0; // serverTime - localTime
    this.rtt = 0;    // Round trip time in ms
    this.samples = [];
    this.isSynchronized = false;
    this.syncInterval = null;
    this.onSyncChange = null;
  }

  startSync(sampleCount = 8, intervalMs = 2000) {
    this.samples = [];
    let count = 0;

    const runProbe = () => {
      if (this.socket && this.socket.readyState === WebSocket.OPEN) {
        this.socket.send(JSON.stringify({
          type: 'time_sync_ping',
          clientSendTime: performance.now()
        }));
      }
    };

    // Initial burst of probes
    const burst = setInterval(() => {
      runProbe();
      count++;
      if (count >= sampleCount) {
        clearInterval(burst);
        // Periodic background keepalive sync
        this.syncInterval = setInterval(runProbe, intervalMs);
      }
    }, 200);
  }

  handlePong(msg) {
    const clientRecvTime = performance.now();
    const clientSendTime = msg.clientSendTime;
    const serverRecvTime = msg.serverRecvTime;
    const serverSendTime = msg.serverSendTime;

    // RTT = (T4 - T1) - (T3 - T2)
    const rtt = (clientRecvTime - clientSendTime);
    // Offset = ((T2 - T1) + (T3 - T4)) / 2
    // But since server timestamps use Date.now() and clientSendTime uses performance.now(),
    // we establish the mapping to Date.now():
    const clientLocalEpoch = Date.now();
    const roundTripEstimate = rtt / 2;
    const estimatedServerNow = serverSendTime + roundTripEstimate;
    const currentOffset = estimatedServerNow - clientLocalEpoch;

    this.samples.push({ rtt, offset: currentOffset });
    if (this.samples.length > 10) {
      this.samples.shift();
    }

    // Sort by lowest RTT (lowest network jitter gives best clock accuracy)
    const sorted = [...this.samples].sort((a, b) => a.rtt - b.rtt);
    // Pick the top 50% lowest RTT samples and average their offset
    const bestSamples = sorted.slice(0, Math.max(1, Math.floor(sorted.length / 2)));
    const avgOffset = bestSamples.reduce((sum, s) => sum + s.offset, 0) / bestSamples.length;
    const avgRtt = bestSamples.reduce((sum, s) => sum + s.rtt, 0) / bestSamples.length;

    this.offset = avgOffset;
    this.rtt = avgRtt;
    this.isSynchronized = true;

    if (this.onSyncChange) {
      this.onSyncChange({
        offset: Math.round(this.offset),
        rtt: Math.round(this.rtt)
      });
    }
  }

  // Get current estimated server time in epoch ms
  getServerTime() {
    return Date.now() + this.offset;
  }

  // Convert a target server epoch ms to client performance.now() audio scheduling time
  serverTimeToLocalTime(serverTimestamp) {
    const serverDelta = serverTimestamp - this.getServerTime();
    return serverDelta; // Milliseconds until that server timestamp occurs
  }

  stop() {
    if (this.syncInterval) {
      clearInterval(this.syncInterval);
    }
  }
}

window.SyncClock = SyncClock;
