// Boots this example as a user runs it (packed plugin tarball, pnpm build,
// pnpm start) and signs in through the Next.js route handler against the
// Firebase Auth emulator. This example has no database, so Better Auth keeps
// its data in memory and the test skips the Firestore checks.
// Run from the repo root: pnpm test:example nextjs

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
	app = await bootExample("nextjs");
});
after(() => app?.stop());

test("email/password: the route handler sets the session cookie", async () => {
	const { idToken, uid, email } = await signUpWithEmail();
	const user = await expectSignInFlow(app, {
		endpoint: "/api/auth/firebase-auth/sign-in-with-email",
		idToken,
		uid,
		firestore: false,
	});
	assert.equal(user.email, email);
});

test("phone (SMS code): the route handler sets the session cookie", async () => {
	const { idToken, uid } = await signInWithPhone();
	await expectSignInFlow(app, {
		endpoint: "/api/auth/firebase-auth/sign-in-with-phone",
		idToken,
		uid,
		firestore: false,
	});
});
