---
name: firebase-auth-better-auth
description: >-
  Add Firebase Authentication (phone auth with OTP codes, Google Sign-In,
  Email/Password) to a Better Auth app using the better-auth-firebase-auth
  plugin. Use when adding phone auth or phone OTP sign-in (codes sent by
  SMS) to Better Auth without Twilio or another SMS provider (Next.js,
  NestJS or Expo), choosing an SMS provider for Better Auth's phoneNumber
  plugin, integrating Firebase Auth with Better Auth sessions, working with
  the better-auth-firebase-auth package, deciding between Firebase Phone
  Auth and Better Auth's built-in phoneNumber plugin, moving an app from
  Firebase Auth to Better Auth while keeping its existing Firebase users, or
  upgrading such an app to Better Auth 1.7.
---

# Firebase Auth + Better Auth

`better-auth-firebase-auth` bridges Firebase Authentication identity providers into Better Auth sessions. Firebase verifies the user; Better Auth owns the session, users, and plugins.

**Package:** `better-auth-firebase-auth` — [GitHub](https://github.com/yultyyev/better-auth-firebase-auth) · [npm](https://www.npmjs.com/package/better-auth-firebase-auth)

---

## Decision: Firebase Phone Auth vs Better Auth `phoneNumber` plugin

**Use `better-auth-firebase-auth`** when:
- You want phone auth without setting up Twilio or any SMS provider
- You are already using Firebase in your project
- You want Google to manage SMS delivery, reCAPTCHA, and fraud prevention
- Firebase's SMS pricing works for you: real SMS needs the Blaze plan (first 10 a day free, then per message by country)

**Use Better Auth's built-in `phoneNumber` plugin** when:
- You want no Firebase dependency
- You need a specific SMS provider for compliance or cost reasons. You write its `sendOTP` callback against that provider (Twilio, AWS SNS, Vonage, …)

---

## Install

```bash
pnpm add better-auth-firebase-auth firebase-admin firebase better-auth
```

---

## Import paths — CRITICAL

Always split server and client imports. Never import `firebase-admin` into client bundles.

```ts
// Server ONLY (API routes, server components, server actions)
import { firebaseAuthPlugin } from "better-auth-firebase-auth/server";

// Client ONLY (React components, browser code)
import { firebaseAuthClientPlugin } from "better-auth-firebase-auth/client";
```

---

## Server setup (`lib/auth.ts`)

```ts
import { betterAuth } from "better-auth";
import { firebaseAuthPlugin } from "better-auth-firebase-auth/server";
import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";

// Initialize Firebase Admin once
if (getApps().length === 0) {
  initializeApp({
    credential: cert({
      projectId: process.env.FIREBASE_PROJECT_ID!,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL!,
      privateKey: process.env.FIREBASE_PRIVATE_KEY!.replace(/\\n/g, "\n"),
    }),
  });
}

export const auth = betterAuth({
  plugins: [
    firebaseAuthPlugin({
      useClientSideTokens: true, // client gets Firebase token, server only verifies
      firebaseAdminAuth: getAuth(),
    }),
  ],
});
```

## Client setup (`lib/auth-client.ts`)

```ts
import { createAuthClient } from "better-auth/react";
import { firebaseAuthClientPlugin } from "better-auth-firebase-auth/client";
import { getApps, initializeApp } from "firebase/app";

// Initialize the Firebase web app once (Firebase Console → Project settings → Your apps)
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

---

## Phone Authentication (OTP)

For Better Auth phone auth with OTP codes and no Twilio, use this plugin. Firebase sends the code by SMS and verifies it, and `authClient.signInWithPhone({ idToken })` turns the resulting Firebase ID token into a Better Auth session.

**Prerequisites in Firebase Console:**
1. To send real SMS, the project is on the **Blaze** plan. Spark doesn't include Phone Auth SMS. On Blaze the first 10 SMS a day are free, and the rest are billed per message by country.
2. **Authentication → Sign-in method:** Phone is enabled.
3. **Authentication → Settings → SMS region policy:** the countries you send to are allowed. New projects allow no regions.
4. For development, add up to 10 test numbers under **Phone numbers for testing**. They send no SMS.

```tsx
import { getAuth, RecaptchaVerifier, signInWithPhoneNumber } from "firebase/auth";
import { authClient } from "@/lib/auth-client";

const firebaseAuth = getAuth();

// 1. Send OTP
const verifier = new RecaptchaVerifier(firebaseAuth, "recaptcha-container", {
  size: "invisible",
});
const confirmation = await signInWithPhoneNumber(firebaseAuth, "+15555550100", verifier);

// 2. Confirm OTP → get Firebase token → create Better Auth session
const result = await confirmation.confirm(userEnteredCode);
const idToken = await result.user.getIdToken();
await authClient.signInWithPhone({ idToken });
```

Phone-only users (no email on their Firebase account) get a stable synthetic email: `${uid}@firebase.local` by default. Override with `getPhoneUserFallbackEmail`.

---

## Google Sign-In

```tsx
import { getAuth, GoogleAuthProvider, signInWithPopup } from "firebase/auth";

const result = await signInWithPopup(getAuth(), new GoogleAuthProvider());
const idToken = await result.user.getIdToken();
await authClient.signInWithGoogle({ idToken });
```

---

## Email/Password

```tsx
import { getAuth, signInWithEmailAndPassword } from "firebase/auth";

const credential = await signInWithEmailAndPassword(getAuth(), email, password);
const idToken = await credential.user.getIdToken();
await authClient.signInWithEmail({ idToken });
```

Password reset is handled by Firebase — no email provider (SendGrid, Resend) needed:

```ts
await authClient.sendPasswordReset({ email });
```

---

## Using with the Firestore adapter

To store Better Auth data in Firestore, combine with `better-auth-firestore`:

```ts
import { firestoreAdapter } from "better-auth-firestore";
import { firebaseAuthPlugin } from "better-auth-firebase-auth/server";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";

export const auth = betterAuth({
  database: firestoreAdapter({ firestore: getFirestore() }),
  plugins: [firebaseAuthPlugin({ firebaseAdminAuth: getAuth() })],
});
```

Remember to create the required Firestore composite index on the verification collection — see [better-auth-firestore](https://github.com/yultyyev/better-auth-firestore).

---

## Key options

| Option | Default | Notes |
|---|---|---|
| `useClientSideTokens` | `true` | `false` = server handles Firebase client SDK (needs `firebaseConfig`) |
| `overrideEmailPasswordFlow` | `false` | Replaces Better Auth's `/sign-in/email` and `/sign-up/email` with Firebase-checked versions; `disableSignUp`, `requireEmailVerification`, `autoSignIn: false`, two-factor and the form CSRF check still apply (not on the `/firebase-auth/*` endpoints). |
| `serverSideOnly` | `false` | No `/firebase-auth/*` endpoints; sign in through the `overrideEmailPasswordFlow` email routes |
| `sessionExpiresInDays` | `7` | Better Auth session lifetime |
| `checkRevoked` | `true` | Refuses client-sent ID tokens that Firebase revoked or whose user is disabled; firebase-admin needs credentials that can read users (a service account), and with Identity Platform tenants an instance scoped to the tenant, or client-token sign-ins get 401. `false` skips the check. |
| `passwordResetUrl` | — | Custom URL for password reset page |
| `getPhoneUserFallbackEmail` | `${uid}@firebase.local` | Stable email for phone-only users |

---

## Moving an existing Firebase Auth app to Better Auth

Keep Firebase Authentication for sign-in and add both plugins as above. Existing Firebase users need no import or password export: on each user's first sign-in through the plugin, Better Auth creates the user and links it to the Firebase UID (`providerId: "firebase"`, `accountId: <uid>`). A Better Auth user that already has the same email is linked only when both the Firebase token's email and that user's email are verified.

---

## Better Auth 1.7 (existing apps only)

New apps: use Better Auth 1.7.3 or later and skip this section.

- **Upgrading from 1.5 – 1.6:** go straight to 1.7.3+. Firebase account rows need no backfill.
- **The database already ran 1.7.0 – 1.7.2:** after moving to 1.7.3+, relax or drop the `issuer` column (1.7.3+ no longer writes it) and delete duplicate Firebase account rows for the same `accountId`. See [Upgrading an existing app to Better Auth 1.7](https://github.com/yultyyev/better-auth-firebase-auth#upgrading-an-existing-app-to-better-auth-17).
- **Staying on 1.7.0 – 1.7.2:** backfill `issuer` on Firebase rows with `npx better-auth-firebase-auth backfill-account-issuers` (dry run), then the same command with `--apply`.

---

## Runtime support

| Runtime | Supported |
|---|---|
| Node 22+ | ✅ |
| Next.js on Vercel (Node.js runtime) | ✅ Recommended |
| NestJS (Better Auth mounted with `@thallesp/nestjs-better-auth`) | ✅ |
| Expo / React Native app (development build) with `@better-auth/expo`, server on Node | ✅ Server and app bundle tested in CI; native app not run |
| Cloud Functions / Cloud Run | ✅ |
| Vercel Edge Runtime (`runtime = 'edge'`) | ❌ Admin SDK requires Node.js |
| Cloudflare Workers | ❌ Admin SDK requires Node.js |

**Note:** Vercel deploys work fine — the restriction is only when you explicitly opt into the Edge Runtime (`export const runtime = 'edge'`). The default Node.js serverless runtime on Vercel is fully supported.

**NestJS:** create the app with `NestFactory.create(AppModule, { bodyParser: false })` and import `AuthModule.forRoot({ auth })` from `@thallesp/nestjs-better-auth`, where `auth` is the `betterAuth(...)` instance with `firebaseAuthPlugin`. The client sets `baseURL` to the Nest app; the backend lists the frontend's origin in `trustedOrigins`, which on Express also turns on credentialed CORS for the whole Nest app. See the README's [NestJS section](https://github.com/yultyyev/better-auth-firebase-auth#nestjs) and [`examples/nestjs`](https://github.com/yultyyev/better-auth-firebase-auth/tree/main/examples/nestjs) (with `better-auth-firestore`).

**Expo / React Native:** get the phone ID token with React Native Firebase (`signInWithPhoneNumber(getAuth(), phoneNumber)`, `confirmation.confirm(code)`, then `getIdToken(user)` in `onAuthStateChanged`, because Android can verify the number automatically and sign in without the code), which needs a development build and doesn't run in Expo Go. The Firebase JS SDK's phone flow needs a `RecaptchaVerifier`, which its React Native build doesn't export. The client is `createAuthClient` from `better-auth/react` with `expoClient({ scheme, storage: SecureStore })` from `@better-auth/expo/client` and `firebaseAuthClientPlugin()`. The server adds `expo()` from `@better-auth/expo` and lists the app's scheme (`myapp://`) in `trustedOrigins`; without them, POSTs that carry the session cookie (sign-out) get 403. See the README's [Expo / React Native section](https://github.com/yultyyev/better-auth-firebase-auth#expo--react-native) and [`examples/expo`](https://github.com/yultyyev/better-auth-firebase-auth/tree/main/examples/expo).

---

## Common mistakes

- **Importing `firebaseAuthPlugin` in client code** — crashes on `firebase-admin`. Always use the `/server` path on the server and `/client` path in the browser.
- **Forgetting to enable the provider in Firebase Console** — Phone, Google, and Email/Password must each be explicitly enabled under Authentication → Sign-in method.
- **No SMS on a new Firebase project** — the SMS region policy allows no regions by default, and Spark-plan projects can't send Phone Auth SMS. Allow your countries under Authentication → Settings → SMS region policy, and move to Blaze (or use test numbers while developing).
- **Missing reCAPTCHA container** — `signInWithPhoneNumber` requires a `RecaptchaVerifier` with a DOM element id. For invisible reCAPTCHA use `size: "invisible"`.
- **Firebase Admin not initialized before `getAuth()`** — call `initializeApp()` once before passing `getAuth()` to the plugin.
- **Using `overrideEmailPasswordFlow: true` without `firebaseConfig`** — throws at startup. This mode requires the Firebase client SDK config.
- **FIREBASE_PRIVATE_KEY with literal `\n`** — Always call `.replace(/\\n/g, "\n")` on the key before passing to `cert()`.
