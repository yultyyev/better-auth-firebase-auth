#!/usr/bin/env bash
#
# Runs tests against the Firebase emulators.
#
#   run.sh <name>
#       examples/<name>/test/*.test.mjs against the Auth and Firestore
#       emulators (pnpm test:example <name>).
#   run.sh [--only <emulators>] -- <command...>
#       any command, with the emulators listed in --only (default
#       auth,firestore) running. pnpm test:emulator runs the plugin's
#       src/*.emulator.test.ts this way, with the Auth emulator only.
#
# Starts the emulators with firebase-tools. The Firestore emulator needs Java
# 21+; the Auth emulator runs on Node alone. If FIREBASE_AUTH_EMULATOR_HOST
# (and FIRESTORE_EMULATOR_HOST, when Firestore is needed) are already set, the
# tests use those emulators instead.

set -euo pipefail

USAGE="usage: run.sh <name> | run.sh [--only <emulators>] -- <command...>"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
FIREBASE_TOOLS="firebase-tools@15.37.0"
PROJECT_ID="demo-better-auth-example"
ONLY="auth,firestore"

if [[ "${1:-}" == "--only" ]]; then
	ONLY="${2:?$USAGE}"
	shift 2
fi
for EMULATOR in ${ONLY//,/ }; do
	if [[ "$EMULATOR" != auth && "$EMULATOR" != firestore ]]; then
		echo "error: --only takes auth and firestore, not $EMULATOR" >&2
		exit 1
	fi
done

if [[ "${1:-}" == "--" ]]; then
	shift
	TEST=("${@:?$USAGE}")
else
	NAME="${1:?$USAGE}"
	TEST_DIR="$REPO_ROOT/examples/$NAME/test"
	if [[ ! -d "$TEST_DIR" ]]; then
		echo "error: $TEST_DIR does not exist" >&2
		exit 1
	fi
	# The test installs and builds a copy of the example, so allow it time.
	TEST=(node --test --test-timeout=600000 "$TEST_DIR"/*.test.mjs)
fi

# Use emulators that are already running when every one --only names has its
# host set.
RUNNING=1
[[ ",$ONLY," == *,auth,* && -z "${FIREBASE_AUTH_EMULATOR_HOST:-}" ]] && RUNNING=
[[ ",$ONLY," == *,firestore,* && -z "${FIRESTORE_EMULATOR_HOST:-}" ]] && RUNNING=
if [[ -n "$RUNNING" ]]; then
	export GCLOUD_PROJECT="${GCLOUD_PROJECT:-$PROJECT_ID}"
	exec "${TEST[@]}"
fi

# emulators:exec runs its script through a shell, so quote every word.
exec npx --yes "$FIREBASE_TOOLS" emulators:exec \
	--config "$REPO_ROOT/scripts/example-test/firebase.json" \
	--only "$ONLY" \
	--project "$PROJECT_ID" \
	"$(printf '%q ' "${TEST[@]}")"
