import {
	connectAuthEmulator,
	getAuth,
	getIdToken,
	signInWithPhoneNumber,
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

/**
 * Step 2: Firebase checks the code and issues an ID token; the plugin turns
 * the token into a Better Auth session.
 */
export async function confirmCode(
	confirmation: PhoneConfirmation,
	code: string,
): Promise<void> {
	const credential = await confirmation.confirm(code);
	if (!credential) {
		throw new Error("Firebase did not sign in");
	}
	const idToken = await getIdToken(credential.user);
	const { error } = await authClient.signInWithPhone({ idToken });
	if (error) {
		throw new Error(error.message ?? "Sign-in failed");
	}
}
