"""
VanGo Location Spike — Backend
================================
Simplified FastAPI + Socket.IO server that brokers real-time
location updates between a tracker device and one or more followers.

No database. No auth. Pure in-memory state — this is a spike.

Socket.IO events
────────────────
Client → Server:
  join_session   { session_id: str, role: "tracker" | "follower" }
  location_update { lat, lng, heading, speed, timestamp }

Server → Client:
  session_joined  { session_id, role, follower_count?, tracker_online?, last_location? }
  location_update { lat, lng, heading, speed, timestamp }
  tracker_disconnected { session_id }
  error           { message }

REST endpoints
──────────────
GET /health    → service health
GET /sessions  → debug: list active sessions + last known positions
"""

import logging
import os
from datetime import datetime

import socketio
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse

# ─── Logging ────────────────────────────────────────────────────

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
log = logging.getLogger(__name__)

# ─── Socket.IO ──────────────────────────────────────────────────

sio = socketio.AsyncServer(
    async_mode="asgi",
    cors_allowed_origins="*",
    logger=False,
    engineio_logger=False,
)

# ─── FastAPI ────────────────────────────────────────────────────

fastapi_app = FastAPI(
    title="VanGo Location Spike",
    description="Real-time location broker — tracker → followers",
    version="0.1.0",
)

fastapi_app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ─── Combined ASGI app (Socket.IO wraps FastAPI) ────────────────
# Uvicorn points at this `app` object, not `fastapi_app`.

app = socketio.ASGIApp(sio, fastapi_app)

# ─── In-memory state ────────────────────────────────────────────
#
# tracking_sessions: session_id → session dict
#   tracker_sid   : str | None   — socket id of the active tracker
#   followers     : list[str]    — socket ids of all followers
#   last_location : dict | None  — most recent location payload
#   created_at    : str          — ISO timestamp of first join

tracking_sessions: dict[str, dict] = {}

# Reverse index: socket_id → { session_id, role }
sid_meta: dict[str, dict] = {}


# ─── REST endpoints ─────────────────────────────────────────────


@fastapi_app.get("/tracker", tags=["web"], response_class=HTMLResponse)
async def tracker_page(request: Request) -> HTMLResponse:
    host = request.headers.get("host", "localhost:8000")
    base_url = f"http://{host}"
    html = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, user-scalable=no">
  <title>VanGo — Tracker</title>
  <script src="https://cdn.socket.io/4.7.5/socket.io.min.js"></script>
  <style>
    * {{ box-sizing: border-box; margin: 0; padding: 0; font-family: -apple-system, sans-serif; }}
    body {{ background: #f5f5f5; display: flex; justify-content: center; align-items: center; min-height: 100vh; padding: 24px; }}
    .card {{ background: #fff; border-radius: 16px; padding: 24px; width: 100%; max-width: 400px; box-shadow: 0 4px 16px rgba(0,0,0,0.08); }}
    h1 {{ font-size: 22px; font-weight: 700; margin-bottom: 4px; }}
    .sub {{ font-size: 14px; color: #666; margin-bottom: 24px; }}
    label {{ font-size: 11px; font-weight: 600; color: #999; text-transform: uppercase; letter-spacing: 0.8px; display: block; margin-bottom: 6px; }}
    input {{ width: 100%; border: 1.5px solid #e0e0e0; border-radius: 10px; padding: 12px 14px; font-size: 16px; margin-bottom: 20px; background: #fafafa; outline: none; }}
    input:focus {{ border-color: #F5C842; }}
    button {{ width: 100%; background: #F5C842; border: none; border-radius: 10px; padding: 16px; font-size: 16px; font-weight: 700; cursor: pointer; }}
    button:disabled {{ opacity: 0.5; cursor: not-allowed; }}
    button.stop {{ background: #E74C3C; color: #fff; }}
    .status {{ display: flex; align-items: center; gap: 8px; margin-bottom: 16px; background: #f9f9f9; padding: 12px; border-radius: 10px; }}
    .dot {{ width: 10px; height: 10px; border-radius: 50%; background: #ccc; flex-shrink: 0; }}
    .dot.green {{ background: #27AE60; }}
    .dot.yellow {{ background: #F5A623; }}
    .dot.red {{ background: #E74C3C; }}
    .status-text {{ font-size: 13px; font-weight: 600; color: #333; }}
    .coords {{ font-size: 12px; color: #666; margin-top: 2px; font-variant-numeric: tabular-nums; }}
    .log {{ margin-top: 16px; background: #1a1a1a; border-radius: 10px; padding: 10px; max-height: 200px; overflow-y: auto; }}
    .log-line {{ font-size: 11px; color: #ccc; font-family: monospace; margin-bottom: 2px; }}
    .log-time {{ color: #666; }}
  </style>
</head>
<body>
<div class="card">
  <h1>VanGo Tracker</h1>
  <p class="sub">Open this page on your device. Your location will be shared in real time.</p>

  <div class="status" id="statusBar">
    <div class="dot" id="statusDot"></div>
    <div>
      <div class="status-text" id="statusText">Not connected</div>
      <div class="coords" id="coordsText"></div>
    </div>
  </div>

  <label>Session ID</label>
  <input id="sessionId" value="spike-001" placeholder="e.g. spike-001" autocapitalize="none" autocorrect="off">

  <button id="startBtn" onclick="startTracking()">Start Tracking</button>

  <div class="log" id="log"></div>
</div>

<script>
  const BACKEND = '{base_url}';
  let socket = null;
  let watchId = null;
  let tracking = false;

  function addLog(msg) {{
    const log = document.getElementById('log');
    const t = new Date().toLocaleTimeString();
    const line = document.createElement('div');
    line.className = 'log-line';
    line.innerHTML = '<span class="log-time">' + t + '</span> ' + msg;
    log.insertBefore(line, log.firstChild);
  }}

  function setStatus(text, color, coords) {{
    document.getElementById('statusText').textContent = text;
    document.getElementById('coordsText').textContent = coords || '';
    const dot = document.getElementById('statusDot');
    dot.className = 'dot ' + (color || '');
  }}

  function startTracking() {{
    const sessionId = document.getElementById('sessionId').value.trim();
    if (!sessionId) {{ alert('Enter a session ID'); return; }}

    document.getElementById('startBtn').disabled = true;
    setStatus('Connecting...', 'yellow');
    addLog('Connecting to ' + BACKEND);

    socket = io(BACKEND, {{ transports: ['websocket'] }});

    socket.on('connect', function() {{
      addLog('Socket connected');
      socket.emit('join_session', {{ session_id: sessionId, role: 'tracker' }});
    }});

    socket.on('session_joined', function(data) {{
      addLog('Joined session — ' + (data.follower_count || 0) + ' follower(s)');
      startGPS(sessionId);
    }});

    socket.on('disconnect', function() {{
      setStatus('Disconnected', 'red');
      addLog('Disconnected');
    }});

    socket.on('connect_error', function(err) {{
      setStatus('Connection error', 'red');
      addLog('Error: ' + err.message);
      document.getElementById('startBtn').disabled = false;
    }});
  }}

  function startGPS(sessionId) {{
    if (!navigator.geolocation) {{
      addLog('Geolocation not supported');
      return;
    }}

    setStatus('Requesting GPS...', 'yellow');

    watchId = navigator.geolocation.watchPosition(
      function(pos) {{
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        const heading = pos.coords.heading || 0;
        const speed = pos.coords.speed ? pos.coords.speed * 3.6 : 0;

        socket.emit('location_update', {{
          lat: lat,
          lng: lng,
          heading: heading,
          speed: speed,
          timestamp: new Date().toISOString()
        }});

        setStatus('Tracking active', 'green', lat.toFixed(6) + ', ' + lng.toFixed(6));
        addLog('Sent: ' + lat.toFixed(5) + ', ' + lng.toFixed(5));

        tracking = true;
        const btn = document.getElementById('startBtn');
        btn.textContent = 'Stop Tracking';
        btn.className = 'stop';
        btn.disabled = false;
        btn.onclick = stopTracking;
      }},
      function(err) {{
        setStatus('GPS error', 'red');
        addLog('GPS error: ' + err.message);
        document.getElementById('startBtn').disabled = false;
      }},
      {{ enableHighAccuracy: true, maximumAge: 0, timeout: 10000 }}
    );
  }}

  function stopTracking() {{
    if (watchId !== null) {{ navigator.geolocation.clearWatch(watchId); watchId = null; }}
    if (socket) {{ socket.disconnect(); socket = null; }}
    setStatus('Stopped', '');
    const btn = document.getElementById('startBtn');
    btn.textContent = 'Start Tracking';
    btn.className = '';
    btn.onclick = startTracking;
    btn.disabled = false;
    tracking = false;
  }}
</script>
</body>
</html>"""
    return HTMLResponse(content=html)


@fastapi_app.get("/health", tags=["infra"])
async def health() -> dict:
    return {
        "status": "ok",
        "active_sessions": len(tracking_sessions),
        "connected_clients": len(sid_meta),
    }


@fastapi_app.get("/sessions", tags=["debug"])
async def list_sessions() -> dict:
    result = {}
    for session_id, data in tracking_sessions.items():
        result[session_id] = {
            "tracker_online": data["tracker_sid"] is not None,
            "follower_count": len(data["followers"]),
            "last_location": data["last_location"],
            "created_at": data["created_at"],
        }
    return result


# ─── Socket.IO event handlers ───────────────────────────────────


@sio.event
async def connect(sid: str, environ: dict, auth=None) -> None:
    log.info(f"[CONNECT] sid={sid}")


@sio.event
async def disconnect(sid: str) -> None:
    log.info(f"[DISCONNECT] sid={sid}")

    if sid not in sid_meta:
        return

    meta = sid_meta.pop(sid)
    session_id = meta["session_id"]
    role = meta["role"]

    if session_id not in tracking_sessions:
        return

    session = tracking_sessions[session_id]

    if role == "tracker":
        session["tracker_sid"] = None
        log.info(f"[SESSION] Tracker left session={session_id}")

        # Notify all followers that their tracker went offline
        await sio.emit(
            "tracker_disconnected",
            {"session_id": session_id},
            room=f"session:{session_id}",
        )

        # Garbage-collect empty sessions (no tracker and no followers)
        if not session["followers"]:
            tracking_sessions.pop(session_id, None)
            log.info(f"[SESSION] Removed empty session={session_id}")
    else:
        if sid in session["followers"]:
            session["followers"].remove(sid)
        log.info(f"[SESSION] Follower left session={session_id} (remaining={len(session['followers'])})")


@sio.event
async def join_session(sid: str, data: dict) -> None:
    """
    Client joins a tracking session as either tracker or follower.

    data = { session_id: str, role: "tracker" | "follower" }
    """
    session_id = str(data.get("session_id", "")).strip()
    role = data.get("role", "follower")

    if not session_id:
        await sio.emit("error", {"message": "session_id is required"}, to=sid)
        return

    if role not in ("tracker", "follower"):
        await sio.emit("error", {"message": "role must be 'tracker' or 'follower'"}, to=sid)
        return

    # Create session on first join
    if session_id not in tracking_sessions:
        tracking_sessions[session_id] = {
            "tracker_sid": None,
            "followers": [],
            "last_location": None,
            "created_at": datetime.utcnow().isoformat(),
        }

    session = tracking_sessions[session_id]

    # Join the Socket.IO room for this session
    await sio.enter_room(sid, f"session:{session_id}")
    sid_meta[sid] = {"session_id": session_id, "role": role}

    if role == "tracker":
        session["tracker_sid"] = sid
        log.info(f"[SESSION] Tracker joined session={session_id} sid={sid}")

        await sio.emit(
            "session_joined",
            {
                "session_id": session_id,
                "role": "tracker",
                "follower_count": len(session["followers"]),
            },
            to=sid,
        )

    else:  # follower
        session["followers"].append(sid)
        log.info(f"[SESSION] Follower joined session={session_id} sid={sid} (total={len(session['followers'])})")

        response: dict = {
            "session_id": session_id,
            "role": "follower",
            "tracker_online": session["tracker_sid"] is not None,
        }

        # If we already have a location, push it immediately so the
        # follower's map doesn't start blank.
        if session["last_location"]:
            response["last_location"] = session["last_location"]

        await sio.emit("session_joined", response, to=sid)


@sio.event
async def location_update(sid: str, data: dict) -> None:
    """
    Tracker pushes its current location.

    data = { lat: float, lng: float, heading: float, speed: float, timestamp: str }
    """
    if sid not in sid_meta:
        return

    meta = sid_meta[sid]

    if meta["role"] != "tracker":
        log.warning(f"[LOCATION] Non-tracker sid={sid} tried to emit location — ignored")
        return

    session_id = meta["session_id"]

    if session_id not in tracking_sessions:
        return

    # Persist last known position (followers that join later get it immediately)
    tracking_sessions[session_id]["last_location"] = data

    # Broadcast to every follower in this session (skip the sender)
    await sio.emit(
        "location_update",
        data,
        room=f"session:{session_id}",
        skip_sid=sid,
    )

    log.info(
        f"[LOCATION] session={session_id} "
        f"lat={data.get('lat'):.5f} lng={data.get('lng'):.5f} "
        f"heading={data.get('heading', 0):.0f}° speed={data.get('speed', 0):.1f}km/h"
    )
