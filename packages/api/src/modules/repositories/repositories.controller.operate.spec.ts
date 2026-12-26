// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Repository as PrismaRepository } from "@prismalens/database";
import { call as orpcCall } from "@orpc/server";
import type { Request } from "express";
import { describe, expect, it, vi } from "vitest";
import type { RepositoryIconService } from "./repository-icon.service.js";
import { RepositoriesController } from "./repositories.controller.js";
import type { RepositoriesService } from "./repositories.service.js";

// The row's folder is a network share: reading where it stands would reach the network.
vi.mock("./project-place.js", () => ({
	placeOf: async () => ({ state: "away", branch: null }),
	remoteName: () => undefined,
	forgetPlace: () => {},
}));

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

type Routes = ReturnType<RepositoriesController["repositories"]>;
const call = (
	routes: Routes,
	route: "addSource" | "setCredential",
	input: { source: string } | { id: string; connectionId: null },
	request: unknown,
) =>
	route === "addSource"
		? orpcCall(routes.addSource, input as { source: string }, {
				context: { request: request as Request },
			})
		: orpcCall(routes.setCredential, input as { id: string; connectionId: null }, {
				context: { request: request as Request },
			});

const CREATED = new Date("2026-03-04T05:06:07.000Z");
const UPDATED = new Date("2026-03-05T05:06:07.000Z");
const row: PrismaRepository = {
	id: REPO_ID,
	tenantId: null,
	connectionId: null,
	sourceKind: "folder",
	fullName: "repo",
	url: SHARE,
	subPath: null,
	plain: false,
	workIn: null,
	overrides: null,
	lastRoots: null,
	settingsRevision: 0,
	missingAt: null,
	description: null,
	language: null,
	defaultBranch: "main",
	isPrivate: false,
	metadata: null,
	syncBranch: null,
	syncHead: null,
	syncError: null,
	syncedAt: null,
	iconKey: null,
	iconCheckedAt: null,
	removedAt: null,
	createdAt: CREATED,
	updatedAt: UPDATED,
};
const CREDENTIAL = { source: "none", label: "folder", via: "folder" };
const ICON = { iconSource: "monogram" };
const serialized = {
	id: REPO_ID,
	sourceKind: "folder",
	url: SHARE,
	fullName: "repo",
	connectionId: null,
	createdAt: "2026-03-04T05:06:07.000Z",
	updatedAt: "2026-03-05T05:06:07.000Z",
	syncedAt: null,
	metadata: null,
	credential: CREDENTIAL,
	iconSource: "monogram",
	place: { state: "away", branch: null },
};

function setup() {
	const service = {
		addSource: vi.fn().mockResolvedValue(row),
		setCredential: vi.fn().mockResolvedValue(row),
		credentialFor: vi.fn().mockResolvedValue(CREDENTIAL),
		remove: vi.fn().mockResolvedValue({ stopped: 1 }),
	};
	const icons = { view: vi.fn().mockReturnValue(ICON) };
	const routes = new RepositoriesController(
		service as unknown as RepositoriesService,
		icons as unknown as RepositoryIconService,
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
				call(routes, "addSource", { source: SHARE }, request),
			).rejects.toMatchObject({ code: "FORBIDDEN", message: VIEW_ONLY });
			expect(service.addSource).toHaveBeenCalledTimes(0);
		},
	);

	it.each(refused)(
		"setCredential from %s rejects FORBIDDEN 'This device can view and answer, not change projects.' and calls setCredential 0 times",
		async (_who, request) => {
			const { service, routes } = setup();
			await expect(
				call(routes, "setCredential", { id: REPO_ID, connectionId: null }, request),
			).rejects.toMatchObject({ code: "FORBIDDEN", message: VIEW_ONLY });
			expect(service.setCredential).toHaveBeenCalledTimes(0);
		},
	);

	it("addSource from a paired operate device passes a typed network share to the service unchanged and returns the serialized repository", async () => {
		const { service, routes } = setup();
		await expect(
			call(routes, "addSource", { source: SHARE }, operateRequest),
		).resolves.toMatchObject(serialized);
		expect(service.addSource).toHaveBeenCalledWith({ source: SHARE });
	});

	it("setCredential from a paired operate device reaches the service with the id and connection and returns the serialized repository", async () => {
		const { service, routes } = setup();
		await expect(
			call(
				routes,
				"setCredential",
				{ id: REPO_ID, connectionId: null },
				operateRequest,
			),
		).resolves.toMatchObject(serialized);
		expect(service.setCredential).toHaveBeenCalledWith(REPO_ID, null);
	});

	it.each(refused)(
		"delete from %s rejects FORBIDDEN 'This device can view and answer, not change projects.' and stops nothing",
		async (_who, request) => {
			const { service, routes } = setup();
			await expect(
				orpcCall(routes.delete, { id: REPO_ID, stopRunning: true }, {
					context: { request: request as Request },
				}),
			).rejects.toMatchObject({ code: "FORBIDDEN", message: VIEW_ONLY });
			expect(service.remove).toHaveBeenCalledTimes(0);
		},
	);

	it("delete from a paired operate device removes the project, stopping its running threads", async () => {
		const { service, routes } = setup();
		await expect(
			orpcCall(routes.delete, { id: REPO_ID, stopRunning: true }, {
				context: { request: operateRequest as unknown as Request },
			}),
		).resolves.toEqual({ stopped: 1 });
		expect(service.remove).toHaveBeenCalledWith(REPO_ID, { stopRunning: true });
	});
});
