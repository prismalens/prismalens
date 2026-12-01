// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ORPCError } from "@orpc/nest";
import { ACCESS_SCOPE } from "@prismalens/auth";
import { describe, expect, it, vi } from "vitest";
import { RepositoriesController } from "./repositories.controller.js";

const REPO_ID = "11111111-1111-4111-8111-111111111111";
const SHARE = "\\\\attacker\\share\\repo";

const pairedRequest = {
	operator: {
		device: {
			id: "dev-paired",
			scopes: ["investigate:read", "investigate:operate"],
		},
	},
};
const ownerRequest = {
	operator: {
		device: {
			id: "dev-owner",
			scopes: ["investigate:read", "investigate:operate", ACCESS_SCOPE],
		},
	},
};

type Callable = {
	"~orpc": { handler: (o: { input: unknown; context: unknown }) => unknown };
};
const call = (r: unknown, input: unknown, request: unknown) =>
	Promise.resolve().then(() =>
		(r as Callable)["~orpc"].handler({ input, context: { request } }),
	);

function setup() {
	const service = {
		addSource: vi.fn().mockRejectedValue(new Error("service reached")),
		setCredential: vi.fn().mockRejectedValue(new Error("service reached")),
	};
	const routes = new RepositoriesController(
		service as never,
		{} as never,
	).repositories();
	return { service, routes };
}

describe("RepositoriesController owner-only source routes", () => {
	it("addSource from a paired device rejects FORBIDDEN 'Only the owner points a project at its code.' and never reaches the service", async () => {
		const { service, routes } = setup();
		const err = await call(routes.addSource, { source: SHARE }, pairedRequest).catch(
			(e: unknown) => e,
		);
		expect(err).toBeInstanceOf(ORPCError);
		expect((err as ORPCError<string, unknown>).code).toBe("FORBIDDEN");
		expect((err as Error).message).toBe(
			"Only the owner points a project at its code.",
		);
		expect(service.addSource).toHaveBeenCalledTimes(0);
	});

	it("setCredential from a paired device rejects FORBIDDEN 'Only the owner can change source credentials.' and never reaches the service", async () => {
		const { service, routes } = setup();
		const err = await call(
			routes.setCredential,
			{ id: REPO_ID, connectionId: null },
			pairedRequest,
		).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(ORPCError);
		expect((err as ORPCError<string, unknown>).code).toBe("FORBIDDEN");
		expect((err as Error).message).toBe(
			"Only the owner can change source credentials.",
		);
		expect(service.setCredential).toHaveBeenCalledTimes(0);
	});

	it("addSource from the owner reaches the service with the input", async () => {
		const { service, routes } = setup();
		await expect(
			call(routes.addSource, { source: SHARE }, ownerRequest),
		).rejects.toThrow("service reached");
		expect(service.addSource).toHaveBeenCalledWith({ source: SHARE });
	});

	it("setCredential from the owner reaches the service with the id and connection", async () => {
		const { service, routes } = setup();
		await expect(
			call(
				routes.setCredential,
				{ id: REPO_ID, connectionId: null },
				ownerRequest,
			),
		).rejects.toThrow("service reached");
		expect(service.setCredential).toHaveBeenCalledWith(REPO_ID, null);
	});
});
