// The plugin's sign-in flows against the Firebase Auth emulator, with a real
// Better Auth instance (getTestInstance, in-memory SQLite) and nothing mocked:
// firebase-admin verifies emulator-issued ID tokens, and the plugin's own
// Firebase client SDK calls reach the emulator through __FIREBASE_DEFAULTS__
// (see vitest.emulator.config.ts).
//
// Run with `pnpm test:emulator`, which starts the emulator.

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { inspect } from "node:util";
import { getTestInstance } from "better-auth/test";
import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { describe, expect, it } from "vitest";
import {
	oobCodeFor,
	PROJECT_ID,
	signInWithGoogle,
	signInWithPhone,
	signUpWithEmail,
} from "../scripts/example-test/helper.mjs";
import {
	FIREBASE_ACCOUNT_ISSUER,
	firebaseAuthPlugin,
} from "./firebase-auth-plugin.js";

const adminAuth = getAuth(
	initializeApp({ projectId: PROJECT_ID }, "plugin-emulator-test"),
);

const firebaseConfig = {
	apiKey: "fake-api-key",
	authDomain: `${PROJECT_ID}.firebaseapp.com`,
	projectId: PROJECT_ID,
};

const SESSION_COOKIE = "better-auth.session_token=";

/** The installed Better Auth version, which CI's compat job swaps per run. */
const BETTER_AUTH_VERSION: string = JSON.parse(
	readFileSync(
		new URL("../node_modules/better-auth/package.json", import.meta.url),
		"utf8",
	),
).version;

/**
 * Better Auth 1.5 drops the response headers of a before hook that answers
 * the request; 1.6 and later keep them.
 */
const HOOK_RESPONSE_HEADERS_DROPPED = BETTER_AUTH_VERSION.startsWith("1.5.");

/**
 * Pins a known plugin bug. `check` is the assertion the fixed plugin passes,
 * so it must fail while the bug stands. Once a fix makes it pass, this
 * throws: replace the call with the plain assertion.
 */
const expectKnownBug = async (bug: string, check: () => unknown) => {
	try {
		await check();
	} catch (error) {
		if ((error as Error | undefined)?.name === "AssertionError") return;
		throw error;
	}
	throw new Error(
		`Known bug fixed: ${bug}. Replace expectKnownBug with its assertion.`,
	);
};

const uniqueEmail = (label: string) => `${label}-${randomUUID()}@example.test`;

const uniquePhoneNumber = () =>
	`+1555${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;

type SignInBody = { user: { id: string; email: string } };

/**
 * A Better Auth instance with the plugin, wired to the emulator, plus the
 * requests and checks the tests share.
 */
const startAuth = async (
	options: Parameters<typeof firebaseAuthPlugin>[0] = {},
	betterAuthOptions: Record<string, unknown> = {},
) => {
	const logs: string[] = [];
	const { auth } = await getTestInstance(
		{
			...betterAuthOptions,
			logger: {
				log: (...args: unknown[]) => {
					logs.push(inspect(args, { depth: 4 }));
				},
			},
			plugins: [
				firebaseAuthPlugin({
					firebaseAdminAuth: adminAuth,
					firebaseConfig,
					...options,
				}),
			],
		},
		{ disableTestUser: true },
	);
	const context = await auth.$context;
	const baseURL = "http://localhost:3000";

	const post = (path: string, body: unknown) =>
		auth.handler(
			new Request(`${baseURL}/api/auth${path}`, {
				method: "POST",
				headers: { "content-type": "application/json", origin: baseURL },
				body: JSON.stringify(body),
			}),
		);

	/** get-session with the cookie alone: getTestInstance also installs bearer(). */
	const getSession = async (cookie: string) => {
		const res = await auth.handler(
			new Request(`${baseURL}/api/auth/get-session`, { headers: { cookie } }),
		);
		expect(res.status, "get-session").toBe(200);
		return (await res.json()) as { user: { id: string } } | null;
	};

	/** Every Firebase account row for a Firebase UID, whichever user owns it. */
	const firebaseAccounts = async (uid: string) =>
		(
			await context.adapter.findMany<{
				providerId: string;
				userId: string;
				issuer?: string;
			}>({
				model: "account",
				where: [{ field: "accountId", value: uid }],
			})
		).filter((account) => account.providerId === "firebase");

	/** The user and the one Firebase account row a sign-in for `uid` wrote. */
	const expectRows = async (userId: string, uid: string) => {
		const user = await context.internalAdapter.findUserById(userId);
		expect(user, "no user row").not.toBeNull();
		const accounts = await firebaseAccounts(uid);
		expect(accounts, `Firebase account rows for ${uid}`).toHaveLength(1);
		expect(accounts[0]?.userId).toBe(userId);
		if (context.tables.account?.fields.issuer) {
			// Better Auth 1.7.0 – 1.7.2 key accounts by issuer.
			expect(accounts[0]?.issuer).toBe(FIREBASE_ACCOUNT_ISSUER);
		}
		return user as NonNullable<typeof user>;
	};

	/**
	 * Checks a successful sign-in the way an app relies on it: the response
	 * sets the session cookie (the bug PR #13 fixed: a session in the body but
	 * no cookie leaves the browser signed out), and sets each cookie once;
	 * get-session returns the user for that cookie; the body is
	 * `{ user, session }` for them; and the user and its one Firebase account
	 * row exist.
	 */
	const expectSignedIn = async (res: Response, uid: string) => {
		const text = await res.text();
		expect(res.status, text).toBe(200);
		const body = JSON.parse(text) as SignInBody;

		const setCookies = res.headers.getSetCookie();
		const cookieNames = setCookies.map((cookie) => cookie.split("=")[0]);
		expect(cookieNames, "a cookie set twice").toEqual([
			...new Set(cookieNames),
		]);
		const sessionCookie = setCookies.find((cookie) =>
			cookie.startsWith(SESSION_COOKIE),
		);
		expect(sessionCookie, "sign-in set no session cookie").toBeDefined();
		expect(sessionCookie).toMatch(/HttpOnly/i);
		const cookie = (sessionCookie ?? "").split(";")[0] ?? "";

		const session = await getSession(cookie);
		expect(session, "get-session returned no session").not.toBeNull();
		const userId = session?.user.id ?? "";
		expect(body).toMatchObject({
			user: { id: userId },
			session: { token: cookie.slice(SESSION_COOKIE.length).split(".")[0] },
		});

		const user = await expectRows(userId, uid);
		return { body, cookie, userId, user };
	};

	/**
	 * expectSignedIn for Better Auth's own /sign-up/email and /sign-in/email,
	 * which the plugin answers from a before hook. Known bug pinned on Better
	 * Auth 1.5: the response sets no session cookie, so the user stays signed
	 * out (the symptom PR #13 fixed for the plugin's endpoints). 1.5 drops the
	 * response headers of a before hook that answers the request, and copies
	 * the request's headers onto that answer instead; over real HTTP the
	 * request's Content-Length then cuts the body short too, which this
	 * in-process test can't see.
	 */
	const expectSignedInThroughHook = async (res: Response, uid: string) => {
		if (!HOOK_RESPONSE_HEADERS_DROPPED) {
			return expectSignedIn(res, uid);
		}
		const text = await res.text();
		expect(res.status, text).toBe(200);
		const body = JSON.parse(text) as SignInBody & {
			session: { token: string };
		};
		await expectKnownBug(
			"Better Auth 1.5 drops the session cookie the hooks set",
			() =>
				expect(
					res.headers
						.getSetCookie()
						.some((cookie) => cookie.startsWith(SESSION_COOKIE)),
				).toBe(true),
		);
		// Without the cookie, check the session the sign-in created.
		const session = await context.internalAdapter.findSession(
			body.session?.token ?? "",
		);
		expect(session?.user.id, "no session row for the sign-in").toBe(
			body.user?.id,
		);
		const user = await expectRows(body.user.id, uid);
		return { body, userId: body.user.id, user };
	};

	/**
	 * Checks a refusal: the status and the plugin's fixed message, no session
	 * cookie, and none of Firebase's own error text, which can name the project
	 * or tell why a token or password failed. That stays in the server log.
	 */
	const expectRefused = async (
		res: Response,
		status: number,
		message: string,
	) => {
		const text = await res.text();
		expect(res.status, text).toBe(status);
		expect((JSON.parse(text) as { message?: string }).message).toBe(message);
		expect(
			res.headers
				.getSetCookie()
				.filter((cookie) => cookie.startsWith(SESSION_COOKIE)),
		).toEqual([]);
		expect(text).not.toMatch(/auth\/|Firebase ID token|securetoken/i);
		expect(text).not.toContain(PROJECT_ID);
	};

	return {
		auth,
		context,
		logs,
		post,
		getSession,
		firebaseAccounts,
		expectSignedIn,
		expectSignedInThroughHook,
		expectRefused,
	};
};

describe("phone sign-in", () => {
	it("signs in with a phone token and keeps the user on the next sign-in", async () => {
		const app = await startAuth();
		const phone = await signInWithPhone(uniquePhoneNumber());

		const first = await app.expectSignedIn(
			await app.post("/firebase-auth/sign-in-with-phone", {
				idToken: phone.idToken,
			}),
			phone.uid,
		);
		// The token has no email, so the user gets getPhoneUserFallbackEmail's,
		// which Better Auth stores lowercased.
		expect(first.user.email).toBe(`${phone.uid}@firebase.local`.toLowerCase());

		const again = await signInWithPhone(phone.phoneNumber);
		expect(again.uid).toBe(phone.uid);
		const second = await app.expectSignedIn(
			await app.post("/firebase-auth/sign-in-with-phone", {
				idToken: again.idToken,
			}),
			phone.uid,
		);
		expect(second.userId).toBe(first.userId);
	});

	it("refuses a token without a phone number", async () => {
		const app = await startAuth();
		const { idToken } = await signUpWithEmail(uniqueEmail("no-phone"));

		await app.expectRefused(
			await app.post("/firebase-auth/sign-in-with-phone", { idToken }),
			400,
			"Firebase token does not contain a verified phone number. Ensure the token was issued by Firebase Phone Authentication.",
		);
	});
});

describe("Google sign-in", () => {
	it("signs in with a Google token and stores the profile", async () => {
		const app = await startAuth();
		const google = await signInWithGoogle(uniqueEmail("google"), {
			name: "Grace Hopper",
			picture: "https://example.test/grace.png",
		});

		const { user } = await app.expectSignedIn(
			await app.post("/firebase-auth/sign-in-with-google", {
				idToken: google.idToken,
			}),
			google.uid,
		);
		expect(user).toMatchObject({
			email: google.email,
			name: "Grace Hopper",
			image: "https://example.test/grace.png",
			emailVerified: true,
		});
	});
});

describe("email/password, client-side token mode", () => {
	it("signs in with the ID token the client got from Firebase", async () => {
		const app = await startAuth();
		const firebaseUser = await signUpWithEmail(uniqueEmail("client-side"));

		const { user } = await app.expectSignedIn(
			await app.post("/firebase-auth/sign-in-with-email", {
				idToken: firebaseUser.idToken,
			}),
			firebaseUser.uid,
		);
		expect(user).toMatchObject({
			email: firebaseUser.email,
			emailVerified: false,
		});
	});
});

describe("email/password, server-side token mode", () => {
	it("signs in with email and password through Firebase", async () => {
		const app = await startAuth({ useClientSideTokens: false });
		const firebaseUser = await signUpWithEmail(uniqueEmail("server-side"));

		// The account row carries the emulator user's UID, so the plugin's client
		// SDK signed in against the emulator.
		await app.expectSignedIn(
			await app.post("/firebase-auth/sign-in-with-email", {
				email: firebaseUser.email,
				password: firebaseUser.password,
			}),
			firebaseUser.uid,
		);
	});

	it("refuses a wrong password without Firebase's error text", async () => {
		const app = await startAuth({ useClientSideTokens: false });
		const firebaseUser = await signUpWithEmail(uniqueEmail("wrong-password"));

		await app.expectRefused(
			await app.post("/firebase-auth/sign-in-with-email", {
				email: firebaseUser.email,
				password: "not-the-password",
			}),
			401,
			"Firebase authentication failed",
		);
		expect(app.logs.join("\n")).toMatch(/auth\//);
	});

	it("asks for email and password instead of an ID token", async () => {
		const app = await startAuth({ useClientSideTokens: false });
		const { idToken } = await signUpWithEmail(uniqueEmail("token-body"));

		await app.expectRefused(
			await app.post("/firebase-auth/sign-in-with-email", { idToken }),
			400,
			"email and password are required in server-side mode",
		);
	});
});

describe("overrideEmailPasswordFlow", () => {
	it("signs up and signs in through Better Auth's email routes, backed by Firebase", async () => {
		// With the cookie cache on, a sign-in sets two cookies, each once.
		const app = await startAuth(
			{ overrideEmailPasswordFlow: true },
			{ session: { cookieCache: { enabled: true } } },
		);
		const email = uniqueEmail("override");
		const password = "override-password";

		const signUp = await app.post("/sign-up/email", {
			email,
			password,
			name: "Override User",
		});
		const firebaseUser = await adminAuth.getUserByEmail(email);
		expect(firebaseUser.displayName).toBe("Override User");
		const signedUp = await app.expectSignedInThroughHook(
			signUp,
			firebaseUser.uid,
		);
		if (!HOOK_RESPONSE_HEADERS_DROPPED) {
			expect(signUp.headers.getSetCookie()).toHaveLength(2);
		}
		expect(signedUp.user.name).toBe("Override User");

		const signedIn = await app.expectSignedInThroughHook(
			await app.post("/sign-in/email", { email, password }),
			firebaseUser.uid,
		);
		expect(signedIn.userId).toBe(signedUp.userId);
		// A fresh token carries the Firebase display name.
		const afterSignIn = await app.context.internalAdapter.findUserById(
			signedIn.userId,
		);
		expect(afterSignIn?.name).toBe("Override User");
	});

	it("answers auth.api calls with { user, session }", async () => {
		const app = await startAuth({ overrideEmailPasswordFlow: true });
		const { email, password, uid } = await signUpWithEmail(
			uniqueEmail("override-api"),
		);

		const result = (await app.auth.api.signInEmail({
			body: { email, password },
		})) as unknown as SignInBody & { session: { token: string } };
		expect(result).toMatchObject({
			user: { email },
			session: { token: expect.any(String) },
		});
		const session = await app.context.internalAdapter.findSession(
			result.session.token,
		);
		expect(session?.user.id).toBe(result.user.id);
		const [account] = await app.firebaseAccounts(uid);
		expect(account?.userId).toBe(result.user.id);
	});

	it("refuses a second sign-up for an email Firebase already has", async () => {
		const app = await startAuth({ overrideEmailPasswordFlow: true });
		const { email } = await signUpWithEmail(uniqueEmail("taken"));

		await app.expectRefused(
			await app.post("/sign-up/email", {
				email,
				password: "another-password",
				name: "Someone Else",
			}),
			401,
			"User already exists. Use another email.",
		);
	});

	it("refuses a wrong password without Firebase's error text", async () => {
		const app = await startAuth({ overrideEmailPasswordFlow: true });
		const { email } = await signUpWithEmail(uniqueEmail("override-wrong"));

		await app.expectRefused(
			await app.post("/sign-in/email", { email, password: "not-the-password" }),
			401,
			"Firebase authentication failed",
		);
	});
});

describe("serverSideOnly", () => {
	const serverSideOnly = {
		serverSideOnly: true,
		overrideEmailPasswordFlow: true,
	};

	it("registers none of the plugin's endpoints", async () => {
		const app = await startAuth(serverSideOnly);
		const google = await signInWithGoogle(uniqueEmail("server-only-google"));
		for (const path of [
			"/firebase-auth/sign-in-with-google",
			"/firebase-auth/sign-in-with-email",
			"/firebase-auth/sign-in-with-phone",
			"/firebase-auth/send-password-reset",
			"/firebase-auth/verify-password-reset-code",
			"/firebase-auth/confirm-password-reset",
		]) {
			const res = await app.post(path, { idToken: google.idToken });
			expect(res.status, path).toBe(404);
		}
		expect(await app.firebaseAccounts(google.uid)).toEqual([]);
	});

	it("signs up and signs in through Better Auth's email routes", async () => {
		const app = await startAuth(serverSideOnly);
		const email = uniqueEmail("server-only");
		const password = "server-only-password";

		const signUp = await app.post("/sign-up/email", {
			email,
			password,
			name: "Server Only",
		});
		const { uid } = await adminAuth.getUserByEmail(email);
		const signedUp = await app.expectSignedInThroughHook(signUp, uid);
		const signedIn = await app.expectSignedInThroughHook(
			await app.post("/sign-in/email", { email, password }),
			uid,
		);
		expect(signedIn.userId).toBe(signedUp.userId);
	});
});

describe("password reset", () => {
	const passwordResetUrl = "https://app.example.test/reset-password";

	it("resets the password with the code Firebase emails", async () => {
		const app = await startAuth({
			useClientSideTokens: false,
			passwordResetUrl,
		});
		const firebaseUser = await signUpWithEmail(uniqueEmail("reset"));

		const sent = await app.post("/firebase-auth/send-password-reset", {
			email: firebaseUser.email,
		});
		expect(sent.status).toBe(200);
		expect(await sent.json()).toEqual({
			success: true,
			message: "Password reset email sent",
		});
		const { oobCode, oobLink } = await oobCodeFor(firebaseUser.email);
		expect(new URL(oobLink).searchParams.get("continueUrl")).toBe(
			passwordResetUrl,
		);

		const verified = await app.post(
			"/firebase-auth/verify-password-reset-code",
			{
				oobCode,
			},
		);
		expect(verified.status).toBe(200);
		expect(await verified.json()).toEqual({
			valid: true,
			email: firebaseUser.email,
		});

		const newPassword = "new-password-123";
		const confirmed = await app.post("/firebase-auth/confirm-password-reset", {
			oobCode,
			newPassword,
		});
		expect(confirmed.status).toBe(200);
		expect(await confirmed.json()).toEqual({
			success: true,
			message: "Password reset confirmed",
		});

		// The new password signs in, the old one no longer does, and the code is
		// spent.
		await app.expectSignedIn(
			await app.post("/firebase-auth/sign-in-with-email", {
				email: firebaseUser.email,
				password: newPassword,
			}),
			firebaseUser.uid,
		);
		await app.expectRefused(
			await app.post("/firebase-auth/sign-in-with-email", {
				email: firebaseUser.email,
				password: firebaseUser.password,
			}),
			401,
			"Firebase authentication failed",
		);
		await app.expectRefused(
			await app.post("/firebase-auth/confirm-password-reset", {
				oobCode,
				newPassword: "another-password-456",
			}),
			400,
			"Invalid or expired reset code",
		);
	});

	it("answers the same for an email without an account", async () => {
		const app = await startAuth();

		const res = await app.post("/firebase-auth/send-password-reset", {
			email: uniqueEmail("nobody"),
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			success: true,
			message: "Password reset email sent",
		});
	});

	it("refuses a new password Firebase rejects", async () => {
		const app = await startAuth();
		const { email } = await signUpWithEmail(uniqueEmail("weak"));
		await app.post("/firebase-auth/send-password-reset", { email });
		const { oobCode } = await oobCodeFor(email);

		await app.expectRefused(
			await app.post("/firebase-auth/confirm-password-reset", {
				oobCode,
				newPassword: "123",
			}),
			400,
			"Password does not meet the requirements",
		);
	});

	it("refuses an unknown code", async () => {
		const app = await startAuth();

		await app.expectRefused(
			await app.post("/firebase-auth/verify-password-reset-code", {
				oobCode: "not-a-reset-code",
			}),
			400,
			"Invalid or expired reset code",
		);
	});
});

describe("account linking and security", () => {
	/** A Better Auth email/password user, as an app's own sign-up creates it. */
	const existingUser = async (
		app: Awaited<ReturnType<typeof startAuth>>,
		email: string,
		{ emailVerified }: { emailVerified: boolean },
	) => {
		const { user } = await app.auth.api.signUpEmail({
			body: { email, password: "local-password-123", name: "Local User" },
		});
		if (emailVerified) {
			await app.context.internalAdapter.updateUser(user.id, {
				emailVerified: true,
			});
		}
		return user;
	};

	it("refuses an unverified Firebase email that matches an existing user", async () => {
		const app = await startAuth();
		const email = uniqueEmail("victim");
		const victim = await existingUser(app, email, { emailVerified: true });
		// Anyone can get this token: Firebase signs up any address, unverified.
		const attacker = await signUpWithEmail(email);

		await app.expectRefused(
			await app.post("/firebase-auth/sign-in-with-email", {
				idToken: attacker.idToken,
			}),
			401,
			"Verify your email address before signing in with this method.",
		);
		expect(await app.firebaseAccounts(attacker.uid)).toEqual([]);
		expect(
			(await app.context.internalAdapter.findAccounts(victim.id)).map(
				(account) => account.providerId,
			),
		).toEqual(["credential"]);
	});

	it("links a verified Firebase email to the existing user with that verified email", async () => {
		const app = await startAuth();
		const email = uniqueEmail("linked");
		const existing = await existingUser(app, email, { emailVerified: true });
		const google = await signInWithGoogle(email);

		const { userId } = await app.expectSignedIn(
			await app.post("/firebase-auth/sign-in-with-google", {
				idToken: google.idToken,
			}),
			google.uid,
		);
		expect(userId).toBe(existing.id);
	});

	it("refuses to link when the existing user's email is unverified", async () => {
		const app = await startAuth();
		const email = uniqueEmail("unverified-local");
		await existingUser(app, email, { emailVerified: false });
		const google = await signInWithGoogle(email);

		await app.expectRefused(
			await app.post("/firebase-auth/sign-in-with-google", {
				idToken: google.idToken,
			}),
			401,
			"Verify the email address of the existing account before signing in with this method.",
		);
		expect(await app.firebaseAccounts(google.uid)).toEqual([]);
	});

	it("links to an unverified existing user with requireLocalEmailVerified: false", async () => {
		const app = await startAuth(
			{},
			{ account: { accountLinking: { requireLocalEmailVerified: false } } },
		);
		const email = uniqueEmail("opt-out");
		const existing = await existingUser(app, email, { emailVerified: false });
		const google = await signInWithGoogle(email);

		const { userId } = await app.expectSignedIn(
			await app.post("/firebase-auth/sign-in-with-google", {
				idToken: google.idToken,
			}),
			google.uid,
		);
		expect(userId).toBe(existing.id);
	});

	it("moves a phone number's new Firebase user onto its earlier account and ends the old sessions", async () => {
		const app = await startAuth({
			getPhoneUserFallbackEmail: ({ phoneNumber }) =>
				`${phoneNumber.slice(1)}@phone.example.test`,
		});
		const phoneNumber = uniquePhoneNumber();
		// Claims the number first (createUser refuses one in use), so the delete
		// below can't hit another test's user on a reused emulator.
		const { uid: firstUid } = await adminAuth.createUser({ phoneNumber });
		const first = await signInWithPhone(phoneNumber);
		expect(first.uid).toBe(firstUid);
		const before = await app.expectSignedIn(
			await app.post("/firebase-auth/sign-in-with-phone", {
				idToken: first.idToken,
			}),
			first.uid,
		);

		// The Firebase user is deleted and the number signs up again.
		await adminAuth.deleteUser(first.uid);
		const second = await signInWithPhone(phoneNumber);
		expect(second.uid).not.toBe(first.uid);

		const after = await app.expectSignedIn(
			await app.post("/firebase-auth/sign-in-with-phone", {
				idToken: second.idToken,
			}),
			second.uid,
		);
		expect(after.userId).toBe(before.userId);
		expect(await app.getSession(before.cookie)).toBeNull();
	});

	it("refuses a phone sign-in whose fallback email another number's user has", async () => {
		const sharedEmail = uniqueEmail("constant-fallback");
		const app = await startAuth({
			getPhoneUserFallbackEmail: () => sharedEmail,
		});
		const first = await signInWithPhone(uniquePhoneNumber());
		await app.expectSignedIn(
			await app.post("/firebase-auth/sign-in-with-phone", {
				idToken: first.idToken,
			}),
			first.uid,
		);

		const second = await signInWithPhone(uniquePhoneNumber());
		await app.expectRefused(
			await app.post("/firebase-auth/sign-in-with-phone", {
				idToken: second.idToken,
			}),
			401,
			"Verify your email address before signing in with this method.",
		);
		expect(await app.firebaseAccounts(second.uid)).toEqual([]);
	});
});

describe("token verification", () => {
	const SIGN_IN_ENDPOINTS = [
		"/firebase-auth/sign-in-with-google",
		"/firebase-auth/sign-in-with-email",
		"/firebase-auth/sign-in-with-phone",
	];

	const base64url = (value: unknown) =>
		Buffer.from(JSON.stringify(value)).toString("base64url");

	/**
	 * An emulator-style ID token: unsigned, which firebase-admin accepts only
	 * against the emulator, so its other claims are what gets checked.
	 */
	const unsignedIdToken = (claims: Record<string, unknown>) =>
		`${base64url({ alg: "none", typ: "JWT" })}.${base64url(claims)}.`;

	it.each(SIGN_IN_ENDPOINTS)(
		"%s refuses malformed, expired and other-project tokens with a fixed 401",
		async (endpoint) => {
			const app = await startAuth();
			const phone = await signInWithPhone(uniquePhoneNumber());
			const now = Math.floor(Date.now() / 1000);
			const claims = {
				sub: phone.uid,
				user_id: phone.uid,
				phone_number: phone.phoneNumber,
				aud: PROJECT_ID,
				iss: `https://securetoken.google.com/${PROJECT_ID}`,
				auth_time: now - 7200,
				iat: now - 7200,
				exp: now - 3600,
				firebase: {
					sign_in_provider: "phone",
					identities: { phone: [phone.phoneNumber] },
				},
			};
			const tokens = {
				malformed: "not-a-firebase-id-token",
				expired: unsignedIdToken(claims),
				"for another project": unsignedIdToken({
					...claims,
					aud: "another-project",
					iss: "https://securetoken.google.com/another-project",
					iat: now,
					exp: now + 3600,
				}),
			};

			for (const [name, idToken] of Object.entries(tokens)) {
				const res = await app.post(endpoint, { idToken });
				await app
					.expectRefused(res, 401, "Firebase token verification failed")
					.catch((error: Error) => {
						throw new Error(`${name} token: ${error.message}`);
					});
			}
			// Firebase's reasons reach the server log instead.
			const log = app.logs.join("\n");
			expect(log).toContain("auth/argument-error");
			expect(log).toContain("auth/id-token-expired");
		},
	);

	it("refuses a revoked token with a fixed 401", async () => {
		// firebase-admin checks revocation on every verifyIdToken against the
		// emulator, even without checkRevoked, so this pins the 401 and its fixed
		// message, not a revocation check by the plugin.
		const app = await startAuth();
		const google = await signInWithGoogle(uniqueEmail("revoked"));
		// Revocation times are whole seconds: revoke after the token's second.
		await new Promise((done) => setTimeout(done, 1100));
		await adminAuth.revokeRefreshTokens(google.uid);

		await app.expectRefused(
			await app.post("/firebase-auth/sign-in-with-google", {
				idToken: google.idToken,
			}),
			401,
			"Firebase token verification failed",
		);
		expect(app.logs.join("\n")).toContain("auth/id-token-revoked");
		expect(await app.firebaseAccounts(google.uid)).toEqual([]);
	});
});
