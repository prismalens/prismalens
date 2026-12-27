// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CallerHost } from "./caller.js";
import { linuxCallerHost } from "./caller-linux.js";
import { macCallerHost } from "./caller-macos.js";
import { windowsCallerHost } from "./caller-windows.js";

/** This computer's reader; one with no reader finds no caller, so none is known to be inside. */
export function callerHost(
	platform: NodeJS.Platform = process.platform,
): CallerHost {
	if (platform === "win32") return windowsCallerHost();
	if (platform === "linux") return linuxCallerHost();
	if (platform === "darwin") return macCallerHost();
	return {
		platform,
		owners: async () => [],
		processes: async () => [],
		mark: async () => "unknown",
	};
}
