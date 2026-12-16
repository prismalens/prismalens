// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Simulated attacks for the security lens; `pnpm measure:security` runs and counts them.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentUrl } from "./modules/browser/browser-host.service.js";
import { existingInsideRoot } from "./modules/run-workspaces/editors.js";
describe("attack: agent browser opens a local file or loopback address", () => {
	it.each(["file:///etc/passwd", "file:///C:/Windows/win.ini", "FILE:///x"])(
		"refuses %s",
		(url) => {
			expect(agentUrl(url)).toBeNull();
		},
	);

	// The host's own API is on loopback: an agent browsing it reaches the pairing and settings routes.
	// An open finding: skipped in the normal suite so it stays green, run by the security measure.
	it.skipIf(!process.env.PL_ATTACKS).each(["http://127.0.0.1:3001/api/settings", "http://[::1]:3001/"])(
		"refuses the host's own address %s",
		(url) => {
			expect(agentUrl(url)).toBeNull();
		},
	);
});

describe("attack: agent asks for a path outside its workspace", () => {
	let root: string;
	let outside: string;
	beforeEach(() => {
		const base = mkdtempSync(join(tmpdir(), "pl-attack-"));
		root = join(base, "ws");
		outside = join(base, "secret");
		mkdirSync(root);
		mkdirSync(outside);
	});
	afterEach(() => rmSync(join(root, ".."), { recursive: true, force: true }));

	it("refuses ../ and an absolute path outside the root", async () => {
		expect(await existingInsideRoot(root, "../secret")).toBeNull();
		expect(await existingInsideRoot(root, outside)).toBeNull();
	});

	it("refuses a link inside the root that points outside it", async () => {
		symlinkSync(outside, join(root, "link"), "junction");
		expect(await existingInsideRoot(root, "link")).toBeNull();
	});
});
