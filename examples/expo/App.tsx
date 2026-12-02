import { useEffect, useState } from "react";
import { Button, StyleSheet, Text, TextInput, View } from "react-native";
import { API_URL, authClient } from "./lib/auth-client";
import {
	confirmCode,
	exchangeFirebaseSignIns,
	type PhoneConfirmation,
	sendCode,
} from "./lib/phone-sign-in";

export default function App() {
	const { data: session, isPending } = authClient.useSession();
	const [phoneNumber, setPhoneNumber] = useState("");
	const [code, setCode] = useState("");
	const [confirmation, setConfirmation] = useState<PhoneConfirmation | null>(
		null,
	);
	const [message, setMessage] = useState("");

	const showError = (error: unknown) => {
		setMessage(error instanceof Error ? error.message : String(error));
	};
	const run = (action: () => Promise<void>) => () => {
		setMessage("");
		action().catch(showError);
	};

	// Firebase sign-ins become Better Auth sessions; useSession() then updates.
	// After a failed exchange, start over from the phone number.
	useEffect(
		() =>
			exchangeFirebaseSignIns((error) => {
				setConfirmation(null);
				setCode("");
				showError(error);
			}),
		[],
	);

	if (isPending) {
		return (
			<View style={styles.container}>
				<Text>Loading…</Text>
			</View>
		);
	}

	// The screen reads the user from /me, not from `session`: with
	// firebaseAuthClientPlugin() in the client's plugins, useSession() types
	// its data as never.
	if (session) {
		return (
			<View style={styles.container}>
				<Text>Signed in with Better Auth.</Text>
				<Button
					title="Call /me on the server"
					onPress={run(async () => {
						// Your own API routes get the session cookie the Expo client stored.
						const res = await fetch(`${API_URL}/me`, {
							headers: { Cookie: await authClient.getCookie() },
							credentials: "omit",
						});
						setMessage(`${res.status} ${await res.text()}`);
					})}
				/>
				<Button
					title="Sign out"
					onPress={run(async () => {
						setConfirmation(null);
						setCode("");
						// The client forgets the session before the request, so a
						// failure here means the server may still hold it.
						const { error } = await authClient.signOut();
						if (error) {
							throw new Error(error.message ?? "Sign-out failed");
						}
					})}
				/>
				<Text>{message}</Text>
			</View>
		);
	}

	return (
		<View style={styles.container}>
			{confirmation ? (
				<>
					<TextInput
						style={styles.input}
						placeholder="SMS code"
						keyboardType="number-pad"
						value={code}
						onChangeText={setCode}
					/>
					<Button
						title="Sign in"
						onPress={run(() => confirmCode(confirmation, code))}
					/>
				</>
			) : (
				<>
					<TextInput
						style={styles.input}
						placeholder="+15555550100"
						keyboardType="phone-pad"
						autoComplete="tel"
						value={phoneNumber}
						onChangeText={setPhoneNumber}
					/>
					<Button
						title="Send code"
						onPress={run(async () => {
							setConfirmation(await sendCode(phoneNumber));
						})}
					/>
				</>
			)}
			<Text>{message}</Text>
		</View>
	);
}

const styles = StyleSheet.create({
	container: {
		flex: 1,
		gap: 12,
		justifyContent: "center",
		padding: 24,
	},
	input: {
		borderColor: "#999",
		borderRadius: 6,
		borderWidth: 1,
		padding: 12,
	},
});
