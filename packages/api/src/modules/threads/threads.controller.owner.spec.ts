// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ACCESS_SCOPE } from "@prismalens/auth";
import { describe, expect, it, vi } from "vitest";
import { ThreadsController } from "./threads.controller.js";
import type { ThreadsService } from "./threads.service.js";

type Callable = {
	"~orpc": { handler: (o: { input: unknown; context: { request: unknown } }) => unknown };
};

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

describe("ThreadsController owner guard (#1066)", () => {
	it("refuses updateSettings to a paired device and saves for the owner", async () => {
		const threads = {
			updateSettings: vi.fn(async (input: unknown) => input),
		};
		const controller = new ThreadsController(
			threads as unknown as ThreadsService,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
		);
		const routes = controller.routes();
		const route = routes.updateSettings as unknown as Callable;
		const input = { settleAfterDays: 5 };

		await expect(async () =>
			route["~orpc"].handler({ input, context: { request: pairedRequest } }),
		).rejects.toMatchObject({
			code: "FORBIDDEN",
			message: "Only the owner can change thread settings.",
		});
		expect(threads.updateSettings).not.toHaveBeenCalled();

		await route["~orpc"].handler({ input, context: { request: ownerRequest } });
		expect(threads.updateSettings).toHaveBeenCalledWith(input);
	});
});

describe("ThreadsController fork (COMP1)", () => {
	it("passes the fork's permission level to the menu service", async () => {
		const menu = { fork: vi.fn(async () => ({ investigationId: "child" })) };
		const controller = new ThreadsController(
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			undefined,
			menu as never,
		);
		const route = controller.routes().fork as unknown as Callable;

		await route["~orpc"].handler({
			input: { id: "t-1", mode: "fork", text: "carry on", accessLevel: "auto" },
			context: { request: pairedRequest },
		});

		expect(menu.fork).toHaveBeenCalledWith("t-1", "fork", "carry on", undefined, {
			accessLevel: "auto",
		});
	});
});
