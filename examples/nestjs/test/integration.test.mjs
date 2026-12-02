// Boots this example as a user runs it (packed plugin tarball, pnpm build,
// pnpm start) and signs in through Nest against the Firebase emulators.
// Run from the repo root: pnpm test:example nestjs

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
	bootExample,
	expectSignInFlow,
	signInWithPhone,
	signUpWithEmail,
} from "../../../scripts/example-test/helper.mjs";

let app;
before(async () => {
	app = await bootExample("nestjs");
});
after(() => app?.stop());

test("email/password: Nest sets the session cookie, Firestore stores the user", async () => {
	const { idToken, uid, email } = await signUpWithEmail();
	const user = await expectSignInFlow(app, {
		endpoint: "/api/auth/firebase-auth/sign-in-with-email",
		idToken,
		uid,
		guardedPath: "/me",
	});
	assert.equal(user.email, email);
});

test("phone (SMS code): Nest sets the session cookie, Firestore stores the user", async () => {
	const { idToken, uid } = await signInWithPhone();
	await expectSignInFlow(app, {
		endpoint: "/api/auth/firebase-auth/sign-in-with-phone",
		idToken,
		uid,
		guardedPath: "/me",
	});
});
