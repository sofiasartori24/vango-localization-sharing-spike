/**
 * Entry screen — session ID + role picker
 *
 * Both devices (tracker and follower) enter the same session ID.
 * The backend room is identified purely by that string — no auth,
 * no route entity, just a shared key.
 */
import { useState } from "react";
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useRouter } from "expo-router";

type Role = "tracker" | "follower";

export default function HomeScreen() {
  const router = useRouter();
  const [sessionId, setSessionId] = useState("");
  const [role, setRole] = useState<Role>("follower");

  function handleStart() {
    if (!sessionId.trim()) {
      Alert.alert("Session ID required", "Enter a session ID to continue.");
      return;
    }
    router.push({
      pathname: role === "tracker" ? "/tracker" : "/follower",
      params: { sessionId: sessionId.trim() },
    });
  }

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === "ios" ? "padding" : "height"}
    >
      <View style={styles.card}>
        <Text style={styles.title}>Location Spike</Text>
        <Text style={styles.subtitle}>
          Enter the same session ID on both devices.
        </Text>

        <Text style={styles.label}>Session ID</Text>
        <TextInput
          style={styles.input}
          value={sessionId}
          onChangeText={setSessionId}
          placeholder="e.g. spike-001"
          placeholderTextColor="#999"
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="done"
          onSubmitEditing={handleStart}
        />

        <Text style={styles.label}>Role</Text>
        <View style={styles.roleRow}>
          <RoleButton
            label="Tracker"
            description="Shares location"
            selected={role === "tracker"}
            onPress={() => setRole("tracker")}
          />
          <RoleButton
            label="Follower"
            description="Sees the map"
            selected={role === "follower"}
            onPress={() => setRole("follower")}
          />
        </View>

        <Pressable
          style={({ pressed }) => [styles.btn, pressed && styles.btnPressed]}
          onPress={handleStart}
        >
          <Text style={styles.btnText}>Start</Text>
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

function RoleButton({
  label,
  description,
  selected,
  onPress,
}: {
  label: string;
  description: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      style={[styles.roleBtn, selected && styles.roleBtnSelected]}
      onPress={onPress}
    >
      <Text style={[styles.roleBtnLabel, selected && styles.roleBtnLabelSelected]}>
        {label}
      </Text>
      <Text style={[styles.roleBtnDesc, selected && styles.roleBtnDescSelected]}>
        {description}
      </Text>
    </Pressable>
  );
}

const YELLOW = "#F5C842";
const DARK = "#1a1a1a";

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: "center",
    padding: 24,
    backgroundColor: "#f5f5f5",
  },
  card: {
    backgroundColor: "#fff",
    borderRadius: 16,
    padding: 24,
    shadowColor: "#000",
    shadowOpacity: 0.08,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  title: {
    fontSize: 24,
    fontWeight: "700",
    color: DARK,
    marginBottom: 4,
  },
  subtitle: {
    fontSize: 14,
    color: "#666",
    marginBottom: 24,
  },
  label: {
    fontSize: 12,
    fontWeight: "600",
    color: "#666",
    textTransform: "uppercase",
    letterSpacing: 0.8,
    marginBottom: 8,
  },
  input: {
    borderWidth: 1,
    borderColor: "#e0e0e0",
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    color: DARK,
    marginBottom: 20,
    backgroundColor: "#fafafa",
  },
  roleRow: {
    flexDirection: "row",
    gap: 10,
    marginBottom: 24,
  },
  roleBtn: {
    flex: 1,
    borderWidth: 1.5,
    borderColor: "#e0e0e0",
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 10,
    alignItems: "center",
    backgroundColor: "#fafafa",
  },
  roleBtnSelected: {
    borderColor: YELLOW,
    backgroundColor: "#fffbea",
  },
  roleBtnLabel: {
    fontSize: 15,
    fontWeight: "600",
    color: "#888",
    marginBottom: 2,
  },
  roleBtnLabelSelected: {
    color: DARK,
  },
  roleBtnDesc: {
    fontSize: 12,
    color: "#aaa",
  },
  roleBtnDescSelected: {
    color: "#666",
  },
  btn: {
    backgroundColor: YELLOW,
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: "center",
  },
  btnPressed: {
    opacity: 0.8,
  },
  btnText: {
    fontSize: 16,
    fontWeight: "700",
    color: DARK,
  },
});
