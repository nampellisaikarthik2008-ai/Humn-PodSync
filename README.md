# PodSync — Multi-Earbud Audio Sync Engine

**PodSync** allows a laptop to broadcast synchronized audio to multiple existing smartphones over local Wi-Fi or Mobile Hotspot, with each smartphone forwarding real-time audio to the user's connected TWS Bluetooth earbuds (AirPods, boAt, Noise, Galaxy Buds, etc.).

---

## 🎧 Architecture

```
                    [ LAPTOP (Host) ]
               Runs PodSync Hub (Node.js)
                 Master Clock + NTP Server
                          │
              [ Wi-Fi / Laptop Hotspot ]
                 (Zero Internet Required)
              ┌───────────┼───────────┐
              ▼           ▼           ▼
          [ Phone 1 ] [ Phone 2 ] [ Phone 3 ]
         (iPhone/iOS)  (Android)  (Android)
              │           │           │
         Bluetooth   Bluetooth   Bluetooth
           A2DP        A2DP        A2DP
              ▼           ▼           ▼
          [AirPods]    [boAt]     [Galaxy]
```

---

## 🚀 Quick Start

### 1. Start the Hub on Laptop
You can double-click **`start.bat`** or run:
```bash
npm start
```

### 2. Connect Your Friends' Phones
1. Turn on **Mobile Hotspot** on your laptop (or connect everyone to the same Wi-Fi).
2. Open **`http://localhost:3000`** on your laptop to see the **PodSync Dashboard**.
3. Have your friends scan the on-screen **QR code** with their phone cameras (or navigate to `http://<laptop-ip>:3000/listen.html`).
4. On the phone, tap **"Connect & Start Audio"**.
5. Select their earbud profile (e.g. *AirPods*, *boAt / Noise*, *Galaxy*, *Gaming Mode*) or fine-tune with the slider.
6. Hit **Play** on the laptop dashboard — everyone hears the sound synchronized in their own earbuds!

---

## ⚡ Key Features

* **BYOD & BYOE (Bring Your Own Device & Earbuds):** Works with any standard Bluetooth earphones, headphones, or earbuds. No new hardware required.
* **Smart Bluetooth Latency Compensation:** Accounts for manufacturer latency variations (AirPods ~140ms vs boAt/budget ~260ms) using individual client buffer offsets.
* **High-Precision NTP Clock Sync:** Synchronizes smartphones to the laptop master clock down to millisecond accuracy using Cristian's algorithm over WebSockets.
* **Video Lip-Sync Offset Slider:** Allows you to delay video on the laptop screen so visuals match the wireless audio.
* **Offline / Hotspot First:** Works seamlessly without internet connectivity.
