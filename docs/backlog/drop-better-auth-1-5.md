# Drop Better Auth 1.5 at the next major

At the next major, raise the `better-auth` peer floor to `>=1.6.0` and take 1.5 out of the CI compat matrix. Then remove the 1.5 cookie pin (`HOOK_RESPONSE_HEADERS_DROPPED` and `expectKnownBug`) from `src/firebase-auth-plugin.emulator.test.ts` and the "needs 1.6+" notes from README, `AGENTS.md` and `SKILL.md`.

Why: on 1.5, `overrideEmailPasswordFlow` and `serverSideOnly` set no session cookie (1.5 drops a before hook's response headers), and 1.5 is a small share of Better Auth's npm downloads.
