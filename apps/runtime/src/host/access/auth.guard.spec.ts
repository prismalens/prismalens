// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	ForbiddenException,
	ServiceUnavailableException,
	UnauthorizedException,
} from "@nestjs/common";
import { type DeviceRecord, READ_SCOPE } from "../auth/index.js";
import type { Request } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthGuard } from "./auth.guard.js";
import type { OperatorResolver } from "./operator.resolver.js";
import type { HandlerRoute } from "./route-access.js";

const feed: HandlerRoute = {
	method: "GET",
	path: "/feed",
	access: "view",
	refusal: "This device can't view runs.",
	open: false,
};

describe("AuthGuard", () => {
	let guard: AuthGuard;
	let mockOperator: {
		resolve: ReturnType<typeof vi.fn>;
		resolveWithReason: ReturnType<typeof vi.fn>;
	};
	let request: Request;

	beforeEach(() => {
		mockOperator = {
			resolve: vi.fn(),
			resolveWithReason: vi.fn(),
		};
		request = {} as Request;
		guard = new AuthGuard(mockOperator as unknown as OperatorResolver);
	});

	it("a public route -> admitted, resolver never called", async () => {
		await guard.admit({ ...feed, open: true }, request);

		expect(mockOperator.resolveWithReason).not.toHaveBeenCalled();
	});

	it('resolver returns {via:"device", device} with threads:read -> admitted, request.operator set', async () => {
		const device = {
			id: "device-1",
			name: "Ada's phone",
			scopes: [READ_SCOPE],
			userAgent: null,
			createdAt: new Date(),
			lastSeenAt: null,
			revokedAt: null,
		} as DeviceRecord;
		mockOperator.resolveWithReason.mockResolvedValue({
			operator: { via: "device", device },
		});

		await guard.admit(feed, request);

		expect(request.operator).toEqual({ via: "device", device });
	});

	it("device with scopes [] gets 403 (ForbiddenException), not 401", async () => {
		const device = {
			id: "device-1",
			name: "Ada's phone",
			scopes: [],
			userAgent: null,
			createdAt: new Date(),
			lastSeenAt: null,
			revokedAt: null,
		} as DeviceRecord;
		mockOperator.resolveWithReason.mockResolvedValue({
			operator: { via: "device", device },
		});

		await expect(guard.admit(feed, request)).rejects.toThrow(
			ForbiddenException,
		);
		await expect(guard.admit(feed, request)).rejects.toThrow(
			"This device can't view runs.",
		);
	});

	it("resolver returns null -> throws UnauthorizedException", async () => {
		mockOperator.resolveWithReason.mockResolvedValue({ operator: null });

		await expect(guard.admit(feed, request)).rejects.toThrow(
			UnauthorizedException,
		);
		await expect(guard.admit(feed, request)).rejects.toThrow(
			"Authentication required",
		);
	});

	it("resolver returns revoked reason -> throws UnauthorizedException with reason revoked", async () => {
		mockOperator.resolveWithReason.mockResolvedValue({
			operator: null,
			reason: "revoked",
		});

		try {
			await guard.admit(feed, request);
			expect.unreachable("Expected admit to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(UnauthorizedException);
			expect((error as UnauthorizedException).getResponse()).toEqual({
				message: "Authentication required",
				reason: "revoked",
			});
		}
	});

	it("resolver throws a plain Error -> throws ServiceUnavailableException (503)", async () => {
		const plainError = new Error("Database outage");
		mockOperator.resolveWithReason.mockRejectedValue(plainError);

		await expect(guard.admit(feed, request)).rejects.toThrow(
			ServiceUnavailableException,
		);

		try {
			await guard.admit(feed, request);
			expect.unreachable("Expected admit to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ServiceUnavailableException);
			expect((error as ServiceUnavailableException).getStatus()).toBe(503);
			expect((error as ServiceUnavailableException).message).toBe(
				"PrismaLens could not check this device just now. Try again in a moment.",
			);
		}
	});
});
