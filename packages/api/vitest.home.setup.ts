// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { delimiter } from "node:path";
import { isOnPath, openHome } from "@prismalens/config";
import { vi } from "vitest";

// Even a signed-out CLI can open the OS keyring and write outside the test home.
// Its bin directory can also contain Git itself, so keep PATH intact.
vi.mock(
	import("./src/modules/integrations/git-access.js"),
	async (original) => ({
		...(await original()),
		cliPath: () => undefined,
	}),
);

// A host OpenCode can keep its Bun DLL mapped inside a Windows test's temp folder.
if (process.platform === "win32" && process.env.PATH) {
	process.env.PATH = process.env.PATH.split(delimiter)
		.filter((dir) => !isOnPath("opencode", dir))
		.join(delimiter);
}

openHome(process.env.PRISMALENS_HOME as string);
