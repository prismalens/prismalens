// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { backupsNewestFirst } from "./home-tree.js";

it("lists only backup files in timestamp order and handles a missing directory", () => {
	const root = mkdtempSync(join(tmpdir(), "pl-backups-"));
	try {
		expect(backupsNewestFirst(join(root, "missing"))).toEqual([]);
		writeFileSync(join(root, "prismalens.20260301_z-20260401_y.1000.db"), "");
		writeFileSync(join(root, "prismalens.20260101_a-20260201_b.2000.db"), "");
		writeFileSync(join(root, "prismalens.invalid.3000.db"), "");
		mkdirSync(join(root, "prismalens.a-b.4000.db"));
		expect(backupsNewestFirst(root)).toEqual([
			{ name: "prismalens.20260101_a-20260201_b.2000.db", at: 2000 },
			{ name: "prismalens.20260301_z-20260401_y.1000.db", at: 1000 },
		]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
