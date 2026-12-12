// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { resolveServiceVersion } from "../src/shared/utils/service-version.js";

vi.setConfig({ testTimeout: 45_000 });

it("records the API version and format in a fresh home marker", async () => {
	const built = resolve("dist/src/main.js");
	for (const source of ["src/main.ts", "src/home-creator.ts"]) {
		if (!existsSync(built) || statSync(built).mtimeMs < statSync(resolve(source)).mtimeMs)
			throw new Error(`API build is missing or older than ${source}; run pnpm --filter @prismalens/api build`);
	}
	const root = mkdtempSync(join(tmpdir(), "pl-home-creator-"));
	const home = join(root, "home");
	const server = createServer();
	await new Promise<void>((resolveListen, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolveListen);
	});
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("No free port");
	const port = address.port;
	await new Promise<void>((resolveClose, reject) =>
		server.close((error) => (error ? reject(error) : resolveClose())),
	);
	const child = spawn(process.execPath, [resolve("dist/src/main.js")], {
		env: {
			...process.env,
			PRISMALENS_HOME: home,
			PRISMALENS_PORT: String(port),
			PRISMALENS_TELEMETRY: "off",
		},
		stdio: ["ignore", "ignore", "pipe"],
	});
	let stderr = "";
	child.stderr.setEncoding("utf8");
	child.stderr.on("data", (chunk: string) => (stderr += chunk));
	try {
		const marker = join(home, "home.json");
		const deadline = performance.now() + 15_000;
		while (!existsSync(marker) && performance.now() < deadline) {
			if (child.exitCode !== null) throw new Error(`API exited: ${stderr}`);
			await delay(50);
		}
		if (!existsSync(marker)) throw new Error(`API did not create home.json: ${stderr}`);
		const value = JSON.parse(readFileSync(marker, "utf8"));
		expect(value.format).toBe(1);
		expect(value.createdBy).toBe(resolveServiceVersion());
	} finally {
		if (child.exitCode === null && child.signalCode === null) {
			const exited = new Promise<void>((done) => child.once("exit", () => done()));
			child.kill();
			await exited;
		}
		rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
	}
}, 45_000);
