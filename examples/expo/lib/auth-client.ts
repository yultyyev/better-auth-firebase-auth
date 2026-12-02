import { expoClient } from "@better-auth/expo/client";
import { createAuthClient } from "better-auth/react";
import { firebaseAuthClientPlugin } from "better-auth-firebase-auth/client";
import * as SecureStore from "expo-secure-store";

// The server in server/. From the Android emulator, localhost is 10.0.2.2;
// from a phone, use your computer's LAN address.
export const API_URL =
	process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:3000";

export const authClient = createAuthClient({
	baseURL: API_URL,
	plugins: [
		// Keeps the session cookie in SecureStore and sends it on every request.
		expoClient({
			scheme: "betterauthfirebase",
			storagePrefix: "betterauthfirebase",
			storage: SecureStore,
		}),
		firebaseAuthClientPlugin(),
	],
});
