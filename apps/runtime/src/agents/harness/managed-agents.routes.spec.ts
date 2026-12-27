// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Host-only routes over the managed agent copies.
import { call } from "@orpc/server";
import { ACCESS_SCOPE } from "../../host/auth/index.js";
import { agentsContract } from "@prismalens/wire";
import { describe, expect, it, vi } from "vitest";
import { HOST_ONLY } from "../../host/access/host.js";
import { ManagedAgentsController } from "./managed-agents.controller.js";
import type { ManagedAgentsService } from "./managed-agents.service.js";

const expected = { active: "1.2.3", previous: "1.2.2" };
const VERBS = ["program", "rollback", "repair", "remove"] as const;
const MUTATIONS = ["rollback", "repair", "remove"] as const;

const request = (
	headers: Record<string, string> = {},
	scopes: string[] = [ACCESS_SCOPE],
) => ({
	operator: { device: { id: "host", scopes } },
	socket: { remoteAddress: "127.0.0.1", localPort: 3001 },
	headers: {
		host: "127.0.0.1:3001",
		origin: "http://127.0.0.1:3001",
		...headers,
	},
});

function invoke(verb: (typeof VERBS)[number], input: unknown, req: unknown) {
	const service = { maintain: vi.fn(async () => ({})), program: vi.fn() };
	const controller = new ManagedAgentsController(
		service as unknown as ManagedAgentsService,
		{} as never,
	);
	const procedure = (
		controller as unknown as Record<string, () => Parameters<typeof call>[0]>
	)[verb]();
	const run = call(procedure, input as never, {
		context: { request: req } as never,
	});
	return { run, service };
}

describe("managed agent routes", () => {
	it.each(VERBS)("declares %s as POST /agents/managed/%s", (verb) => {
		const route = (
			agentsContract.managed as unknown as Record<
				string,
				{ "~orpc": { route: { method?: string; path?: string } } }
			>
		)[verb]["~orpc"].route;
		expect({ method: route.method, path: route.path }).toEqual({
			method: "POST",
			path: `/agents/managed/${verb}`,
		});
	});

	describe.each(VERBS)("%s", (verb) => {
		it.each([
			["a paired device", request({}, ["threads:operate"])],
			["a proxied owner", request({ "x-forwarded-for": "100.64.0.1" })],
		])("refuses %s without reaching the service", async (_, req) => {
			const { run, service } = invoke(verb, { agent: "codex", expected }, req);

			await expect(run).rejects.toMatchObject({
				code: "FORBIDDEN",
				message: HOST_ONLY,
			});
			expect(service.maintain).not.toHaveBeenCalled();
			expect(service.program).not.toHaveBeenCalled();
		});
	});

	it("answers program from the host with the service's copies", async () => {
		const copies = {
			cli: { active: "1.2.3", previous: null, sizeOnDisk: 7 },
			adapter: null,
		};
		const service = { program: vi.fn(async () => copies) };
		const controller = new ManagedAgentsController(
			service as unknown as ManagedAgentsService,
		{} as never,
		);

		const answer = await call(
			controller.program() as never,
			{ agent: "codex" } as never,
			{ context: { request: request() } as never },
		);

		expect(answer).toEqual(copies);
		expect(service.program.mock.calls).toEqual([["codex"]]);
	});

	it("requires the displayed versions on rollback", async () => {
		const { run, service } = invoke("rollback", { agent: "codex" }, request());
		await expect(run).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(service.maintain).not.toHaveBeenCalled();
	});

	describe.each(MUTATIONS)("%s from the host", (verb) => {
		it.each([
			[undefined, { agent: "codex" }],
			["cli", { agent: "codex", target: "cli" }],
			["adapter", { agent: "codex", target: "adapter" }],
		])("passes target %s for %o", async (target, input) => {
			const { run, service } = invoke(verb, { ...input, expected }, request());

			await run;

			expect(service.maintain.mock.calls).toEqual([verb === "rollback" ? ["codex", verb, target, expected] : ["codex", verb, target]]);
		});

		it("refuses another target as a bad request", async () => {
			const { run, service } = invoke(
				verb,
				{ agent: "codex", target: "home", expected },
				request(),
			);

			await expect(run).rejects.toMatchObject({ code: "BAD_REQUEST" });
			expect(service.maintain).not.toHaveBeenCalled();
		});
	});
});

const UPDATE_ROUTES = [
	["updates", "list"],
	["update", "apply"],
] as const;
const listed = {
	agent: "codex",
	target: "cli",
	active: "1.2.0",
	update: { version: "1.3.0", pair: "2.1.0", note: "No images." },
	needsApp: "1.4.0",
	rollback: {
		active: "1.2.0",
		previous: "1.1.0",
		pair: { active: "2.0.0", previous: null },
	},
	switchTo: { active: "1.2.0", previous: "1.5.0" },
};
const change = {
	agent: "codex",
	target: "adapter",
	version: "2.1.0",
	pair: "1.3.0",
};

function invokeUpdate(method: "updates" | "update", req: unknown) {
	const service = {
		updates: vi.fn(async () => ({ rows: [listed] })),
		update: vi.fn(async () => ({ ...change, id: "run" })),
	};
	const controller = new ManagedAgentsController(
		service as unknown as ManagedAgentsService,
		{} as never,
	);
	const procedure = controller[method]() as Parameters<typeof call>[0];
	const input = method === "update" ? change : undefined;
	const run = call(procedure, input as never, {
		context: { request: req } as never,
	});
	return { run, service };
}

describe("agent update routes", () => {
	it.each(UPDATE_ROUTES)("binds %s() to POST /agents/updates/%s", (method, name) => {
		const controller = new ManagedAgentsController({} as never, {} as never);
		const { route } = (
			controller[method]() as unknown as {
				"~orpc": { route: { method?: string; path?: string } };
			}
		)["~orpc"];
		expect({ method: route.method, path: route.path }).toEqual({
			method: "POST",
			path: `/agents/updates/${name}`,
		});
	});

	describe.each(UPDATE_ROUTES)("%s", (method) => {
		it.each([
			["a paired device", request({}, ["threads:operate"])],
			["a proxied owner", request({ "x-forwarded-for": "100.64.0.1" })],
		])("refuses %s without reaching the service", async (_, req) => {
			const { run, service } = invokeUpdate(method, req);

			await expect(run).rejects.toMatchObject({
				code: "FORBIDDEN",
				message: HOST_ONLY,
			});
			expect(service.updates).not.toHaveBeenCalled();
			expect(service.update).not.toHaveBeenCalled();
		});
	});

	it("answers the host's list with the service's rows", async () => {
		const { run, service } = invokeUpdate("updates", request());

		await expect(run).resolves.toEqual({ rows: [listed] });
		expect(service.updates.mock.calls).toEqual([[]]);
	});

	it("passes the whole change the host applies", async () => {
		const { run, service } = invokeUpdate("update", request());

		await expect(run).resolves.toEqual({ ...change, id: "run" });
		expect(service.update.mock.calls).toEqual([[change]]);
	});
});
