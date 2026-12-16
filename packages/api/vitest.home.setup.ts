// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { delimiter } from "node:path";
import { isOnPath, openHome } from "@prismalens/config";

// A host OpenCode can keep its Bun DLL mapped inside a Windows test's temp folder.
if (process.platform === "win32" && process.env.PATH) {
	process.env.PATH = process.env.PATH.split(delimiter)
		.filter((dir) => !isOnPath("opencode", dir))
		.join(delimiter);
}

openHome(process.env.PRISMALENS_HOME as string);
