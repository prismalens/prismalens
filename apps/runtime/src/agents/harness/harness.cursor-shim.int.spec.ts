// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import { HarnessService } from "./harness.service.js";

vi.setConfig({ testTimeout: 5_000 });

const GROK_VERSION = "grok 2.0.21 (87734434fd21, public 1.0.112) [unified]";
const LEGACY_VERSION = "2026.12.14-b001b4d";
const shimName = process.platform === "win32" ? "cursor-agent.cmd" : "cursor-agent";

/** A real executable that prints `version` whatever it is asked; `.cmd` on Windows, a shell script elsewhere. */
function shim(file: string, version: string): void {
	if (process.platform === "win32") writeFileSync(file, `@echo off\r\necho ${version.replace(/[()]/g, "^$&")}\r\n`);
	else {
		writeFileSync(file, `#!/bin/sh\necho '${version}'\n`);
		chmodSync(file, 0o755);
	}
}

const originalPath = process.env.PATH;
let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "cursor-shim-"));
	process.env.PATH = mkdtempSync(join(tmpdir(), "harness-empty-"));
});

afterEach(() => {
	process.env.PATH = originalPath;
	rmSync(dir, { recursive: true, force: true });
});

function serviceWith(settings: Record<string, unknown>) {
	const prisma = {
		agentInstance: { findMany: vi.fn().mockResolvedValue([]), findUnique: vi.fn().mockResolvedValue(null) },
		setting: {
			findUnique: vi.fn(async ({ where }: { where: { key: string } }) =>
				where.key === "HARNESS" ? { key: "HARNESS", value: JSON.stringify(settings), type: "string" } : null,
			),
			upsert: vi.fn(),
		},
	};
	return new HarnessService(prisma as unknown as PrismaService);
}

it("a configured cursor-agent path that becomes Grok Build is neither installed nor runnable, and a pin to cursor fails naming Grok Build", async () => {
	const legacy = join(dir, shimName);
	const settings = { harness: "cursor", binaryPaths: { cursor: legacy } };
	const cursorRow = async (svc: HarnessService) => (await svc.getStatus()).harnesses.find((h) => h.id === "cursor");

	// The legacy build at the configured path is installed.
	shim(legacy, LEGACY_VERSION);
	expect(await cursorRow(serviceWith(settings))).toMatchObject({ installed: true });

	// The same path is then replaced by Grok Build's binary: the unified alias is not the Cursor agent.
	shim(legacy, GROK_VERSION);
	const svc = serviceWith(settings);
	expect(await cursorRow(svc)).toMatchObject({ installed: false, runnable: false });

	const stored = await svc.resolveSelection();
	expect(stored).toMatchObject({ runnable: false, harness: "cursor" });
	expect(stored.runnable === false && stored.reason).toContain("Grok Build");

	const explicit = await svc.resolveSelection({ harness: "cursor" });
	expect(explicit).toMatchObject({ runnable: false, harness: "cursor" });
	expect(explicit.runnable === false && explicit.reason).toContain("Grok Build");

	await expect(svc.runtimeFor("cursor")).rejects.toThrow(/Grok Build/);
});
