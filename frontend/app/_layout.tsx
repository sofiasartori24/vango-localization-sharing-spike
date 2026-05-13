import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";

export default function RootLayout() {
  return (
    <>
      <StatusBar style="dark" />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: "#ffffff" },
          headerTintColor: "#1a1a1a",
          headerTitleStyle: { fontWeight: "600" },
          contentStyle: { backgroundColor: "#f5f5f5" },
        }}
      >
        <Stack.Screen name="index" options={{ title: "VanGo Spike" }} />
        <Stack.Screen
          name="tracker"
          options={{ title: "Tracker", headerBackTitle: "Back" }}
        />
        <Stack.Screen
          name="follower"
          options={{ title: "Follower", headerShown: false }}
        />
      </Stack>
    </>
  );
}
