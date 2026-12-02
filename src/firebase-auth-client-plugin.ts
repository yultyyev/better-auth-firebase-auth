import type {
	BetterAuthClientPlugin,
	BetterFetchResponse,
} from "better-auth/client";
import type {
	AuthResponse,
	ConfirmPasswordResetRequest,
	FirebaseAuthPluginOptions,
	SendPasswordResetRequest,
	SignInWithEmailRequest,
	SignInWithGoogleRequest,
	SignInWithPhoneRequest,
	VerifyPasswordResetCodeRequest,
	VerifyPasswordResetCodeResponse,
} from "./types.js";

type PasswordResetResponse = { success: boolean; message: string };

/**
 * The fetch Better Auth passes to `getActions`, read off its own plugin type.
 * Naming `BetterFetch` instead emits a declaration that TypeScript 5 and 6
 * don't accept as a client plugin.
 */
type ActionsFetch = Parameters<
	NonNullable<BetterAuthClientPlugin["getActions"]>
>[0];

/**
 * The actions added to the auth client. Like every Better Auth client call,
 * each resolves to `{ data, error }` instead of throwing.
 */
type FirebaseAuthClientActions = {
	signInWithGoogle: (
		data: SignInWithGoogleRequest,
		fetchOptions?: RequestInit,
	) => Promise<BetterFetchResponse<AuthResponse>>;
	signInWithEmail: (
		data: SignInWithEmailRequest,
		fetchOptions?: RequestInit,
	) => Promise<BetterFetchResponse<AuthResponse>>;
	signInWithPhone: (
		data: SignInWithPhoneRequest,
		fetchOptions?: RequestInit,
	) => Promise<BetterFetchResponse<AuthResponse>>;
	sendPasswordReset: (
		data: SendPasswordResetRequest,
		fetchOptions?: RequestInit,
	) => Promise<BetterFetchResponse<PasswordResetResponse>>;
	confirmPasswordReset: (
		data: ConfirmPasswordResetRequest,
		fetchOptions?: RequestInit,
	) => Promise<BetterFetchResponse<PasswordResetResponse>>;
	verifyPasswordResetCode: (
		data: VerifyPasswordResetCodeRequest,
		fetchOptions?: RequestInit,
	) => Promise<BetterFetchResponse<VerifyPasswordResetCodeResponse>>;
};

export const firebaseAuthClientPlugin = <
	Options extends FirebaseAuthPluginOptions = FirebaseAuthPluginOptions,
>(
	options?: Options,
) => {
	const { serverSideOnly = false } = options ?? {};

	// One object type, never a union: Better Auth intersects the members of a
	// union of action types, which turns them into `never`.
	type Actions = Options extends { serverSideOnly: true }
		? {}
		: FirebaseAuthClientActions;

	return {
		id: "firebase-auth",
		// Not `ReturnType<typeof firebaseAuthPlugin>`: that is `BetterAuthPlugin`,
		// whose `endpoints` index signature hides every Better Auth route from the
		// client, so `getSession` disappears and the session type becomes `never`.
		$InferServerPlugin: {} as { id: "firebase-auth" },
		getActions: (fetch: ActionsFetch): Actions => {
			if (serverSideOnly) {
				// The server registers no endpoints, so there is nothing to call.
				return {} as Actions;
			}

			const actions: FirebaseAuthClientActions = {
				async signInWithGoogle(
					data: SignInWithGoogleRequest,
					fetchOptions?: RequestInit,
				) {
					return fetch<AuthResponse>("/firebase-auth/sign-in-with-google", {
						method: "POST",
						body: JSON.stringify(data),
						...fetchOptions,
					});
				},

				async signInWithEmail(
					data: SignInWithEmailRequest,
					fetchOptions?: RequestInit,
				) {
					return fetch<AuthResponse>("/firebase-auth/sign-in-with-email", {
						method: "POST",
						body: JSON.stringify(data),
						...fetchOptions,
					});
				},

				async signInWithPhone(
					data: SignInWithPhoneRequest,
					fetchOptions?: RequestInit,
				) {
					return fetch<AuthResponse>("/firebase-auth/sign-in-with-phone", {
						method: "POST",
						body: JSON.stringify(data),
						...fetchOptions,
					});
				},

				async sendPasswordReset(
					data: SendPasswordResetRequest,
					fetchOptions?: RequestInit,
				) {
					return fetch<PasswordResetResponse>(
						"/firebase-auth/send-password-reset",
						{
							method: "POST",
							body: JSON.stringify(data),
							...fetchOptions,
						},
					);
				},

				async confirmPasswordReset(
					data: ConfirmPasswordResetRequest,
					fetchOptions?: RequestInit,
				) {
					return fetch<PasswordResetResponse>(
						"/firebase-auth/confirm-password-reset",
						{
							method: "POST",
							body: JSON.stringify(data),
							...fetchOptions,
						},
					);
				},

				async verifyPasswordResetCode(
					data: VerifyPasswordResetCodeRequest,
					fetchOptions?: RequestInit,
				) {
					return fetch<VerifyPasswordResetCodeResponse>(
						"/firebase-auth/verify-password-reset-code",
						{
							method: "POST",
							body: JSON.stringify(data),
							...fetchOptions,
						},
					);
				},
			};
			return actions as Actions;
		},
	} satisfies BetterAuthClientPlugin;
};

/**
 * Extract the oobCode (out-of-band code) from a URL.
 * This is used to get the password reset code from the URL query parameters
 * that Firebase appends when users click the password reset link.
 *
 * @param url - Optional URL string. If not provided, uses window.location.href
 * @returns The oobCode string if found, null otherwise
 *
 * @example
 * // URL: https://myapp.com/reset-password?oobCode=ABC123&mode=resetPassword
 * const code = extractOobCodeFromUrl();
 * console.log(code); // "ABC123"
 */
export function extractOobCodeFromUrl(url?: string): string | null {
	const urlToUse =
		url || (typeof window !== "undefined" ? window.location.href : "");

	if (!urlToUse) {
		return null;
	}

	try {
		const urlObj = new URL(urlToUse);
		return urlObj.searchParams.get("oobCode");
	} catch {
		return null;
	}
}
