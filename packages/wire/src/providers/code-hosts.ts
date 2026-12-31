// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type CodeHostDef, isCodeHost } from "./code-host/family.ts";
import type { ProviderDef } from "./descriptor.ts";
import { builtIn } from "./registry.code-host.gen.ts";

/** The built-in code hosts in their declared order, read from the barrel like `agents()`. */
export const codeHosts = (): CodeHostDef[] =>
	Object.values(builtIn)
		.flatMap((mod) => Object.values(mod) as ProviderDef[])
		.filter((p) => p.kind === "provider" && isCodeHost(p))
		.map((p) => p as CodeHostDef)
		.sort((a, b) => a.order - b.order);

export * from "./code-host/family.ts";
