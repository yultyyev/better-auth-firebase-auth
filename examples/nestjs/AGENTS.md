This directory is the NestJS backend example for the **better-auth-firebase-auth** plugin, with **better-auth-firestore** as Better Auth's database. The README's NestJS section quotes `src/` and `client/`, so change them together. For plugin source, tests, and release workflow, see the repository root [AGENTS.md](../../AGENTS.md).

- `pnpm test:example nestjs` (from the repo root) runs `test/integration.test.mjs` against the Firebase Auth and Firestore emulators, through the shared helper in `scripts/example-test/`. It installs the packed plugin tarball into a copy of this folder, so run it after changing anything here.
- Nest needs parameter decorators: `tsconfig.json` sets `experimentalDecorators`, and `biome.json` enables `unsafeParameterDecoratorsEnabled` for this folder only.
