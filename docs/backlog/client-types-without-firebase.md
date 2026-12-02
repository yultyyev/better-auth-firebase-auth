# `/client` declarations without the Firebase SDKs

`dist/types.d.ts` imports `FirebaseOptions` from `firebase/app` and `Auth` from
`firebase-admin/auth`, and `/client` reaches it through
`FirebaseAuthPluginOptions`. A client-only app that installs neither optional
peer gets two TS2307 errors with `skipLibCheck: false`. It doesn't matter today:
Better Auth's own declarations fail that setting too (`bun:sqlite`, even with
`@types/node`), and Expo and most templates set `skipLibCheck: true`. Worth
doing if Better Auth's declarations become clean. Coordinate with #121, which
makes the client plugin's type come from the server plugin's.
