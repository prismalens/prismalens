// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Logger } from "@nestjs/common";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../../core/prisma/prisma.service.js";
import type { SettingsService } from "../../core/settings/settings.service.js";
import { onFakeTime } from "../../../test/support/fake-time.js";
import type { OverlayService } from "../overlay/overlay.service.js";
import type { TimelineService } from "../timeline/timeline.service.js";
import { InvestigationsService } from "./investigations.service.js";

const ID = "inv-status-1";

/** A "failed" write goes through a transaction; `outcomes` is what each attempt's guarded updateMany does. */
function serviceWhere(outcomes: Array<Error | { count: number }>) {
	let attempt = 0;
	const updateMany = vi.fn(async () => {
		const next = outcomes[Math.min(attempt, outcomes.length - 1)];
		attempt += 1;
		if (next instanceof Error) throw next;
		return next;
	});
	const tx = {
		investigation: { count: vi.fn(async () => 0), updateMany },
		pushOutbox: { create: vi.fn(async () => ({})) },
	};
	const row = { id: ID, status: "failed" };
	const prisma = {
		investigation: { findUnique: vi.fn(async () => row), updateMany },
		$transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
	};
	const service = new InvestigationsService(
		prisma as unknown as PrismaService,
		{} as unknown as TimelineService,
		{} as unknown as OverlayService,
		{} as SettingsService,
		{} as never,
	);
	return { service, updateMany, row };
}

const failedWrite = (service: InvestigationsService) =>
	service.updateStatusInternal(ID, "failed", undefined, "the run broke");

describe("A status write retries a busy database and never swallows an error (#1334)", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("Given 'database is locked' twice then success, When the failed write runs, Then it makes 3 attempts, returns the row and logs no error", async () => {
		const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
		const { service, updateMany, row } = serviceWhere([
			new Error("database is locked"),
			new Error("database is locked"),
			{ count: 1 },
		]);

		const written = await onFakeTime(failedWrite(service));

		expect(updateMany).toHaveBeenCalledTimes(3);
		expect(written).toEqual(row);
		expect(error).not.toHaveBeenCalled();
	});

	it("Given P2034 on every attempt, When the failed write runs, Then it makes 3 attempts, rethrows that error and logs one error naming the write", async () => {
		const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
		const p2034 = Object.assign(new Error("Transaction failed due to a write conflict"), {
			code: "P2034",
		});
		const { service, updateMany } = serviceWhere([p2034]);

		const done = onFakeTime(failedWrite(service));
		const outcome = done.then(
			() => null,
			(e: unknown) => e,
		);

		expect(await outcome).toBe(p2034);
		expect(updateMany).toHaveBeenCalledTimes(3);
		expect(error).toHaveBeenCalledTimes(1);
		const [message] = error.mock.calls[0] as [string];
		expect(message).toContain(`Status write "failed" for investigation ${ID} failed`);
		expect(message).toContain("Transaction failed due to a write conflict");
	});

	it("Given a non-busy error 'boom', When the failed write runs, Then it makes 1 attempt, rethrows 'boom' and logs one error", async () => {
		const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
		const boom = new Error("boom");
		const { service, updateMany } = serviceWhere([boom]);

		const done = onFakeTime(failedWrite(service));
		const outcome = done.then(
			() => null,
			(e: unknown) => e,
		);

		expect(await outcome).toBe(boom);
		expect(updateMany).toHaveBeenCalledTimes(1);
		expect(error).toHaveBeenCalledTimes(1);
		const [message] = error.mock.calls[0] as [string];
		expect(message).toContain(`Status write "failed" for investigation ${ID} failed`);
		expect(message).toContain("boom");
	});

	it("Given the guarded update matches 0 rows, When the failed write runs, Then it returns null after 1 attempt with no error log", async () => {
		const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
		vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
		const { service, updateMany } = serviceWhere([{ count: 0 }]);

		const written = await onFakeTime(failedWrite(service));

		expect(written).toBeNull();
		expect(updateMany).toHaveBeenCalledTimes(1);
		expect(error).not.toHaveBeenCalled();
	});

	it("Given updateStatus hits 'SQLITE_BUSY' once, When it runs, Then the second attempt writes the row", async () => {
		const { service, updateMany, row } = serviceWhere([new Error("SQLITE_BUSY: database is busy"), { count: 1 }]);

		const written = await onFakeTime(service.updateStatus(ID, "failed"));

		expect(updateMany).toHaveBeenCalledTimes(2);
		expect(written).toEqual(row);
	});
});
