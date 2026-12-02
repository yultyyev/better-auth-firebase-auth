// Shared integration-test helper for examples/* and the plugin's own emulator
// tests (src/*.emulator.test.ts).
//
// Each example's test/ boots the example the way a user runs it and drives a
// real sign-in against the Firebase Auth and Firestore emulators:
//
//   bootExample(name)  packs this repo (pnpm pack), copies examples/<name> out
//                      of the workspace, installs the tarball in place of
//                      file:../.., builds, and starts it with `pnpm start` (or
//                      the script its `start` option names).
//   signUpWithEmail()  mints a Firebase ID token from the Auth emulator.
//   signInWithPhone()  same, reading the SMS code from the emulator.
//   signInWithGoogle() same, through the emulator's fake Google sign-in.
//   oobCodeFor(email)  reads the action code (password reset, ...) the
//                      emulator "emailed" to an address.
//   expectSignInFlow() posts the token to the plugin's endpoint and checks the
//                      session cookie, get-session, the Firestore documents
//                      and sign-out.
//
// Run through scripts/example-test/run.sh, which starts the emulators.

import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import {
	cp,
	mkdtemp,
	readdir,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const REPO_ROOT = resolve(import.meta.dirname, "../..");
const PACKAGE_NAME = "better-auth-firebase-auth";

export const PROJECT_ID =
	process.env.GCLOUD_PROJECT ?? "demo-better-auth-example";
const AUTH_HOST = requiredEnv("FIREBASE_AUTH_EMULATOR_HOST");
const IDENTITY = `http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1`;
const API_KEY = "fake-api-key"; // the emulator accepts any key

function requiredEnv(name) {
	const value = process.env[name];
	if (!value) {
		throw new Error(
			`${name} is not set. Run the test through scripts/example-test/run.sh (pnpm test:example or pnpm test:emulator), which starts the emulators.`,
		);
	}
	return value;
}

const log = (message) => console.log(`[example-test] ${message}`);

/**
 * Packs the plugin, installs it into a copy of examples/<name>, builds the
 * copy and starts it. Resolves once Better Auth answers on /api/auth/ok.
 */
export async function bootExample(
	name,
	{ env = {}, readyPath = "/api/auth/ok", start = "start" } = {},
) {
	// stop() signals a POSIX process group, and run.sh needs bash.
	if (process.platform === "win32") {
		throw new Error("example tests run on Linux or macOS (on Windows, use WSL)");
	}
	const work = await mkdtemp(join(tmpdir(), `example-${name}-`));
	const removeWork = () => rm(work, { recursive: true, force: true });
	try {
		return await installAndStart(name, work, removeWork, {
			env,
			readyPath,
			start,
		});
	} catch (error) {
		await removeWork();
		throw error;
	}
}

async function installAndStart(
	name,
	work,
	removeWork,
	{ env, readyPath, start },
) {
	const app = join(work, name);

	log("building and packing the plugin");
	await run("pnpm", ["build"], { cwd: REPO_ROOT });
	await run("pnpm", ["pack", "--pack-destination", work], { cwd: REPO_ROOT });
	const tarball = (await readdir(work)).find((f) => f.endsWith(".tgz"));
	assert.ok(tarball, "pnpm pack produced no tarball");

	log(`copying examples/${name} and installing ${tarball}`);
	await cp(join(REPO_ROOT, "examples", name), app, {
		recursive: true,
		// Leave out build output and local env files (.env.example stays), so a
		// developer's own configuration can't leak into the test.
		filter: (src) =>
			!/[\\/](node_modules|dist|\.next)$/.test(src) &&
			!/[\\/]\.env(?!\.example$)[^\\/]*$/.test(src),
	});
	const manifestPath = join(app, "package.json");
	const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
	manifest.dependencies[PACKAGE_NAME] = `file:${join(work, tarball)}`;
	await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
	// Outside the workspace, pnpm 11 fails on dependencies' build scripts that
	// no allowBuilds entry approves. None are needed (the workspace skips them
	// too), so let pnpm skip them without failing.
	await pnpm(
		["install", "--ignore-workspace", "--config.strict-dep-builds=false"],
		app,
	);

	// Build without any Firebase or Better Auth configuration, as a CI or
	// container build would, so the test proves the app picks it up at runtime.
	log("building the example");
	const buildEnv = Object.fromEntries(
		Object.entries(process.env).filter(
			([key]) =>
				!/^(FIREBASE_|FIRESTORE_|BETTER_AUTH_|NEXT_PUBLIC_)/.test(key) &&
				key !== "GCLOUD_PROJECT",
		),
	);
	await pnpm(["run", "build"], app, buildEnv);

	const port = await freePort();
	const baseURL = `http://localhost:${port}`;
	log(`starting the example on ${baseURL}`);
	const child = spawn("pnpm", ["run", start], {
		cwd: app,
		// Own process group, so stop() can reach the server pnpm starts.
		detached: true,
		env: {
			...process.env,
			FIREBASE_PROJECT_ID: PROJECT_ID,
			BETTER_AUTH_SECRET: randomBytes(32).toString("base64"),
			BETTER_AUTH_URL: baseURL,
			PORT: String(port),
			...env,
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	// Track the exit from the start: after a signal kill, exitCode stays null.
	let exited = null;
	const exit = new Promise((done) => {
		child.once("exit", (code, signal) => {
			exited = { code, signal };
			done();
		});
	});
	let output = "";
	child.stdout.on("data", (chunk) => {
		output += chunk;
	});
	child.stderr.on("data", (chunk) => {
		output += chunk;
	});

	// On Linux, SIGTERM to pnpm alone leaves the server running. It keeps the
	// stdout pipe open, and node --test never exits. Signal the whole group.
	const signalGroup = (signal) => {
		try {
			process.kill(-child.pid, signal);
		} catch {
			// The group is already gone.
		}
	};
	// The detached group misses the terminal's Ctrl+C. If this process is
	// interrupted before stop(), take the server and its copy down first.
	const onSignal = (signal) => {
		signalGroup("SIGKILL");
		rmSync(work, { recursive: true, force: true });
		if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
	};
	process.once("SIGINT", onSignal);
	process.once("SIGTERM", onSignal);
	const stop = async () => {
		process.off("SIGINT", onSignal);
		process.off("SIGTERM", onSignal);
		if (!exited) {
			signalGroup("SIGTERM");
			const kill = setTimeout(() => signalGroup("SIGKILL"), 10_000);
			await exit;
			clearTimeout(kill);
		}
		signalGroup("SIGKILL");
		child.stdout.destroy();
		child.stderr.destroy();
		await removeWork();
	};

	try {
		await waitFor(`${baseURL}${readyPath}`, () => exited);
	} catch (error) {
		await stop();
		throw new Error(`${error.message}\n--- example output ---\n${output}`);
	}
	return { baseURL, dir: app, stop, output: () => output };
}

async function pnpm(args, cwd, env = process.env) {
	try {
		await run("pnpm", args, { cwd, env, maxBuffer: 64 * 1024 * 1024 });
	} catch (error) {
		throw new Error(
			`pnpm ${args.join(" ")} failed in ${cwd}\n${error.stdout ?? ""}${error.stderr ?? ""}`,
		);
	}
}

function freePort() {
	return new Promise((done, fail) => {
		const server = createServer();
		server.once("error", fail);
		server.listen(0, () => {
			const { port } = server.address();
			server.close(() => done(port));
		});
	});
}

async function waitFor(url, exited, timeoutMs = 60_000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const status = exited();
		if (status) {
			throw new Error(
				`the example exited (code ${status.code}, signal ${status.signal})`,
			);
		}
		try {
			const remaining = Math.max(1, deadline - Date.now());
			const res = await fetch(url, {
				signal: AbortSignal.timeout(Math.min(5_000, remaining)),
			});
			if (res.ok) return;
		} catch {
			// not listening yet, or the request timed out
		}
		await new Promise((done) => setTimeout(done, 250));
	}
	throw new Error(
		`the example did not answer ${url} within ${timeoutMs / 1000}s`,
	);
}

// ─── Firebase Auth emulator ────────────────────────────────────────────────

async function identity(method, body) {
	const res = await fetch(`${IDENTITY}/${method}?key=${API_KEY}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
	const json = await res.json();
	assert.ok(res.ok, `${method}: ${JSON.stringify(json)}`);
	return json;
}

/**
 * Creates an email/password user in the Auth emulator; returns its ID token.
 * Its email is unverified, as after a real sign-up.
 */
export async function signUpWithEmail(
	email = `user-${Date.now()}@example.test`,
	password = "example-test-password",
) {
	const { idToken, localId } = await identity("accounts:signUp", {
		email,
		password,
		returnSecureToken: true,
	});
	return { idToken, uid: localId, email, password };
}

/**
 * Signs in with Google through the Auth emulator's fake identity provider;
 * returns the Firebase ID token. Google vouches for the email, so the token's
 * `email_verified` is true. The same email always gets the same Firebase user.
 */
export async function signInWithGoogle(
	email = `google-${Date.now()}@example.test`,
	{ name = "Google User", picture = "https://example.test/photo.png" } = {},
) {
	const { idToken, localId } = await identity("accounts:signInWithIdp", {
		// The emulator takes the IdP's claims as plain JSON instead of a signed
		// Google ID token.
		postBody: new URLSearchParams({
			id_token: JSON.stringify({
				sub: `google-${email}`,
				email,
				email_verified: true,
				name,
				picture,
			}),
			providerId: "google.com",
		}).toString(),
		requestUri: "http://localhost",
		returnSecureToken: true,
	});
	return { idToken, uid: localId, email };
}

/**
 * Returns the newest action code the Auth emulator "emailed" to `email`, as
 * `{ oobCode, oobLink }`. `requestType` is PASSWORD_RESET, VERIFY_EMAIL, ...
 */
export async function oobCodeFor(email, requestType = "PASSWORD_RESET") {
	const res = await fetch(
		`http://${AUTH_HOST}/emulator/v1/projects/${PROJECT_ID}/oobCodes`,
	);
	assert.ok(res.ok, `GET oobCodes: ${res.status}`);
	const { oobCodes } = await res.json();
	const sent = oobCodes.findLast(
		(c) =>
			c.email.toLowerCase() === email.toLowerCase() &&
			c.requestType === requestType,
	);
	assert.ok(sent, `no ${requestType} code for ${email}`);
	return sent;
}

/**
 * Signs in a phone number the way the client SDK does: requests a code, reads
 * it from the emulator's verificationCodes endpoint, and confirms it.
 */
export async function signInWithPhone(phoneNumber = randomPhoneNumber()) {
	const { sessionInfo } = await identity("accounts:sendVerificationCode", {
		phoneNumber,
		recaptchaToken: "ignored-by-the-emulator",
	});
	const res = await fetch(
		`http://${AUTH_HOST}/emulator/v1/projects/${PROJECT_ID}/verificationCodes`,
	);
	const { verificationCodes } = await res.json();
	const sent = verificationCodes.find((c) => c.sessionInfo === sessionInfo);
	assert.ok(sent, `no verification code for ${phoneNumber}`);
	const { idToken, localId } = await identity(
		"accounts:signInWithPhoneNumber",
		{
			sessionInfo,
			code: sent.code,
		},
	);
	return { idToken, uid: localId, phoneNumber };
}

function randomPhoneNumber() {
	return `+1555${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;
}

// ─── Firestore emulator ────────────────────────────────────────────────────

// Read on first use, so tests that start only the Auth emulator can import
// this file.
const firestoreDocsURL = () =>
	`http://${requiredEnv("FIRESTORE_EMULATOR_HOST")}/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
// "Bearer owner" bypasses security rules on the emulator.
const OWNER = { authorization: "Bearer owner" };

/** Returns a document's fields as plain values, or null when it doesn't exist. */
export async function firestoreDoc(collection, id) {
	const res = await fetch(`${firestoreDocsURL()}/${collection}/${id}`, {
		headers: OWNER,
	});
	if (res.status === 404) return null;
	assert.ok(res.ok, `GET ${collection}/${id}: ${res.status}`);
	return plainFields((await res.json()).fields ?? {});
}

/** Returns every document in a collection, each as { id, ...fields }. */
export async function firestoreDocs(collection) {
	const docs = [];
	let pageToken = "";
	do {
		const query = new URLSearchParams({ pageSize: "300" });
		if (pageToken) query.set("pageToken", pageToken);
		const res = await fetch(`${firestoreDocsURL()}/${collection}?${query}`, {
			headers: OWNER,
		});
		assert.ok(res.ok, `GET ${collection}: ${res.status}`);
		const page = await res.json();
		for (const d of page.documents ?? []) {
			docs.push({
				id: d.name.split("/").pop(),
				...plainFields(d.fields ?? {}),
			});
		}
		pageToken = page.nextPageToken ?? "";
	} while (pageToken);
	return docs;
}

function plainFields(fields) {
	return Object.fromEntries(
		Object.entries(fields).map(([key, value]) => [
			key,
			Object.values(value)[0],
		]),
	);
}

// ─── Assertions ────────────────────────────────────────────────────────────

/**
 * Signs in through the plugin's endpoint with a Firebase ID token, then checks
 * what a user of the example relies on:
 *   - the response sets the Better Auth session cookie (the path PR #13 fixed),
 *   - get-session returns the user for that cookie,
 *   - `guardedPath`, when given, answers 200 with the cookie and 401 without,
 *   - with `firestore: true` (the default), Firestore holds the user, session
 *     and Firebase account documents,
 *   - sign-out ends the session (and, with Firestore, deletes its document).
 * Returns the signed-in user.
 */
export async function expectSignInFlow(
	app,
	{ endpoint, idToken, uid, guardedPath, firestore = true },
) {
	const signIn = await fetch(`${app.baseURL}${endpoint}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ idToken }),
	});
	const body = await signIn.json();
	assert.equal(signIn.status, 200, `sign-in: ${JSON.stringify(body)}`);
	const sessionCookie = signIn.headers
		.getSetCookie()
		.find((c) => /^(__Secure-)?better-auth\.session_token=/.test(c));
	assert.ok(sessionCookie, "sign-in set no Better Auth session cookie");
	assert.match(sessionCookie, /HttpOnly/i);
	const cookie = sessionCookie.split(";")[0];

	const session = await getSession(app, cookie);
	assert.equal(
		session?.user.id,
		body.user.id,
		"get-session returned another user",
	);

	if (guardedPath) {
		const allowed = await fetch(`${app.baseURL}${guardedPath}`, {
			headers: { cookie },
		});
		assert.equal(allowed.status, 200, `${guardedPath} with the session cookie`);
		const refused = await fetch(`${app.baseURL}${guardedPath}`);
		assert.equal(
			refused.status,
			401,
			`${guardedPath} without a session cookie`,
		);
	}

	if (firestore) {
		assert.ok(await firestoreDoc("users", body.user.id), "no users document");
		assert.ok(
			await firestoreDoc("sessions", session.session.id),
			"no sessions document",
		);
		const accounts = (await firestoreDocs("accounts")).filter(
			(a) => a.providerId === "firebase" && a.accountId === uid,
		);
		assert.equal(
			accounts.length,
			1,
			`expected one Firebase account for ${uid}`,
		);
		assert.equal(accounts[0].userId, body.user.id);
	}

	const signOut = await fetch(`${app.baseURL}/api/auth/sign-out`, {
		method: "POST",
		headers: {
			cookie,
			origin: app.baseURL,
			"content-type": "application/json",
		},
		body: "{}",
	});
	assert.equal(signOut.status, 200, "sign-out");
	assert.equal(
		await getSession(app, cookie),
		null,
		"session still valid after sign-out",
	);
	if (firestore) {
		assert.equal(
			await firestoreDoc("sessions", session.session.id),
			null,
			"sessions document still there after sign-out",
		);
	}
	return body.user;
}

async function getSession(app, cookie) {
	const res = await fetch(`${app.baseURL}/api/auth/get-session`, {
		headers: { cookie },
	});
	assert.equal(res.status, 200, "get-session");
	return res.json();
}
