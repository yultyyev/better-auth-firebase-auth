// Boots this example's Better Auth server as a user runs it (packed plugin
// tarball, pnpm build, pnpm server) and signs in with a phone number against
// the Firebase emulators, once as the shared contract and once with the
// headers the app's Expo client sends. Then bundles the app with Metro. The
// native app itself doesn't run here.
// Run from the repo root: pnpm test:example expo

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import {
	bootExample,
	expectSignInFlow,
	signInWithPhone,
} from "../../../scripts/example-test/helper.mjs";

const run = promisify(execFile);
const SIGN_IN = "/api/auth/firebase-auth/sign-in-with-phone";
let app;
// app.json's scheme, as expoClient sends it: Linking.createURL("") in a
// development or production build.
let appOrigin;
before(async () => {
	app = await bootExample("expo", { start: "server" });
	const { expo } = JSON.parse(
		await readFile(join(app.dir, "app.json"), "utf8"),
	);
	appOrigin = `${expo.scheme}://`;
});
after(() => app?.stop());

test("phone (SMS code): the server sets the session cookie, Firestore stores the user", async () => {
	const { idToken, uid } = await signInWithPhone();
	await expectSignInFlow(app, {
		endpoint: SIGN_IN,
		idToken,
		uid,
		guardedPath: "/me",
	});
});

test("phone (SMS code): the requests the Expo client sends", async () => {
	// React Native's fetch sends no Origin. expoClient adds expo-origin and,
	// once it has one, the stored session cookie to every request.
	const native = (extra = {}) => ({
		"content-type": "application/json",
		"expo-origin": appOrigin,
		...extra,
	});

	const { idToken } = await signInWithPhone();
	const signIn = await fetch(`${app.baseURL}${SIGN_IN}`, {
		method: "POST",
		headers: native(),
		body: JSON.stringify({ idToken }),
	});
	const body = await signIn.json();
	assert.equal(signIn.status, 200, `sign-in: ${JSON.stringify(body)}`);
	// expoClient reads Set-Cookie from the response and stores the cookie.
	const sessionCookie = signIn.headers
		.getSetCookie()
		.find((c) => c.startsWith("better-auth.session_token="));
	assert.ok(sessionCookie, "sign-in set no Better Auth session cookie");
	const cookie = sessionCookie.split(";")[0];

	// The app's own API route, called with the stored cookie.
	const me = await fetch(`${app.baseURL}/me`, { headers: { cookie } });
	assert.equal(me.status, 200, "/me with the stored cookie");
	assert.equal((await me.json()).user.id, body.user.id);

	// A POST that carries the cookie is origin-checked. Without an origin, or
	// from a scheme missing from trustedOrigins, Better Auth refuses it.
	const signOut = (headers) =>
		fetch(`${app.baseURL}/api/auth/sign-out`, {
			method: "POST",
			headers,
			body: "{}",
		});
	assert.equal(
		(await signOut({ "content-type": "application/json", cookie })).status,
		403,
		"sign-out with the cookie and no origin",
	);
	assert.equal(
		(await signOut(native({ cookie, "expo-origin": "otherapp://" }))).status,
		403,
		"sign-out from an untrusted scheme",
	);
	const stillSignedIn = await fetch(`${app.baseURL}/me`, {
		headers: { cookie },
	});
	assert.equal(stillSignedIn.status, 200, "/me after the refused sign-outs");

	// expo() takes expo-origin as the origin, and the app's scheme is trusted.
	assert.equal(
		(await signOut(native({ cookie }))).status,
		200,
		"sign-out from the app",
	);
	const afterSignOut = await fetch(`${app.baseURL}/me`, {
		headers: { cookie },
	});
	assert.equal(afterSignOut.status, 401, "/me after sign-out");
});

test("the app bundles with Metro, with the plugin's client and without firebase-admin", async () => {
	const out = await mkdtemp(join(tmpdir(), "expo-export-"));
	try {
		await run(
			join(app.dir, "node_modules/.bin/expo"),
			["export", "--platform", "android", "--source-maps", "--output-dir", out],
			{
				cwd: app.dir,
				env: { ...process.env, CI: "1" },
				maxBuffer: 64 * 1024 * 1024,
			},
		).catch((error) => {
			throw new Error(
				`expo export failed\n${error.stdout ?? ""}${error.stderr ?? ""}`,
			);
		});
		// The source map lists every module in the bundle.
		const bundles = join(out, "_expo/static/js/android");
		const map = (await readdir(bundles)).find((f) => f.endsWith(".map"));
		assert.ok(map, "expo export wrote no Android source map");
		const { sources } = JSON.parse(await readFile(join(bundles, map), "utf8"));
		for (const module of [
			"/better-auth-firebase-auth/dist/firebase-auth-client-plugin.js",
			"/@better-auth/expo/dist/client.js",
			"/@react-native-firebase/auth/dist/module/index.js",
		]) {
			assert.ok(
				sources.some((path) => path.endsWith(module)),
				`the bundle lacks ${module}`,
			);
		}
		const serverOnly = sources.filter(
			(path) =>
				/[\\/]firebase-admin[@\\/]/.test(path) ||
				path.endsWith(
					"/better-auth-firebase-auth/dist/firebase-auth-plugin.js",
				),
		);
		assert.deepEqual(serverOnly, [], "server-only modules in the bundle");
	} finally {
		await rm(out, { recursive: true, force: true });
	}
});
