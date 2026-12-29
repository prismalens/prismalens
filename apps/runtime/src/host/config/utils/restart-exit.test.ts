// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterEach, expect, it } from "vitest";
import { requestRestartExit, stopExitCode } from "./restart-exit.js";

afterEach(() => requestRestartExit(null));

it.each([
	["no code asked for", null, { clean: null, failed: 1 }],
	["an update that starts the new version itself", 0, { clean: 0, failed: 1 }],
	["an update whose launcher restarts it", 75, { clean: 75, failed: 75 }],
])("%s: %s", (_name, requested, expected) => {
	requestRestartExit(requested);
	expect({ clean: stopExitCode(false), failed: stopExitCode(true) }).toEqual(expected);
});
