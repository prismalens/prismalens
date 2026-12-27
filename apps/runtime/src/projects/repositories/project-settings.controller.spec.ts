// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ACCESS_SCOPE, OPERATE_SCOPE } from "../../host/auth/index.js";
import type { Request } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectSettingsController } from "./project-settings.controller.js";
import type { ProjectSettingsService } from "./project-settings.service.js";

const request = (scopes: string[]) =>
	({ operator: { device: { id: "d1", scopes } } }) as unknown as Request;

const view = { id: "p1", revision: 1 };
const service = {
	get: vi.fn(),
	update: vi.fn(),
	scan: vi.fn(),
	addMember: vi.fn(),
	updateMember: vi.fn(),
	removeMember: vi.fn(),
	locate: vi.fn(),
};

const procs = new ProjectSettingsController(
	service as unknown as ProjectSettingsService,
).projectSettings() as Record<string, any>;

const INPUT = { id: "p1", revision: 1, memberId: "m1", path: "/x" };
const call = async (name: string, scopes: string[]) =>
	procs[name]["~orpc"].handler({
		input: INPUT,
		context: { request: request(scopes) },
	});

/** Each change and exactly what its service call is given. */
const CHANGES = [
	["update", [INPUT]],
	["scan", ["p1"]],
	["addMember", ["p1", "/x"]],
	["updateMember", [INPUT]],
	["removeMember", ["p1", "m1", 1]],
	["locate", ["p1", "/x", "m1"]],
] as const;

beforeEach(() => {
	for (const fn of Object.values(service)) fn.mockReset().mockResolvedValue(view);
});

describe("ProjectSettingsController", () => {
	it.each(CHANGES)("%s is refused for a paired device and reaches the service for the owner with its input", async (name, args) => {
		await expect(call(name, [OPERATE_SCOPE])).rejects.toMatchObject({
			code: "FORBIDDEN",
			message: "Only the owner can change a project's settings.",
		});
		expect(service[name]).not.toHaveBeenCalled();

		expect(await call(name, [ACCESS_SCOPE])).toEqual({ ...view, canEdit: true });
		expect(service[name].mock.calls).toEqual([args]);
	});

	it("get answers canEdit false for a device that is not the owner, true for the owner", async () => {
		expect(await call("get", [OPERATE_SCOPE])).toEqual({ ...view, canEdit: false });
		expect(await call("get", [ACCESS_SCOPE])).toEqual({ ...view, canEdit: true });
	});
});
