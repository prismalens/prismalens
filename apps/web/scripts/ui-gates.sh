#!/usr/bin/env bash
# Copy gates on the lines a change adds under src (vs a base, default origin/main): no em
# dashes, sparkles or arrows, or uppercase mini-headings.
# Whole-file look rules are Biome plugins (biome-plugins/). Usage: scripts/ui-gates.sh [base].
set -uo pipefail
cd "$(dirname "$0")/.." || exit 2
base="${1:-origin/main}"
lines() {
	# The app's old folder is in the diff so a file that moved counts as moved, not as all new lines.
	# A story is a test: its play names the keys it presses.
	git diff -U0 -M -l0 "$base" -- 'src/*.tsx' 'src/*.ts' 'src/*.css' ':(top)packages/frontend/src/*' ':!src/**/*.test.*' ':!src/**/*.stories.*' ':!src/routeTree.gen.ts' ':!src/styles/tokens.css' "$@" \
		| grep -E '^\+[^+]' | grep -vE '^\+\s*(//|\*|/\*|\{/\*)'
}
added=$(lines)
fail=0
gate() { local hits; hits=$(echo "${4-$added}" | grep -nE "$2" | grep -vE "${3:-^$^}"); if [ -n "$hits" ]; then printf '%s\n%s\n\n' "$1:" "$hits"; fail=1; fi; }
gate "em dash in UI" '—'
# The icon is banned, not the key: only the quoted "ArrowRight" key name is dropped, so an icon
# or arrow on the same line still fails.
gate "sparkles / trailing arrow" 'Sparkle|ArrowRight|→' '' "$(echo "$added" | sed 's/"ArrowRight"//g')"
gate "uppercase mini-heading" '\buppercase\b'
# GUIDELINES rule 26. A leading space: `hover:` and `data-[on]:` fills are not at rest. A later
# `hover:` tells a button from a mark that only shows, so a filled button without one passes.
gate "icon button filled at rest" 'size-[678] [^"]*justify-center rounded-control[^"]* bg-surface-[234][^"]* hover:'
# A letter inside a 16 or 20 px mark is part of the mark, so a mark's own class list is dropped first,
# and so is mark-size.ts, which holds the letter sizes of the shared marks.
gate "text under 12 px" 'text-\[([0-9]|1[01])px\]' '' "$(lines ':!src/components/shared/mark-size.ts' | sed -E 's/"[^"]*\bsize-[45]\b[^"]*"//g')"
[ $fail -eq 0 ] && echo "ui gates: pass"
exit $fail
