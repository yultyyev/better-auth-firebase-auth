import {
	connectAuthEmulator,
	getAuth,
	getIdToken,
	onAuthStateChanged,
	signInWithPhoneNumber,
	signOut,
} from "@react-native-firebase/auth";
import { authClient } from "./auth-client";

// Optional: the Firebase Auth emulator instead of a real project. The
// emulator sends no SMS; it prints the code in the terminal running it.
const emulatorHost = process.env.EXPO_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST;
if (emulatorHost) {
	connectAuthEmulator(getAuth(), `http://${emulatorHost}`);
}

export type PhoneConfirmation = Awaited<
	ReturnType<typeof signInWithPhoneNumber>
>;

/** Step 1: Firebase texts a code to the number (E.164, like +15555550100). */
export function sendCode(phoneNumber: string): Promise<PhoneConfirmation> {
	return signInWithPhoneNumber(getAuth(), phoneNumber);
}

/** Step 2: Firebase checks the code and signs the user in to Firebase. */
export async function confirmCode(
	confirmation: PhoneConfirmation,
	code: string,
): Promise<void> {
	await confirmation.confirm(code);
}

/**
 * Step 3: turns each Firebase sign-in into a Better Auth session. Firebase
 * signs in after step 2, or on its own when Android verifies the number
 * automatically, without a code. The plugin verifies the ID token, Better
 * Auth owns the session from then on, and the Firebase sign-in ends.
 * Returns the function that stops listening.
 */
export function exchangeFirebaseSignIns(onError: (error: unknown) => void) {
	return onAuthStateChanged(getAuth(), (user) => {
		if (!user) return;
		(async () => {
			try {
				const idToken = await getIdToken(user);
				const { error } = await authClient.signInWithPhone({ idToken });
				if (error) {
					throw new Error(error.message ?? "Sign-in failed");
				}
			} finally {
				await signOut(getAuth());
			}
		})().catch(onError);
	});
}
