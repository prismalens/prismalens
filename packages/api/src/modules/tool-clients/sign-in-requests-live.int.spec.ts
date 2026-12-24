// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The live topic `apps` when a sign-in request of the running feature ends by itself. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { liveChanges } from "../../core/live/live-changes.js";
import { cleanUp, connectDatabase, fresh, prisma, type Running, start } from "./__fixtures__/outside-apps.js";

vi.setConfig({ testTimeout: 15_000 });

beforeAll(connectDatabase);
afterAll(async () => {
	await prisma.$disconnect();
});
beforeEach(async () => {
	await fresh();
});
afterEach(async () => {
	vi.restoreAllMocks();
	await cleanUp();
});

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A request that ends after one second, and the topics noted from now on. */
function shortRequest(app: Running) {
	app.service.requests.add({
		uid: "short",
		address: "local",
		registration: "app-short",
		name: "Claude Code",
		kind: "claude-code",
		returnsTo: "localhost",
		seconds: 1,
	});
	return vi.spyOn(liveChanges, "noteTopic");
}

describe("a sign-in request nobody answers", () => {
	it("notes apps once when it ends, with nobody reading the list, which is then empty", async () => {
		const app = await start();
		const noted = shortRequest(app);
		await pause(2_500);
		expect(noted.mock.calls).toEqual([["apps"]]);
		expect(app.service.requests.open()).toEqual([]);
	});

	it("notes nothing later when the server was closed first", async () => {
		const app = await start();
		const noted = shortRequest(app);
		await app.stop();
		noted.mockClear();
		await pause(2_500);
		expect(noted.mock.calls).toEqual([]);
	});
});
