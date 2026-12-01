// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it, vi } from "vitest";
import type { RepositoryIconService } from "./repository-icon.service.js";
import { RepositoriesController } from "./repositories.controller.js";
import type { RepositoriesService } from "./repositories.service.js";

const REPO_ID = "11111111-1111-4111-8111-111111111111";
const SHARE = "\\\\host\\share\\repo";
const VIEW_ONLY = "This device can view and answer, not change projects.";

const viewRequest = {
	operator: { device: { id: "dev-view", scopes: ["investigate:read"] } },
};
const operateRequest = {
	operator: {
		device: {
			id: "dev-operate",
			scopes: ["investigate:read", "investigate:operate"],
		},
	},
};
const anonymousRequest = {};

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
		service as unknown as RepositoriesService,
		{} as RepositoryIconService,
	).repositories();
	return { service, routes };
}

const refused = [
	["a view-only paired device", viewRequest],
	["a request with no operator", anonymousRequest],
] as const;

describe("RepositoriesController source routes need a device that can operate", () => {
	it.each(refused)(
		"addSource from %s rejects FORBIDDEN 'This device can view and answer, not change projects.' and calls addSource 0 times",
		async (_who, request) => {
			const { service, routes } = setup();
			await expect(
				call(routes.addSource, { source: SHARE }, request),
			).rejects.toMatchObject({ code: "FORBIDDEN", message: VIEW_ONLY });
			expect(service.addSource).toHaveBeenCalledTimes(0);
		},
	);

	it.each(refused)(
		"setCredential from %s rejects FORBIDDEN 'This device can view and answer, not change projects.' and calls setCredential 0 times",
		async (_who, request) => {
			const { service, routes } = setup();
			await expect(
				call(routes.setCredential, { id: REPO_ID, connectionId: null }, request),
			).rejects.toMatchObject({ code: "FORBIDDEN", message: VIEW_ONLY });
			expect(service.setCredential).toHaveBeenCalledTimes(0);
		},
	);

	it("addSource from a paired operate device passes a typed network share to the service unchanged", async () => {
		const { service, routes } = setup();
		await expect(
			call(routes.addSource, { source: SHARE }, operateRequest),
		).rejects.toThrow("service reached");
		expect(service.addSource).toHaveBeenCalledTimes(1);
		expect(service.addSource).toHaveBeenCalledWith({ source: SHARE });
	});

	it("setCredential from a paired operate device reaches the service with the id and connection", async () => {
		const { service, routes } = setup();
		await expect(
			call(
				routes.setCredential,
				{ id: REPO_ID, connectionId: null },
				operateRequest,
			),
		).rejects.toThrow("service reached");
		expect(service.setCredential).toHaveBeenCalledTimes(1);
		expect(service.setCredential).toHaveBeenCalledWith(REPO_ID, null);
	});
});
