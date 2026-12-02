import { defineConfig } from "vitest/config";

// The plugin's integration tests against the Firebase Auth emulator. Run them
// with `pnpm test:emulator`, which starts the emulator and sets
// FIREBASE_AUTH_EMULATOR_HOST.
const authEmulatorHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;

export default defineConfig({
	test: {
		environment: "node",
		globals: true,
		include: ["src/**/*.emulator.test.ts"],
		testTimeout: 30_000,
		hookTimeout: 30_000,
		env: authEmulatorHost
			? {
					// The plugin's own Firebase client SDK calls (server-side token mode,
					// password reset, overrideEmailPasswordFlow) never call
					// connectAuthEmulator; the SDK's getAuth() reads the emulator host
					// from here instead.
					__FIREBASE_DEFAULTS__: JSON.stringify({
						emulatorHosts: { auth: authEmulatorHost },
					}),
				}
			: {},
	},
});
