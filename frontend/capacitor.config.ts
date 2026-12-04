import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.clipvibe.app",
  appName: "ClipVibe AI",
  webDir: "out",
  server: {
    androidScheme: "https",
    cleartext: true,
  },
};

export default config;
