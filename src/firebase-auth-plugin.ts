import type {
	Account,
	BetterAuthPlugin,
	GenericEndpointContext,
	User,
} from "better-auth";
import {
	APIError,
	createAuthEndpoint,
	createAuthMiddleware,
	formCsrfMiddleware,
} from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import type { FirebaseOptions } from "firebase/app";
import { getAuth } from "firebase-admin/auth";
import type { AuthResponse, FirebaseAuthPluginOptions } from "./types.js";

/**
 * Issuer stored on Firebase-linked `account` rows.
 *
 * Better Auth 1.7.0 – 1.7.2 identify accounts by the `(issuer, accountId)`
 * pair and require `issuer` on every row. Firebase is not a configured OIDC
 * provider in Better Auth, so the plugin uses the synthetic issuer Better Auth
 * derives for OAuth providers without one (`createOAuthAccountIssuer("firebase")`).
 * 1.5 – 1.6 and 1.7.3+ key accounts by `(providerId, accountId)` and have no
 * `issuer` field, so the plugin writes it only on 1.7.0 – 1.7.2.
 *
 * When upgrading an existing database to Better Auth 1.7.0 – 1.7.2, backfill
 * this value on rows where `providerId = 'firebase'` before making `issuer`
 * NOT NULL.
 */
export const FIREBASE_ACCOUNT_ISSUER = "local:oauth:firebase";

const FIREBASE_PROVIDER_ID = "firebase";

/** ICU's root collation at base level: case, accents and ignorables don't count. */
const baseCollator = new Intl.Collator("und", { sensitivity: "base" });

/**
 * Characters that older UCA collations (utf8mb4_unicode_ci, unicode_520_ci)
 * ignore but newer UCA versions and ICU give a weight.
 */
const OLD_UCA_IGNORABLE = new RegExp(
	`[${String.fromCharCode(0x06de, 0x108d)}]`,
	"g",
);

/** A trailing character that PAD SPACE collations drop or ICU ignores. */
const isTrailingPadding = (char: string): boolean =>
	/\p{Zs}/u.test(char) || baseCollator.compare(char, "") === 0;

/**
 * Whether a database collation that ignores case and accents could find
 * `value` equal to `target`. ICU's root collation at base level stands in for
 * the Unicode Collation Algorithm that MySQL's and MariaDB's unicode, 0900 and
 * uca1400 collations and Postgres ICU collations use. On top of that, the
 * characters older UCA versions ignore, trailing spaces or ignorables that PAD
 * SPACE collations drop, and utf8mb4_general_ci's folds of ı to i and ß to s
 * don't count either. Punctuation and leading spaces do. Checked against every
 * assigned code point on MariaDB's utf8mb4 general, unicode, unicode_520 and
 * 0900 collations.
 */
const collatesEqual = (value: string, target: string): boolean => {
	const chars = [...value.replace(OLD_UCA_IGNORABLE, "")];
	let end = chars.length;
	while (end > 0 && isTrailingPadding(chars[end - 1] ?? "")) end--;
	const comparable = chars.slice(0, end).join("");
	return (
		baseCollator.compare(comparable, target) === 0 ||
		baseCollator.compare(
			comparable.replace(/ı/g, "i").replace(/ß/g, "s"),
			target,
		) === 0
	);
};

/** XML text with character references and predefined entities decoded. */
const decodeXmlReferences = (xml: string): string =>
	xml.replace(
		/&(#x[0-9a-f]+|#[0-9]+|amp|lt|gt|quot|apos);/gi,
		(entity, name: string) => {
			const ref = name.toLowerCase();
			const code = ref.startsWith("#x")
				? Number.parseInt(ref.slice(2), 16)
				: ref.startsWith("#")
					? Number.parseInt(ref.slice(1), 10)
					: undefined;
			if (code !== undefined) {
				return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
			}
			return (
				{ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[ref] ?? entity
			);
		},
	);

/** The entityID attributes of SAML metadata, as an XML parser reads them. */
const entityIdsInMetadata = (xml: string): string[] =>
	[...xml.matchAll(/\bentityID\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)].map((match) =>
		decodeXmlReferences((match[1] ?? match[2] ?? "").replace(/[\t\n\r]/g, " ")),
	);

/** ASCII tab, line feed and carriage return. */
const TAB_OR_LINE_BREAK = new RegExp(
	`[${String.fromCharCode(0x09, 0x0a, 0x0d)}]`,
	"g",
);

/**
 * The forms `@better-auth/sso` can store a value in: as sent; trimmed with
 * tabs and line breaks removed, as zod's `url()` stores an issuer; and with
 * tabs and line breaks read as spaces, as samlify reads a SAML entity ID.
 */
const storedForms = (value: string): string[] => [
	value,
	value.trim().replace(TAB_OR_LINE_BREAK, ""),
	value.replace(TAB_OR_LINE_BREAK, " "),
];

/**
 * Whether a request to `@better-auth/sso` or `@better-auth/scim` would give a
 * provider this plugin's account key: providerId "firebase", or on Better Auth
 * 1.7.0 – 1.7.2 issuer "local:oauth:firebase" (an OIDC issuer or SAML IdP
 * entity ID), compared the way database collations would in any form the
 * value can be stored in.
 */
const claimsFirebaseAccountKey = (body: unknown): boolean => {
	const { providerId, issuer, samlConfig } = (body ?? {}) as {
		providerId?: unknown;
		issuer?: unknown;
		samlConfig?: { idpMetadata?: { entityID?: unknown; metadata?: unknown } };
	};
	const idpMetadata = samlConfig?.idpMetadata;
	const issuers = [
		issuer,
		idpMetadata?.entityID,
		...(typeof idpMetadata?.metadata === "string"
			? entityIdsInMetadata(idpMetadata.metadata)
			: []),
	];
	const claims = (value: unknown, key: string): boolean =>
		typeof value === "string" &&
		storedForms(value).some((form) => collatesEqual(form, key));
	return (
		claims(providerId, FIREBASE_PROVIDER_ID) ||
		issuers.some((value) => claims(value, FIREBASE_ACCOUNT_ISSUER))
	);
};

/**
 * Whether the configured Better Auth version keys accounts by
 * `(issuer, accountId)`. Only 1.7.0 – 1.7.2 declare `account.issuer`;
 * 1.5 – 1.6 and 1.7.3+ key accounts by `(providerId, accountId)`.
 */
const accountsKeyedByIssuer = (tables?: {
	account?: { fields?: Record<string, unknown> };
}): boolean => Boolean(tables?.account?.fields?.issuer);

type DecodedToken = {
	uid: string;
	email?: string | null;
	name?: string | null;
	picture?: string | null;
	email_verified?: boolean;
	phone_number?: string | null;
	exp?: number;
	aud?: string;
	iss?: string;
	firebase?: { tenant?: string };
};

type InternalAdapter = GenericEndpointContext["context"]["internalAdapter"];

/** `internalAdapter` surface of Better Auth 1.5 – 1.6 (removed in 1.7). */
type LegacyInternalAdapter = {
	findOAuthUser: (
		email: string,
		accountId: string,
		providerId: string,
	) => Promise<{
		user: User;
		linkedAccount: Pick<Account, "id" | "userId"> | null;
	} | null>;
	findAccountByProviderId: (
		accountId: string,
		providerId: string,
	) => Promise<Pick<Account, "id"> | null>;
};

/**
 * `findAccountOwnerByKey` of Better Auth 1.7.0 – 1.7.2, which key accounts by
 * `(issuer, accountId)`; 1.7.3 went back to `(providerId, accountId)`.
 */
type IssuerKeyedInternalAdapter = {
	findAccountOwnerByKey: (key: {
		issuer: string;
		accountId: string;
	}) => ReturnType<InternalAdapter["findAccountOwnerByKey"]>;
};

/**
 * Find the Better Auth user linked to a Firebase UID.
 *
 * Better Auth 1.7 replaced `findOAuthUser` with `findAccountOwnerByKey`, keyed
 * by `(issuer, accountId)` on 1.7.0 – 1.7.2 and by `(providerId, accountId)`
 * from 1.7.3, as on 1.5 – 1.6. Feature detection keeps a single build working
 * across all three.
 */
const findFirebaseAccountOwner = async (
	internalAdapter: InternalAdapter,
	decodedToken: DecodedToken,
	keyedByIssuer: boolean,
): Promise<{ user: User | null; account: Pick<Account, "id"> | null }> => {
	if ("findAccountOwnerByKey" in internalAdapter) {
		const owner = keyedByIssuer
			? await (
					internalAdapter as unknown as IssuerKeyedInternalAdapter
				).findAccountOwnerByKey({
					issuer: FIREBASE_ACCOUNT_ISSUER,
					accountId: decodedToken.uid,
				})
			: await internalAdapter.findAccountOwnerByKey({
					providerId: FIREBASE_PROVIDER_ID,
					accountId: decodedToken.uid,
				});
		return {
			user: owner?.kind === "owned" ? owner.user : null,
			account: owner?.account ?? null,
		};
	}

	const legacy = await (
		internalAdapter as unknown as LegacyInternalAdapter
	).findOAuthUser(
		decodedToken.email || "",
		decodedToken.uid,
		FIREBASE_PROVIDER_ID,
	);
	if (!legacy) {
		// findOAuthUser also returns nothing for a UID whose row is orphaned when
		// no user has the email. Re-parent that row, as Better Auth 1.7 does,
		// instead of linking a second one that 1.7.3+ would refuse.
		return {
			user: null,
			account: await (
				internalAdapter as unknown as LegacyInternalAdapter
			).findAccountByProviderId(decodedToken.uid, FIREBASE_PROVIDER_ID),
		};
	}
	// findOAuthUser also returns a user matched only by email: with no account
	// for the UID, or with an orphaned one. That user counts as linked only when
	// it owns the account, or owns another row for the same UID: a user deleted
	// without cascading (e.g. on Firestore) leaves its row, and the UID's next
	// sign-in adds a new user with a second row. Any other email match goes
	// through createOrUpdateUser's verified-email check.
	const owned =
		legacy.linkedAccount?.userId === legacy.user.id ||
		(legacy.linkedAccount !== null &&
			(
				await (internalAdapter as InternalAdapter).findAccounts(legacy.user.id)
			).some(
				(account) =>
					account.providerId === FIREBASE_PROVIDER_ID &&
					account.accountId === decodedToken.uid,
			));
	return {
		user: owned ? legacy.user : null,
		account: legacy.linkedAccount,
	};
};

/**
 * Firebase Admin's user lookup, used to tell whether a Firebase user still
 * exists. An instance scoped to an Identity Platform tenant has `tenantId`.
 */
type FirebaseUserLookup = {
	getUser: (uid: string) => Promise<unknown>;
	tenantId?: string | null;
};

/** Decode a Firebase ID token's payload without verifying it. */
const decodeIdTokenClaims = (
	idToken: string | null | undefined,
): Record<string, unknown> | undefined => {
	try {
		const payload = idToken?.split(".")[1];
		const claims: unknown = payload
			? JSON.parse(Buffer.from(payload, "base64url").toString("utf8"))
			: undefined;
		return claims !== null && typeof claims === "object"
			? (claims as Record<string, unknown>)
			: undefined;
	} catch {
		return undefined;
	}
};

/**
 * Whether a user matched only by a phone sign-in's fallback email is that phone
 * number's own earlier account, e.g. after its Firebase user was deleted and the
 * number signed up again under a new UID. Nobody can verify a fallback email,
 * so the phone number has to tie the two together. Every account on the user
 * must be a Firebase account whose stored ID token is this project's token for
 * that UID and carried the same number, and whose Firebase user no longer
 * exists. A password account, a token for another project, UID or number, or
 * a Firebase user that still exists could belong to whoever registered the
 * address first.
 */
const isEarlierAccountOfPhoneNumber = async (
	internalAdapter: InternalAdapter,
	firebaseAdminAuth: FirebaseUserLookup,
	userId: string,
	decodedToken: DecodedToken,
): Promise<boolean> => {
	const tenant = decodedToken.firebase?.tenant ?? null;
	if (
		!decodedToken.phone_number ||
		!decodedToken.aud ||
		!decodedToken.iss ||
		// getUser only sees the users of the tenant (or project) it's scoped to.
		tenant !== (firebaseAdminAuth.tenantId ?? null)
	) {
		return false;
	}
	const accounts = await internalAdapter.findAccounts(userId);
	const isEarlierTokenOfNumber = (account: Account) => {
		// These tokens were verified when stored and may have expired since.
		const claims = decodeIdTokenClaims(account.idToken);
		return (
			account.providerId === FIREBASE_PROVIDER_ID &&
			claims?.sub === account.accountId &&
			claims.aud === decodedToken.aud &&
			claims.iss === decodedToken.iss &&
			claims.phone_number === decodedToken.phone_number &&
			((claims.firebase as { tenant?: unknown } | undefined)?.tenant ??
				null) === tenant
		);
	};
	if (accounts.length === 0 || !accounts.every(isEarlierTokenOfNumber)) {
		return false;
	}
	for (const account of accounts) {
		try {
			await firebaseAdminAuth.getUser(account.accountId);
			// Still exists, so it's someone's current Firebase user, not a past one.
			return false;
		} catch (error) {
			if (
				(error as { code?: unknown } | null)?.code !== "auth/user-not-found"
			) {
				return false;
			}
		}
	}
	return true;
};

/**
 * Finds or creates the Better Auth user for a verified Firebase token and
 * links the token's Firebase account to it. Creates no session.
 */
const linkFirebaseUser = async (
	ctx: GenericEndpointContext,
	decodedToken: DecodedToken,
	idToken: string,
	// Set by sign-in-with-phone when `decodedToken.email` came from
	// `getPhoneUserFallbackEmail` because the token carried no email.
	phoneFallbackEmail?: { firebaseAdminAuth: FirebaseUserLookup },
	// false: refuse instead of creating a Better Auth user, as Better Auth's
	// own /sign-in/email does for an email without one.
	allowNewUser = true,
): Promise<User> => {
	const { internalAdapter } = ctx.context;
	const keyedByIssuer = accountsKeyedByIssuer(ctx.context.tables);

	const { user: linkedUser, account: existingAccount } =
		await findFirebaseAccountOwner(
			internalAdapter,
			decodedToken,
			keyedByIssuer,
		);
	let user = linkedUser;

	if (!user && decodedToken.email) {
		const found = await internalAdapter.findUserByEmail(decodedToken.email);
		if (found?.user) {
			// A fallback email can't be verified, but the phone number can show the
			// match is that number's own earlier account.
			const provenByPhoneNumber =
				phoneFallbackEmail !== undefined &&
				(await isEarlierAccountOfPhoneNumber(
					internalAdapter,
					phoneFallbackEmail.firebaseAdminAuth,
					found.user.id,
					decodedToken,
				));
			// SECURITY: never attach a Firebase identity to an existing account
			// unless the token proves control of the email. Firebase ID tokens can
			// be minted for ANY address via the public Identity Toolkit signUp
			// (email_verified=false); matching one onto an existing user and then
			// linkAccount()+createSession() below is an account-takeover primitive,
			// and it also bypasses Better Auth's own account-linking verification.
			if (!provenByPhoneNumber && decodedToken.email_verified !== true) {
				throw new APIError("UNAUTHORIZED", {
					message:
						"Verify your email address before signing in with this method.",
				});
			}
			// The existing user must have proven the address too. Otherwise whoever
			// registered it first, e.g. with an unverified token, keeps access to the
			// account the real owner is linked into (pre-account hijacking). Same
			// default and opt-out as Better Auth's own account linking.
			const requireLocalEmailVerified =
				ctx.context.options?.account?.accountLinking
					?.requireLocalEmailVerified ?? true;
			if (
				!provenByPhoneNumber &&
				requireLocalEmailVerified &&
				!found.user.emailVerified
			) {
				throw new APIError("UNAUTHORIZED", {
					message:
						"Verify the email address of the existing account before signing in with this method.",
				});
			}
			if (provenByPhoneNumber) {
				// The number can have changed hands since that account last signed in:
				// end the sessions its earlier Firebase users opened.
				const sessions = await internalAdapter.listSessions(found.user.id);
				if (sessions.length > 0) {
					await internalAdapter.deleteSessions(sessions.map((s) => s.token));
				}
			}
			user = found.user;
		}
	}

	if (!user && !allowNewUser) {
		throw new APIError("UNAUTHORIZED", {
			code: "INVALID_EMAIL_OR_PASSWORD",
			message: "Invalid email or password",
		});
	}

	if (!user) {
		user = await internalAdapter.createUser(
			{
				email: decodedToken.email || "",
				name: decodedToken.name || "",
				image: decodedToken.picture || undefined,
				emailVerified: decodedToken.email_verified || false,
			},
			// Provisioning source for `user.validateUserInfo` (Better Auth >= 1.7);
			// ignored by older versions.
			{
				method: "oauth",
				oauth: { providerId: FIREBASE_PROVIDER_ID, profile: decodedToken },
			},
		);
	} else {
		// Only a token for the stored address may verify it: a Firebase account
		// whose email changed must not mark the old address as verified. A
		// token never unverifies it either: Better Auth's own email
		// verification proves the address as well.
		const emailVerified =
			decodedToken.email?.toLowerCase() === user.email?.toLowerCase()
				? decodedToken.email_verified === true || user.emailVerified
				: user.emailVerified;
		if (emailVerified && !user.emailVerified) {
			// First proof that this user owns the address: end sessions opened
			// before it, e.g. by whoever registered it unverified. Firebase likewise
			// removes an unverified sign-in method from the user and invalidates its
			// own sessions once the address is proven; the plugin's would survive.
			const sessions = await internalAdapter.listSessions(user.id);
			if (sessions.length > 0) {
				await internalAdapter.deleteSessions(sessions.map((s) => s.token));
			}
		}
		user = await internalAdapter.updateUser(user.id, {
			name: decodedToken.name || user.name,
			image: decodedToken.picture || user.image,
			emailVerified,
		});
	}

	if (!existingAccount) {
		await internalAdapter.linkAccount({
			providerId: FIREBASE_PROVIDER_ID,
			// Only Better Auth 1.7.0 – 1.7.2 have (and require) account.issuer.
			...(keyedByIssuer && { issuer: FIREBASE_ACCOUNT_ISSUER }),
			accountId: decodedToken.uid,
			userId: user.id,
			idToken,
			accessTokenExpiresAt: decodedToken.exp
				? new Date(decodedToken.exp * 1000)
				: undefined,
		});
	} else {
		await internalAdapter.updateAccount(existingAccount.id, {
			// Re-parent the row when its user was deleted (an "orphaned" account):
			// without this it would keep pointing at the dead user id forever. For
			// an owned account this writes the same value back.
			userId: user.id,
			idToken,
			accessTokenExpiresAt: decodedToken.exp
				? new Date(decodedToken.exp * 1000)
				: undefined,
		});
	}

	return user;
};

/** The user as the plugin's sign-in responses show it. */
const userOutput = (user: User): AuthResponse["user"] => ({
	id: user.id,
	email: user.email,
	name: user.name,
	image: user.image || null,
});

/** Creates a session for `user`, sets its cookie, and returns the sign-in response. */
const startSession = async (
	ctx: GenericEndpointContext,
	user: User,
	sessionExpiresInDays: number,
): Promise<AuthResponse> => {
	const session = await ctx.context.internalAdapter.createSession(
		user.id,
		undefined,
		{
			expiresAt: new Date(
				Date.now() + 1000 * 60 * 60 * 24 * sessionExpiresInDays,
			),
		},
	);

	await setSessionCookie(ctx, { session, user });

	return {
		user: userOutput(user),
		session: {
			id: session.id,
			expiresAt: session.expiresAt,
			token: session.token,
		},
	};
};

export const createOrUpdateUser = async (
	ctx: GenericEndpointContext,
	decodedToken: DecodedToken,
	idToken: string,
	sessionExpiresInDays: number = 7,
	// Set by sign-in-with-phone when `decodedToken.email` came from
	// `getPhoneUserFallbackEmail` because the token carried no email.
	phoneFallbackEmail?: { firebaseAdminAuth: FirebaseUserLookup },
): Promise<AuthResponse> =>
	startSession(
		ctx,
		await linkFirebaseUser(ctx, decodedToken, idToken, phoneFallbackEmail),
		sessionExpiresInDays,
	);

/**
 * `firebase` is an optional peer dependency, so package managers don't
 * install it. The error for a failed import of it names the package. Node,
 * webpack and Vite each report a missing package differently (Vite's stub
 * throws an Error without a code), so this wraps every failure.
 */
const firebaseLoadError = (error: unknown): Error =>
	new Error(
		"[better-auth-firebase-auth] firebaseConfig is set, so the plugin needs the `firebase` package for server-side sign-in, password reset and overrideEmailPasswordFlow, but it failed to load. Install it in the app that runs the server (npm install firebase); the cause says why it failed.",
		{ cause: error },
	);

const getFirebaseApp = async (
	firebaseConfig: FirebaseOptions,
): Promise<any> => {
	// In a try, bundlers treat the import as optional, as package.json does,
	// instead of failing the build of a server that never sets firebaseConfig.
	let firebaseApp: typeof import("firebase/app");
	try {
		firebaseApp = await import("firebase/app");
	} catch (error) {
		throw firebaseLoadError(error);
	}
	const apps = firebaseApp.getApps();
	return apps.length === 0
		? firebaseApp.initializeApp(firebaseConfig, "better-auth-firebase")
		: apps[0];
};

/**
 * A server that uses `firebase` but can't load it would start and then fail
 * every request that needs it, so it fails startup instead.
 */
const assertFirebaseInstalled = async (): Promise<void> => {
	try {
		await import("firebase/app");
		await import("firebase/auth");
	} catch (error) {
		throw firebaseLoadError(error);
	}
};

/**
 * Firebase's errors for a password reset email that are the same for every
 * address, so an error response to them can't tell whether an address has an
 * account: a malformed email, a network failure and configuration problems.
 */
const ADDRESS_INDEPENDENT_RESET_ERRORS = new Set([
	"auth/invalid-email",
	"auth/network-request-failed",
	"auth/invalid-api-key",
	"auth/api-key-not-valid.-please-pass-a-valid-api-key.",
	"auth/operation-not-allowed",
	"auth/invalid-continue-uri",
	"auth/unauthorized-continue-uri",
	"auth/missing-continue-uri",
]);

/**
 * What gets logged of a Firebase error: its name, code and message, not the
 * error itself. A Firebase SDK error's `customData` can hold the pending MFA
 * credential of a sign-in that needs a second factor, and printed inside an
 * object, line breaks in the message, which a token's claims can carry, are
 * escaped instead of starting new log lines.
 */
const firebaseErrorForLog = (error: Error) => ({
	name: error.name,
	code: (error as { code?: unknown }).code,
	message: error.message,
});

/**
 * The error to throw when a Firebase call fails: an APIError with a fixed
 * message, after logging what failed. Firebase's own message can name the
 * project, describe the server's configuration or network, or tell whether
 * an email has an account, so it never reaches the response. `messages` can
 * give a Firebase error code its own fixed message. A thrown value that isn't
 * an Error is returned as it is.
 */
const firebaseAPIError = (
	ctx: { context: Pick<GenericEndpointContext["context"], "logger"> },
	error: unknown,
	status: "BAD_REQUEST" | "UNAUTHORIZED",
	message: string,
	messages: Record<string, string> = {},
): unknown => {
	if (!(error instanceof Error)) {
		return error;
	}
	ctx.context.logger.error(
		`[better-auth-firebase-auth] ${message}`,
		firebaseErrorForLog(error),
	);
	const code = (error as { code?: unknown }).code;
	return new APIError(status, {
		message:
			typeof code === "string" && Object.hasOwn(messages, code)
				? messages[code]
				: message,
	});
};

/** Fixed messages for Firebase's refusals of a new password. */
const NEW_PASSWORD_MESSAGES = {
	"auth/weak-password": "Password does not meet the requirements",
	"auth/password-does-not-meet-requirements":
		"Password does not meet the requirements",
};

export const firebaseAuthPlugin = (
	options: FirebaseAuthPluginOptions = {},
): BetterAuthPlugin => {
	const {
		useClientSideTokens = true,
		overrideEmailPasswordFlow = false,
		serverSideOnly = false,
		firebaseAdminAuth,
		firebaseConfig,
		sessionExpiresInDays = 7,
		checkRevoked = true,
		migrationChecks = true,
		passwordResetUrl,
		getPhoneUserFallbackEmail = ({ uid }) => `${uid}@firebase.local`,
	} = options;

	const adminAuth: FirebaseUserLookup &
		Pick<ReturnType<typeof getAuth>, "verifyIdToken"> =
		firebaseAdminAuth || getAuth();

	const assertRevocationTenantScope = (tenant: unknown) => {
		if ((tenant ?? null) !== (adminAuth.tenantId ?? null)) {
			throw new Error(
				"Firebase Admin cannot check revocation for a token outside its tenant scope. Pass a Firebase Admin instance scoped to the token's tenant or set checkRevoked: false.",
			);
		}
	};

	const verifyFirebaseIdToken = async (
		ctx: Pick<GenericEndpointContext, "context">,
		idToken: string,
		checkRevocation: boolean,
	): Promise<DecodedToken> => {
		try {
			// Use unverified claims only to refuse a token before Firebase Admin
			// looks up its user in the wrong project-level or tenant user store.
			const claims = checkRevocation ? decodeIdTokenClaims(idToken) : undefined;
			if (claims) {
				const firebase = claims.firebase as { tenant?: unknown } | undefined;
				assertRevocationTenantScope(firebase?.tenant);
			}
			const decodedToken = await adminAuth.verifyIdToken(
				idToken,
				checkRevocation,
			);
			if (checkRevocation) {
				assertRevocationTenantScope(decodedToken.firebase?.tenant);
			}
			return decodedToken;
		} catch (error) {
			throw firebaseAPIError(
				ctx,
				error,
				"UNAUTHORIZED",
				"Firebase token verification failed",
			);
		}
	};

	const endpoints: BetterAuthPlugin["endpoints"] = {};

	if (!serverSideOnly) {
		endpoints.signInWithGoogle = createAuthEndpoint(
			"/firebase-auth/sign-in-with-google",
			{
				method: "POST",
			},
			async (ctx) => {
				const { idToken } = ctx.body as { idToken: string };

				if (!idToken) {
					throw new APIError("BAD_REQUEST", {
						message: "idToken is required",
					});
				}

				const decodedToken = await verifyFirebaseIdToken(
					ctx,
					idToken,
					checkRevoked,
				);

				const result = await createOrUpdateUser(
					ctx,
					decodedToken,
					idToken,
					sessionExpiresInDays,
				);
				return ctx.json(result);
			},
		);

		endpoints.signInWithEmail = createAuthEndpoint(
			"/firebase-auth/sign-in-with-email",
			{
				method: "POST",
			},
			async (ctx) => {
				const body = ctx.body as
					| { idToken: string }
					| { email: string; password: string };

				let idToken: string;

				if (useClientSideTokens) {
					if (!("idToken" in body) || !body.idToken) {
						throw new APIError("BAD_REQUEST", {
							message: "idToken is required in client-side mode",
						});
					}
					idToken = body.idToken;
				} else {
					if (!("email" in body) || !("password" in body)) {
						throw new APIError("BAD_REQUEST", {
							message: "email and password are required in server-side mode",
						});
					}

					if (!firebaseConfig) {
						throw new APIError("BAD_REQUEST", {
							message: "firebaseConfig is required for server-side mode",
						});
					}

					try {
						const { getAuth, signInWithEmailAndPassword } = await import(
							"firebase/auth"
						);

						const app = await getFirebaseApp(firebaseConfig);
						const auth = getAuth(app);
						const userCredential = await signInWithEmailAndPassword(
							auth,
							body.email,
							body.password,
						);
						idToken = await userCredential.user.getIdToken();
					} catch (error) {
						throw firebaseAPIError(
							ctx,
							error,
							"UNAUTHORIZED",
							"Firebase authentication failed",
						);
					}
				}

				// Check revocation only for client-supplied tokens. Firebase's
				// password sign-in already refuses disabled users.
				const decodedToken = await verifyFirebaseIdToken(
					ctx,
					idToken,
					useClientSideTokens && checkRevoked,
				);

				const result = await createOrUpdateUser(
					ctx,
					decodedToken,
					idToken,
					sessionExpiresInDays,
				);
				return ctx.json(result);
			},
		);

		endpoints.signInWithPhone = createAuthEndpoint(
			"/firebase-auth/sign-in-with-phone",
			{
				method: "POST",
			},
			async (ctx) => {
				const { idToken } = ctx.body as { idToken: string };

				if (!idToken) {
					throw new APIError("BAD_REQUEST", {
						message: "idToken is required",
					});
				}

				const decodedToken = await verifyFirebaseIdToken(
					ctx,
					idToken,
					checkRevoked,
				);

				if (!decodedToken.phone_number) {
					throw new APIError("BAD_REQUEST", {
						message:
							"Firebase token does not contain a verified phone number. Ensure the token was issued by Firebase Phone Authentication.",
					});
				}

				const resolvedEmail =
					decodedToken.email ||
					getPhoneUserFallbackEmail({
						uid: decodedToken.uid,
						phoneNumber: decodedToken.phone_number,
					});

				const result = await createOrUpdateUser(
					ctx,
					{ ...decodedToken, email: resolvedEmail },
					idToken,
					sessionExpiresInDays,
					decodedToken.email ? undefined : { firebaseAdminAuth: adminAuth },
				);
				return ctx.json(result);
			},
		);

		endpoints.sendPasswordReset = createAuthEndpoint(
			"/firebase-auth/send-password-reset",
			{
				method: "POST",
			},
			async (ctx) => {
				const { email } = ctx.body as { email: string };

				if (!email) {
					throw new APIError("BAD_REQUEST", {
						message: "email is required",
					});
				}

				if (!firebaseConfig) {
					throw new APIError("BAD_REQUEST", {
						message: "firebaseConfig is required for password reset",
					});
				}

				const sent = { success: true, message: "Password reset email sent" };

				try {
					const { getAuth, sendPasswordResetEmail } = await import(
						"firebase/auth"
					);

					const app = await getFirebaseApp(firebaseConfig);
					const auth = getAuth(app);

					// Build actionCodeSettings if passwordResetUrl is provided
					const actionCodeSettings = passwordResetUrl
						? {
								url: passwordResetUrl,
								handleCodeInApp: true,
							}
						: undefined;

					await sendPasswordResetEmail(auth, email, actionCodeSettings);

					return ctx.json(sent);
				} catch (error) {
					// With Firebase's email enumeration protection off, an email without an
					// account fails with auth/user-not-found. Answering it like a sent email,
					// as Firebase does with the protection on, keeps the response from
					// telling whether the address has an account. Other Firebase errors get
					// the same answer, since some, such as throttling or an address Firebase
					// can't send to, happen only to an address that has an account. Only
					// errors that are the same for every address get an error response.
					const code = (error as { code?: unknown } | null)?.code;
					if (
						error instanceof Error &&
						typeof code === "string" &&
						code.startsWith("auth/") &&
						!ADDRESS_INDEPENDENT_RESET_ERRORS.has(code)
					) {
						// An unknown email is routine. Anything else is an error: throttling
						// of the server's own IP, for one, stops every email.
						const level = code === "auth/user-not-found" ? "warn" : "error";
						ctx.context.logger[level](
							"[better-auth-firebase-auth] Password reset email not sent; answered as sent so the response doesn't reveal whether the address has an account",
							firebaseErrorForLog(error),
						);
						return ctx.json(sent);
					}
					throw firebaseAPIError(
						ctx,
						error,
						"BAD_REQUEST",
						"Failed to send password reset email",
					);
				}
			},
		);

		endpoints.confirmPasswordReset = createAuthEndpoint(
			"/firebase-auth/confirm-password-reset",
			{
				method: "POST",
			},
			async (ctx) => {
				const { oobCode, newPassword } = ctx.body as {
					oobCode: string;
					newPassword: string;
				};

				if (!oobCode || !newPassword) {
					throw new APIError("BAD_REQUEST", {
						message: "oobCode and newPassword are required",
					});
				}

				if (!firebaseConfig) {
					throw new APIError("BAD_REQUEST", {
						message: "firebaseConfig is required for password reset",
					});
				}

				try {
					const { getAuth, confirmPasswordReset } = await import(
						"firebase/auth"
					);

					const app = await getFirebaseApp(firebaseConfig);
					const auth = getAuth(app);
					await confirmPasswordReset(auth, oobCode, newPassword);

					return ctx.json({
						success: true,
						message: "Password reset confirmed",
					});
				} catch (error) {
					throw firebaseAPIError(
						ctx,
						error,
						"BAD_REQUEST",
						"Failed to confirm password reset",
						{
							...NEW_PASSWORD_MESSAGES,
							"auth/invalid-action-code": "Invalid or expired reset code",
							"auth/expired-action-code": "Invalid or expired reset code",
							// The code's user was disabled or deleted after it was sent.
							"auth/user-disabled": "Invalid or expired reset code",
							"auth/user-not-found": "Invalid or expired reset code",
						},
					);
				}
			},
		);

		endpoints.verifyPasswordResetCode = createAuthEndpoint(
			"/firebase-auth/verify-password-reset-code",
			{
				method: "POST",
			},
			async (ctx) => {
				const { oobCode } = ctx.body as { oobCode: string };

				if (!oobCode) {
					throw new APIError("BAD_REQUEST", {
						message: "oobCode is required",
					});
				}

				if (!firebaseConfig) {
					throw new APIError("BAD_REQUEST", {
						message:
							"firebaseConfig is required for password reset verification",
					});
				}

				try {
					const { getAuth, verifyPasswordResetCode } = await import(
						"firebase/auth"
					);

					const app = await getFirebaseApp(firebaseConfig);
					const auth = getAuth(app);
					const email = await verifyPasswordResetCode(auth, oobCode);

					return ctx.json({
						valid: true,
						email,
					});
				} catch (error) {
					throw firebaseAPIError(
						ctx,
						error,
						"BAD_REQUEST",
						"Failed to verify password reset code",
						{
							"auth/invalid-action-code": "Invalid or expired reset code",
							"auth/expired-action-code": "Invalid or expired reset code",
							// The code's user was disabled or deleted after it was sent.
							"auth/user-disabled": "Invalid or expired reset code",
							"auth/user-not-found": "Invalid or expired reset code",
						},
					);
				}
			},
		);
	}

	const hooks: BetterAuthPlugin["hooks"] = {
		before: [
			{
				// @better-auth/sso and @better-auth/scim let signed-in users create
				// providers whose accounts share this plugin's account table. One that
				// claims this plugin's account key would sign its logins in to whoever
				// owns a matching Firebase UID, and its stored ID tokens could pass
				// createOrUpdateUser's phone check.
				matcher: (context) =>
					context.path === "/sso/register" ||
					context.path === "/sso/update-provider" ||
					context.path === "/scim/generate-token",
				handler: createAuthMiddleware(async (ctx) => {
					if (claimsFirebaseAccountKey(ctx.body)) {
						throw new APIError("UNPROCESSABLE_ENTITY", {
							message:
								"This providerId or issuer is reserved for Firebase accounts",
						});
					}
				}),
			},
		],
	};

	if (overrideEmailPasswordFlow) {
		if (!firebaseConfig) {
			throw new Error(
				"firebaseConfig is required when overrideEmailPasswordFlow is true",
			);
		}

		const handleEmailAuth = async (
			ctx: GenericEndpointContext,
			isSignUp: boolean,
		) => {
			const { email, password, name } = (ctx.body ?? {}) as {
				email: string;
				password: string;
				name?: string;
			};

			if (!email || !password) {
				throw new APIError("BAD_REQUEST", {
					message: "email and password are required",
				});
			}

			const emailAndPassword = ctx.context.options.emailAndPassword;
			// Better Auth's own sign-up refuses here too; check before Firebase
			// creates a user.
			if (isSignUp && emailAndPassword?.disableSignUp) {
				throw new APIError("BAD_REQUEST", {
					code: "EMAIL_PASSWORD_SIGN_UP_DISABLED",
					message: "Email and password sign up is not enabled",
				});
			}

			let idToken: string;
			let decodedToken: DecodedToken;
			try {
				const {
					getAuth,
					signInWithEmailAndPassword,
					createUserWithEmailAndPassword,
					updateProfile,
				} = await import("firebase/auth");

				const app = await getFirebaseApp(firebaseConfig);
				const auth = getAuth(app);
				let userCredential: Awaited<
					ReturnType<typeof createUserWithEmailAndPassword>
				>;

				if (isSignUp) {
					userCredential = await createUserWithEmailAndPassword(
						auth,
						email,
						password,
					);
					if (name) {
						await updateProfile(userCredential.user, { displayName: name });
					}
				} else {
					userCredential = await signInWithEmailAndPassword(
						auth,
						email,
						password,
					);
				}

				idToken = await userCredential.user.getIdToken();
				// Minted just now, so no revocation check (see signInWithEmail).
				decodedToken = await adminAuth.verifyIdToken(idToken);
			} catch (error) {
				throw firebaseAPIError(
					ctx,
					error,
					"UNAUTHORIZED",
					"Firebase authentication failed",
					// Sign-up can't hide whether an email is taken, so it still tells
					// callers that, and that Firebase refused the password.
					isSignUp
						? {
								...NEW_PASSWORD_MESSAGES,
								"auth/email-already-in-use":
									"User already exists. Use another email.",
							}
						: {},
				);
			}

			const user = await linkFirebaseUser(
				ctx,
				// The ID token was minted before updateProfile, so it has no name yet.
				isSignUp && name && !decodedToken.name
					? { ...decodedToken, name }
					: decodedToken,
				idToken,
				undefined,
				// Under disableSignUp, sign-in doesn't create users either.
				isSignUp || !emailAndPassword?.disableSignUp,
			);

			// As in Better Auth's own routes: sign-up succeeds without a session
			// under requireEmailVerification or autoSignIn: false, and sign-in
			// under requireEmailVerification needs the address the user signed in
			// with verified, by Firebase or by Better Auth's own email
			// verification. The Better Auth user can still hold an earlier
			// address, whose flag doesn't count.
			if (
				isSignUp &&
				(emailAndPassword?.requireEmailVerification ||
					emailAndPassword?.autoSignIn === false)
			) {
				return ctx.json({ user: userOutput(user), session: null });
			}
			const signedInAddressVerified =
				decodedToken.email_verified === true ||
				(user.emailVerified &&
					decodedToken.email?.toLowerCase() === user.email.toLowerCase());
			if (
				emailAndPassword?.requireEmailVerification &&
				!signedInAddressVerified
			) {
				throw new APIError("FORBIDDEN", {
					code: "EMAIL_NOT_VERIFIED",
					message: "Email not verified",
				});
			}

			return ctx.json(await startSession(ctx, user, sessionExpiresInDays));
		};

		// These replace Better Auth's own /sign-in/email and /sign-up/email
		// (plugin endpoints win over core ones with the same key), so Better
		// Auth's pipeline runs around them as it does around its own: the form
		// CSRF check, other plugins' hooks such as two-factor, and the session
		// cookie. Like the core routes, they take form posts.
		const emailRouteOptions = {
			method: "POST" as const,
			use: [formCsrfMiddleware],
			metadata: {
				allowedMediaTypes: [
					"application/x-www-form-urlencoded",
					"application/json",
				],
			},
		};
		endpoints.signInEmail = createAuthEndpoint(
			"/sign-in/email",
			emailRouteOptions,
			(ctx) => handleEmailAuth(ctx, false),
		);
		endpoints.signUpEmail = createAuthEndpoint(
			"/sign-up/email",
			emailRouteOptions,
			(ctx) => handleEmailAuth(ctx, true),
		);
	}

	return {
		id: "firebase-auth",
		init: async (ctx) => {
			if (migrationChecks) {
				// Fire and forget: never block or fail startup over a diagnostic.
				void warnIfIssuerBackfillNeeded(ctx);
			}
			// The /firebase-auth/* endpoints and the overrideEmailPasswordFlow
			// email routes are what load `firebase`, and only when firebaseConfig
			// is set.
			if (firebaseConfig && (!serverSideOnly || overrideEmailPasswordFlow)) {
				await assertFirebaseInstalled();
			}
		},
		...(Object.keys(endpoints).length > 0 && { endpoints }),
		...(hooks.before && hooks.before.length > 0 && { hooks }),
	};
};

/**
 * Log one startup warning when Better Auth 1.7.0 – 1.7.2 expect
 * `account.issuer` but Firebase rows written by earlier versions still lack
 * it — the symptom would otherwise be existing users silently losing their
 * account link on sign-in. Two equality-only `count` reads; skipped on
 * Better Auth 1.5 – 1.6 and 1.7.3+, which key accounts by
 * `(providerId, accountId)`.
 */
const warnIfIssuerBackfillNeeded = async (ctx: {
	tables?: { account?: { fields?: Record<string, unknown> } };
	adapter: Pick<GenericEndpointContext["context"]["adapter"], "count">;
	logger?: { warn: (message: string) => void };
}): Promise<void> => {
	try {
		if (!accountsKeyedByIssuer(ctx.tables)) {
			return; // 1.5 – 1.6 and 1.7.3+ key accounts by (providerId, accountId).
		}
		const providerWhere = [
			{ field: "providerId", value: FIREBASE_PROVIDER_ID },
		];
		const total = await ctx.adapter.count({
			model: "account",
			where: providerWhere,
		});
		if (total === 0) {
			return;
		}
		const stamped = await ctx.adapter.count({
			model: "account",
			where: [
				...providerWhere,
				{ field: "issuer", value: FIREBASE_ACCOUNT_ISSUER },
			],
		});
		const missing = total - stamped;
		if (missing > 0) {
			ctx.logger?.warn(
				`[better-auth-firebase-auth] ${missing} of ${total} Firebase account rows have no issuer. ` +
					`Better Auth 1.7.0 – 1.7.2 look accounts up by (issuer, accountId), so those users' Firebase links are not found until backfilled. ` +
					`Upgrade better-auth to >= 1.7.3, which keys accounts by (providerId, accountId) again and needs no backfill, ` +
					`or run: npx better-auth-firebase-auth backfill-account-issuers --apply — ` +
					`or await backfillAccountIssuers(auth) from "better-auth-firebase-auth/server" — ` +
					`or SQL: UPDATE account SET issuer = '${FIREBASE_ACCOUNT_ISSUER}' WHERE providerId = '${FIREBASE_PROVIDER_ID}'. ` +
					`Details: https://github.com/yultyyev/better-auth-firebase-auth#upgrading-an-existing-app-to-better-auth-17. ` +
					`Set migrationChecks: false on firebaseAuthPlugin() to silence this check.`,
			);
		}
	} catch {
		// Diagnostics must never break auth startup.
	}
};

export interface BackfillAccountIssuersResult {
	/** Firebase account rows matched by `providerId = "firebase"`. */
	total: number;
	/** Rows whose `issuer` is not `FIREBASE_ACCOUNT_ISSUER` yet. */
	missing: number;
	/** Rows written (0 on a dry run). The write is idempotent. */
	updated: number;
	/**
	 * Whether the configured Better Auth version requires `account.issuer`
	 * (1.7.0 – 1.7.2). `false` on 1.5 – 1.6 and 1.7.3+, which key accounts by
	 * `(providerId, accountId)`: no backfill is needed, so `missing` and
	 * `updated` are 0 and nothing is written.
	 */
	issuerRequired: boolean;
}

/**
 * Stamp `issuer` on Firebase account rows created before Better Auth 1.7.
 *
 * Better Auth 1.7.0 – 1.7.2 look accounts up by `(issuer, accountId)`; rows
 * written by earlier versions have no `issuer`, so existing users' Firebase
 * links are not found until it is set. This runs the backfill through the
 * database adapter configured on your Better Auth instance, so it works on
 * every database Better Auth supports and honors custom model/field names —
 * no SQL required:
 *
 * ```ts
 * import { auth } from "./lib/auth";
 * import { backfillAccountIssuers } from "better-auth-firebase-auth/server";
 *
 * const { total, updated } = await backfillAccountIssuers(auth);
 * ```
 *
 * Run it after upgrading better-auth to 1.7.0 – 1.7.2 and after `npx auth
 * migrate` (or your ORM) added the nullable `issuer` column, and before making
 * the column NOT NULL. Better Auth 1.5 – 1.6 and 1.7.3+ key accounts by
 * `(providerId, accountId)` and need no backfill: there it writes nothing and
 * returns `issuerRequired: false`. Idempotent: rows already
 * stamped are written with the same value, and rows corrupted to an empty
 * string (the MySQL migration pitfall) are repaired.
 */
export const backfillAccountIssuers = async (
	auth: {
		$context: Promise<
			Pick<GenericEndpointContext["context"], "adapter" | "tables">
		>;
	},
	options?: { dryRun?: boolean },
): Promise<BackfillAccountIssuersResult> => {
	const { adapter, tables } = await auth.$context;

	const where = [{ field: "providerId", value: FIREBASE_PROVIDER_ID }];

	const total = await adapter.count({ model: "account", where });

	// Without the field the adapter would drop the write anyway, and no row
	// needs an issuer: accounts are keyed by (providerId, accountId).
	if (!accountsKeyedByIssuer(tables)) {
		return { total, missing: 0, updated: 0, issuerRequired: false };
	}

	const stamped =
		total === 0
			? 0
			: await adapter.count({
					model: "account",
					where: [
						...where,
						{ field: "issuer", value: FIREBASE_ACCOUNT_ISSUER },
					],
				});
	const missing = total - stamped;
	if (options?.dryRun) {
		return { total, missing, updated: 0, issuerRequired: true };
	}

	const updated =
		total === 0
			? 0
			: await adapter.updateMany({
					model: "account",
					where,
					update: { issuer: FIREBASE_ACCOUNT_ISSUER },
				});
	return { total, missing, updated, issuerRequired: true };
};
