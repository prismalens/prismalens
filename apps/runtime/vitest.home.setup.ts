// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { delimiter } from "node:path";
import { vi } from "vitest";
import { isOnPath, openHome } from "./src/host/config/index.js";

// Even a signed-out CLI can open the OS keyring and write outside the test home.
// Its bin directory can also contain Git itself, so keep PATH intact.
vi.mock(import("./src/integrations/api/git-access.js"), async (original) => ({
	...(await original()),
	cliPath: async () => undefined,
}));

// A host OpenCode can keep its Bun DLL mapped inside a Windows test's temp folder.
if (process.platform === "win32" && process.env.PATH) {
	process.env.PATH = process.env.PATH.split(delimiter)
		.filter((dir) => !isOnPath("opencode", dir))
		.join(delimiter);
}

openHome(process.env.PRISMALENS_HOME as string);
