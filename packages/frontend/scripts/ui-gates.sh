#!/usr/bin/env bash
# Copy gates on the lines a change adds under src (vs a base, default origin/main): no em
# dashes, sparkles or arrows, uppercase mini-headings, or empty-state copy over five words.
# Whole-file look rules are Biome plugins (biome-plugins/). Usage: scripts/ui-gates.sh [base].
set -uo pipefail
cd "$(dirname "$0")/.." || exit 2
base="${1:-origin/main}"
added=$(git diff -U0 "$base" -- 'src/*.tsx' 'src/*.ts' 'src/*.css' ':!src/**/*.test.*' ':!src/routeTree.gen.ts' ':!src/styles/tokens.css' \
	| grep -E '^\+[^+]' | grep -vE '^\+\s*(//|\*|/\*|\{/\*)')
fail=0
gate() { local hits; hits=$(echo "${4:-$added}" | grep -nE "$2" | grep -vE "${3:-^$^}"); if [ -n "$hits" ]; then printf '%s\n%s\n\n' "$1:" "$hits"; fail=1; fi; }
gate "em dash in UI" '—'
# The icon is banned, not the key: only the quoted "ArrowRight" key name is dropped, so an icon
# or arrow on the same line still fails.
gate "sparkles / trailing arrow" 'Sparkle|ArrowRight|→' '' "$(echo "$added" | sed 's/"ArrowRight"//g')"
gate "uppercase mini-heading" '\buppercase\b'
# GUIDELINES rule 26. A leading space or quote: `hover:` and `data-[on]:` fills are not at rest.
gate "icon button filled at rest" 'size-[678] [^"]*justify-center rounded-control[^"]* bg-surface-[234]'
# A letter inside a 16 or 20 px mark is part of the mark: both sizes sit in the same class list.
gate "text under 12 px" 'text-\[([0-9]|1[01])px\]' 'size-[45]\b[^"]*text-\[|text-\[[^"]*size-[45]\b'
long=$(echo "$added" | grep -oE '<(Empty|Blank)[^>]*(text|title|description)="[^"]+"' | grep -oE '(text|title|description)="[^"]+"' \
	| sed -E 's/^[a-z]+="//; s/"$//' | awk 'NF>5')
[ -n "$long" ] && { printf 'empty-state copy over 5 words:\n%s\n\n' "$long"; fail=1; }
[ $fail -eq 0 ] && echo "ui gates: pass"
exit $fail
