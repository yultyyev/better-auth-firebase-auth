# Better Auth Firebase Auth - NestJS Example

A NestJS backend that signs users in with Firebase through `better-auth-firebase-auth` and stores Better Auth's users, sessions and accounts in Firestore through [`better-auth-firestore`](https://github.com/yultyyev/better-auth-firestore). Better Auth is mounted with [`@thallesp/nestjs-better-auth`](https://github.com/ThallesP/nestjs-better-auth), the integration Better Auth's [NestJS guide](https://www.better-auth.com/docs/integrations/nestjs) uses.

- `src/auth.ts`: Firebase Admin, Better Auth with the Firestore adapter and the Firebase plugin
- `src/main.ts`, `src/app.module.ts`: the Nest mount (`bodyParser: false`, `AuthModule.forRoot({ auth })`)
- `src/me.controller.ts`: a route that needs a session
- `client/`: the browser side, an auth client pointed at the Nest app and a Google sign-in
- `test/integration.test.mjs`: signs in through the running app against the Firebase emulators

## Run it

From the repository root, build the plugin, then install again so the example picks up `dist/` (it installs a copy of the plugin), then build the example:

```bash
pnpm install
pnpm build
pnpm install
pnpm --filter better-auth-firebase-auth-nestjs-example build
```

Copy `.env.example` to `.env` and fill it in, then start the app:

```bash
cd examples/nestjs
cp .env.example .env
node --env-file=.env dist/main.js
```

Better Auth answers on `http://localhost:3000/api/auth`, and `GET /me` returns the signed-in user.

**Against a Firebase project:** set `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL` and `FIREBASE_PRIVATE_KEY` from a service account key (Firebase Console → **Project settings** → **Service accounts**), and create a Firestore database in the project. With `FIREBASE_PRIVATE_KEY` empty, the Admin SDK uses Application Default Credentials instead (Cloud Run, or `gcloud auth application-default login`).

**Against the emulators:** run `npx firebase-tools emulators:start --only auth,firestore --project demo-better-auth-example` (needs Java 21+), then in `.env` set `FIREBASE_PROJECT_ID=demo-better-auth-example`, empty `FIREBASE_CLIENT_EMAIL` and `FIREBASE_PRIVATE_KEY` (a non-empty key makes the Admin SDK parse it), and uncomment `FIREBASE_AUTH_EMULATOR_HOST` and `FIRESTORE_EMULATOR_HOST`. Never set those two in production or any shared deployment: with `FIREBASE_AUTH_EMULATOR_HOST` set, the Admin SDK accepts unsigned emulator tokens, so anyone could sign in as anyone.

## Test

From the repository root:

```bash
pnpm test:example nestjs
```

It needs Java 21+ for the emulators and runs `test/integration.test.mjs` through the shared helper in [`scripts/example-test`](../../scripts/example-test/helper.mjs):

1. Packs this repository into a tarball and installs it, in place of `file:../..`, into a copy of this folder outside the workspace.
2. Builds the copy and starts it with `pnpm start`.
3. Gets Firebase ID tokens from the Auth emulator, for email/password and for a phone number (the SMS code comes from the emulator).
4. For each token, checks that:
   - the plugin's sign-in endpoint sets the session cookie;
   - `get-session` returns the user;
   - `/me` answers 200 with the cookie and 401 without it;
   - the Firestore emulator holds the user, session and account documents;
   - sign-out ends the session.

CI runs it on pull requests to `main`.
