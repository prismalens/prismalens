// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { request } from "node:https";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 226 ms; 3x, rounded up to the second, at least 5 s (#1154)

const launched = vi.hoisted(() => [] as string[]);
vi.mock("node:child_process", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:child_process")>();
	const record =
		<F extends (...a: never[]) => unknown>(fn: F) =>
		(file: string, ...rest: unknown[]) => {
			launched.push(file);
			return (fn as unknown as (...a: unknown[]) => unknown)(file, ...rest);
		};
	return {
		...actual,
		execFileSync: record(actual.execFileSync),
		execFile: record(actual.execFile),
		spawn: record(actual.spawn),
		spawnSync: record(actual.spawnSync),
	};
});

const { startGitHttpServer } = await import("./git-http-server.js");

/** A GET that trusts only `caFile`, so an untrusted or plain-HTTP server fails it. */
function trustedGet(url: string, caFile: string): Promise<number> {
	return new Promise((resolve, reject) => {
		request(url, { ca: readFileSync(caFile) }, (res) => {
			res.resume();
			resolve(res.statusCode ?? 0);
		})
			.on("error", reject)
			.end();
	});
}

describe("startGitHttpServer", () => {
	afterEach(() => {
		launched.length = 0;
	});

	it("starts an HTTPS server without running a process, on the run's one certificate", async () => {
		const first = await startGitHttpServer({ tls: true });
		const second = await startGitHttpServer({ tls: true });
		try {
			expect(launched).toEqual([]);
			expect(first.caFile).toBe(second.caFile);
			first.setMode("locked", { kind: "reject-401" });
			expect(
				await trustedGet(
					`${first.url}/locked.git/info/refs`,
					String(first.caFile),
				),
			).toBe(401);
		} finally {
			await first.close();
			await second.close();
		}
	});
});
