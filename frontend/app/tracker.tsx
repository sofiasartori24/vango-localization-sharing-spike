/**
 * Tracker screen
 * ══════════════
 * This is the "driver" side. It:
 *   1. Requests foreground + background location permissions
 *   2. Opens a Socket.IO connection to the backend
 *   3. Registers an expo-task-manager background task that fires on
 *      every location update — even when the app is minimised
 *   4. Emits each location update to the backend via the socket
 *
 * Background location in Expo
 * ───────────────────────────
 * TaskManager.defineTask() MUST be called at module level (outside
 * any component or function). Expo's native layer stores the task
 * name and invokes the handler whenever new coords arrive.
 *
 * The socket reference (_socket) lives at module level too.
 * Because React Native's JS runtime is a single thread, the task
 * handler and the component share the same module scope — there is
 * no need for IPC, AsyncStorage queues, or any other bridge.
 *
 * On Android a foreground-service notification is shown automatically
 * (configured via expo-location plugin in app.json).
 * On iOS UIBackgroundModes: ["location"] is set in app.json.
 */

import { useEffect, useRef, useState, useCallback } from "react";
import {
  Alert,
  AppState,
  AppStateStatus,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import { io, Socket } from "socket.io-client";
import Constants from "expo-constants";

// ─── Constants ──────────────────────────────────────────────────

const BACKEND_URL =
  process.env.EXPO_PUBLIC_BACKEND_URL ||
  Constants.expoConfig?.extra?.backendUrl ||
  "http://localhost:8000";

const BACKGROUND_TASK = "VANGO_BACKGROUND_LOCATION";

// ─── Module-level socket (shared with background task) ──────────
// This is intentional: the background task handler below cannot
// close over React state, but it CAN read module-level variables.

let _socket: Socket | null = null;
let _sessionId: string = "";

// ─── Background task ────────────────────────────────────────────
// Must be defined at module level — Expo requirement.

TaskManager.defineTask(
  BACKGROUND_TASK,
  ({ data, error }: TaskManager.TaskManagerTaskBody) => {
    if (error) {
      console.warn("[BGTask] Error:", (error as Error).message);
      return;
    }

    const { locations } = data as { locations: Location.LocationObject[] };
    const loc = locations?.[0];
    if (!loc) return;

    if (_socket?.connected) {
      _socket.emit("location_update", {
        lat: loc.coords.latitude,
        lng: loc.coords.longitude,
        heading: loc.coords.heading ?? 0,
        // expo-location returns speed in m/s — convert to km/h
        speed: ((loc.coords.speed ?? 0) * 3.6),
        accuracy: loc.coords.accuracy,
        timestamp: new Date(loc.timestamp).toISOString(),
      });
    } else {
      console.warn("[BGTask] Socket not connected — location update dropped");
    }
  }
);

// ─── Types ──────────────────────────────────────────────────────

type ConnectionStatus = "disconnected" | "connecting" | "connected" | "error";

interface LogEntry {
  id: number;
  time: string;
  message: string;
}

// ─── Component ──────────────────────────────────────────────────

export default function TrackerScreen() {
  const { sessionId } = useLocalSearchParams<{ sessionId: string }>();
  const router = useRouter();

  const [status, setStatus] = useState<ConnectionStatus>("disconnected");
  const [isTracking, setIsTracking] = useState(false);
  const [followerCount, setFollowerCount] = useState(0);
  const [lastCoords, setLastCoords] = useState<{
    lat: number;
    lng: number;
  } | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);

  const logIdRef = useRef(0);
  const socketRef = useRef<Socket | null>(null);

  // ── Logging helper ────────────────────────────────────────────

  const addLog = useCallback((message: string) => {
    const entry: LogEntry = {
      id: logIdRef.current++,
      time: new Date().toLocaleTimeString(),
      message,
    };
    setLogs((prev) => [entry, ...prev].slice(0, 50)); // keep last 50
  }, []);

  // ── Socket setup ─────────────────────────────────────────────

  useEffect(() => {
    if (!sessionId) {
      router.back();
      return;
    }

    addLog(`Connecting to ${BACKEND_URL}…`);
    setStatus("connecting");

    const socket = io(BACKEND_URL, {
      transports: ["websocket"],
      reconnection: true,
      reconnectionAttempts: 10,
      reconnectionDelay: 2000,
    });

    socketRef.current = socket;
    _socket = socket; // expose to background task
    _sessionId = sessionId;

    socket.on("connect", () => {
      setStatus("connected");
      addLog("Socket connected");
      socket.emit("join_session", { session_id: sessionId, role: "tracker" });
    });

    socket.on("session_joined", (data: { follower_count: number }) => {
      setFollowerCount(data.follower_count ?? 0);
      addLog(`Joined session — ${data.follower_count} follower(s) online`);
    });

    socket.on("disconnect", (reason: string) => {
      setStatus("disconnected");
      addLog(`Disconnected: ${reason}`);
    });

    socket.on("connect_error", (err: Error) => {
      setStatus("error");
      addLog(`Connection error: ${err.message}`);
    });

    return () => {
      socket.disconnect();
      _socket = null;
      socketRef.current = null;
    };
  }, [sessionId, router, addLog]);

  // ── AppState: reconnect socket when returning to foreground ──

  useEffect(() => {
    const sub = AppState.addEventListener(
      "change",
      (next: AppStateStatus) => {
        if (next === "active" && socketRef.current && !socketRef.current.connected) {
          addLog("App foregrounded — reconnecting…");
          socketRef.current.connect();
        }
      }
    );
    return () => sub.remove();
  }, [addLog]);

  // ── Start tracking ───────────────────────────────────────────

  async function startTracking() {
    // 1. Foreground permission
    const { status: fgStatus } = await Location.requestForegroundPermissionsAsync();
    if (fgStatus !== "granted") {
      Alert.alert(
        "Permission required",
        "Foreground location permission is required to start tracking."
      );
      return;
    }

    // 2. Background permission (needed for background updates)
    const { status: bgStatus } = await Location.requestBackgroundPermissionsAsync();
    if (bgStatus !== "granted") {
      Alert.alert(
        "Background permission required",
        "Background location permission is needed so the app can share your location when minimised.\n\nGo to Settings → VanGo Spike → Location → Always.",
        [{ text: "OK" }]
      );
      // We continue anyway — foreground-only tracking still works
    }

    // 3. Register background task if permission granted
    if (bgStatus === "granted") {
      const isRegistered = await TaskManager.isTaskRegisteredAsync(BACKGROUND_TASK);
      if (!isRegistered) {
        await Location.startLocationUpdatesAsync(BACKGROUND_TASK, {
          accuracy: Location.Accuracy.Balanced,
          timeInterval: 3000,    // every 3 s
          distanceInterval: 5,   // or every 5 m — whichever comes first
          showsBackgroundLocationIndicator: true, // iOS blue bar
          foregroundService: {   // Android foreground service notification
            notificationTitle: "VanGo — Tracking active",
            notificationBody: `Sharing location for session: ${sessionId}`,
            notificationColor: "#F5C842",
          },
          pausesUpdatesAutomatically: false,
        });
        addLog("Background task registered");
      }
    }

    setIsTracking(true);
    addLog("Tracking started");
  }

  // ── Stop tracking ────────────────────────────────────────────

  async function stopTracking() {
    const isRegistered = await TaskManager.isTaskRegisteredAsync(BACKGROUND_TASK);
    if (isRegistered) {
      await Location.stopLocationUpdatesAsync(BACKGROUND_TASK);
      addLog("Background task stopped");
    }
    setIsTracking(false);
    addLog("Tracking stopped");
  }

  // ── Foreground location watch (for UI feedback only) ─────────
  // The background task handles actual emission. This watch just
  // updates the on-screen "last coords" display.

  useEffect(() => {
    if (!isTracking) return;

    let subscription: Location.LocationSubscription | null = null;

    Location.watchPositionAsync(
      {
        accuracy: Location.Accuracy.Balanced,
        timeInterval: 3000,
        distanceInterval: 5,
      },
      (loc) => {
        const coords = {
          lat: loc.coords.latitude,
          lng: loc.coords.longitude,
        };
        setLastCoords(coords);

        // If background permission was denied, emit from foreground watch
        if (_socket?.connected) {
          _socket.emit("location_update", {
            lat: loc.coords.latitude,
            lng: loc.coords.longitude,
            heading: loc.coords.heading ?? 0,
            speed: (loc.coords.speed ?? 0) * 3.6,
            accuracy: loc.coords.accuracy,
            timestamp: new Date(loc.timestamp).toISOString(),
          });
          addLog(
            `Sent: ${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}`
          );
        }
      }
    ).then((sub) => {
      subscription = sub;
    });

    return () => {
      subscription?.remove();
    };
  }, [isTracking, addLog]);

  // ── Cleanup on unmount ───────────────────────────────────────

  useEffect(() => {
    return () => {
      stopTracking();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Render ───────────────────────────────────────────────────

  const statusColor = {
    disconnected: "#999",
    connecting: "#F5A623",
    connected: "#27AE60",
    error: "#E74C3C",
  }[status];

  return (
    <View style={styles.container}>
      {/* Status bar */}
      <View style={styles.statusBar}>
        <View style={[styles.dot, { backgroundColor: statusColor }]} />
        <Text style={styles.statusText}>
          {status === "connected"
            ? `Connected · ${followerCount} follower(s)`
            : status.charAt(0).toUpperCase() + status.slice(1)}
        </Text>
      </View>

      {/* Session info */}
      <View style={styles.infoBox}>
        <Text style={styles.infoLabel}>Session</Text>
        <Text style={styles.infoValue}>{sessionId}</Text>
        {lastCoords && (
          <>
            <Text style={styles.infoLabel}>Last position</Text>
            <Text style={styles.infoValue}>
              {lastCoords.lat.toFixed(6)}, {lastCoords.lng.toFixed(6)}
            </Text>
          </>
        )}
      </View>

      {/* Tracking toggle */}
      <Pressable
        style={({ pressed }) => [
          styles.trackBtn,
          isTracking && styles.trackBtnActive,
          pressed && styles.trackBtnPressed,
        ]}
        onPress={isTracking ? stopTracking : startTracking}
        disabled={status !== "connected"}
      >
        <Text style={styles.trackBtnText}>
          {isTracking ? "Stop Tracking" : "Start Tracking"}
        </Text>
      </Pressable>

      {status !== "connected" && (
        <Text style={styles.hint}>Connect to backend before tracking.</Text>
      )}

      {/* Log */}
      <Text style={styles.logTitle}>Log</Text>
      <ScrollView style={styles.logBox} contentContainerStyle={styles.logContent}>
        {logs.map((entry) => (
          <Text key={entry.id} style={styles.logLine}>
            <Text style={styles.logTime}>{entry.time} </Text>
            {entry.message}
          </Text>
        ))}
        {logs.length === 0 && (
          <Text style={styles.logEmpty}>No log entries yet.</Text>
        )}
      </ScrollView>
    </View>
  );
}

// ─── Styles ─────────────────────────────────────────────────────

const YELLOW = "#F5C842";
const DARK = "#1a1a1a";

const styles = StyleSheet.create({
  container: {
    flex: 1,
    padding: 20,
    backgroundColor: "#f5f5f5",
  },
  statusBar: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#fff",
    borderRadius: 10,
    padding: 12,
    marginBottom: 12,
    shadowColor: "#000",
    shadowOpacity: 0.06,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    marginRight: 8,
  },
  statusText: {
    fontSize: 14,
    fontWeight: "600",
    color: DARK,
  },
  infoBox: {
    backgroundColor: "#fff",
    borderRadius: 10,
    padding: 14,
    marginBottom: 16,
    shadowColor: "#000",
    shadowOpacity: 0.06,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
    gap: 2,
  },
  infoLabel: {
    fontSize: 11,
    fontWeight: "600",
    color: "#999",
    textTransform: "uppercase",
    letterSpacing: 0.6,
    marginTop: 6,
  },
  infoValue: {
    fontSize: 14,
    color: DARK,
    fontVariant: ["tabular-nums"],
  },
  trackBtn: {
    backgroundColor: YELLOW,
    borderRadius: 10,
    paddingVertical: 16,
    alignItems: "center",
    marginBottom: 8,
  },
  trackBtnActive: {
    backgroundColor: "#E74C3C",
  },
  trackBtnPressed: {
    opacity: 0.8,
  },
  trackBtnText: {
    fontSize: 16,
    fontWeight: "700",
    color: DARK,
  },
  hint: {
    fontSize: 12,
    color: "#999",
    textAlign: "center",
    marginBottom: 12,
  },
  logTitle: {
    fontSize: 12,
    fontWeight: "600",
    color: "#666",
    textTransform: "uppercase",
    letterSpacing: 0.8,
    marginBottom: 6,
    marginTop: 8,
  },
  logBox: {
    flex: 1,
    backgroundColor: "#1a1a1a",
    borderRadius: 10,
    padding: 10,
  },
  logContent: {
    gap: 4,
  },
  logLine: {
    fontSize: 12,
    color: "#ddd",
    fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
  },
  logTime: {
    color: "#888",
  },
  logEmpty: {
    color: "#555",
    fontSize: 12,
    fontStyle: "italic",
  },
});

// Needed for Platform reference in styles
import { Platform } from "react-native";
