# AI Assistant Guidelines

This document provides additional context for AI assistants working on this Better Auth Firebase Auth plugin project. **Please read [README.md](./README.md) first** for project overview and features.

**Note:** All planned phases are complete. The plugin is fully implemented and ready for use.

## Quick Reference

- **Main Documentation:** See [README.md](./README.md) for project overview
- **Contributing Guidelines:** See [Better Auth Contributing Guide](https://www.better-auth.com/docs/reference/contributing)
- **Plugin Architecture:** See [Better Auth Plugin Guide](https://www.better-auth.com/docs/guides/your-first-plugin)

## Current Project State

**Phase 1: Project Foundation** ✅ Complete
**Phase 2: Types and Core Structure** ✅ Complete
**Phase 3: Server Plugin - Endpoints** ✅ Complete
**Phase 4: Server Plugin - Hooks** ✅ Complete
**Phase 5: Client Plugin - Methods** ✅ Complete
**Phase 6: Tests** ✅ Complete
**Phase 7: CI/CD and Example Project** ✅ Complete

## Supported Firebase Auth Providers

The plugin currently implements a subset of Firebase Authentication methods:

### Implemented Providers

- **Google OAuth** (`/firebase-auth/sign-in-with-google` endpoint)
- **Email/Password** (`/firebase-auth/sign-in-with-email` endpoint)
- **Phone/SMS** (`/firebase-auth/sign-in-with-phone` endpoint) - Firebase sends and verifies the SMS code client-side; the endpoint verifies the resulting ID token
- **Password Reset** with email verification and custom URLs
  - `/firebase-auth/send-password-reset` - Send reset email
  - `/firebase-auth/verify-password-reset-code` - Verify reset code
  - `/firebase-auth/confirm-password-reset` - Complete password reset

### Not Implemented (but available in Firebase Auth)

**Social Providers:**
- Facebook, GitHub, Twitter/X, Microsoft, Apple, Yahoo, LinkedIn

**Other Methods:**
- Multi-factor authentication (MFA)
- Anonymous authentication
- Custom authentication tokens
- SAML/OIDC providers
- Game Center (iOS), Play Games (Android)

### Key Implementation Pattern

All authentication methods follow the same core flow:

1. **Get Firebase ID token** (client-side or server-side)
2. **Verify token** with Firebase Admin SDK (`adminAuth.verifyIdToken()`)
3. **Create/update Better Auth user** via `internalAdapter.createUser()` / `internalAdapter.updateUser()`
4. **Create Better Auth session** via `internalAdapter.createSession()`
5. **Store account link** via `internalAdapter.linkAccount()` / `internalAdapter.updateAccount()` with `providerId: "firebase"`, `accountId: <Firebase UID>`, plus `issuer: FIREBASE_ACCOUNT_ISSUER` on Better Auth 1.7.0 – 1.7.2

When adding new providers, follow the `signInWithGoogle` endpoint pattern as a reference implementation.

### Important Notes

- All Firebase authentication methods use `providerId: "firebase"` in account records
- A user's `emailVerified` only goes up: a token for the stored address can verify it but never unverify it, so Better Auth's own email verification sticks
- `accountId` is the Firebase UID; on Better Auth 1.7.0 – 1.7.2 rows also carry `issuer: FIREBASE_ACCOUNT_ISSUER` (`"local:oauth:firebase"`)
- User, account, and session operations all go through `internalAdapter` (not `adapter`) for proper database hooks and secondary storage support
- Better Auth 1.7 replaced `findOAuthUser` with `findAccountOwnerByKey`. 1.7.0 – 1.7.2 key accounts by `(issuer, accountId)` and declare a required `account.issuer` field; 1.5 – 1.6 and 1.7.3+ key them by `(providerId, accountId)`. `findFirebaseAccountOwner` in `src/firebase-auth-plugin.ts` feature-detects both (`findAccountOwnerByKey` on the internal adapter, `issuer` in `context.tables.account.fields`) so one build supports every line. CI runs the tests against 1.5, 1.6, 1.7.2, and the latest 1.7 — keep that matrix green when touching the lookup

## Project Files

The project is complete and includes:
- **Configuration files:** `package.json`, `tsconfig.json`, `tsconfig.build.json`, `vitest.config.ts`, `biome.json`
- **Build tooling:** `.gitignore`, `.releaserc.json`
- **Documentation:** `README.md`, `AGENTS.md`, `LICENSE`
- **Source code:**
  - `src/types.ts` - TypeScript interfaces and types
  - `src/firebase-auth-plugin.ts` - Server plugin with endpoints and hooks
  - `src/firebase-auth-client-plugin.ts` - Client plugin with methods
  - `src/index.ts` - Main exports
  - `src/cli.ts` - `npx better-auth-firebase-auth backfill-account-issuers` CLI (Better Auth 1.7 `account.issuer` backfill)
- **Tests:**
  - `src/firebase-auth-plugin.test.ts` - Server plugin tests (Firebase mocked)
  - `src/firebase-auth-plugin.emulator.test.ts` - Server plugin sign-in flows against the Firebase Auth emulator, nothing mocked (`pnpm test:emulator`)
  - `src/firebase-auth-plugin.firebase-missing.test.ts` - Startup check with `firebase` failing to load
  - `src/firebase-auth-client-plugin.test.ts` - Client plugin tests
  - `src/cli.test.ts` - CLI tests
- **CI/CD:** GitHub Actions workflows for testing and releases
- **Examples:**
  - `examples/nextjs/` - Minimal Next.js example project (no database); CI signs in through it against the Auth emulator
  - `examples/nestjs/` - NestJS backend with Firestore (`better-auth-firestore`); the README's NestJS section quotes it
  - `examples/expo/` - Expo app (development build) with phone sign-in through React Native Firebase and `@better-auth/expo`, plus a Node server in `server/` with Firestore; the README's Expo / React Native section quotes it
  - `scripts/example-test/` - Shared emulator test helper: runs `examples/<name>/test/*.test.mjs` against the Firebase Auth and Firestore emulators, and the plugin's `src/*.emulator.test.ts` against the Auth emulator

## Project Structure

```
src/
  firebase-auth-plugin.ts      # Server plugin implementation (endpoints and hooks complete)
  firebase-auth-client-plugin.ts # Client plugin implementation (methods complete)
  index.ts                      # Export both plugins and types
  types.ts                      # Plugin-specific types and interfaces
  cli.ts                        # backfill-account-issuers CLI (package bin)
examples/
  nextjs/                       # Minimal Next.js example project
  nestjs/                       # NestJS backend example (Firestore), tested in CI
  expo/                         # Expo phone sign-in example with a Node server (Firestore), tested in CI
scripts/
  example-test/                 # Emulator test helper for examples/* and src/*.emulator.test.ts
.github/
  workflows/
    release.yml                 # Release workflow (manual: workflow_dispatch)
    ci.yml                      # CI workflow for PRs (checks, Better Auth compat matrix with emulator tests, examples matrix)
```

## Key Implementation Patterns

### Server Plugin Structure

- Export a function that returns a `BetterAuthPlugin`
- Plugin must have unique `id: "firebase-auth"`
- Use `createAuthEndpoint` from `better-auth/api` for endpoints
- Prefer `createAuthMiddleware` from `better-auth/api` for hooks
- Keep fallback compatibility with `better-auth/plugins` for older Better Auth versions
- Follow Better Auth plugin patterns from [plugin guide](https://www.better-auth.com/docs/guides/your-first-plugin)

### Client Plugin Structure

- Export a function that returns a `BetterAuthClientPlugin`
- Use `$InferServerPlugin` to infer types from server plugin
- Use `getActions` to provide client-side methods
- Methods should accept one data argument and optional `fetchOptions`

### Account Storage

- All Firebase Auth methods use `providerId: "firebase"` in account records
- `accountId` is the Firebase UID; `issuer` is `FIREBASE_ACCOUNT_ISSUER` on Better Auth 1.7.0 – 1.7.2 only
- Use `context.internalAdapter.linkAccount()` / `updateAccount()` for account records

### Endpoint Creation Pattern

```ts
import { createAuthEndpoint } from "better-auth/api";

endpoints: {
	signInWithGoogle: createAuthEndpoint("/firebase-auth/sign-in-with-google", {
		method: "POST",
	}, async (ctx) => {
		// Implementation
		return ctx.json({ success: true });
	}),
}
```

### Hook Pattern

```ts
import { createAuthMiddleware } from "better-auth/api";

hooks: {
	before: [
		{
			matcher: (context) => context.path === "/sso/register",
			handler: createAuthMiddleware(async (ctx) => {
				// Implementation
				return { context: ctx };
			}),
		},
	],
}
```

### Error Handling Pattern

```ts
import { APIError } from "better-auth/api";

if (!token) {
	throw new APIError("BAD_REQUEST", { message: "Token is required" });
}
```

### User and Session Creation

- Use `context.internalAdapter.createUser()` / `updateUser()` to create/update users (`createUser` takes a provisioning `source` on 1.7; older versions ignore it)
- Use `context.internalAdapter.createSession()` to create sessions
- Map Firebase user data (uid, email, name, photoURL) to Better Auth user schema

## Important Constraints

- When `serverSideOnly: true`, none of the `/firebase-auth/*` endpoints are registered (the `overrideEmailPasswordFlow` email routes still are)
- When `serverSideOnly: true`, client plugin returns empty object from `getActions`
- When `useClientSideTokens: false`, `firebaseConfig` is required
- When `overrideEmailPasswordFlow: true`, `firebaseConfig` is required
- All `/firebase-auth/*` endpoints should be conditionally registered based on `serverSideOnly` flag
- Password reset requires Firebase Client SDK (needs `firebaseConfig`)
- `firebase` and `firebase-admin` are optional peers (`peerDependenciesMeta`); `/client` must not import either at runtime
- Import `firebase/*` only inside a `try`, so bundlers treat it as optional; when `firebaseConfig` is in use, `init` loads `firebase` and fails if it can't
- `overrideEmailPasswordFlow: true` registers endpoints keyed `signInEmail` and `signUpEmail`, which replace Better Auth's `/sign-in/email` and `/sign-up/email` (plugin endpoints win over core ones with the same key)
- Keep them endpoints, not before hooks: a before hook that answers a request skips the route's middleware (Better Auth's `formCsrfMiddleware`) and other plugins' after hooks (two-factor). Inside them, keep Better Auth's own rules for these routes (`disableSignUp`, `requireEmailVerification`); `src/firebase-auth-plugin.emulator.test.ts` checks each rule, two-factor and cross-site form posts
- The `better-auth` peer floor stays `>=1.5.0` until the next major drops 1.5 ([issue #152](https://github.com/yultyyev/better-auth-firebase-auth/issues/152))

## Code Style

- Use BiomeJS for formatting (tab indentation)
- Follow TypeScript strict mode
- Avoid using Classes (follow Better Auth conventions)
- Keep functions small and focused
- Use meaningful variable and function names

## Testing

- Place test files next to source files they test
- Use Vitest for testing
- Use Better Auth test helpers when available
- Test all code paths and error scenarios
- Test with both `useClientSideTokens: true` and `false`
- Test with `overrideEmailPasswordFlow: true` and `false`
- Test with `serverSideOnly: true` and `false`
- Sign-in behavior goes in `src/firebase-auth-plugin.emulator.test.ts` too: it runs a real Better Auth instance and firebase-admin against the Firebase Auth emulator, with tokens from `scripts/example-test/helper.mjs` (`signUpWithEmail`, `signInWithPhone`, `signInWithGoogle`, `oobCodeFor`). Every sign-in checks the session cookie, get-session, and the user and account rows. Known plugin bugs are pinned with `expectKnownBug(bug, assertion)`, which throws once a fix makes the assertion pass; then replace it with the plain assertion. `pnpm test` leaves these tests out; CI runs them on every Better Auth version in the compat matrix
- Examples with a `test/` folder get an integration test through `scripts/example-test/helper.mjs`. It installs the packed tarball into a copy of the example, starts it, and signs in against the Firebase Auth and Firestore emulators. Add the example to the `examples` matrix in `.github/workflows/ci.yml`

## Build Commands

- `pnpm install` - Install dependencies
- `pnpm build` - Build the project
- `pnpm test` - Run the unit tests (Firebase mocked)
- `pnpm test:emulator` - Run `src/*.emulator.test.ts` against the Firebase Auth emulator (Node only, no Java)
- `pnpm test:example <name>` - Run `examples/<name>/test` against the Firebase emulators (needs Java 21+)
- `pnpm lint` - Check for linting issues
- `pnpm lint:fix` - Fix auto-fixable linting issues

## Commit Messages

Follow Conventional Commits format:

- `feat(firebase-auth): description` - New features
- `fix(server): description` - Bug fixes
- `docs: description` - Documentation changes
- `chore: description` - Build/tooling changes
- `test(server): description` - Test changes

### What publishes a release

Nothing publishes on merge. A maintainer runs the Release workflow by hand
(`gh workflow run release.yml -R yultyyev/better-auth-firebase-auth`), and
`semantic-release` then publishes from the commits on `main` since the last tag:
`feat` (minor), `fix` (patch) and `docs(readme)` (patch, because npmjs.com shows
the README from the published package). `chore`, `test`, and `docs` with any
other scope never publish, and never appear in the changelog. See
[.github/RELEASE.md](./.github/RELEASE.md).

Dependency bumps land as `chore(deps)` / `chore(deps-dev)` and are inert on
purpose: the package ships only `dist/` and declares every runtime dependency
as a peer, so a bump cannot change the published artifact. Merge Dependabot
PRs as-is.

Use `fix(deps):` or `fix(security):` when a change *should* reach consumers --
a `peerDependencies` range change, or a rebuild worth publishing. Those cut a
patch and show up in the changelog under Bug Fixes.

## References

- [Better Auth Plugin Guide](https://www.better-auth.com/docs/guides/your-first-plugin)
- [Better Auth Plugin Concepts](https://www.better-auth.com/docs/concepts/plugins)
- [Better Auth Contributing Guide](https://www.better-auth.com/docs/reference/contributing)
- [Better Auth Firestore Package](https://github.com/yultyyev/better-auth-firestore) (reference implementation)
