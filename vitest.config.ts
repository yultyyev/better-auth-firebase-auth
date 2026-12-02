import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		environment: "node",
		globals: true,
		include: ["src/**/*.test.ts"],
		// pnpm test:emulator runs these against the Firebase Auth emulator.
		exclude: [...configDefaults.exclude, "src/**/*.emulator.test.ts"],
		// Type-level tests (src/**/*.test-d.ts) run through tsc alongside the unit
		// tests, so the CI compat job checks them on every Better Auth line.
		typecheck: {
			enabled: true,
			include: ["src/**/*.test-d.ts"],
			tsconfig: "./tsconfig.typecheck.json",
		},
		coverage: {
			enabled: false,
		},
	},
});
