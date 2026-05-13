/**
 * Follower screen
 * ═══════════════
 * This is the "passenger" side. It:
 *   1. Connects to the backend and joins the session as a follower
 *   2. Listens for location_update events
 *   3. Moves the tracker marker on the MapView
 *   4. Animates the camera to follow the tracker
 *   5. Displays an ETA bottom sheet (matching the provided mockup)
 *
 * ETA calculation (spike-grade)
 * ─────────────────────────────
 * The follower requests their own location. ETA is computed as:
 *
 *   distance = haversine(tracker_pos, follower_pos)   [km]
 *   speed    = tracker's reported speed (km/h), fallback 30 km/h
 *   eta_min  = (distance / speed) × 60
 *
 * This is a straight-line estimate — good enough to validate the
 * pipeline. A production implementation would call a routing API.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Animated,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import MapView, { Marker, Camera } from "react-native-maps";
import { useLocalSearchParams, useRouter } from "expo-router";
import * as Location from "expo-location";
import { io, Socket } from "socket.io-client";
import Constants from "expo-constants";

// ─── Constants ──────────────────────────────────────────────────

const BACKEND_URL =
  process.env.EXPO_PUBLIC_BACKEND_URL ||
  Constants.expoConfig?.extra?.backendUrl ||
  "http://localhost:8000";

const DEFAULT_REGION = {
  latitude: -30.0346,
  longitude: -51.2177,
  latitudeDelta: 0.03,
  longitudeDelta: 0.03,
};

// ─── Utils ──────────────────────────────────────────────────────

function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371;
  const toRad = (v: number) => (v * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatEta(minutes: number): string {
  if (!isFinite(minutes) || minutes < 0) return "--";
  if (minutes < 1) return "< 1 min";
  return `${Math.round(minutes)} min`;
}

function formatDistance(km: number): string {
  if (!isFinite(km)) return "--";
  return km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`;
}

// ─── Types ──────────────────────────────────────────────────────

interface LocationPayload {
  lat: number;
  lng: number;
  heading: number;
  speed: number; // km/h
  timestamp: string;
}

// ─── Component ──────────────────────────────────────────────────

export default function FollowerScreen() {
  const { sessionId } = useLocalSearchParams<{ sessionId: string }>();
  const router = useRouter();

  // ── State ────────────────────────────────────────────────────

  const [trackerLocation, setTrackerLocation] =
    useState<LocationPayload | null>(null);
  const [myLocation, setMyLocation] = useState<{
    lat: number;
    lng: number;
  } | null>(null);
  const [trackerOnline, setTrackerOnline] = useState(false);
  const [connected, setConnected] = useState(false);
  const [currentTime, setCurrentTime] = useState(
    new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
  );

  // ── Refs ─────────────────────────────────────────────────────

  const mapRef = useRef<MapView>(null);
  const socketRef = useRef<Socket | null>(null);
  const cameraFollowEnabled = useRef(true);

  // ── Clock ─────────────────────────────────────────────────────

  useEffect(() => {
    const interval = setInterval(() => {
      setCurrentTime(
        new Date().toLocaleTimeString("pt-BR", {
          hour: "2-digit",
          minute: "2-digit",
        })
      );
    }, 30_000);
    return () => clearInterval(interval);
  }, []);

  // ── Own location (for ETA) ───────────────────────────────────

  useEffect(() => {
    (async () => {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== "granted") return;

      const loc = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });
      setMyLocation({
        lat: loc.coords.latitude,
        lng: loc.coords.longitude,
      });
    })();
  }, []);

  // ── Socket connection ────────────────────────────────────────

  useEffect(() => {
    if (!sessionId) {
      router.back();
      return;
    }

    const socket = io(BACKEND_URL, {
      transports: ["websocket"],
      reconnection: true,
      reconnectionAttempts: 10,
      reconnectionDelay: 2000,
    });

    socketRef.current = socket;

    socket.on("connect", () => {
      setConnected(true);
      socket.emit("join_session", { session_id: sessionId, role: "follower" });
    });

    socket.on(
      "session_joined",
      (data: { tracker_online: boolean; last_location?: LocationPayload }) => {
        setTrackerOnline(data.tracker_online);
        if (data.last_location) {
          handleLocationUpdate(data.last_location);
        }
      }
    );

    socket.on("location_update", (data: LocationPayload) => {
      setTrackerOnline(true);
      handleLocationUpdate(data);
    });

    socket.on("tracker_disconnected", () => {
      setTrackerOnline(false);
    });

    socket.on("disconnect", () => {
      setConnected(false);
      setTrackerOnline(false);
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [sessionId, router]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Handle incoming location ─────────────────────────────────

  const handleLocationUpdate = useCallback((data: LocationPayload) => {
    setTrackerLocation(data);

    if (cameraFollowEnabled.current) {
      mapRef.current?.animateCamera(
        {
          center: { latitude: data.lat, longitude: data.lng },
          zoom: 16,
          heading: data.heading ?? 0,
        } as Camera,
        { duration: 600 }
      );
    }
  }, []);

  // ── Derived ETA values ───────────────────────────────────────

  const distanceKm =
    trackerLocation && myLocation
      ? haversineKm(
          trackerLocation.lat,
          trackerLocation.lng,
          myLocation.lat,
          myLocation.lng
        )
      : null;

  const speedKmh =
    trackerLocation?.speed && trackerLocation.speed > 1
      ? trackerLocation.speed
      : 30; // fallback average urban speed

  const etaMinutes = distanceKm != null ? (distanceKm / speedKmh) * 60 : null;

  // ── Render ───────────────────────────────────────────────────

  return (
    <View style={styles.container}>
      {/* ── Map ──────────────────────────────────────────────── */}
      <MapView
        ref={mapRef}
        style={StyleSheet.absoluteFillObject}
        initialRegion={DEFAULT_REGION}
        showsUserLocation
        showsCompass={false}
        showsMyLocationButton={false}
        onPanDrag={() => {
          // User is panning — pause camera follow
          cameraFollowEnabled.current = false;
        }}
      >
        {trackerLocation && (
          <Marker
            coordinate={{
              latitude: trackerLocation.lat,
              longitude: trackerLocation.lng,
            }}
            anchor={{ x: 0.5, y: 0.5 }}
          >
            {/* Van marker — yellow rounded square matching the mockup */}
            <View style={styles.trackerMarker}>
              <Text style={styles.trackerMarkerIcon}>🚐</Text>
            </View>
          </Marker>
        )}
      </MapView>

      {/* ── Back button ──────────────────────────────────────── */}
      <SafeAreaView style={styles.topBar} edges={["top"]}>
        <TouchableOpacity style={styles.backBtn} onPress={() => router.back()}>
          <Text style={styles.backBtnText}>←</Text>
        </TouchableOpacity>

        {/* Re-centre button (appears when user panned away) */}
        <TouchableOpacity
          style={styles.recentreBtn}
          onPress={() => {
            cameraFollowEnabled.current = true;
            if (trackerLocation) {
              mapRef.current?.animateCamera(
                {
                  center: {
                    latitude: trackerLocation.lat,
                    longitude: trackerLocation.lng,
                  },
                  zoom: 16,
                } as Camera,
                { duration: 500 }
              );
            }
          }}
        >
          <Text style={styles.recentreBtnText}>⊕</Text>
        </TouchableOpacity>
      </SafeAreaView>

      {/* ── Bottom panel (ETA sheet) ──────────────────────────── */}
      <View style={styles.bottomPanel}>
        {/* Handle */}
        <View style={styles.handle} />

        {/* Status pill */}
        <View style={styles.statusRow}>
          <View
            style={[
              styles.statusDot,
              { backgroundColor: trackerOnline ? "#27AE60" : "#E74C3C" },
            ]}
          />
          <Text style={styles.statusLabel}>
            {!connected
              ? "Connecting…"
              : trackerOnline
              ? "Tracker online"
              : "Waiting for tracker…"}
          </Text>
        </View>

        {/* ETA headline */}
        <Text style={styles.etaLabel}>tempo até a próxima parada:</Text>
        <Text style={styles.etaValue}>
          {etaMinutes != null ? formatEta(etaMinutes) : "--"}
        </Text>

        {/* Time + distance row */}
        <View style={styles.metaRow}>
          <Text style={styles.metaText}>{currentTime}</Text>
          <View style={styles.metaDivider} />
          <Text style={styles.metaText}>
            {distanceKm != null ? formatDistance(distanceKm) : "--"}
          </Text>
        </View>

        {/* Tracker passenger info (mirrors the mockup's PASSAGEIRO card) */}
        <View style={styles.passengerCard}>
          <View style={styles.passengerAvatar}>
            <Text style={styles.passengerAvatarText}>T</Text>
          </View>
          <View>
            <Text style={styles.passengerLabel}>SESSÃO</Text>
            <Text style={styles.passengerName}>{sessionId}</Text>
          </View>
        </View>
      </View>
    </View>
  );
}

// ─── Styles ─────────────────────────────────────────────────────

const YELLOW = "#F5C842";
const DARK = "#1a1a1a";

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#e8e8e8",
  },

  // ── Top bar ─────────────────────────────────────────────────
  topBar: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    flexDirection: "row",
    justifyContent: "space-between",
    padding: 16,
    pointerEvents: "box-none",
  },
  backBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "#fff",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000",
    shadowOpacity: 0.12,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
  backBtnText: {
    fontSize: 20,
    color: DARK,
    fontWeight: "600",
  },
  recentreBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: YELLOW,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000",
    shadowOpacity: 0.12,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
  recentreBtnText: {
    fontSize: 22,
    color: DARK,
  },

  // ── Tracker marker ───────────────────────────────────────────
  trackerMarker: {
    width: 44,
    height: 44,
    borderRadius: 10,
    backgroundColor: YELLOW,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000",
    shadowOpacity: 0.2,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
  trackerMarkerIcon: {
    fontSize: 24,
  },

  // ── Bottom panel ─────────────────────────────────────────────
  bottomPanel: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: "#fff",
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: 24,
    paddingBottom: 36,
    paddingTop: 12,
    shadowColor: "#000",
    shadowOpacity: 0.1,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: -4 },
    elevation: 10,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: "#ddd",
    alignSelf: "center",
    marginBottom: 16,
  },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 12,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginRight: 6,
  },
  statusLabel: {
    fontSize: 12,
    color: "#888",
  },
  etaLabel: {
    fontSize: 13,
    color: "#888",
    textAlign: "center",
    marginBottom: 4,
  },
  etaValue: {
    fontSize: 52,
    fontWeight: "800",
    color: DARK,
    textAlign: "center",
    letterSpacing: -1,
    lineHeight: 58,
    marginBottom: 8,
  },
  metaRow: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    marginBottom: 20,
  },
  metaText: {
    fontSize: 16,
    color: "#666",
    fontVariant: ["tabular-nums"],
  },
  metaDivider: {
    width: 1,
    height: 16,
    backgroundColor: "#ddd",
    marginHorizontal: 16,
  },

  // ── Passenger card ───────────────────────────────────────────
  passengerCard: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#f9f9f9",
    borderRadius: 12,
    padding: 12,
    gap: 12,
  },
  passengerAvatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: YELLOW,
    alignItems: "center",
    justifyContent: "center",
  },
  passengerAvatarText: {
    fontSize: 18,
    fontWeight: "700",
    color: DARK,
  },
  passengerLabel: {
    fontSize: 10,
    fontWeight: "600",
    color: "#aaa",
    textTransform: "uppercase",
    letterSpacing: 0.8,
  },
  passengerName: {
    fontSize: 15,
    fontWeight: "600",
    color: DARK,
  },
});
