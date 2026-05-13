# VanGo Location Spike

This is a proof-of-concept for real-time location sharing between a driver (tracker) and one or more passengers (followers). It was created to validate the full location pipeline — including background emission on mobile — before integrating the feature into the official VanGo application.

The spike has been tested successfully on a real device over a 3G connection (tethered hotspot), both with the app active and in background.

---

## What this spike validates

- Real-time location broadcast from a mobile device to multiple followers via Socket.IO
- Background location emission on Android and iOS while the app is minimized
- Map rendering with a live-updating tracker marker
- Session management: late-joining followers receive the last known position immediately
- Web-based tracker interface as a fallback (no app required to act as driver)

---

## Architecture overview

The spike has three independent components:

```
┌─────────────────────┐         ┌─────────────────────┐
│   Tracker           │         │   Follower(s)       │
│   (React Native)    │         │   (React Native)    │
│                     │         │                     │
│  Background task ───┼─────────┼──► location_update  │
│  emits every 3s     │         │    updates map      │
└─────────────────────┘         └─────────────────────┘
         │                                │
         │      Socket.IO (WebSocket)     │
         └──────────────┬─────────────────┘
                        │
              ┌─────────▼─────────┐
              │   Backend         │
              │   FastAPI +       │
              │   python-socketio │
              │   in-memory state │
              └───────────────────┘
                        ▲
              ┌─────────┴─────────┐
              │   Simulator       │
              │   (Python)        │
              │   fake GPS loop   │
              │   Porto Alegre    │
              └───────────────────┘
```

The backend holds sessions in memory. There is no database, no authentication, and no persistent state. When all clients in a session disconnect, the session is garbage-collected automatically.

---

## Tech stack

| Component      | Technology                                                                                    |
| -------------- | --------------------------------------------------------------------------------------------- |
| Backend        | Python 3.12, FastAPI 0.115.0, python-socketio 5.11.3, Uvicorn                                 |
| Frontend       | React Native, Expo SDK 54, TypeScript, Expo Router, react-native-maps, Socket.IO Client 4.8.3 |
| Simulator      | Python 3.12, python-socketio (sync client)                                                    |
| Infrastructure | Docker Compose                                                                                |

---

## Project structure

```
vango-location-spike/
├── backend/
│   ├── src/
│   │   └── main.py          # FastAPI + Socket.IO server (single file)
│   ├── Dockerfile
│   └── requirements.txt
├── frontend/
│   ├── app/
│   │   ├── _layout.tsx      # Root navigation stack (Expo Router)
│   │   ├── index.tsx        # Home screen (session ID entry + role selection)
│   │   ├── tracker.tsx      # Driver screen: background location + Socket.IO emission
│   │   └── follower.tsx     # Passenger screen: live map, ETA bottom sheet
│   ├── app.json             # Expo config (permissions, background modes)
│   └── package.json
├── simulator/
│   ├── simulate.py          # Fake GPS client — loops a Porto Alegre route
│   ├── Dockerfile
│   └── requirements.txt
├── docker-compose.yml
├── Makefile
└── .env.example             # Simulator environment variables
```

---

## How to run

### Prerequisites

- Docker and Docker Compose
- Node.js 18+
- Expo Go installed on a physical device, or an iOS/Android emulator with location support

### 1. Configure environment

Copy `.env.example` and adjust if needed:

```bash
cp .env.example .env
```

The defaults work out of the box:

```env
SESSION_ID=spike-001
INTERVAL_SECONDS=2
LOOP=true
```

### 2. Start the backend

```bash
# Backend only (no simulator)
make backend

# Backend + location simulator (fake GPS along a Porto Alegre route)
make up
```

The backend will be available at `http://localhost:8000`.

### 3. Configure the frontend backend URL

The frontend reads the backend URL from the environment variable `EXPO_PUBLIC_BACKEND_URL`. Before starting Expo, set this to the IP address of your machine on the local network (required for physical devices — `localhost` will not work from a phone):

```bash
# macOS / Linux
export EXPO_PUBLIC_BACKEND_URL=http://192.168.x.x:8000

# Windows (PowerShell)
$env:EXPO_PUBLIC_BACKEND_URL="http://192.168.x.x:8000"
```

Find your local IP with `ifconfig` (macOS/Linux) or `ipconfig` (Windows).

### 4. Start the frontend

```bash
# Install dependencies (first time only)
make install

# Start Expo dev server
make frontend
```

Scan the QR code with Expo Go, or press `a` for Android emulator / `i` for iOS simulator.

> **Note:** `react-native-maps` requires a native build on iOS. If you are running on an iOS simulator or physical iOS device for the first time, use `make ios` instead of `make frontend`. On Android, `make frontend` works via Expo Go.

### 5. Use the app

Open the app on two devices (or two simulators). On the first, enter a session ID and choose **Tracker**. On the second, enter the same session ID and choose **Follower**.

The follower's map will update in real time as the tracker moves.

### Makefile reference

| Command           | Description                              |
| ----------------- | ---------------------------------------- |
| `make up`       | Start backend + simulator                |
| `make backend`  | Start backend only                       |
| `make down`     | Stop all containers                      |
| `make frontend` | Start Expo dev server                    |
| `make ios`      | Build and run on iOS Simulator           |
| `make android`  | Build and run on Android Emulator        |
| `make logs`     | Follow container logs                    |
| `make sessions` | Print active sessions (debug)            |
| `make clean`    | Remove containers, networks, and volumes |

---

## Socket.IO protocol

### Client → Server

| Event               | Payload                                                  | Description                        |
| ------------------- | -------------------------------------------------------- | ---------------------------------- |
| `join_session`    | `{ session_id: string, role: "tracker" \| "follower" }` | Join or create a session           |
| `location_update` | `{ lat, lng, heading, speed, timestamp }`              | Tracker emits its current position |

### Server → Client

| Event                    | Payload                                                                    | Description                                    |
| ------------------------ | -------------------------------------------------------------------------- | ---------------------------------------------- |
| `session_joined`       | `{ session_id, role, follower_count?, tracker_online?, last_location? }` | Confirmation after join                        |
| `location_update`      | `{ lat, lng, heading, speed, timestamp }`                                | Broadcast to all followers in the session      |
| `tracker_disconnected` | `{ session_id }`                                                         | Sent to followers when the tracker disconnects |
| `error`                | `{ message }`                                                            | Validation error (e.g. missing session ID)     |

When a follower joins a session that already has location data, the server includes `last_location` in the `session_joined` response. This prevents the follower's map from starting blank if the tracker is already moving.

---

## Background location (Tracker)

Background location emission is handled via `expo-task-manager` and `expo-location`. The task is defined at module level in `tracker.tsx` — this is a hard requirement from Expo; tasks defined inside components or functions will not survive app minimization.

```
App active:
  watchPositionAsync  →  emits via Socket.IO (foreground watch)

App minimized:
  TaskManager task    →  emits via Socket.IO (background task)
  fires every 3s or 5m movement, whichever comes first
```

The Socket.IO socket instance lives at module level (`_socket`) so the background task handler can access it without any IPC bridge or AsyncStorage queue. React Native's JS runtime is single-threaded, so this is safe.

**Android:** A persistent foreground-service notification is shown while tracking is active (titled "VanGo — Tracking active"). This is required by Android to allow background location access.

**iOS:** The `UIBackgroundModes: ["location"]` key is set in `app.json`. The system shows the blue location indicator in the status bar. Users must grant "Always" location permission — the app prompts them to go to Settings → VanGo Spike → Location → Always if "While Using" is selected.

---

## ETA calculation

The follower screen computes ETA using straight-line (haversine) distance between the follower's current position and the tracker's reported position:

```
distance = haversine(tracker_position, follower_position)   [km]
speed    = tracker's reported speed (km/h), fallback 30 km/h if below 1 km/h
eta_min  = (distance / speed) × 60
```

This is intentionally simplified. For production, ETA should be calculated using a routing API (Google Maps Directions, Mapbox Navigation, or similar) to account for road geometry and traffic.

---

## Location simulator

The simulator (`simulator/simulate.py`) connects to the backend as a tracker and replays a fixed route through the Moinhos de Vento / Auxiliadora neighborhood in Porto Alegre (27 waypoints, approximately 2.5 km loop). It computes realistic heading and speed values based on the distance and time interval between waypoints.

It is useful for testing the follower experience without needing a second physical device, and for load-testing the backend with predictable data.

Configuration via environment variables:

| Variable             | Default                   | Description                             |
| -------------------- | ------------------------- | --------------------------------------- |
| `BACKEND_URL`      | `http://localhost:8000` | Backend Socket.IO URL                   |
| `SESSION_ID`       | `spike-001`             | Session to join as tracker              |
| `INTERVAL_SECONDS` | `2`                     | Seconds between each emitted coordinate |
| `LOOP`             | `true`                  | Whether to loop the route indefinitely  |

---

## Web tracker interface

The backend exposes a web-based tracker at `http://localhost:8000/tracker`. This is a self-contained HTML page that uses the browser's Geolocation API and Socket.IO to emit location updates. It is useful for testing follower behavior from a laptop without needing the mobile app running as tracker.

---

## Debug endpoints

| Endpoint          | Description                                                                      |
| ----------------- | -------------------------------------------------------------------------------- |
| `GET /health`   | Service status, active session count, connected client count                     |
| `GET /sessions` | All active sessions with tracker status, follower count, and last known position |

Example:

```bash
curl http://localhost:8000/sessions | python3 -m json.tool
# or: make sessions
```

---

## Considerations for production integration

This spike intentionally omits several concerns that the official application will need to address.

**Authentication and session ownership.** The spike uses free-text session IDs with no authentication. In production, session IDs should be derived from route records in the database, and only the assigned driver should be able to emit as tracker for a given session.

**Persistence and scalability.** Session state is held in memory in a single process. This means state is lost on restart and the backend cannot be horizontally scaled without a shared state layer (e.g. Redis pub/sub). The official API uses PostgreSQL; Socket.IO session state would need to be stored there or in a dedicated cache.

**Real-time strategy in the official backend.** The current `vango-api` does not expose a WebSocket or Socket.IO endpoint — it is a RESTful API only, with Firebase used for cloud services. Integrating real-time location sharing will require either adding a Socket.IO layer to the existing FastAPI app (as demonstrated here) or routing location events through Firebase Realtime Database / Firestore.

**Map provider.** The spike uses `react-native-maps` (Google Maps / Apple Maps). The official frontend uses Mapbox (`@rnmapbox/maps`), which provides better performance and more control over map styling. The follower screen's map logic will need to be adapted to the Mapbox API.

**ETA accuracy.** Replace the haversine estimate with a routing API call. The tracker's reported speed can still be used as a fallback when the routing call is unavailable.

**Battery and accuracy trade-offs.** The spike uses `Location.Accuracy.Balanced` with a 3-second / 5-meter interval. These values are a starting point. In production, accuracy and interval should be tunable per session type, and the app should consider pausing emission when the device is stationary for an extended period.

**Error handling and reconnection.** The spike implements basic Socket.IO reconnection (10 attempts, 2-second delay). Production will need more robust handling: queuing updates emitted while disconnected, surfacing connection state clearly to the user, and gracefully handling server-side session expiry.

---

## Relationship to the official projects

| Concern             | This spike                 | vango-frontend              | vango-api           |
| ------------------- | -------------------------- | --------------------------- | ------------------- |
| Framework           | React Native + Expo        | React Native + Expo         | FastAPI             |
| State management    | Module-level + React state | Zustand + TanStack Query    | —                  |
| Maps                | react-native-maps          | Mapbox                      | —                  |
| Real-time           | Socket.IO (backend)        | Socket.IO (client ready)    | Firebase + REST     |
| Persistence         | In-memory                  | AsyncStorage                | PostgreSQL          |
| Auth                | None                       | JWT (via API)               | JWT + bcrypt        |
| Background location | expo-task-manager          | Not yet implemented         | —                  |
| Architecture        | Monolithic (spike)         | Feature-based (Expo Router) | Domain-driven (DDD) |

The official frontend already includes Socket.IO Client as a dependency (`lib/socket.ts`) with `autoConnect: false`, meaning the connection management pattern from this spike can be integrated directly. The main integration work is on the backend side: adding a Socket.IO server to `vango-api` and tying session events to existing route records.
