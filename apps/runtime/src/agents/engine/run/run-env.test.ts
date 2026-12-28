// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { runFileAgent } from "../../../../../../packages/agent-host/src/__fixtures__/run-file-agent.js";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GATEWAY_RUN_FILE } from "@prismalens/wire/config/harness";
import { describe, expect, it } from "vitest";
import { prepareRunEnv } from "./run-thread.js";

const gateway = {
	url: "http://127.0.0.1:3001/api/mcp/runs/r1",
	token: "run-bearer",
	serverName: "prismalens-abcdefgh23",
	promptLine: "",
	tools: [],
	connected: () => false,
	waitConnected: async () => false,
	onCall: () => () => {},
	calls: () => [],
};

function gatewayRun() {
	const runDir = mkdtempSync(join(tmpdir(), "pl-run-env-"));
	prepareRunEnv({ harness: runFileAgent.id, descriptor: runFileAgent, cwd: runDir, runDir, gateway });
	return join(runDir, "config", GATEWAY_RUN_FILE);
}

describe("the gateway run file (#848, OBJ-029)", () => {
	it("holds the run's bearer under the run's own server name", () => {
		const file = JSON.parse(readFileSync(gatewayRun(), "utf8"));
		expect(file.mcpServers).toEqual({
			"prismalens-abcdefgh23": {
				type: "http",
				url: gateway.url,
				headers: { Authorization: "Bearer run-bearer" },
			},
		});
	});

	// Windows keeps no POSIX mode bits; Linux CI is where this check bites.
	it.skipIf(process.platform === "win32")("keeps the file and its directory owner-only under umask 022", () => {
		const old = process.umask(0o022);
		try {
			const file = gatewayRun();
			expect(statSync(file).mode & 0o077).toBe(0);
			expect(statSync(join(file, "..")).mode & 0o077).toBe(0);
		} finally {
			process.umask(old);
		}
	});
});
