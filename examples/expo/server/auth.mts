import { expo } from "@better-auth/expo";
import { betterAuth } from "better-auth";
import { firebaseAuthPlugin } from "better-auth-firebase-auth/server";
import { firestoreAdapter } from "better-auth-firestore";
import { cert, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";

// Without FIREBASE_PRIVATE_KEY, the Admin SDK uses Application Default
// Credentials, or the emulators when FIREBASE_AUTH_EMULATOR_HOST and
// FIRESTORE_EMULATOR_HOST are set.
const firebaseApp = initializeApp(
	process.env.FIREBASE_PRIVATE_KEY
		? {
				credential: cert({
					projectId: process.env.FIREBASE_PROJECT_ID,
					clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
					privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n"),
				}),
			}
		: { projectId: process.env.FIREBASE_PROJECT_ID },
);

export const auth = betterAuth({
	database: firestoreAdapter({ firestore: getFirestore(firebaseApp) }),
	// The app's scheme from app.json. The Expo client sends it in an
	// expo-origin header, and expo() checks it like a browser's Origin.
	trustedOrigins: ["betterauthfirebase://"],
	plugins: [
		expo(),
		firebaseAuthPlugin({ firebaseAdminAuth: getAuth(firebaseApp) }),
	],
});
