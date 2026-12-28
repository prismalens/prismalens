// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { readOutcome } from "../cli/upgrade-trial.js";
import { undoneUpdateLines } from "./undone-update.js";

vi.setConfig({ testTimeout: 5_000 });

let home: string;
beforeAll(() => {
	home = mkdtempSync(join(tmpdir(), "pl-undone-"));
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

const PREVIOUS = "To go back, install the version you had before.";

it.each([
	["unchanged", "unchanged" as const, " Your data is unchanged."],
	["in a copy", { copy: "/home/x/backup.db" }, " Your data from before the update is in /home/x/backup.db."],
	["not known", "unknown" as const, ""],
])("data that is %s is what the person reads, and with no earlier version on record no command is made up", (_, data, said) => {
	expect(undoneUpdateLines({ home, version: "0.6.1", reason: "crashed", data })).toEqual([
		`PrismaLens 0.6.1 didn't start.${said} ${PREVIOUS}`,
	]);
	expect(readOutcome(home)).toBeNull();
});
