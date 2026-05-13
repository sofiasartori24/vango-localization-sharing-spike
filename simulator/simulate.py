#!/usr/bin/env python3
"""
VanGo Location Spike — Driver Simulator
═════════════════════════════════════════
Connects to the backend as a tracker and emits fake GPS coordinates
along a predefined route in Porto Alegre (Moinhos de Vento / Auxiliadora
neighborhood loop — roughly matches the app's target area).

Environment variables
─────────────────────
BACKEND_URL       Backend Socket.IO URL          default: http://localhost:8000
SESSION_ID        Session to join as tracker     default: spike-001
INTERVAL_SECONDS  Seconds between each update    default: 2
LOOP              Loop the route forever         default: true

Run locally (without Docker):
    pip install -r requirements.txt
    SESSION_ID=spike-001 python simulate.py

Run with Docker Compose:
    make up     ← includes the simulator profile
"""

import math
import os
import sys
import time
from datetime import datetime, timezone

import socketio

# ─── Config ─────────────────────────────────────────────────────

BACKEND_URL = os.getenv("BACKEND_URL", "http://localhost:8000")
SESSION_ID = os.getenv("SESSION_ID", "spike-001")
INTERVAL = float(os.getenv("INTERVAL_SECONDS", "2"))
LOOP = os.getenv("LOOP", "true").lower() == "true"

# ─── Route: Porto Alegre loop ───────────────────────────────────
# Bairro Moinhos de Vento / Auxiliadora — ~2.5 km loop
# Coordinates chosen to give a realistic street-like path.

ROUTE: list[tuple[float, float]] = [
    # (latitude, longitude)
    (-30.0231, -51.2003),  # Av. Goethe / R. Padre Chagas area
    (-30.0242, -51.1997),
    (-30.0255, -51.1990),
    (-30.0268, -51.1985),
    (-30.0280, -51.1978),
    (-30.0293, -51.1972),  # Heading toward Praça Júlio de Castilhos
    (-30.0305, -51.1965),
    (-30.0318, -51.1960),
    (-30.0330, -51.1958),
    (-30.0340, -51.1960),  # Turn east
    (-30.0348, -51.1970),
    (-30.0354, -51.1983),
    (-30.0358, -51.1997),
    (-30.0360, -51.2010),
    (-30.0360, -51.2025),  # Turn north
    (-30.0355, -51.2038),
    (-30.0348, -51.2048),
    (-30.0340, -51.2055),
    (-30.0330, -51.2060),
    (-30.0318, -51.2062),
    (-30.0305, -51.2058),  # Turn west
    (-30.0292, -51.2050),
    (-30.0280, -51.2040),
    (-30.0268, -51.2030),
    (-30.0256, -51.2020),
    (-30.0244, -51.2012),
    (-30.0235, -51.2008),
    (-30.0231, -51.2003),  # Back to start
]

# ─── Utils ──────────────────────────────────────────────────────

def bearing(a: tuple[float, float], b: tuple[float, float]) -> float:
    """Compass bearing in degrees (0 = north) from point a to point b."""
    lat1, lng1 = math.radians(a[0]), math.radians(a[1])
    lat2, lng2 = math.radians(b[0]), math.radians(b[1])
    dlng = lng2 - lng1
    x = math.sin(dlng) * math.cos(lat2)
    y = (
        math.cos(lat1) * math.sin(lat2)
        - math.sin(lat1) * math.cos(lat2) * math.cos(dlng)
    )
    return (math.degrees(math.atan2(x, y)) + 360) % 360


def haversine_km(a: tuple[float, float], b: tuple[float, float]) -> float:
    R = 6371.0
    lat1, lng1 = math.radians(a[0]), math.radians(a[1])
    lat2, lng2 = math.radians(b[0]), math.radians(b[1])
    dlat, dlng = lat2 - lat1, lng2 - lng1
    h = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlng / 2) ** 2
    return R * 2 * math.asin(math.sqrt(h))


# ─── Socket.IO client ───────────────────────────────────────────

sio = socketio.Client(logger=False, engineio_logger=False)
_connected = False
_joined = False


@sio.event
def connect() -> None:
    global _connected
    _connected = True
    print(f"[SIM] Connected to {BACKEND_URL}")
    sio.emit("join_session", {"session_id": SESSION_ID, "role": "tracker"})


@sio.event
def session_joined(data: dict) -> None:
    global _joined
    _joined = True
    print(f"[SIM] Joined session '{SESSION_ID}' as tracker — {data.get('follower_count', 0)} follower(s) online")


@sio.event
def disconnect() -> None:
    global _connected, _joined
    _connected = False
    _joined = False
    print("[SIM] Disconnected from backend")


@sio.on("*")
def catch_all(event: str, data) -> None:
    # Log unexpected events for debugging
    if event not in ("connect", "disconnect", "session_joined"):
        print(f"[SIM] Received unexpected event '{event}': {data}")


# ─── Main loop ──────────────────────────────────────────────────

def connect_with_retry(max_attempts: int = 10) -> None:
    for attempt in range(1, max_attempts + 1):
        try:
            print(f"[SIM] Connecting to {BACKEND_URL} (attempt {attempt}/{max_attempts})…")
            sio.connect(BACKEND_URL, transports=["websocket"])
            return
        except Exception as exc:
            print(f"[SIM] Connection failed: {exc}")
            if attempt < max_attempts:
                time.sleep(3)
    print("[SIM] Could not connect — exiting")
    sys.exit(1)


def run() -> None:
    connect_with_retry()

    # Wait for session join confirmation
    for _ in range(20):
        if _joined:
            break
        time.sleep(0.5)

    if not _joined:
        print("[SIM] Timed out waiting for session_joined — proceeding anyway")

    total_waypoints = len(ROUTE)
    lap = 0

    print(f"[SIM] Starting route simulation — {total_waypoints} waypoints, {INTERVAL}s interval")
    print(f"[SIM] LOOP={LOOP}  |  Press Ctrl+C to stop")

    idx = 0
    try:
        while True:
            current = ROUTE[idx]
            next_idx = (idx + 1) % total_waypoints
            nxt = ROUTE[next_idx]

            hdg = bearing(current, nxt)
            dist_to_next = haversine_km(current, nxt)
            # Simulate speed proportional to distance between waypoints
            speed_kmh = min(50, max(15, dist_to_next / INTERVAL * 3600))

            payload = {
                "lat": current[0],
                "lng": current[1],
                "heading": round(hdg, 1),
                "speed": round(speed_kmh, 1),
                "timestamp": datetime.now(timezone.utc).isoformat(),
            }

            if sio.connected:
                sio.emit("location_update", payload)
                print(
                    f"[SIM] [{lap:02d}:{idx:02d}/{total_waypoints-1:02d}] "
                    f"lat={current[0]:.5f}  lng={current[1]:.5f}  "
                    f"hdg={hdg:.0f}°  spd={speed_kmh:.0f}km/h"
                )
            else:
                print("[SIM] Socket disconnected — skipping update, attempting reconnect…")
                try:
                    sio.connect(BACKEND_URL, transports=["websocket"])
                except Exception:
                    pass

            idx += 1

            if idx >= total_waypoints:
                if not LOOP:
                    print("[SIM] Route complete — exiting (LOOP=false)")
                    break
                idx = 0
                lap += 1
                print(f"[SIM] Lap {lap} complete, restarting route…")

            time.sleep(INTERVAL)

    except KeyboardInterrupt:
        print("\n[SIM] Stopped by user")
    finally:
        sio.disconnect()


if __name__ == "__main__":
    run()
