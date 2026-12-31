// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	spawnSync: vi.fn(),
	error: vi.fn(),
}));
vi.mock("node:child_process", async (original) => ({
	...(await original<typeof import("node:child_process")>()),
	spawnSync: h.spawnSync,
}));
vi.mock("consola", () => ({ default: { error: h.error } }));

import { runAction } from "./service.js";

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
	vi.clearAllMocks();
});

/** launchd that still knows the old job for two looks and then refuses `refusals` loads. */
function launchd(refusals: number) {
	let closing = 2;
	h.spawnSync.mockImplementation((_: string, [verb]: string[]) => {
		const ok = verb === "print" ? closing-- > 0 : verb !== "bootstrap" || refusals-- <= 0;
		return { status: ok ? 0 : 5, stdout: "", stderr: ok ? "" : "Bootstrap failed: 5: Input/output error" };
	});
}
const verbs = () => h.spawnSync.mock.calls.map(([, args]) => (args as string[])[0]);
async function start() {
	const started = runAction("launchd", "start", "/p.plist", 501);
	await vi.advanceTimersByTimeAsync(60_000);
	return started;
}

it("starts the agent once launchd has let the old job go, trying again when it is refused", async () => {
	launchd(1);
	expect(await start()).toBe(true);
	expect(verbs()).toEqual(["bootout", "enable", "print", "print", "print", "bootstrap", "bootstrap"]);
	expect(h.error).not.toHaveBeenCalled();
});

it("reports what launchd said when it keeps refusing", async () => {
	launchd(Infinity);
	expect(await start()).toBe(false);
	expect(h.error.mock.calls).toEqual([
		["`launchctl bootstrap gui/501 /p.plist` failed: Bootstrap failed: 5: Input/output error"],
	]);
});
