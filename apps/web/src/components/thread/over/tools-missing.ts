// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadState } from "@prismalens/wire";

/** The agent was given PrismaLens's tools and none of them reached it. */
export function toolsMissing(
	connections: ThreadState["toolConnections"],
): boolean {
	const reached = Object.values(connections ?? {});
	return reached.includes(false) && !reached.includes(true);
}
