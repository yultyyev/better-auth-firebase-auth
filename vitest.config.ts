import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		environment: "node",
		globals: true,
		include: ["src/**/*.test.ts"],
		// Run against the Firebase emulators by pnpm test:emulator.
		exclude: [...configDefaults.exclude, "src/**/*.emulator.test.ts"],
		coverage: {
			enabled: false,
		},
	},
});
