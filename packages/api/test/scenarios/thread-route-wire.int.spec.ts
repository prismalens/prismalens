// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Logger as NestLogger } from "@nestjs/common";
import { Logger } from "@prismalens/logger";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 10_000 });

const pl = new ScenarioApp();
const missing = "d0111111-1111-4111-8111-111111111111";

beforeAll(() => pl.boot(), 90_000);
afterAll(() => pl.dispose());

describe("Thread route precedence", () => {
	it.each([
		["/threads/feed", { units: [] }],
		["/threads/asks", { asks: [] }],
		["/threads/settings", { settleAfterDays: 7 }],
		["/threads/search-messages?q=x", { hits: [] }],
		["/threads/tree-settings", { agentsStartThreads: "ask" }],
	])("GET %s returns its static handler's output", async (path, output) => {
		const res = await pl.fetchRaw(path);
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject(output);
	});

	it("an unknown thread UUID returns the record handler's typed 404", async () => {
		const res = await pl.fetchRaw(`/threads/${missing}`);
		expect(res.status).toBe(404);
		expect(await res.json()).toMatchObject({
			code: "NOT_FOUND",
			message: `Thread ${missing} not found`,
		});
	});
});

describe("What a refused or failed route logs", () => {
	afterEach(() => vi.restoreAllMocks());

	const errors = () => {
		const logged: string[] = [];
		vi.spyOn(Logger.prototype, "error").mockImplementation((message) => {
			logged.push(String(message));
		});
		return logged;
	};

	it("Git access for a missing project answers 404, Project not found, and logs no error", async () => {
		const logged = errors();
		const res = await pl.fetchRaw(`/sources/git-access/${missing}`);
		expect(res.status).toBe(404);
		expect(await res.json()).toMatchObject({ message: "Project not found" });
		expect(logged).toEqual([]);
	});

	it("a route that fails on the server answers 500 and logs its error", async () => {
		const { GitCredentialService } = await import("../../src/modules/integrations/git-credential.service.js");
		const git = pl.resolve<InstanceType<typeof GitCredentialService>>(GitCredentialService)!;
		vi.spyOn(git, "projectAccess").mockRejectedValue(new Error("disk full"));
		// Nest's exception filter logs the rethrown error too; kept off the console the warnings gate reads.
		const nest = vi.spyOn(NestLogger.prototype, "error").mockImplementation(() => {});
		const logged = errors();
		const res = await pl.fetchRaw(`/sources/git-access/${missing}`);
		expect(res.status).toBe(500);
		expect(logged).toEqual(["oRPC Error: GET /sources/git-access/{id}: disk full"]);
		expect(nest).toHaveBeenCalledTimes(1);
	});
});

describe("Thread route wire inventory", () => {
	it.each([
		["POST", "/threadRuns", "/thread-records", 404],
		["GET", "/threadRuns", "/thread-records", 200],
		["GET", "/threadRuns/invalid", "/threads/invalid", 400],
		["GET", "/threadRuns/invalid/status", "/threads/invalid/status", 400],
		["PATCH", "/threadRuns/invalid/status", "/threads/invalid/status", 400],
		["GET", "/threadRuns/invalid/events", "/threads/invalid/events", 400],
		["GET", "/threadRuns/invalid/window", "/threads/invalid/window", 400],
		["GET", "/threadRuns/invalid/window/page", "/threads/invalid/window/page", 400],
		["GET", "/threadRuns/invalid/window/index", "/threads/invalid/window/index", 400],
		["GET", "/threadRuns/invalid/window/event", "/threads/invalid/window/event", 400],
		["GET", "/threadRuns/invalid/turn-inputs/invalid", "/threads/invalid/turn-inputs/invalid", 400],
		["GET", "/threadRuns/invalid/search", "/threads/invalid/search", 400],
		["POST", "/threadRuns/invalid/cancel", "/threads/invalid/cancel", 400],
		["POST", "/threadRuns/invalid/messages", "/threads/invalid/messages", 400],
		["PATCH", "/threadRuns/invalid/messages/invalid", "/threads/invalid/messages/invalid", 400],
		["DELETE", "/threadRuns/invalid/messages/invalid", "/threads/invalid/messages/invalid", 400],
		["GET", "/threadRuns/invalid/handoff", "/threads/invalid/handoff", 400],
		["POST", "/threadRuns/invalid/asks/invalid", "/threads/invalid/asks/invalid", 400],
		["POST", "/threadRuns/invalid/subagents/invalid/cancel", "/threads/invalid/subagents/invalid/cancel", 400],
		["GET", "/threadRuns/invalid/subagents/invalid/events", "/threads/invalid/subagents/invalid/events", 400],
		["POST", "/threadRuns/invalid/secrets/invalid", "/threads/invalid/secrets/invalid", 400],
		["GET", "/threadRuns/invalid/blob", "/threads/invalid/blob", 400],
		["GET", "/threadRuns/invalid/tree", "/threads/invalid/tree", 400],
		["GET", "/threadRuns/invalid/diff", "/threads/invalid/diff", 400],
		["GET", "/threadRuns/invalid/changes", "/threads/invalid/changes", 400],
		["GET", "/threadRuns/invalid/changes/file", "/threads/invalid/changes/file", 400],
		["GET", "/threadRuns/invalid/changes/patch", "/threads/invalid/changes/patch", 400],
		["POST", "/threadRuns/invalid/changes/revert", "/threads/invalid/changes/revert", 400],
		["POST", "/threadRuns/invalid/resume", "/threads/invalid/resume", 400],
		["POST", "/threadRuns/invalid/compact", "/threads/invalid/compact", 400],
		["PUT", "/threadRuns/invalid/auto-resume", "/threads/invalid/auto-resume", 400],
		["POST", "/threadRuns/invalid/retry-now", "/threads/invalid/retry-now", 400],
		["GET", "/threadRuns/invalid/workspaces", "/threads/invalid/workspaces", 400],
		["POST", "/threadRuns/invalid/workspaces/remove", "/threads/invalid/workspaces/remove", 400],
		["POST", "/threadRuns/invalid/workspaces/open", "/threads/invalid/workspaces/open", 400],
		["GET", "/threadRuns/invalid/stream", "/threads/invalid/stream", 400],
	])("%s %s is gone and %s replies %i", async (method, oldPath, newPath, status) => {
		const body = method === "GET" ? undefined : {};
		const current = await pl.fetchAs(method, newPath, body);
		expect(current.status).toBe(status);
		await current.body?.cancel();

		const removed = await pl.fetchAs(method, oldPath, body);
		expect(removed.status).toBe(404);
		expect(await removed.json()).toMatchObject({
			message: `Cannot ${method} /api${oldPath}`,
		});
	});
});
