#!/usr/bin/env bash
#
# Runs examples/<name>/test/*.test.mjs against the Firebase Auth and Firestore
# emulators. Usage: pnpm test:example <name>
#
# Starts the emulators with firebase-tools (needs Java 21+). If
# FIREBASE_AUTH_EMULATOR_HOST and FIRESTORE_EMULATOR_HOST are already set,
# the tests use those emulators instead.

set -euo pipefail

NAME="${1:?usage: pnpm test:example <name>}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TEST_DIR="$REPO_ROOT/examples/$NAME/test"
FIREBASE_TOOLS="firebase-tools@15.37.0"
PROJECT_ID="demo-better-auth-example"

if [[ ! -d "$TEST_DIR" ]]; then
	echo "error: $TEST_DIR does not exist" >&2
	exit 1
fi

# The test installs and builds a copy of the example, so allow it time.
TEST=(node --test --test-timeout=600000 "$TEST_DIR"/*.test.mjs)

if [[ -n "${FIREBASE_AUTH_EMULATOR_HOST:-}" && -n "${FIRESTORE_EMULATOR_HOST:-}" ]]; then
	export GCLOUD_PROJECT="${GCLOUD_PROJECT:-$PROJECT_ID}"
	exec "${TEST[@]}"
fi

# emulators:exec runs its script through a shell, so quote every word.
exec npx --yes "$FIREBASE_TOOLS" emulators:exec \
	--config "$REPO_ROOT/scripts/example-test/firebase.json" \
	--only auth,firestore \
	--project "$PROJECT_ID" \
	"$(printf '%q ' "${TEST[@]}")"
