import React, { useEffect, useRef } from "react";
import { Animated, StyleSheet } from "react-native";
import { YaverAppIcon } from "./YaverAppIcon";

/** Covers the app with the logo on its own blue while the account loads, then fades out. */
export default function YaverSplash({ onDone }: { onDone?: () => void }) {
  // The host passes a new callback on every render; that must not restart the timer.
  const done = useRef(onDone);
  done.current = onDone;
  const shown = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const timer = setTimeout(() => {
      Animated.timing(shown, { toValue: 0, duration: 250, useNativeDriver: true }).start(() => done.current?.());
    }, 700);
    return () => clearTimeout(timer);
  }, [shown]);
  return (
    <Animated.View style={[StyleSheet.absoluteFill, styles.screen, { opacity: shown }]}>
      <YaverAppIcon size={200} />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  screen: { backgroundColor: "#2a3fd0", alignItems: "center", justifyContent: "center", zIndex: 1000 },
});
