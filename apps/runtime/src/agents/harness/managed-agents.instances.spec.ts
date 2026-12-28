// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The host-only route that removes an added agent login (#1398).
import { call } from "@orpc/server";
import { ACCESS_SCOPE } from "../../host/auth/index.js";
import { agentsContract } from "@prismalens/wire";
import { describe, expect, it, vi } from "vitest";
import { HOST_ONLY } from "../../host/access/host.js";
import { InstanceInUseError } from "./agent-instance.service.js";
import type { HarnessService } from "./harness.service.js";
import { HarnessSettingsError } from "./harness-settings-error.js";
import { ManagedAgentsController } from "./managed-agents.controller.js";
import type { ManagedAgentsService } from "./managed-agents.service.js";

const ID = "clinstance1234567890abcdef";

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

function invoke(
	req: unknown,
	removeInstance: (id: string) => Promise<void> = async () => {},
	input: unknown = { id: ID },
) {
	const harness = { removeInstance: vi.fn(removeInstance) };
	const agents = { maintain: vi.fn(), program: vi.fn() };
	const controller = new ManagedAgentsController(
		agents as unknown as ManagedAgentsService,
		harness as unknown as HarnessService,
	);
	const run = call(controller.removeInstance() as never, input as never, {
		context: { request: req } as never,
	});
	return { run, harness, agents };
}

describe("POST /agents/instances/remove", () => {
	it("is declared as POST /agents/instances/remove", () => {
		const route = (
			agentsContract.instances.remove as unknown as {
				"~orpc": { route: { method?: string; path?: string } };
			}
		)["~orpc"].route;

		expect({ method: route.method, path: route.path }).toEqual({
			method: "POST",
			path: "/agents/instances/remove",
		});
	});

	it.each([
		["a paired device", request({}, ["threads:operate"])],
		["a proxied owner", request({ "x-forwarded-for": "100.64.0.1" })],
	])("refuses %s with the host-only message without reaching the service", async (_, req) => {
		const { run, harness } = invoke(req);

		await expect(run).rejects.toMatchObject({
			code: "FORBIDDEN",
			message: HOST_ONLY,
		});
		expect(harness.removeInstance.mock.calls).toEqual([]);
	});

	it("removes the named login for the host and answers an empty object", async () => {
		const { run, harness } = invoke(request());

		expect(await run).toEqual({});
		expect(harness.removeInstance.mock.calls).toEqual([[ID]]);
	});

	it("answers BAD_REQUEST for an id that is not a cuid, without reaching the service", async () => {
		const { run, harness } = invoke(request(), undefined, { id: "../escape" });

		await expect(run).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(harness.removeInstance.mock.calls).toEqual([]);
	});

	it("passes a refusal through as CONFLICT with its exact message", async () => {
		const message =
			"Work is in use by run “Nightly check”, schedule “Weekly”. Stop or change them, then remove the login again.";
		const { run } = invoke(request(), async () => {
			throw new InstanceInUseError("Work", [
				"run “Nightly check”",
				"schedule “Weekly”",
			]);
		});

		await expect(run).rejects.toMatchObject({ code: "CONFLICT", message });
	});

	it("says 'it' for one user of the login", () => {
		expect(new InstanceInUseError("Work", ["schedule “Weekly”"]).message).toBe(
			"Work is in use by schedule “Weekly”. Stop or change it, then remove the login again.",
		);
	});

	it("passes a missing login through as its HarnessSettingsError code and message", async () => {
		const error = new HarnessSettingsError(
			`Agent instance ${ID} does not exist. Choose another agent in Settings → Agents.`,
		);
		const { run } = invoke(request(), async () => {
			throw error;
		});

		await expect(run).rejects.toMatchObject({
			code: error.code,
			message: error.message,
		});
	});

	it("rethrows an unexpected failure unchanged", async () => {
		const boom = new Error("disk gone");
		const { run } = invoke(request(), async () => {
			throw boom;
		});

		await expect(run).rejects.toBe(boom);
	});
});
