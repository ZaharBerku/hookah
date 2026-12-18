#!/bin/sh
# Vercel runs this in the storefront directory before a build: exit 0 skips the build, exit 1 builds.
previous="$VERCEL_GIT_PREVIOUS_SHA"
current="$VERCEL_GIT_COMMIT_SHA"

[ -n "$previous" ] || exit 1
[ "$previous" != "$current" ] || exit 1
git diff --quiet "$previous" HEAD -- . 2>/dev/null && exit 0
exit 1
