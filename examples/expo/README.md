# Better Auth Firebase Auth - Expo Example

An Expo app that signs in with a phone number and keeps a Better Auth session. Firebase sends and checks the SMS code through [React Native Firebase](https://rnfirebase.io/auth/phone-auth); `better-auth-firebase-auth` turns the resulting Firebase ID token into a Better Auth session; [`@better-auth/expo`](https://www.better-auth.com/docs/integrations/expo) stores the session cookie on the device. The Better Auth server is a separate Node app in `server/`, with users, sessions and accounts in Firestore through [`better-auth-firestore`](https://github.com/yultyyev/better-auth-firestore).

- `App.tsx`: phone number → SMS code → signed in; calls the server's `/me` and signs out
- `lib/phone-sign-in.ts`: React Native Firebase phone sign-in; each Firebase sign-in (a confirmed code, or Android's automatic verification) goes to `authClient.signInWithPhone({ idToken })`
- `lib/auth-client.ts`: the Better Auth client with `expoClient` (session cookie in SecureStore) and `firebaseAuthClientPlugin`
- `server/auth.mts`: Firebase Admin, Better Auth with `expo()`, the app's scheme in `trustedOrigins`, the Firestore adapter and the Firebase plugin
- `server/index.mts`: a Node HTTP server with Better Auth on `/api/auth` and `/me`, a route that needs a session
- `test/integration.test.mjs`: signs in against the server and the Firebase emulators, and bundles the app

## Why React Native Firebase and a development build

The Firebase JS SDK's `signInWithPhoneNumber` needs a `RecaptchaVerifier`, which runs in a browser. The SDK's React Native build doesn't export one. React Native Firebase signs in through the native Firebase SDKs instead. It contains native code, so the app runs in a [development build](https://docs.expo.dev/develop/development-builds/introduction/), not in Expo Go.

## Why a separate server

Better Auth's [Expo guide](https://www.better-auth.com/docs/integrations/expo) lets the backend be a separate server or Expo API routes. This example uses a separate Node server. Any Node backend works the same way, as long as Better Auth has the `expo()` plugin and lists the app's scheme in `trustedOrigins`:

```ts
export const auth = betterAuth({
  database: firestoreAdapter({ firestore: getFirestore(firebaseApp) }),
  trustedOrigins: ["betterauthfirebase://"], // app.json's scheme
  plugins: [
    expo(),
    firebaseAuthPlugin({ firebaseAdminAuth: getAuth(firebaseApp) }),
  ],
});
```

React Native sends no `Origin` header. `expoClient` sends the app's scheme in an `expo-origin` header instead, plus the session cookie it stored. Better Auth checks the origin of every POST that carries a cookie; `expo()` reads `expo-origin` as the origin. Without `expo()` or the scheme in `trustedOrigins`, sign-out from the app gets 403.

## Run it

You need Xcode or Android Studio to build the app; see React Native Firebase's [requirements](https://rnfirebase.io/).

1. **Firebase project:** enable **Phone** under **Authentication** → **Sign-in method**. Add an iOS app with bundle ID `com.example.betterauthfirebase` and an Android app with package `com.example.betterauthfirebase` (or change both in `app.json`), and save their `GoogleService-Info.plist` and `google-services.json` in this folder. Finish the iOS and Android steps on React Native Firebase's [phone auth page](https://rnfirebase.io/auth/phone-auth). To skip real SMS while developing, add numbers under **Phone numbers for testing**.

2. **Install and build** from the repository root. Build the plugin, then install again so the example picks up `dist/` (it installs a copy of the plugin), then build the example:

   ```bash
   pnpm install
   pnpm build
   pnpm install
   pnpm --filter better-auth-firebase-auth-expo-example build
   ```

3. **Server:** copy `.env.example` to `.env` and fill in the server part, then start it:

   ```bash
   cd examples/expo
   cp .env.example .env
   node --env-file=.env server/dist/index.mjs
   ```

   Set `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL` and `FIREBASE_PRIVATE_KEY` from a service account key (Firebase Console → **Project settings** → **Service accounts**), and create a Firestore database in the project. With `FIREBASE_PRIVATE_KEY` empty, the Admin SDK uses Application Default Credentials instead.

4. **App:** set `EXPO_PUBLIC_API_URL` in `.env` to the server as the device reaches it (`http://10.0.2.2:3000` from the Android emulator, your computer's LAN address from a phone). Then build and start the development build:

   ```bash
   pnpm ios      # or: pnpm android
   ```

   `expo run` generates the native projects, builds the app and starts Metro. Later, `pnpm start` starts only Metro.

**Against the emulators:** run `npx firebase-tools emulators:start --only auth,firestore --project demo-better-auth-example` (needs Java 21+). For the server, set `FIREBASE_PROJECT_ID=demo-better-auth-example`, empty `FIREBASE_CLIENT_EMAIL` and `FIREBASE_PRIVATE_KEY`, and uncomment `FIREBASE_AUTH_EMULATOR_HOST` and `FIRESTORE_EMULATOR_HOST`. For the app, set `EXPO_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST` (`10.0.2.2:9099` from the Android emulator); the app then calls `connectAuthEmulator`, as React Native Firebase's own Expo test app does. The emulator sends no SMS: it prints the code in the terminal running it. Never set the `*_EMULATOR_HOST` variables in production or any shared deployment: with `FIREBASE_AUTH_EMULATOR_HOST` set, the Admin SDK accepts unsigned emulator tokens, so anyone could sign in as anyone.

## Calling your own API

Send the stored cookie yourself, with `credentials: "omit"`, as Better Auth's Expo guide shows. The server reads the session from it:

```ts
const res = await fetch(`${API_URL}/me`, {
  headers: { Cookie: await authClient.getCookie() },
  credentials: "omit",
});
```

## Test

From the repository root:

```bash
pnpm test:example expo
```

It needs Java 21+ for the emulators and runs `test/integration.test.mjs` through the shared helper in [`scripts/example-test`](../../scripts/example-test/helper.mjs):

1. Packs this repository into a tarball and installs it, in place of `file:../..`, into a copy of this folder outside the workspace.
2. Runs `pnpm build` on the copy (typechecks the app, compiles the server) and starts the server with `pnpm server`.
3. Gets a Firebase ID token for a phone number from the Auth emulator (the SMS code comes from the emulator) and checks that:
   - the plugin's sign-in endpoint sets the session cookie;
   - `get-session` returns the user;
   - `/me` answers 200 with the cookie and 401 without it;
   - the Firestore emulator holds the user, session and account documents;
   - sign-out ends the session.
4. Signs in again with the headers `expoClient` sends (`expo-origin`, no `Origin`) and checks that a sign-out carrying the cookie is refused with no origin or from another scheme, and accepted from the app's scheme.
5. Bundles the app with `expo export --platform android` and checks, through the source map, that the bundle has the plugin's client, `expoClient` and React Native Firebase Auth, and no `firebase-admin`.

It doesn't build or run the native app, so the React Native Firebase screens aren't covered. CI runs the test on pull requests to `main`.
