import { describe, expect, it, vi } from "vitest";
import { firebaseAuthPlugin } from "./firebase-auth-plugin.js";

// `firebase` is an optional peer. Here it fails to load, as it does when it
// isn't installed; vitest wraps the factory's error, much as Vite's stub for a
// missing optional peer throws an Error without a code.
vi.mock("firebase/auth", () => {
	throw new Error('Could not resolve "firebase/auth". Is it installed?');
});

const firebaseConfig = {
	apiKey: "test-api-key",
	authDomain: "test.firebaseapp.com",
	projectId: "test-project",
};

const init = (options: Parameters<typeof firebaseAuthPlugin>[0]) =>
	firebaseAuthPlugin({
		firebaseAdminAuth: { verifyIdToken: vi.fn() } as any,
		migrationChecks: false,
		...options,
	}).init?.({} as any);

describe("startup without the firebase package", () => {
	it.each([
		["firebaseConfig", { firebaseConfig }],
		[
			"firebaseConfig with serverSideOnly and overrideEmailPasswordFlow",
			{
				firebaseConfig,
				serverSideOnly: true,
				overrideEmailPasswordFlow: true,
			},
		],
	])("should refuse to start with %s", async (_, options) => {
		await expect(init(options)).rejects.toThrow("needs the `firebase` package");
	});

	it.each([
		["no firebaseConfig", {}],
		[
			"firebaseConfig with serverSideOnly",
			{ firebaseConfig, serverSideOnly: true },
		],
	])("should start with %s, which never loads firebase", async (_, options) => {
		await expect(init(options)).resolves.toBeUndefined();
	});
});
