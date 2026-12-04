// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it, vi } from "vitest";
import { agents } from "./agents.ts";
import { codeHosts } from "./code-hosts.ts";
import { builtIn as agentBuiltIn } from "./registry.agent.gen.ts";
import { builtIn as codeHostBuiltIn } from "./registry.code-host.gen.ts";

describe("split provider barrels", () => {
	it("returns only agent members from agents() and only code-host members from codeHosts()", () => {
		const agentFamilies = Array.from(new Set(agents().map((p) => p.family)));
		const codeHostFamilies = Array.from(new Set(codeHosts().map((p) => p.family)));
		expect(agentFamilies).toEqual(["agent"]);
		expect(codeHostFamilies).toEqual(["code-host"]);
	});

	it("keeps src/code-host/ keys out of registry.agent.gen.ts and does not load code-host barrel from agents.ts", async () => {
		expect(
			Object.keys(agentBuiltIn).filter((k) => k.startsWith("src/code-host/")),
		).toEqual([]);
		expect(
			Object.keys(codeHostBuiltIn).filter((k) => k.startsWith("src/agent/")),
		).toEqual([]);

		vi.resetModules();
		let codeHostBarrelLoaded = false;
		vi.doMock("./registry.code-host.gen.ts", () => {
			codeHostBarrelLoaded = true;
			return { builtIn: {} };
		});
		const mod = await import("./agents.ts");
		expect(Array.from(new Set(mod.agents().map((p) => p.family)))).toEqual(["agent"]);
		expect(codeHostBarrelLoaded).toBe(false);
		vi.doUnmock("./registry.code-host.gen.ts");
		vi.resetModules();
	});
});
