// The plugin's sign-in flows against the Firebase Auth emulator, with a real
// Better Auth instance (getTestInstance, in-memory SQLite) and nothing mocked:
// firebase-admin verifies emulator-issued ID tokens, and the plugin's own
// Firebase client SDK calls reach the emulator through __FIREBASE_DEFAULTS__
// (see vitest.emulator.config.ts).
//
// Run with `pnpm test:emulator`, which starts the emulator.

import { randomUUID } from "node:crypto";
import { inspect } from "node:util";
import { twoFactor } from "better-auth/plugins";
import { getTestInstance } from "better-auth/test";
import { initializeApp } from "firebase-admin/app";
import { type Auth, getAuth } from "firebase-admin/auth";
import { describe, expect, it, vi } from "vitest";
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
	{
		plugins = [],
		...betterAuthOptions
	}: Record<string, unknown> & {
		plugins?: unknown[];
	} = {},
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
				...(plugins as any[]),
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

	/** A form post, as an HTML form sends it, with only the given headers. */
	const postForm = (
		path: string,
		fields: Record<string, string>,
		headers: Record<string, string>,
	) =>
		auth.handler(
			new Request(`${baseURL}/api/auth${path}`, {
				method: "POST",
				headers: {
					"content-type": "application/x-www-form-urlencoded",
					...headers,
				},
				body: new URLSearchParams(fields).toString(),
			}),
		);

	/** The session rows of the user with this email, if it exists. */
	const sessionsOf = async (email: string) => {
		const found = await context.internalAdapter.findUserByEmail(email);
		return found ? context.internalAdapter.listSessions(found.user.id) : [];
	};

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
		postForm,
		sessionsOf,
		getSession,
		firebaseAccounts,
		expectSignedIn,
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
		const signedUp = await app.expectSignedIn(signUp, firebaseUser.uid);
		expect(signUp.headers.getSetCookie()).toHaveLength(2);
		expect(signedUp.user.name).toBe("Override User");

		const signedIn = await app.expectSignedIn(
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

	it.each(["/sign-in/email", "/sign-up/email"])(
		"answers a %s request without a body with 400",
		async (path) => {
			const app = await startAuth({ overrideEmailPasswordFlow: true });
			for (const body of [undefined, "null"]) {
				const res = await app.auth.handler(
					new Request(`http://localhost:3000/api/auth${path}`, {
						method: "POST",
						headers: {
							"content-type": "application/json",
							origin: "http://localhost:3000",
						},
						body,
					}),
				);
				await app.expectRefused(res, 400, "email and password are required");
			}
		},
	);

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
		const signedUp = await app.expectSignedIn(signUp, uid);
		const signedIn = await app.expectSignedIn(
			await app.post("/sign-in/email", { email, password }),
			uid,
		);
		expect(signedIn.userId).toBe(signedUp.userId);
	});
});

describe("overrideEmailPasswordFlow keeps Better Auth's email-route rules", () => {
	const override = { overrideEmailPasswordFlow: true };
	// Better Auth skips its origin and form CSRF checks in tests unless told
	// not to; a production app runs them.
	const withOriginChecks = { advanced: { disableOriginCheck: false } };

	/** Whether the Auth emulator has a user with this email. */
	const firebaseHasUser = (email: string) =>
		adminAuth.getUserByEmail(email).then(
			() => true,
			(error: { code?: string }) => {
				if (error.code === "auth/user-not-found") return false;
				throw error;
			},
		);

	it("refuses sign-up under disableSignUp before Firebase creates a user", async () => {
		const app = await startAuth(override, {
			emailAndPassword: { enabled: true, disableSignUp: true },
		});
		const email = uniqueEmail("sign-up-disabled");

		await app.expectRefused(
			await app.post("/sign-up/email", {
				email,
				password: "override-password",
				name: "Nobody",
			}),
			400,
			"Email and password sign up is not enabled",
		);
		expect(await firebaseHasUser(email)).toBe(false);
		expect(await app.context.internalAdapter.findUserByEmail(email)).toBeNull();
	});

	it("refuses sign-in for a Firebase user without a Better Auth user under disableSignUp", async () => {
		const app = await startAuth(override, {
			emailAndPassword: { enabled: true, disableSignUp: true },
		});
		// Firebase-side sign-up stays open, so this Firebase user can exist.
		const { email, password } = await signUpWithEmail(
			uniqueEmail("no-local-user"),
		);

		await app.expectRefused(
			await app.post("/sign-in/email", { email, password }),
			401,
			"Invalid email or password",
		);
		expect(await app.context.internalAdapter.findUserByEmail(email)).toBeNull();
	});

	it("signs in an existing user under disableSignUp", async () => {
		const app = await startAuth(override, {
			emailAndPassword: { enabled: true, disableSignUp: true },
		});
		const { email, password, uid } = await signUpWithEmail(
			uniqueEmail("existing-user"),
		);
		await adminAuth.updateUser(uid, { emailVerified: true });
		// createUser's second parameter differs across Better Auth versions.
		await (
			app.context.internalAdapter.createUser as (
				user: Record<string, unknown>,
			) => Promise<unknown>
		)({ email, name: "Existing User", emailVerified: true });

		await app.expectSignedIn(
			await app.post("/sign-in/email", { email, password }),
			uid,
		);
	});

	it("refuses an unverified email's sign-in under requireEmailVerification", async () => {
		const app = await startAuth(override, {
			emailAndPassword: { enabled: true, requireEmailVerification: true },
		});
		const { email, password } = await signUpWithEmail(
			uniqueEmail("unverified"),
		);

		await app.expectRefused(
			await app.post("/sign-in/email", { email, password }),
			403,
			"Email not verified",
		);
		expect(await app.sessionsOf(email)).toEqual([]);
	});

	it("signs in a verified email under requireEmailVerification", async () => {
		const app = await startAuth(override, {
			emailAndPassword: { enabled: true, requireEmailVerification: true },
		});
		const { email, password, uid } = await signUpWithEmail(
			uniqueEmail("verified"),
		);
		await adminAuth.updateUser(uid, { emailVerified: true });

		await app.expectSignedIn(
			await app.post("/sign-in/email", { email, password }),
			uid,
		);
	});

	it("signs up without a session or a verification email under requireEmailVerification", async () => {
		const sendVerificationEmail = vi.fn();
		const app = await startAuth(override, {
			emailAndPassword: { enabled: true, requireEmailVerification: true },
			emailVerification: { sendOnSignUp: true, sendVerificationEmail },
		});
		const email = uniqueEmail("sign-up-unverified");

		const res = await app.post("/sign-up/email", {
			email,
			password: "override-password",
			name: "New User",
		});
		const text = await res.text();
		expect(res.status, text).toBe(200);
		expect(JSON.parse(text)).toMatchObject({ user: { email }, session: null });
		expect(
			res.headers
				.getSetCookie()
				.filter((cookie) => cookie.startsWith(SESSION_COOKIE)),
		).toEqual([]);
		expect(await firebaseHasUser(email)).toBe(true);
		expect(await app.sessionsOf(email)).toEqual([]);
		// Neither Better Auth's nor Firebase's verification email goes out.
		expect(sendVerificationEmail).not.toHaveBeenCalled();
		await expect(oobCodeFor(email, "VERIFY_EMAIL")).rejects.toThrow(
			/no VERIFY_EMAIL code/,
		);
	});

	it("signs in under requireEmailVerification after Better Auth's own email verification", async () => {
		const sendVerificationEmail = vi.fn();
		const app = await startAuth(override, {
			emailAndPassword: { enabled: true, requireEmailVerification: true },
			emailVerification: { sendVerificationEmail },
		});
		const { email, password, uid } = await signUpWithEmail(
			uniqueEmail("better-auth-verified"),
		);
		// Firebase hasn't verified the address, so the first sign-in is refused.
		await app.expectRefused(
			await app.post("/sign-in/email", { email, password }),
			403,
			"Email not verified",
		);

		// The app asks Better Auth to email a link, and the user opens it.
		const sent = await app.post("/send-verification-email", { email });
		expect(sent.status, await sent.clone().text()).toBe(200);
		const token = sendVerificationEmail.mock.calls[0]?.[0]?.token as string;
		const verified = await app.auth.handler(
			new Request(
				`http://localhost:3000/api/auth/verify-email?token=${encodeURIComponent(token)}`,
			),
		);
		expect(verified.status, await verified.clone().text()).toBe(200);

		const { user } = await app.expectSignedIn(
			await app.post("/sign-in/email", { email, password }),
			uid,
		);
		// The token's email_verified: false doesn't undo Better Auth's check.
		expect(user.emailVerified).toBe(true);
	});

	it("refuses sign-in under requireEmailVerification when the Firebase email changed to an unverified one", async () => {
		const app = await startAuth(override, {
			emailAndPassword: { enabled: true, requireEmailVerification: true },
		});
		const { email, password, uid } = await signUpWithEmail(
			uniqueEmail("verified-before"),
		);
		await adminAuth.updateUser(uid, { emailVerified: true });
		await app.expectSignedIn(
			await app.post("/sign-in/email", { email, password }),
			uid,
		);
		// The Better Auth user keeps its verified address; the new one isn't.
		const changed = uniqueEmail("changed-unverified");
		await adminAuth.updateUser(uid, { email: changed, emailVerified: false });
		const sessionsBefore = (await app.sessionsOf(email)).length;

		await app.expectRefused(
			await app.post("/sign-in/email", { email: changed, password }),
			403,
			"Email not verified",
		);
		expect(await app.sessionsOf(email)).toHaveLength(sessionsBefore);
	});

	it("signs up without a session under autoSignIn: false", async () => {
		const app = await startAuth(override, {
			emailAndPassword: { enabled: true, autoSignIn: false },
		});
		const email = uniqueEmail("no-auto-sign-in");

		const res = await app.post("/sign-up/email", {
			email,
			password: "override-password",
			name: "New User",
		});
		const text = await res.text();
		expect(res.status, text).toBe(200);
		expect(JSON.parse(text)).toMatchObject({ user: { email }, session: null });
		expect(
			res.headers
				.getSetCookie()
				.filter((cookie) => cookie.startsWith(SESSION_COOKIE)),
		).toEqual([]);
		expect(await firebaseHasUser(email)).toBe(true);
		expect(await app.sessionsOf(email)).toEqual([]);
	});

	it("leaves the plugin's own /firebase-auth endpoints outside these rules, and serverSideOnly closes them", async () => {
		const rules = {
			emailAndPassword: { enabled: true, requireEmailVerification: true },
		};
		const { idToken, uid } = await signUpWithEmail(uniqueEmail("own-endpoint"));

		const open = await startAuth(override, rules);
		await open.expectSignedIn(
			await open.post("/firebase-auth/sign-in-with-email", { idToken }),
			uid,
		);

		const closed = await startAuth(
			{ ...override, serverSideOnly: true },
			rules,
		);
		const res = await closed.post("/firebase-auth/sign-in-with-email", {
			idToken,
		});
		expect(res.status).toBe(404);
	});

	/**
	 * The cookies a browser keeps after applying these Set-Cookie headers in
	 * order, as a cookie header.
	 */
	const cookiesKept = (setCookies: string[]) => {
		const jar = new Map<string, string>();
		for (const header of setCookies) {
			const [pair = "", ...attributes] = header.split(";");
			const name = pair.slice(0, pair.indexOf("=")).trim();
			const value = pair.slice(pair.indexOf("=") + 1);
			const expired = attributes.some((attribute) => {
				const [key = "", setting = ""] = attribute.trim().split("=");
				return (
					(key.toLowerCase() === "max-age" && Number(setting) <= 0) ||
					(key.toLowerCase() === "expires" && Date.parse(setting) <= Date.now())
				);
			});
			if (expired || value === "") jar.delete(name);
			else jar.set(name, value);
		}
		return [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
	};

	it("answers a user with two-factor on with the second-factor step, not a session", async () => {
		// The cookie cache adds a session_data cookie that must not outlive the
		// session the second-factor step deletes.
		const app = await startAuth(override, {
			plugins: [twoFactor()],
			session: { cookieCache: { enabled: true } },
		});
		const { email, password, uid } = await signUpWithEmail(
			uniqueEmail("two-factor"),
		);
		const first = await app.expectSignedIn(
			await app.post("/sign-in/email", { email, password }),
			uid,
		);
		await app.context.internalAdapter.updateUser(first.userId, {
			twoFactorEnabled: true,
		});
		const sessionsBefore = (await app.sessionsOf(email)).length;

		const res = await app.post("/sign-in/email", { email, password });
		const text = await res.text();
		expect(res.status, text).toBe(200);
		expect(JSON.parse(text)).toMatchObject({ twoFactorRedirect: true });
		expect(await app.sessionsOf(email)).toHaveLength(sessionsBefore);
		// What a browser keeps from this response opens no session.
		const kept = cookiesKept(res.headers.getSetCookie());
		expect(kept).toMatch(/two_factor=/);
		expect(await app.getSession(kept)).toBeNull();
	});

	it.each(["/sign-up/email", "/sign-in/email"])(
		"refuses a cross-site form post to %s",
		async (path) => {
			const app = await startAuth(override, withOriginChecks);
			// Sign-in needs an existing user, signed in once from the app's own
			// origin; sign-up must not create one.
			const email = uniqueEmail("cross-site");
			const password = "override-password";
			if (path === "/sign-in/email") {
				const { uid } = await signUpWithEmail(email, password);
				await app.expectSignedIn(
					await app.post("/sign-in/email", { email, password }),
					uid,
				);
			}
			const sessionsBefore = (await app.sessionsOf(email)).length;

			const res = await app.postForm(
				path,
				{ email, password, name: "Cross Site" },
				{
					origin: "https://attacker.example",
					"sec-fetch-site": "cross-site",
					"sec-fetch-mode": "navigate",
					"sec-fetch-dest": "document",
				},
			);
			expect(res.status, await res.clone().text()).toBe(403);
			expect(
				res.headers
					.getSetCookie()
					.filter((cookie) => cookie.startsWith(SESSION_COOKIE)),
			).toEqual([]);
			expect(await app.sessionsOf(email)).toHaveLength(sessionsBefore);
			if (path === "/sign-up/email") {
				expect(await firebaseHasUser(email)).toBe(false);
			}
		},
	);

	it("signs in from a same-origin form post", async () => {
		const app = await startAuth(override, withOriginChecks);
		const { email, password, uid } = await signUpWithEmail(
			uniqueEmail("same-origin-form"),
		);

		await app.expectSignedIn(
			await app.postForm(
				"/sign-in/email",
				{ email, password },
				{
					origin: "http://localhost:3000",
					"sec-fetch-site": "same-origin",
					"sec-fetch-mode": "navigate",
					"sec-fetch-dest": "document",
				},
			),
			uid,
		);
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

	it("refuses a disabled user's token with a fixed 401", async () => {
		// As with revocation, firebase-admin checks for a disabled user against
		// the emulator even without checkRevoked.
		const app = await startAuth();
		const google = await signInWithGoogle(uniqueEmail("disabled-user"));
		await adminAuth.updateUser(google.uid, { disabled: true });

		await app.expectRefused(
			await app.post("/firebase-auth/sign-in-with-google", {
				idToken: google.idToken,
			}),
			401,
			"Firebase token verification failed",
		);
		expect(app.logs.join("\n")).toContain("auth/user-disabled");
		expect(await app.firebaseAccounts(google.uid)).toEqual([]);
	});

	it("checks a tenant's token only with an Admin instance scoped to that tenant", async () => {
		const tenant = await adminAuth.tenantManager().createTenant({
			displayName: "plugin-test",
			emailSignInConfig: { enabled: true, passwordRequired: true },
		});
		const res = await fetch(
			`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=${firebaseConfig.apiKey}`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					email: uniqueEmail("tenant-user"),
					password: "tenant-user-password",
					returnSecureToken: true,
					tenantId: tenant.tenantId,
				}),
			},
		);
		expect(res.status).toBe(200);
		const { idToken, localId } = (await res.json()) as {
			idToken: string;
			localId: string;
		};

		// A project-level instance would look the tenant's user up among the
		// project's users, so the plugin refuses before Firebase does.
		const projectLevel = await startAuth();
		await projectLevel.expectRefused(
			await projectLevel.post("/firebase-auth/sign-in-with-email", { idToken }),
			401,
			"Firebase token verification failed",
		);
		expect(projectLevel.logs.join("\n")).toContain(
			"Pass a Firebase Admin instance scoped to the token's tenant",
		);
		expect(await projectLevel.firebaseAccounts(localId)).toEqual([]);

		const tenantScoped = await startAuth({
			firebaseAdminAuth: adminAuth
				.tenantManager()
				.authForTenant(tenant.tenantId) as unknown as Auth,
		});
		await tenantScoped.expectSignedIn(
			await tenantScoped.post("/firebase-auth/sign-in-with-email", { idToken }),
			localId,
		);
	});
});
