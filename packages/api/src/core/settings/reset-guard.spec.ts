// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * A reset and a starting run, racing (#662 review).
 *
 * SQLite serialises writers and `startOrGet` does its check and its insert in
 * one transaction, so the count+delete of a reset and a create cannot
 * interleave. What is left is ordering: a create that commits *after* the reset
 * commits lands on a project the reset just deleted and fails on the foreign
 * key. These cover both ends of that — the flag that refuses a create before it
 * starts, and the P2003 that catches the one already in flight.
 */

import { describe, expect, it, vi } from "vitest";
import { InvestigationsService } from "../../modules/investigations/investigations.service.js";
import type { PrismaService } from "../prisma/prisma.service.js";
import { ResetInProgressError, SettingsService } from "./settings.service.js";

/** A Prisma client whose only job is to let one reset transaction run. */
function prismaWith(
	transaction: (fn: (tx: unknown) => Promise<unknown>) => Promise<unknown>,
) {
	return { agentInstance: { findMany: async () => [] }, $transaction: transaction } as unknown as PrismaService;
}

type SettingsStub = Pick<
	SettingsService,
	"isResetting" | "resetGeneration" | "resetSince"
>;

/** A settings service that never resets, for the cases that are not about one. */
const quiet = (isResetting = false): SettingsStub => ({
	isResetting: () => isResetting,
	resetGeneration: () => 0,
	resetSince: () => isResetting,
});

function investigations(options: {
	settings: SettingsStub;
	transaction?: () => Promise<unknown>;
}) {
	const prisma = prismaWith(
		(options.transaction ?? (async () => ({}))) as never,
	);
	return new InvestigationsService(
		prisma,
		options.settings as SettingsService,
	);
}

describe("the resetting flag", () => {
	it("is set for the duration of a reset and cleared after it", async () => {
		const seen: boolean[] = [];
		const service = new SettingsService(
			prismaWith(async (fn) => {
				seen.push(service.isResetting());
				return fn({
					prDelivery: { deleteMany: vi.fn() },
					prOwnWrite: { deleteMany: vi.fn() },
					investigation: { deleteMany: vi.fn(), count: async () => 0 },
					job: { count: async () => 0 },
					timelineEntry: { deleteMany: vi.fn() },
					attachment: { deleteMany: vi.fn() },
					incident: { deleteMany: vi.fn() },
					alert: { deleteMany: vi.fn() },
					event: { deleteMany: vi.fn() },
				});
			}),
		);

		expect(service.isResetting()).toBe(false);
		await service.resetData();
		expect(seen).toEqual([true]);
		expect(service.isResetting()).toBe(false);
	});

	it("moves the generation on every reset, including one that throws", async () => {
		let fail = false;
		const service = new SettingsService(
			prismaWith(async (fn) => {
				if (fail) throw new Error("database is locked");
				return fn({
					prDelivery: { deleteMany: vi.fn() },
					prOwnWrite: { deleteMany: vi.fn() },
					investigation: { deleteMany: vi.fn(), count: async () => 0 },
					job: { count: async () => 0 },
					timelineEntry: { deleteMany: vi.fn() },
					attachment: { deleteMany: vi.fn() },
					incident: { deleteMany: vi.fn() },
					alert: { deleteMany: vi.fn() },
					event: { deleteMany: vi.fn() },
				});
			}),
		);

		const start = service.resetGeneration();
		expect(service.resetSince(start)).toBe(false);

		await service.resetData();
		expect(service.resetSince(start)).toBe(true);

		// A reset that throws may still have deleted rows, so it counts too.
		const afterFirst = service.resetGeneration();
		fail = true;
		await expect(service.resetData()).rejects.toThrow("database is locked");
		expect(service.resetSince(afterFirst)).toBe(true);
	});

	it("is cleared even when the reset throws", async () => {
		const service = new SettingsService(
			prismaWith(async () => {
				throw new Error("database is locked");
			}),
		);

		await expect(service.resetData()).rejects.toThrow("database is locked");
		expect(service.isResetting()).toBe(false);

		await expect(service.factoryReset()).rejects.toThrow("database is locked");
		expect(service.isResetting()).toBe(false);
	});
});

describe("creating a run while a reset is in progress", () => {
	it("is refused before the transaction is even opened", async () => {
		const transaction = vi.fn();
		const service = investigations({
			settings: quiet(true),
			transaction: transaction as never,
		});

		await expect(service.startOrGet({ repositoryId: "repo-1" })).rejects.toThrow(
			ResetInProgressError,
		);
		expect(transaction).not.toHaveBeenCalled();
	});

	it("starts normally once the reset has finished", async () => {
		let resetting = true;
		const service = investigations({
			settings: {
				isResetting: () => resetting,
				resetGeneration: () => 0,
				resetSince: () => resetting,
			},
			transaction: async () => ({
				investigation: { id: "inv-1" },
				created: true,
			}),
		});

		await expect(service.startOrGet({ repositoryId: "repo-1" })).rejects.toThrow(
			ResetInProgressError,
		);
		resetting = false;
		await expect(
			service.startOrGet({ repositoryId: "repo-1" }),
		).resolves.toMatchObject({ created: true });
	});

	/**
	 * The create that was already inside its transaction when the flag went up.
	 * SQLite answers with a foreign key violation because the project is gone;
	 * that is the same situation, so it gets the same answer rather than a 500.
	 */
	it("turns the foreign key violation of a deleted project into the same error", async () => {
		// A reset that started and finished while the create was in flight:
		// `isResetting()` is false again by now, but the generation moved.
		let generation = 0;
		const service = investigations({
			settings: {
				isResetting: () => false,
				resetGeneration: () => generation,
				resetSince: (g: number) => g !== generation,
			},
			transaction: async () => {
				generation = 1;
				throw Object.assign(new Error("Foreign key constraint violated"), {
					code: "P2003",
				});
			},
		});

		await expect(service.startOrGet({ repositoryId: "repo-1" })).rejects.toThrow(
			ResetInProgressError,
		);
	});

	// A well-formed but stale project ID also causes P2003 (#662).
	it("re-throws a foreign key violation when no reset happened", async () => {
		const service = investigations({
			settings: quiet(false),
			transaction: async () => {
				throw Object.assign(new Error("Foreign key constraint violated"), {
					code: "P2003",
				});
			},
		});

		const failure = await service
			.startOrGet({ repositoryId: "no-such-repo" })
			.catch((e: unknown) => e);
		expect(failure).not.toBeInstanceOf(ResetInProgressError);
		expect((failure as Error).message).toMatch(/Foreign key/);
	});

	it("does not swallow an unrelated database error", async () => {
		const service = investigations({
			settings: quiet(false),
			transaction: async () => {
				throw Object.assign(new Error("unique constraint"), { code: "P2002" });
			},
		});

		await expect(service.startOrGet({ repositoryId: "repo-1" })).rejects.toThrow(
			"unique constraint",
		);
	});
});

describe("a status update that lands after a reset", () => {
	/**
	 * A run that was already executing when the reset committed still reports
	 * its terminal state. The row is gone, so the write cannot land — the thing
	 * that must not happen is the dispatcher crashing on it.
	 */
	it("returns null instead of throwing when the row no longer exists", async () => {
		const service = investigations({
			settings: quiet(false),
		});
		// The guarded write matches no row, as it does once the reset deleted it; "failed"
		// runs it inside a transaction that gets this same double.
		const prisma = {
			investigation: {
				count: async () => 0,
				updateMany: async () => ({ count: 0 }),
			},
			$transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
		};
		(service as unknown as { prisma: unknown }).prisma = prisma;

		await expect(
			service.updateStatusInternal("inv-gone", "failed", undefined, "boom"),
		).resolves.toBe(null);
	});
});

describe("factory reset", () => {
	it("deletes registered integrations after their connections, and leaves paired devices alone", async () => {
		const order: string[] = [];
		const tx = new Proxy(
			{},
			{
				get: (_t, model: string) => ({
					count: async () => 0,
					deleteMany: async () => {
						order.push(model);
					},
				}),
			},
		);
		const service = new SettingsService(prismaWith(async (fn) => fn(tx)));

		await service.factoryReset();

		expect(order).toContain("integration");
		expect(order.indexOf("integration")).toBeGreaterThan(
			order.indexOf("connection"),
		);
		expect(order).not.toContain("deviceSession");
		expect(order).not.toContain("pairingLink");
	});
});
