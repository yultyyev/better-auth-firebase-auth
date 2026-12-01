import { GoogleAuthProvider, getAuth, signInWithPopup } from "firebase/auth";
import { authClient } from "./auth-client.js";

// Call from a click handler: browsers block popups opened without one.
export async function signInWithGoogle() {
	const result = await signInWithPopup(getAuth(), new GoogleAuthProvider());
	await authClient.signInWithGoogle({
		idToken: await result.user.getIdToken(),
	});
}
