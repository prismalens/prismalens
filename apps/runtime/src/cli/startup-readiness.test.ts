// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createServer, type Server } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { buildPlan, CARRIED_ENV } from "./service-unit.js";
import { waitForPort } from "./up-console.js";

function listenOnFreePort(): Promise<{ server: Server; port: number }> {
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			if (address === null || typeof address === "string")
				return reject(new Error(`no TCP address: ${String(address)}`));
			resolve({ server, port: address.port });
		});
	});
}

describe("waitForPort, the readiness probe for an https bind", () => {
	let server: Server | undefined;
	afterEach(async () => {
		await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
		server = undefined;
	});

	it("resolves true for an https URL once its port accepts connections", async () => {
		const open = await listenOnFreePort();
		server = open.server;

		await expect(
			waitForPort(`https://127.0.0.1:${open.port}/health`, {
				timeoutMs: 5_000,
				intervalMs: 10,
			}),
		).resolves.toBe(true);
	});

	it("keeps probing a closed port and resolves true once it opens", async () => {
		const open = await listenOnFreePort();
		const port = open.port;
		await new Promise<void>((r) => open.server.close(() => r()));
		let sleeps = 0;
		const sleep = async () => {
			sleeps += 1;
			if (sleeps === 2) {
				server = createServer();
				await new Promise<void>((r) => server?.listen(port, "127.0.0.1", r));
			}
		};

		await expect(
			waitForPort(`https://127.0.0.1:${port}`, {
				timeoutMs: 10_000,
				intervalMs: 1,
				sleep,
			}),
		).resolves.toBe(true);
		// A lower bound: a probe of the open port can still hit its 4ms socket timeout on a slow runner.
		expect(sleeps).toBeGreaterThanOrEqual(2);
	});

	it("resolves false at the deadline when nothing listens", async () => {
		const open = await listenOnFreePort();
		const port = open.port;
		await new Promise<void>((r) => open.server.close(() => r()));
		const started = Date.now();

		const ready = await waitForPort(`https://127.0.0.1:${port}`, {
			timeoutMs: 300,
			intervalMs: 5,
		});
		const elapsed = Date.now() - started;

		expect(ready).toBe(false);
		expect(elapsed).toBeGreaterThanOrEqual(300);
		// The deadline plus one last probe's socket timeout (4 intervals) and scheduling slack.
		expect(elapsed).toBeLessThan(2_000);
	});
});

describe("pl service install and the log level", () => {
	it("carries PRISMALENS_LOG_LEVEL into the unit's environment", () => {
		const plan = buildPlan({
			launcher: "/usr/local/bin/pl",
			workspace: "/w",
			port: 3170,
			path: "/usr/bin",
			env: { PRISMALENS_LOG_LEVEL: "debug" },
		});

		expect(CARRIED_ENV).toContain("PRISMALENS_LOG_LEVEL");
		expect(plan.env.PRISMALENS_LOG_LEVEL).toBe("debug");
	});
});
