// Types for the Auth emulator helpers that the plugin's TypeScript tests
// (src/*.emulator.test.ts) import. The examples' tests are plain .mjs and
// don't need them.

export declare const PROJECT_ID: string;

export declare function signUpWithEmail(
	email?: string,
	password?: string,
): Promise<{ idToken: string; uid: string; email: string; password: string }>;

export declare function signInWithPhone(
	phoneNumber?: string,
): Promise<{ idToken: string; uid: string; phoneNumber: string }>;

export declare function signInWithGoogle(
	email?: string,
	profile?: { name?: string; picture?: string },
): Promise<{ idToken: string; uid: string; email: string }>;

export declare function oobCodeFor(
	email: string,
	requestType?: string,
): Promise<{
	email: string;
	requestType: string;
	oobCode: string;
	oobLink: string;
}>;
