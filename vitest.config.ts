import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		environment: "node",
		globals: true,
		include: ["src/**/*.test.ts"],
		// pnpm test:emulator runs these against the Firebase Auth emulator.
		exclude: [...configDefaults.exclude, "src/**/*.emulator.test.ts"],
		coverage: {
			enabled: false,
		},
	},
});
