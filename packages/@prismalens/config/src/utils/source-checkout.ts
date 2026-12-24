// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let checkoutMemo: string | null | undefined;
/** The PrismaLens repository this module runs from, or null when it runs from a packed build. */
export function sourceCheckout(from?: string): string | null {
	if (from === undefined && checkoutMemo !== undefined) return checkoutMemo;
	let dir = from ?? path.dirname(fileURLToPath(import.meta.url));
	let found: string | null = null;
	for (;;) {
		if (
			existsSync(path.join(dir, "pnpm-workspace.yaml")) &&
			existsSync(
				path.join(dir, "packages", "@prismalens", "config", "package.json"),
			)
		) {
			found = dir;
			break;
		}
		const up = path.dirname(dir);
		if (up === dir) break;
		dir = up;
	}
	if (from === undefined) checkoutMemo = found;
	return found;
}
