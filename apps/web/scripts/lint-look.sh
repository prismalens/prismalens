#!/bin/sh
# The stylesheet look gate; its rules live in look-css.mjs. Args: CSS files (default: src).
# `lint`, `ui:check:static` and the root `format-and-lint` run it.
exec node "$(dirname "$0")/look-css.mjs" "$@"
