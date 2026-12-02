// Runs in the frontend, not in Nest. Initialize the Firebase web app first, as
// in the README quick start.

import { createAuthClient } from "better-auth/client";
import { firebaseAuthClientPlugin } from "better-auth-firebase-auth/client";

export const authClient = createAuthClient({
	baseURL: "http://localhost:3000", // the Nest app
	plugins: [firebaseAuthClientPlugin()],
});
