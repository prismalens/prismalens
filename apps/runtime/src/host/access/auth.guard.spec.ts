// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type ExecutionContext,
	ForbiddenException,
	RequestMethod,
	ServiceUnavailableException,
	UnauthorizedException,
} from "@nestjs/common";
import type { Reflector } from "@nestjs/core";
import { type DeviceRecord, READ_SCOPE } from "../auth/index.js";
import type { Request } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthGuard } from "./auth.guard.js";
import type { OperatorResolver } from "./operator.resolver.js";
import { IS_PUBLIC_KEY } from "./public.decorator.js";

class FeedController {
	read() {}
}
Reflect.defineMetadata("path", "feed", FeedController.prototype.read);
Reflect.defineMetadata("method", RequestMethod.GET, FeedController.prototype.read);

describe("AuthGuard", () => {
	let guard: AuthGuard;
	let mockReflector: { getAllAndOverride: ReturnType<typeof vi.fn> };
	let mockOperator: {
		resolve: ReturnType<typeof vi.fn>;
		resolveWithReason: ReturnType<typeof vi.fn>;
	};
	let request: Request;
	let mockContext: ExecutionContext;

	beforeEach(() => {
		mockReflector = {
			getAllAndOverride: vi.fn(),
		};
		mockOperator = {
			resolve: vi.fn(),
			resolveWithReason: vi.fn(),
		};

		request = {} as Request;
		mockContext = {
			getHandler: vi.fn().mockReturnValue(FeedController.prototype.read),
			getClass: vi.fn().mockReturnValue(FeedController),
			switchToHttp: vi.fn().mockReturnValue({
				getRequest: vi.fn().mockReturnValue(request),
			}),
		} as unknown as ExecutionContext;

		guard = new AuthGuard(
			mockOperator as unknown as OperatorResolver,
			mockReflector as unknown as Reflector,
		);
	});

	it("@Public() handler -> true, resolver never called", async () => {
		mockReflector.getAllAndOverride.mockReturnValue(true);

		const result = await guard.canActivate(mockContext);

		expect(result).toBe(true);
		expect(mockReflector.getAllAndOverride).toHaveBeenCalledWith(
			IS_PUBLIC_KEY,
			[mockContext.getHandler(), mockContext.getClass()],
		);
		expect(mockOperator.resolve).not.toHaveBeenCalled();
	});

	it('resolver returns {via:"device", device} with threads:read -> true, request.operator set', async () => {
		mockReflector.getAllAndOverride.mockReturnValue(false);
		const device = {
			id: "device-1",
			name: "Ada's phone",
			scopes: [READ_SCOPE],
			userAgent: null,
			createdAt: new Date(),
			lastSeenAt: null,
			revokedAt: null,
			keyedAt: null,
		} as DeviceRecord;
		mockOperator.resolveWithReason.mockResolvedValue({
			operator: { via: "device", device },
		});

		const result = await guard.canActivate(mockContext);

		expect(result).toBe(true);
		expect(request.operator).toEqual({ via: "device", device });
	});

	it("device with scopes [] gets 403 (ForbiddenException), not 401", async () => {
		mockReflector.getAllAndOverride.mockReturnValue(false);
		const device = {
			id: "device-1",
			name: "Ada's phone",
			scopes: [],
			userAgent: null,
			createdAt: new Date(),
			lastSeenAt: null,
			revokedAt: null,
			keyedAt: null,
		} as DeviceRecord;
		mockOperator.resolveWithReason.mockResolvedValue({
			operator: { via: "device", device },
		});

		await expect(guard.canActivate(mockContext)).rejects.toThrow(
			ForbiddenException,
		);
		await expect(guard.canActivate(mockContext)).rejects.toThrow(
			"This device can't view runs.",
		);
	});

	it("resolver returns null -> throws UnauthorizedException", async () => {
		mockReflector.getAllAndOverride.mockReturnValue(false);
		mockOperator.resolveWithReason.mockResolvedValue({ operator: null });

		await expect(guard.canActivate(mockContext)).rejects.toThrow(
			UnauthorizedException,
		);
		await expect(guard.canActivate(mockContext)).rejects.toThrow(
			"Authentication required",
		);
	});

	it("resolver returns revoked reason -> throws UnauthorizedException with reason revoked", async () => {
		mockReflector.getAllAndOverride.mockReturnValue(false);
		mockOperator.resolveWithReason.mockResolvedValue({
			operator: null,
			reason: "revoked",
		});

		try {
			await guard.canActivate(mockContext);
			expect.unreachable("Expected canActivate to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(UnauthorizedException);
			expect((error as UnauthorizedException).getResponse()).toEqual({
				message: "Authentication required",
				reason: "revoked",
			});
		}
	});

	it("resolver throws a plain Error -> throws ServiceUnavailableException (503)", async () => {
		mockReflector.getAllAndOverride.mockReturnValue(false);
		const plainError = new Error("Database outage");
		mockOperator.resolveWithReason.mockRejectedValue(plainError);

		await expect(guard.canActivate(mockContext)).rejects.toThrow(
			ServiceUnavailableException,
		);

		try {
			await guard.canActivate(mockContext);
			expect.unreachable("Expected canActivate to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ServiceUnavailableException);
			expect((error as ServiceUnavailableException).getStatus()).toBe(503);
			expect((error as ServiceUnavailableException).message).toBe(
				"PrismaLens could not check this device just now. Try again in a moment.",
			);
		}
	});
});
