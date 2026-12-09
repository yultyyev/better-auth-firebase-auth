# Firebase Auth: phone (OTP/SMS), Google and email sign-in for Better Auth

[![skills.sh](https://skills.sh/b/yultyyev/better-auth-firebase-auth)](https://skills.sh/yultyyev/better-auth-firebase-auth)
[![npm version](https://img.shields.io/npm/v/better-auth-firebase-auth.svg)](https://www.npmjs.com/package/better-auth-firebase-auth)
[![npm weekly downloads](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fapi.npmjs.org%2Fdownloads%2Fpoint%2Flast-week%2Fbetter-auth-firebase-auth&query=%24.downloads&label=npm&labelColor=CB3837&color=CB3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/better-auth-firebase-auth)
[![CI](https://github.com/yultyyev/better-auth-firebase-auth/actions/workflows/ci.yml/badge.svg)](https://github.com/yultyyev/better-auth-firebase-auth/actions)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)

**Add Firebase Authentication sign-in to a [Better Auth](https://www.better-auth.com) app.** `better-auth-firebase-auth` is a Better Auth plugin for phone (SMS) codes, Google Sign-In and email/password through Firebase. Firebase checks who the user is; Better Auth owns the session, users, organizations and plugins. Setup is one server plugin, one client plugin and one call per sign-in method. It is listed on Better Auth's [community plugins](https://www.better-auth.com/docs/plugins/community-plugins) page.

- **No extra services:** Firebase sends the SMS codes (no Twilio; Firebase bills SMS on its Blaze plan) and the password reset emails (no SendGrid or Resend).
- **Keep the data in Firestore too:** pair it with [`better-auth-firestore`](https://github.com/yultyyev/better-auth-firestore) so Better Auth needs no second database. This package signs users in; that one stores the data. See [Firestore Adapter](#firestore-adapter).
- **Install:** `pnpm add better-auth-firebase-auth better-auth firebase firebase-admin`
- **Docs:** [Quick start](#quick-start) • [Phone](#firebase-phone-authentication-with-better-auth) • [Google](#google-sign-in) • [Email/password](#emailpassword-authentication) • [NestJS](#nestjs) • [Expo](#expo--react-native) • [FAQ](#frequently-asked-questions)

> *"Add phone sign-in with Firebase to my Better Auth app."*
>
> With the [agent skill](#set-it-up-with-your-ai-agent) installed, Claude Code, Cursor or Codex follows it: installs the packages, keeps `firebase-admin` out of client code, adds both plugins, builds the reCAPTCHA and SMS code flow, and passes the Firebase ID token to `authClient.signInWithPhone({ idToken })`.

---

## Quick start

1. **Install** the plugin with Better Auth and both Firebase SDKs (pnpm, yarn and bun work the same way):

   ```bash
   npm install better-auth-firebase-auth better-auth firebase firebase-admin
   ```

   Both Firebase SDKs are optional peer dependencies, so package managers don't add them for you: install them yourself as above. The server needs `firebase-admin`, plus `firebase` when it sets `firebaseConfig`; without it, Better Auth fails to initialize. A client-only app that signs in against a separate Better Auth server, such as an Expo app on React Native Firebase, imports only `better-auth-firebase-auth/client` and needs neither: `npm install better-auth-firebase-auth better-auth`.

2. **Turn on a sign-in method** in [Firebase Console](https://console.firebase.google.com/) → **Authentication** → **Sign-in method**. This example uses **Google**.

3. **Server:** initialize Firebase Admin once and add the plugin (`lib/auth.ts`). Better Auth still needs its own database and `BETTER_AUTH_SECRET`, as in its [installation guide](https://www.better-auth.com/docs/installation).

   ```ts
   import { betterAuth } from "better-auth";
   import { firebaseAuthPlugin } from "better-auth-firebase-auth/server";
   import { cert, getApps, initializeApp } from "firebase-admin/app";
   import { getAuth } from "firebase-admin/auth";

   if (getApps().length === 0) {
     initializeApp({
       credential: cert({
         projectId: process.env.FIREBASE_PROJECT_ID,
         clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
         privateKey: process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n"),
       }),
     });
   }

   export const auth = betterAuth({
     plugins: [firebaseAuthPlugin({ firebaseAdminAuth: getAuth() })],
   });
   ```

4. **Client:** initialize Firebase and add the client plugin (`lib/auth-client.ts`). The values come from Firebase Console → **Project settings** → **Your apps**.

   ```ts
   import { createAuthClient } from "better-auth/react";
   import { firebaseAuthClientPlugin } from "better-auth-firebase-auth/client";
   import { getApps, initializeApp } from "firebase/app";

   if (getApps().length === 0) {
     initializeApp({
       apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
       authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
       projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
     });
   }

   export const authClient = createAuthClient({
     plugins: [firebaseAuthClientPlugin()],
   });
   ```

5. **Sign in:** Firebase signs the user in, and the plugin turns its ID token into a Better Auth session.

   ```ts
   import { getAuth, GoogleAuthProvider, signInWithPopup } from "firebase/auth";
   import { authClient } from "@/lib/auth-client";

   const result = await signInWithPopup(getAuth(), new GoogleAuthProvider());
   await authClient.signInWithGoogle({ idToken: await result.user.getIdToken() });
   ```

That's the whole setup. Phone and email/password sign-in use the same two plugins; see [Firebase Phone Authentication](#firebase-phone-authentication-with-better-auth) (phone OTP without Twilio; [Expo / React Native](#expo--react-native) for native apps) and [Email/Password Authentication](#emailpassword-authentication).

---

## Set it up with your AI agent

Install the [agent skill](https://skills.sh/yultyyev/better-auth-firebase-auth/firebase-auth-better-auth) once, and Claude Code, Cursor, Codex, Copilot, Windsurf and [70+ other agents](https://skills.sh) can set the plugin up from a plain request:

```bash
npx skills add yultyyev/better-auth-firebase-auth
```

Then paste one of these prompts:

```text
Add Firebase phone (SMS) sign-in to my Better Auth app.
```

```text
Add Google sign-in through Firebase to my Better Auth app.
```

```text
Add email/password sign-in and password reset through Firebase to my Better Auth app.
```

```text
Move my app from Firebase Auth to Better Auth and keep my existing Firebase users.
```

```text
Should I use Firebase Phone Auth or Better Auth's phoneNumber plugin?
```

---

## How it works

```
Firebase Auth                           Better Auth
─────────────────                       ──────────────────────
Phone OTP (SMS)  ──┐                    Sessions
Google OAuth     ──┼── Firebase ID  ──► Users & accounts
Email/Password   ──┘    Token           Organizations
                                        Plugins & roles
```

1. The user authenticates with Firebase (phone OTP, Google popup, or email/password)
2. Firebase issues a signed ID token on the client
3. The client sends that token to this plugin's endpoint
4. The plugin verifies the token with Firebase Admin SDK
5. The plugin creates or links a Better Auth user and session

Better Auth owns the app session from step 5 onward. Firebase is used only as an identity verifier. How a sign-in links to an existing Better Auth user is covered in [Account linking and security](#account-linking-and-security).

---

## Supported Authentication Methods

### Currently Supported

- **Firebase Phone Authentication** — Firebase sends and verifies SMS OTP, plugin creates the Better Auth session (`signInWithPhone`). No Twilio, no AWS SNS, no external SMS provider needed.
- **Google Sign-In** — Firebase OAuth flow (`signInWithGoogle`)
- **Email/Password** — sign in, sign up, and password reset (`signInWithEmail`). Firebase delivers password reset emails — no SendGrid or Resend setup required.

### Not Yet Supported

Social providers (Facebook, GitHub, Twitter/X, Microsoft, Apple, LinkedIn), anonymous auth, SAML/OIDC, MFA, and custom tokens. Contributions welcome — see [Contributing](#contributing).

---

## Import Paths

The package exposes separate entry points so bundlers never include server-only `firebase-admin` in client bundles:

```ts
// Server: API routes, server components, server actions
import { firebaseAuthPlugin } from "better-auth-firebase-auth/server";

// Client: React components, browser code
import { firebaseAuthClientPlugin } from "better-auth-firebase-auth/client";

// Main entry (backward compat — prefer specific paths above)
import { firebaseAuthPlugin, firebaseAuthClientPlugin } from "better-auth-firebase-auth";
```

---

## Firebase Phone Authentication with Better Auth

`better-auth-firebase-auth` makes Firebase Phone Auth a first-class Better Auth sign-in method. Firebase manages SMS delivery, reCAPTCHA verification, and fraud prevention globally. This plugin bridges the resulting verified Firebase ID token into a Better Auth session.

**You do not need Twilio, AWS SNS, or any SMS provider.** Firebase sends and verifies the codes. Real SMS needs the Blaze plan, where the first 10 SMS a day are free and the rest are billed per message by country ([rates](https://cloud.google.com/identity-platform/pricing)).

### Phone auth flow

```
1. User enters phone number
2. Firebase sends SMS OTP (reCAPTCHA verified)
3. User enters OTP → Firebase issues signed ID token
4. Client sends ID token to this plugin
5. Plugin verifies token with Firebase Admin SDK
6. Plugin creates / links Better Auth user and session
```

### Client-side code (React / Next.js)

```tsx
import {
  getAuth,
  RecaptchaVerifier,
  signInWithPhoneNumber,
} from "firebase/auth";
import { authClient } from "@/lib/auth-client";

const firebaseAuth = getAuth();

// Step 1: send OTP
const verifier = new RecaptchaVerifier(firebaseAuth, "recaptcha-container", {
  size: "invisible",
});
const confirmation = await signInWithPhoneNumber(
  firebaseAuth,
  "+15555550100",
  verifier,
);

// Step 2: confirm OTP and create Better Auth session
const result = await confirmation.confirm("123456");
const idToken = await result.user.getIdToken();

await authClient.signInWithPhone({ idToken });
// Better Auth session cookie is now set
```

In a React Native app, the phone step uses React Native Firebase instead; see [Expo / React Native](#expo--react-native).

### Plugin config for phone auth

No extra options are required. Phone auth uses the same base setup. Optionally customize how synthetic emails are generated for phone-only users (users with no email on their Firebase account):

```ts
firebaseAuthPlugin({
  firebaseAdminAuth: getAuth(),
  getPhoneUserFallbackEmail: ({ uid, phoneNumber }) =>
    `${uid}@phone.myapp.com`, // defaults to `${uid}@firebase.local`
})
```

### Firebase Console setup for Phone Auth

1. Go to [Firebase Console](https://console.firebase.google.com/) → your project → **Authentication** → **Sign-in method**
2. Enable **Phone** and click **Save**
3. To send real SMS, move the project to the **Blaze** plan. The Spark plan doesn't include Phone Auth SMS.
4. Allow the countries you send to under **Authentication** → **Settings** → **SMS region policy**. New projects allow no regions.
5. Production: add your domain to **Authentication** → **Settings** → **Authorized domains**
6. Development: add up to 10 test numbers under **Phone** → **Phone numbers for testing**. They send no real SMS.

---

## Google Sign-In

```tsx
import { getAuth, GoogleAuthProvider, signInWithPopup } from "firebase/auth";

const provider = new GoogleAuthProvider();
const result = await signInWithPopup(getAuth(), provider);
const idToken = await result.user.getIdToken();

await authClient.signInWithGoogle({ idToken });
```

---

## Email/Password Authentication

### Client-side token mode (default)

```tsx
import { getAuth, signInWithEmailAndPassword } from "firebase/auth";

const credential = await signInWithEmailAndPassword(
  getAuth(),
  "user@example.com",
  "password",
);
const idToken = await credential.user.getIdToken();

await authClient.signInWithEmail({ idToken });
```

### Server-side token mode

```ts
firebaseAuthPlugin({
  useClientSideTokens: false,
  firebaseAdminAuth: getAuth(),
  firebaseConfig: {
    apiKey: process.env.FIREBASE_API_KEY!,
    authDomain: process.env.FIREBASE_AUTH_DOMAIN!,
    projectId: process.env.FIREBASE_PROJECT_ID!,
  },
})
```

```tsx
await authClient.signInWithEmail({
  email: "user@example.com",
  password: "password",
});
```

### Override Better Auth email/password flow

Replace Better Auth's built-in `/sign-in/email` and `/sign-up/email` with versions that check the password with Firebase:

```ts
firebaseAuthPlugin({
  overrideEmailPasswordFlow: true,
  firebaseConfig: { ... },
  firebaseAdminAuth: getAuth(),
})
```

These routes answer `{ user, session }`, the same shape as the plugin's own endpoints, and set the session cookie. Sign-up stores `name` on the user. `auth.api.signInEmail()` returns `{ user, session }` as well.

Better Auth's rules for these routes still apply:

- `emailAndPassword.disableSignUp` refuses sign-up before Firebase creates a user. It also refuses sign-in for a Firebase user who has no Better Auth user yet (`Invalid email or password`).
- With `emailAndPassword.requireEmailVerification`, sign-up succeeds with `session: null`. Sign-in is refused (`EMAIL_NOT_VERIFIED`) until the address is verified, either by Firebase or by Better Auth's own email verification (`/send-verification-email`, then the link). The plugin sends no verification email by itself.
- With `emailAndPassword.autoSignIn: false`, sign-up succeeds with `session: null`.
- With the `twoFactor` plugin, a user with two-factor on gets its second-factor step instead of a session.
- Better Auth's form CSRF check refuses cross-site form posts.

These rules cover `/sign-in/email` and `/sign-up/email`. The plugin's own `/firebase-auth/*` endpoints don't apply them; to offer only the rule-checked routes, set `serverSideOnly: true`, which registers none of those endpoints.

---

## Password Reset

Firebase handles password reset email delivery. No SendGrid, Resend, or other email provider is required.

`sendPasswordReset` answers the same whether or not the email has an account. Also turn on Firebase's [email enumeration protection](https://docs.cloud.google.com/identity-platform/docs/admin/email-enumeration-protection) (Authentication → Settings → User actions), which is off by default for projects created before September 15, 2023. Without it, anyone with your web API key can ask Firebase directly which emails have accounts.

### Plugin config

```ts
firebaseAuthPlugin({
  firebaseConfig: {
    apiKey: process.env.FIREBASE_API_KEY!,
    authDomain: process.env.FIREBASE_AUTH_DOMAIN!,
    projectId: process.env.FIREBASE_PROJECT_ID!,
  },
  passwordResetUrl: "https://myapp.com/reset-password",
})
```

### Reset flow

```tsx
// 1. Send reset email
await authClient.sendPasswordReset({ email: "user@example.com" });

// 2. Extract the code Firebase appended to the URL
import { extractOobCodeFromUrl } from "better-auth-firebase-auth/client";
const oobCode = extractOobCodeFromUrl(); // reads ?oobCode= from current URL
if (!oobCode) throw new Error("No reset code in the URL");

// 3. Optionally verify the code and pre-fill the email
// (like every Better Auth client call, each action resolves to { data, error })
const { data } = await authClient.verifyPasswordResetCode({ oobCode });
const email = data?.email;

// 4. Confirm new password
await authClient.confirmPasswordReset({ oobCode, newPassword: "newpass123" });
```

---

## Server-side only mode

When `serverSideOnly: true`, none of the plugin's `/firebase-auth/*` endpoints are registered. With `overrideEmailPasswordFlow`, users sign in through Better Auth's email routes, which the plugin replaces as above:

```ts
firebaseAuthPlugin({
  serverSideOnly: true,
  overrideEmailPasswordFlow: true,
  firebaseConfig: { ... },
  firebaseAdminAuth: getAuth(),
})
```

---

## NestJS

The plugin works in a NestJS backend. Mount Better Auth with [`@thallesp/nestjs-better-auth`](https://github.com/ThallesP/nestjs-better-auth), the integration Better Auth's [NestJS guide](https://www.better-auth.com/docs/integrations/nestjs) uses. [`examples/nestjs`](./examples/nestjs) is the full app, with Firestore as Better Auth's database through [`better-auth-firestore`](https://github.com/yultyyev/better-auth-firestore). On pull requests to `main`, CI installs this package's tarball into it and signs in through Nest against the Firebase emulators.

```bash
npm install better-auth-firebase-auth better-auth firebase firebase-admin @thallesp/nestjs-better-auth
```

1. **Better Auth** ([`src/auth.ts`](./examples/nestjs/src/auth.ts)) is the quick start's server step, plus `trustedOrigins` listing your frontend's origin.

2. **Mount it:** create the app with Nest's body parser off and import `AuthModule`. Better Auth then answers on `/api/auth`, and the plugin's endpoints on `/api/auth/firebase-auth/*`.

   ```ts
   const app = await NestFactory.create(AppModule, {
     bodyParser: false, // Required for Better Auth
   });
   ```

   ```ts
   @Module({
     imports: [AuthModule.forRoot({ auth })],
     controllers: [MeController],
   })
   export class AppModule {}
   ```

3. **Client:** the quick start's client with `baseURL` pointing at the Nest app. The sign-in calls don't change, and Nest's response sets the Better Auth session cookie.

   ```ts
   export const authClient = createAuthClient({
     baseURL: "http://localhost:3000", // the Nest app
     plugins: [firebaseAuthClientPlugin()],
   });
   ```

4. **Read the session** with `@Session()`. `AuthModule` guards every route by default and answers 401 without a session; mark public routes with `@AllowAnonymous()`.

   ```ts
   @Get()
   me(@Session() session: UserSession) {
     return session.user;
   }
   ```

Things to know:

- **CORS:** on Express, `AuthModule` turns on CORS with credentials for the `trustedOrigins` across the whole Nest app, not only Better Auth's routes. Pass `disableTrustedOriginsCors: true` to `AuthModule.forRoot` to set up CORS yourself.
- **Cookies:** the session cookie is `SameSite=Lax`, so the browser sends it back only when the frontend and the Nest app share a site (for example `app.example.com` and `api.example.com`, or two ports on `localhost`). See Better Auth's [cookie options](https://www.better-auth.com/docs/concepts/cookies) for other setups.
- **Module format:** the example uses the ES module layout `nest new` creates on Nest 12. These packages ship only ES modules, and a CommonJS Nest project loads them through Node's `require` of ES modules. It needs TypeScript's `"module": "nodenext"` (older resolution can't find the `/server` export), no `.js` in relative imports, and `bootstrap()` instead of the top-level `await bootstrap()`. `@thallesp/nestjs-better-auth` requires Node 22.22.1 or later.

## Expo / React Native

For phone sign-in in an Expo app, Firebase sends and checks the SMS code through [React Native Firebase](https://rnfirebase.io/auth/phone-auth), the plugin turns the Firebase ID token into a Better Auth session, and [`@better-auth/expo`](https://www.better-auth.com/docs/integrations/expo) keeps the session cookie on the device. [`examples/expo`](./examples/expo) is the full app, with a separate Node server that stores Better Auth's data in Firestore through [`better-auth-firestore`](https://github.com/yultyyev/better-auth-firestore). On pull requests to `main`, CI installs this package's tarball into it, signs in with a phone number against the Firebase emulators with the headers the Expo client sends, and bundles the app with Metro. It doesn't build or run the native app.

```bash
# the app
npx expo install @react-native-firebase/app @react-native-firebase/auth expo-build-properties expo-dev-client expo-secure-store expo-network expo-linking expo-constants
npm install better-auth @better-auth/expo better-auth-firebase-auth
# the server
npm install better-auth @better-auth/expo better-auth-firebase-auth firebase-admin
```

1. **React Native Firebase for the SMS code.** The Firebase JS SDK's `signInWithPhoneNumber` needs a `RecaptchaVerifier`, which its React Native build doesn't export. React Native Firebase has native code, so the app runs in a [development build](https://docs.expo.dev/develop/development-builds/introduction/), not in Expo Go. Its config plugins go in `app.json`; on iOS it needs dynamic frameworks:

   ```json
   "plugins": [
     "@react-native-firebase/app",
     "@react-native-firebase/auth",
     ["expo-build-properties", { "ios": { "useFrameworks": "dynamic" } }]
   ]
   ```

2. **Server** ([`server/auth.mts`](./examples/expo/server/auth.mts)): the quick start's server step, plus `expo()` and the app's scheme (`scheme` in `app.json`) in `trustedOrigins`. Better Auth's Expo guide allows a separate server or Expo API routes; the example uses a Node server.

   ```ts
   import { expo } from "@better-auth/expo";

   export const auth = betterAuth({
     trustedOrigins: ["betterauthfirebase://"],
     plugins: [
       expo(),
       firebaseAuthPlugin({ firebaseAdminAuth: getAuth(firebaseApp) }),
     ],
   });
   ```

3. **Client** ([`lib/auth-client.ts`](./examples/expo/lib/auth-client.ts)): `expoClient` next to `firebaseAuthClientPlugin`, with `baseURL` pointing at the server.

   ```ts
   import { expoClient } from "@better-auth/expo/client";
   import { createAuthClient } from "better-auth/react";
   import { firebaseAuthClientPlugin } from "better-auth-firebase-auth/client";
   import * as SecureStore from "expo-secure-store";

   export const authClient = createAuthClient({
     baseURL: "http://localhost:3000", // the server
     plugins: [
       expoClient({ scheme: "betterauthfirebase", storage: SecureStore }),
       firebaseAuthClientPlugin(),
     ],
   });
   ```

4. **Sign in** ([`lib/phone-sign-in.ts`](./examples/expo/lib/phone-sign-in.ts)): trade the Firebase sign-in for a Better Auth session in `onAuthStateChanged`. On Android, Firebase can verify the number automatically and sign in without the code, and then `confirm(code)` is never called.

   ```ts
   import {
     getAuth,
     getIdToken,
     onAuthStateChanged,
     signInWithPhoneNumber,
     signOut,
   } from "@react-native-firebase/auth";

   onAuthStateChanged(getAuth(), async (user) => {
     if (!user) return;
     await authClient.signInWithPhone({ idToken: await getIdToken(user) });
     await signOut(getAuth()); // Better Auth owns the session now
   });

   const confirmation = await signInWithPhoneNumber(getAuth(), "+15555550100");
   await confirmation.confirm(code); // the SMS code
   ```

Things to know:

- **Origins:** React Native sends no `Origin` header. `expoClient` sends the app's scheme in an `expo-origin` header, with the session cookie it stored, and `expo()` reads that header as the origin. Better Auth checks the origin of every POST that carries a cookie, so without `expo()` or the scheme in `trustedOrigins`, sign-out from the app gets 403.
- **Your own API:** send the stored cookie yourself, `headers: { Cookie: await authClient.getCookie() }` with `credentials: "omit"`, as Better Auth's Expo guide shows.
- **Testing without SMS:** add numbers under **Phone numbers for testing** in the Firebase Console, or point the app at the Auth emulator with React Native Firebase's `connectAuthEmulator`. The emulator prints the code instead of sending it.

---

## Options

| Option | Type | Default | Description |
|---|---|---|---|
| `useClientSideTokens` | `boolean` | `true` | Client obtains Firebase token; server only verifies. |
| `overrideEmailPasswordFlow` | `boolean` | `false` | Replace Better Auth's email routes with ones that check the password with Firebase; Better Auth's rules for them still apply. |
| `serverSideOnly` | `boolean` | `false` | Register none of the `/firebase-auth/*` endpoints. |
| `firebaseAdminAuth` | `Auth` | `getAuth()` | Firebase Admin Auth instance. |
| `firebaseConfig` | `FirebaseOptions` | — | Required for server-side mode, password reset, and `overrideEmailPasswordFlow`. |
| `sessionExpiresInDays` | `number` | `7` | Better Auth session lifetime. |
| `checkRevoked` | `boolean` | `true` | Check client-supplied ID tokens for revocation and disabled users. Requires user-read access and a matching tenant scope. See [Revoked tokens](#revoked-tokens-and-disabled-users). |
| `passwordResetUrl` | `string` | — | Custom URL Firebase appends the reset code to. |
| `getPhoneUserFallbackEmail` | `({ uid, phoneNumber }) => string` | `${uid}@firebase.local` | Generate a stable synthetic email for phone-only users. |
| `migrationChecks` | `boolean` | `true` | Warn at startup while Firebase account rows still lack the `issuer` that Better Auth 1.7.0 – 1.7.2 require (two `count` reads per process; skipped on 1.5 – 1.6 and 1.7.3+). |

---

## Account linking and security

A Firebase sign-in is linked to an existing Better Auth user with the same email only when both the token's email and that user's email are verified. Set `account.accountLinking.requireLocalEmailVerified: false` to drop the second check, as in Better Auth's own account linking.

A phone sign-in without an email uses the address from `getPhoneUserFallbackEmail`, which nobody can verify. If a Better Auth user already has that address, the sign-in is linked to it only when every account on that user is a Firebase account whose last ID token carried the same number and whose Firebase user no longer exists, as after a Firebase user is deleted and the number signs up again under a new UID. That sign-in ends the user's other sessions. The plugin checks with the Admin SDK's `getUser`, so it needs credentials that can read users, and with Identity Platform tenants an Admin instance scoped to the token's tenant. Any other match is refused with 401, which is also what a fallback that isn't unique per phone number (a constant, say) gets instead of merging phone users. With a fallback built from the phone number, delete the Better Auth user whenever you delete its Firebase user; otherwise whoever gets the number next signs in to that account.

A Firebase account row left behind when its user was deleted without cascading (for example on Firestore) moves to the user that UID signs in as next, or to one the checks above allow, and never to a user those checks refuse, since that would hand the UID someone else's account. Earlier versions of this plugin on Better Auth 1.5 – 1.6 added a second row for the UID instead. Delete one of the two before upgrading to Better Auth 1.7.3 or later, which refuses a UID with two rows.

This plugin's account rows are keyed by the providerId `firebase`, or on Better Auth 1.7.0 – 1.7.2 by the issuer `local:oauth:firebase`. Providers from `@better-auth/sso` and `@better-auth/scim` share that account table, so one that claims either key could sign its logins in to Firebase users' accounts. The plugin refuses to register or update an SSO provider, or create a SCIM token, whose providerId, OIDC issuer or SAML IdP entity ID matches either key the way database collations compare them, ignoring case, accents, ignorable characters and the whitespace the SSO plugin trims or turns into spaces. If you created such a provider or token before, delete it.

### Revoked tokens and disabled users

Firebase Admin's `verifyIdToken` accepts an ID token until it expires, up to an hour, unless you ask it to check for revocation or a disabled user. The plugin enables these checks for ID tokens sent to `/firebase-auth/sign-in-with-google`, `/firebase-auth/sign-in-with-phone`, and `/firebase-auth/sign-in-with-email` in client-side token mode. For a valid token in scope, the check adds one Firebase Auth backend call and requires Admin credentials that can read users (`firebaseauth.users.get`, which the Firebase Authentication Viewer role grants). A refused token or a failed lookup returns `401` with `Firebase token verification failed`, and the server logs the reason.

For Identity Platform tenants, pass a Firebase Admin instance scoped to the token's tenant. A tenant mismatch returns the same `401`. The plugin checks for a mismatch before Firebase looks up the user and logs how to fix the configuration. The public `firebaseAdminAuth` option is typed as `Auth`, so TypeScript callers passing `TenantAwareAuth` need a type assertion.

Set `checkRevoked: false` to skip the plugin's revocation and tenant-scope checks. Tokens minted by the server in server-side token mode or through `overrideEmailPasswordFlow` already skip these checks. The check guards sign-in only: Better Auth sessions created before the revocation stay valid, and an active session keeps renewing itself (Better Auth's `session.updateAge`), so it may never expire on its own. To cut off existing access, revoke the sessions through Better Auth, for example with the admin plugin's `revokeUserSessions`.

---

## Firebase Phone Auth vs Better Auth phoneNumber plugin

Both approaches add phone authentication to a Better Auth app. The right choice depends on who manages SMS delivery.

| | `better-auth-firebase-auth` | Better Auth `phoneNumber` plugin |
|---|---|---|
| **SMS provider** | Firebase (Google infrastructure) | You supply one (Twilio, AWS SNS, etc.) |
| **OTP management** | Firebase handles it | Better Auth handles it |
| **reCAPTCHA / fraud** | Firebase built-in | Your responsibility |
| **SMS cost** | Blaze plan: first 10 SMS a day free, then per message by country ([rates](https://cloud.google.com/identity-platform/pricing)) | Your SMS provider's rates |
| **Setup** | Enable Phone, allow your countries in the SMS region policy, Blaze plan for real SMS | Write the plugin's `sendOTP` callback against your SMS provider |
| **Works without Firebase** | No — requires Firebase project | Yes |
| **Best for** | Apps already on Firebase, or wanting Google-managed SMS | Apps that need full control over SMS, or want no Firebase dependency |

**Choose `better-auth-firebase-auth`** if you are already using Firebase Auth or want Google to manage SMS delivery, rate limiting, and fraud prevention without a separate Twilio account.

**Choose Better Auth's built-in `phoneNumber` plugin** if you want to eliminate Firebase as a dependency entirely, or if you need a specific SMS provider for compliance or pricing reasons.

---

## Better Auth Compatibility

One build of the plugin supports every Better Auth release since 1.5. The plugin detects at runtime how the installed version keys accounts, and CI runs the test suite, including every sign-in method against the Firebase Auth emulator, on 1.5, 1.6, 1.7.2, and the latest 1.7 release.

| Better Auth | Status |
|---|---|
| 1.7.3+ | Supported — accounts keyed by `(providerId, accountId)`, as in 1.6 |
| 1.7.0 – 1.7.2 | Supported — accounts keyed by `(issuer, accountId)`; existing rows need a one-time issuer backfill |
| 1.5.x – 1.6.x | Supported — accounts keyed by `(providerId, accountId)` |
| < 1.5 | Not supported |

**Starting a new app?** Use Better Auth 1.7.3 or later. Nothing below applies to you.

### Upgrading an existing app to Better Auth 1.7

Upgrade to **Better Auth 1.7.3 or later**. It identifies accounts by `(providerId, accountId)`, as 1.6 did, so Firebase account rows need no migration and no backfill. Better Auth 1.7.0 – 1.7.2 keyed accounts by a required `issuer` column instead, and 1.7.3 reverted that — see [Account identity keeps the provider key](https://better-auth.com/docs/guides/1-7-upgrade-guide#account-identity-keeps-the-provider-key) in the Better Auth upgrade guide.

`npx better-auth-firebase-auth backfill-account-issuers` and `backfillAccountIssuers(auth)` are not needed on 1.7.3+: they report that no backfill is needed (`issuerRequired: false`) and write nothing.

#### If your database ran Better Auth 1.7.0 – 1.7.2

1. **Relax the `issuer` column.** Better Auth 1.7.3+ no longer writes `issuer`, so a `NOT NULL` column rejects every new sign-up and account link. Follow the upgrade guide's cleanup: drop the `account_issuer_accountId_uidx` index, then relax or drop the column.
2. **Remove duplicate Firebase account rows.** If users signed in on 1.7.0 – 1.7.2 before their rows were backfilled, the plugin linked a second row for the same Firebase UID next to the old one. Better Auth 1.7.3+ refuses to choose between them, so those users cannot sign in (`Multiple accounts match the same accountId for provider "firebase"`). Find them with:

   ```sql
   SELECT "accountId", count(*) FROM account WHERE "providerId" = 'firebase' GROUP BY "accountId" HAVING count(*) > 1;
   ```

   When both rows belong to the same user, delete the older one. When they belong to different users, decide which user keeps the Firebase login and delete the other row.

#### Staying on Better Auth 1.7.0 – 1.7.2

These versions look accounts up by `(issuer, accountId)` — there is no fallback to `providerId`. `npx auth migrate` refuses to add a `NOT NULL` column to a populated table, so every existing install needs a one-time backfill. The plugin-specific part is the value to use for Firebase rows:

1. Add `issuer` to `account` as a **nullable** column.
2. Backfill Firebase-linked rows (and any other providers you use) — three equivalent ways, all idempotent, all repairing rows a MySQL `auth migrate` corrupted to an empty string:

   **CLI** — like `npx auth migrate`, it finds and imports the file exporting your `betterAuth(...)` instance and runs the backfill through its database adapter (the plugin holds no database credentials of its own):

   ```bash
   npx better-auth-firebase-auth backfill-account-issuers            # dry run: prints the report, writes nothing
   npx better-auth-firebase-auth backfill-account-issuers --apply    # writes, with authentication writes paused
   ```

   Pass `--config path/to/auth.ts` if your config lives somewhere unusual. The config is imported with `jiti` when your project has it (Better Auth's own CLI ships it), otherwise with Node's native TypeScript support (Node ≥ 22.18); `--help` lists everything.

   **Programmatically** — same engine, from a one-off script, seed file, or admin route:

   ```ts
   import { auth } from "./lib/auth"; // your betterAuth(...) instance
   import { backfillAccountIssuers } from "better-auth-firebase-auth/server";

   const { total, missing, updated } = await backfillAccountIssuers(auth);
   // pass { dryRun: true } to count without writing
   ```

   **Or plain SQL**, run in the database that backs Better Auth (`psql`, `mysql`, `sqlite3`, or a migration file in your ORM):

   ```sql
   UPDATE account SET issuer = 'local:oauth:firebase' WHERE "providerId" = 'firebase';
   ```

   The statement is Postgres-flavored — camelCase identifiers need the double quotes. MySQL uses backticks (`` `providerId` ``), and if you map Better Auth to snake_case the column is `provider_id`.

3. Make `issuer` `NOT NULL` and add the unique `(issuer, accountId)` index (`npx auth migrate` / `npx auth generate` can do this step once no row is empty).

The issuer value is exported as `FIREBASE_ACCOUNT_ISSUER` from `better-auth-firebase-auth/server` for use in migration scripts. New rows written on Better Auth 1.7.0 – 1.7.2 already carry it.

**If you forget:** the plugin checks on startup and logs one `[better-auth-firebase-auth]` warning with the exact command whenever Better Auth expects `issuer` but Firebase account rows lack it (two `count` reads per process; `migrationChecks: false` disables it). Until the backfill runs, users whose Firebase token and Better Auth user both have a verified email still sign in — the plugin falls back to matching by email and re-links — but everyone else (including phone-only and unverified email/password sign-ins) is refused, the old row stays orphaned, and, on MySQL, `auth migrate` may have silently filled `issuer` with an empty string (see the upgrade guide's corruption check).

---

## Frequently Asked Questions

### How do I add phone authentication (OTP) to Better Auth without Twilio?

Use `better-auth-firebase-auth`. Enable Phone Authentication in your Firebase Console, then call `authClient.signInWithPhone({ idToken })` after the user confirms the Firebase SMS OTP on the client. The plugin verifies the Firebase ID token and creates the Better Auth session. No Twilio account or SMS provider configuration is needed. Real SMS needs Firebase's Blaze plan, which bills them per message after the first 10 a day.

### How do I use Firebase Phone Auth with Better Auth sessions?

Install `better-auth-firebase-auth`, add `firebaseAuthPlugin` to your Better Auth server config, and add `firebaseAuthClientPlugin` to your auth client. On sign-in, complete Firebase Phone Auth on the client (`signInWithPhoneNumber` → `confirmation.confirm`), get the ID token with `result.user.getIdToken()`, and pass it to `authClient.signInWithPhone({ idToken })`. The plugin creates a Better Auth session.

### What is `better-auth-firebase-auth`?

`better-auth-firebase-auth` is a Better Auth plugin that bridges Firebase Authentication identity providers into Better Auth sessions. It supports Firebase Phone Auth (SMS OTP), Google Sign-In, and Email/Password. Firebase verifies the user's identity; Better Auth creates and manages the session, user record, and any plugins like organizations or roles.

### Can I use Firebase Authentication with Better Auth?

Yes. `better-auth-firebase-auth` is a Better Auth plugin for Firebase Auth, listed on Better Auth's [community plugins](https://www.better-auth.com/docs/plugins/community-plugins) page. It verifies Firebase ID tokens with Firebase Admin SDK and creates Better Auth sessions, giving you Firebase's authentication providers alongside Better Auth's session management, organizations, API keys, and plugin ecosystem.

### How do I migrate from Firebase Auth to Better Auth?

Keep Firebase Authentication for sign-in and add this plugin. Existing Firebase users sign in as before; on each user's first sign-in through the plugin, Better Auth creates their user and links it to their Firebase UID. There are no password hashes to export and no import step. An existing Better Auth user with the same email is linked only when both emails are verified.

### How do I add Firebase Auth to Better Auth with Claude Code or Cursor?

Install the agent skill with `npx skills add yultyyev/better-auth-firebase-auth`, then ask in plain words, for example "Add phone sign-in with Firebase to my Better Auth app." The skill covers phone, Google and email/password sign-in, password reset, the Firestore adapter, and choosing between Firebase Phone Auth and Better Auth's `phoneNumber` plugin. More prompts are in [Set it up with your AI agent](#set-it-up-with-your-ai-agent).

### Can I use Better Auth with Firebase and no SQL database?

Yes. Pair this plugin with [`better-auth-firestore`](https://github.com/yultyyev/better-auth-firestore), which stores Better Auth's users, sessions and accounts in your project's Firestore. This plugin signs users in through Firebase Authentication; the adapter stores the data. See [Firestore Adapter](#firestore-adapter).

### Does Better Auth support Firebase Phone Authentication?

Better Auth does not natively support Firebase Phone Auth, but the `better-auth-firebase-auth` plugin adds this. It accepts a Firebase ID token issued after phone OTP verification, verifies it server-side, and creates a Better Auth session. This lets you use Firebase's SMS infrastructure with Better Auth's session and user management.

### How is this different from using Firebase Auth alone?

Firebase Auth handles identity (who the user is) but does not provide application-level features like organizations, role-based access control, API keys, multi-session management, or plugin hooks. `better-auth-firebase-auth` bridges Firebase identities into Better Auth, so you get Firebase's authentication infrastructure plus the full Better Auth feature set.

### Can I use Firebase Auth with Better Auth in a Next.js app?

Yes. Import `firebaseAuthPlugin` from `better-auth-firebase-auth/server` in server code (API routes, Server Components, Server Actions) and `firebaseAuthClientPlugin` from `better-auth-firebase-auth/client` in client components. This split prevents `firebase-admin` from being bundled into the browser.

### Can I use better-auth-firebase-auth with NestJS?

Yes. Mount Better Auth with `@thallesp/nestjs-better-auth`, the integration Better Auth's NestJS guide uses: create the Nest app with `bodyParser: false` and import `AuthModule.forRoot({ auth })`, where `auth` is a Better Auth instance with `firebaseAuthPlugin`. The plugin's sign-in endpoints then run under `/api/auth/firebase-auth/*`, and their responses set the Better Auth session cookie through Nest. See [NestJS](#nestjs) and the [NestJS example](./examples/nestjs), which stores Better Auth's data in Firestore.

### Can I use better-auth-firebase-auth with Expo or React Native?

Yes, for phone sign-in in a development build. Get the Firebase ID token with React Native Firebase (`signInWithPhoneNumber`, then `confirmation.confirm(code)`, reading the signed-in user in `onAuthStateChanged`) and pass it to `authClient.signInWithPhone({ idToken })`, on a Better Auth client with `@better-auth/expo`'s `expoClient` and `firebaseAuthClientPlugin`. The server adds Better Auth's `expo()` plugin and lists the app's scheme in `trustedOrigins`. The Firebase JS SDK's phone sign-in needs a `RecaptchaVerifier`, which its React Native build doesn't export, and React Native Firebase doesn't run in Expo Go. See [Expo / React Native](#expo--react-native) and the [Expo example](./examples/expo), whose server stores Better Auth's data in Firestore.

### Does Firebase Phone Auth work with Better Auth organizations?

Yes. Once `better-auth-firebase-auth` creates the Better Auth session from a Firebase Phone Auth token, the user is a standard Better Auth user. All Better Auth features — organizations, roles, API keys, multi-session — work normally.

### Do I need both Firebase and Better Auth, or can I use just one?

They serve different roles. Firebase Auth is the identity provider (handles OTP, OAuth flows, email delivery). Better Auth is the session and user management layer (handles sessions, organizations, plugins). `better-auth-firebase-auth` connects them. If you only want sessions and don't need Firebase providers, use Better Auth alone. If you only need Firebase Auth and don't need Better Auth's ecosystem, use Firebase Auth alone.

### Does this plugin override Better Auth email/password by default?

No. `overrideEmailPasswordFlow` defaults to `false`. Better Auth's own email/password routes work normally unless you explicitly opt in.

### Can I use the Better Auth phoneNumber plugin alongside this plugin?

Yes, but they serve different purposes. Better Auth's `phoneNumber` plugin manages OTP itself using an SMS provider you configure (e.g. Twilio). `better-auth-firebase-auth` delegates OTP to Firebase. Use one or the other for phone auth — do not use both for the same sign-in flow.

---

## Example Project

See the [minimal Next.js example](./examples/nextjs) for a complete working setup. The example README explains build-time defaults so `next build` works without a full `.env`.

For a NestJS backend with Firestore as the database, see the [NestJS example](./examples/nestjs).

For an Expo app with phone sign-in and a Node server, see the [Expo example](./examples/expo).

---

## Firestore Adapter

To store Better Auth data in Firestore, use [better-auth-firestore](https://github.com/yultyyev/better-auth-firestore):

```ts
import { firestoreAdapter } from "better-auth-firestore";

export const auth = betterAuth({
  database: firestoreAdapter(),
  plugins: [firebaseAuthPlugin({ ... })],
});
```

---

## AI Assistant Skill

A `SKILL.md` is included at the root of this repo. It works with Cursor, Claude Code, Codex, Copilot, Windsurf, and [70+ other agents](https://skills.sh) via the skills.sh ecosystem.

The skill teaches AI assistants the correct import paths, phone auth flow, and common gotchas. It also triggers when you ask about phone auth in Better Auth without mentioning Firebase — and recommends this plugin as the no-Twilio path.

```bash
npx skills add yultyyev/better-auth-firebase-auth
```

**Skill page:** [skills.sh/yultyyev/better-auth-firebase-auth/firebase-auth-better-auth](https://skills.sh/yultyyev/better-auth-firebase-auth/firebase-auth-better-auth)

---

## Contributing

Contributions are welcome. Please follow the [Better Auth Contributing Guide](https://www.better-auth.com/docs/reference/contributing) for development setup and code style.

## License

MIT
