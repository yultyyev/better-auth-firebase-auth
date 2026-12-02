// Type-level tests: Vitest's typecheck mode runs these through tsc as part of
// `pnpm test`, so CI checks them on every Better Auth line in the compat matrix.
import { type BetterFetchResponse, createAuthClient } from "better-auth/client";
import { createAuthClient as createReactAuthClient } from "better-auth/react";
import { describe, expectTypeOf, it } from "vitest";
import { firebaseAuthClientPlugin } from "./firebase-auth-client-plugin.js";
import type {
	AuthResponse,
	SendPasswordResetRequest,
	SignInWithGoogleRequest,
	SignInWithPhoneRequest,
	VerifyPasswordResetCodeResponse,
} from "./types.js";

const client = createAuthClient({ plugins: [firebaseAuthClientPlugin()] });
const reactClient = createReactAuthClient({
	plugins: [firebaseAuthClientPlugin()],
});

describe("firebaseAuthClientPlugin types", () => {
	it("keeps the session types of the vanilla client", () => {
		expectTypeOf(client.$Infer.Session.user.id).toEqualTypeOf<string>();
		type SessionData = ReturnType<typeof client.useSession.get>["data"];
		expectTypeOf<
			NonNullable<SessionData>["user"]["id"]
		>().toEqualTypeOf<string>();
		expectTypeOf(client.getSession).not.toBeAny();
		expectTypeOf(client.getSession).toBeFunction();
	});

	it("keeps the session types of the React client", () => {
		type SessionData = ReturnType<typeof reactClient.useSession>["data"];
		expectTypeOf<
			NonNullable<SessionData>["user"]["id"]
		>().toEqualTypeOf<string>();
	});

	it("types the actions with what Better Auth's fetch returns", () => {
		expectTypeOf(client.signInWithPhone)
			.parameter(0)
			.toEqualTypeOf<SignInWithPhoneRequest>();
		expectTypeOf(client.signInWithPhone).returns.resolves.toEqualTypeOf<
			BetterFetchResponse<AuthResponse>
		>();
		expectTypeOf(client.signInWithGoogle)
			.parameter(0)
			.toEqualTypeOf<SignInWithGoogleRequest>();
		expectTypeOf(client.signInWithGoogle).returns.resolves.toEqualTypeOf<
			BetterFetchResponse<AuthResponse>
		>();
		expectTypeOf(client.signInWithEmail).returns.resolves.toEqualTypeOf<
			BetterFetchResponse<AuthResponse>
		>();
		expectTypeOf(client.sendPasswordReset)
			.parameter(0)
			.toEqualTypeOf<SendPasswordResetRequest>();
		expectTypeOf(client.verifyPasswordResetCode).returns.resolves.toEqualTypeOf<
			BetterFetchResponse<VerifyPasswordResetCodeResponse>
		>();
		expectTypeOf(reactClient.signInWithPhone).returns.resolves.toEqualTypeOf<
			BetterFetchResponse<AuthResponse>
		>();
	});

	it("gives the sign-in result as { data, error }", async () => {
		const { data, error } = await client.signInWithPhone({ idToken: "t" });
		if (error) {
			expectTypeOf(data).toEqualTypeOf<null>();
			expectTypeOf(error.status).toEqualTypeOf<number>();
		} else {
			expectTypeOf(data.user.id).toEqualTypeOf<string>();
		}
	});

	it("drops the actions with serverSideOnly, keeping the session types", () => {
		const serverOnly = createAuthClient({
			plugins: [firebaseAuthClientPlugin({ serverSideOnly: true })],
		});
		expectTypeOf(serverOnly.$Infer.Session.user.id).toEqualTypeOf<string>();
		expectTypeOf(serverOnly).not.toHaveProperty("signInWithPhone");
		expectTypeOf(serverOnly).not.toHaveProperty("sendPasswordReset");

		const withEndpoints = createAuthClient({
			plugins: [firebaseAuthClientPlugin({ serverSideOnly: false })],
		});
		expectTypeOf(withEndpoints.signInWithPhone).returns.resolves.toEqualTypeOf<
			BetterFetchResponse<AuthResponse>
		>();
	});
});
