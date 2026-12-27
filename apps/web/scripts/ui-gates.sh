#!/usr/bin/env bash
# Copy gates on the lines a change adds under src (vs a base, default origin/main): no em
# dashes, sparkles or arrows, uppercase mini-headings, or empty-state copy over five words.
# Whole-file look rules are Biome plugins (biome-plugins/). Usage: scripts/ui-gates.sh [base].
set -uo pipefail
cd "$(dirname "$0")/.." || exit 2
base="${1:-origin/main}"
lines() {
	# The app's old folder is in the diff so a file that moved counts as moved, not as all new lines.
	git diff -U0 -M -l0 "$base" -- 'src/*.tsx' 'src/*.ts' 'src/*.css' ':(top)packages/frontend/src/*' ':!src/**/*.test.*' ':!src/routeTree.gen.ts' ':!src/styles/tokens.css' "$@" \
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
# An icon button has no fill at rest. A leading space: `hover:` and `data-[on]:` fills are not at rest. A later
# `hover:` tells a button from a mark that only shows, so a filled button without one passes.
gate "icon button filled at rest" 'size-[678] [^"]*justify-center rounded-control[^"]* bg-surface-[234][^"]* hover:'
# A letter inside a 16 or 20 px mark is part of the mark, so a mark's own class list is dropped first,
# and so is mark-size.ts, which holds the letter sizes of the shared marks.
gate "text under 12 px" 'text-\[([0-9]|1[01])px\]' '' "$(lines ':!src/components/shared/mark-size.ts' | sed -E 's/"[^"]*\bsize-[45]\b[^"]*"//g')"
long=$(echo "$added" | grep -oE '<(Empty|Blank)[^>]*(text|title|description)="[^"]+"' | grep -oE '(text|title|description)="[^"]+"' \
	| sed -E 's/^[a-z]+="//; s/"$//' | awk 'NF>5')
[ -n "$long" ] && { printf 'empty-state copy over 5 words:\n%s\n\n' "$long"; fail=1; }
[ $fail -eq 0 ] && echo "ui gates: pass"
exit $fail
