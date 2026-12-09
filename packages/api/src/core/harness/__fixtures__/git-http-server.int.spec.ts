// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 5_000 }); // slowest test 226 ms; 3x, rounded up to the second, at least 5 s (#1154)

const spawned = vi.hoisted(() => [] as string[]);
vi.mock("node:child_process", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:child_process")>();
	return {
		...actual,
		execFileSync: ((file: string, ...rest: unknown[]) => {
			spawned.push(file);
			return (actual.execFileSync as (...a: unknown[]) => unknown)(file, ...rest);
		}) as typeof actual.execFileSync,
	};
});

const { startGitHttpServer } = await import("./git-http-server.js");

describe("startGitHttpServer", () => {
	afterEach(() => {
		spawned.length = 0;
	});

	it("starts an HTTPS server without running a process, on the run's one certificate", async () => {
		const first = await startGitHttpServer({ tls: true });
		const second = await startGitHttpServer({ tls: true });
		try {
			expect(spawned).toEqual([]);
			expect(first.url).toMatch(/^https:\/\/127\.0\.0\.1:\d+$/);
			expect(first.caFile).toBe(second.caFile);
			expect(readFileSync(String(first.caFile), "utf8")).toMatch(
				/^-----BEGIN CERTIFICATE-----/,
			);
		} finally {
			await first.close();
			await second.close();
		}
	});
});
