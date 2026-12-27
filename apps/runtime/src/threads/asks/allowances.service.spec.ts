// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { AllowancesService } from "./allowances.service.js";

const PROJECT = "6a3b1c2d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const THREAD = "7b3b1c2d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

const rule = (name: string) => ({
	id: randomUUID(),
	kind: "command",
	rule: name,
	label: name,
	place: { kind: "project", id: PROJECT },
	at: "2026-11-11T10:00:00.000Z",
	everywhere: false,
});

function service(held: object[]) {
	let row = JSON.stringify(held);
	let gate: Promise<void> = Promise.resolve();
	const prisma = {
		thread: {
			findUnique: async () => ({ repositoryId: PROJECT }),
			findMany: async () => [],
		},
		repository: {
			findMany: async () => [{ id: PROJECT, sourceKind: "folder", fullName: "shop" }],
		},
		setting: {
			findUnique: vi.fn(async () => {
				await gate;
				return { value: row };
			}),
			upsert: async ({ update }: { update: { value: string } }) => {
				row = update.value;
			},
		},
	};
	const dispatch: {
		allowances?: (id: string) => Promise<() => readonly { rule: string }[]>;
	} = {};
	const allowances = new AllowancesService(prisma as never, dispatch as never);
	return {
		allowances,
		reads: prisma.setting.findUnique,
		/** Holds every read of the row until the returned call. */
		hold: () => {
			let release = () => {};
			gate = new Promise<void>((done) => {
				release = done;
			});
			return () => release();
		},
		runOf: (id: string) => {
			if (!dispatch.allowances) throw new Error("dispatch was given no allowances");
			return dispatch.allowances(id);
		},
	};
}

describe("AllowancesService", () => {
	it("still answers a live run's ask while the list is being read again", async () => {
		const s = service([rule("pnpm test")]);
		const now = await s.runOf(THREAD);
		const release = s.hold();
		const before = s.reads.mock.calls.length;
		const listing = s.allowances.list();
		await vi.waitFor(() => expect(s.reads.mock.calls.length).toBe(before + 1));

		expect(now().map((a) => a.rule)).toEqual(["pnpm test"]);

		release();
		expect((await listing).map((a) => a.rule)).toEqual(["pnpm test"]);
	});

	it("keeps the oldest yes however many a person gives", async () => {
		const s = service(Array.from({ length: 500 }, (_, i) => rule(`make t${i}`)));
		await s.allowances.add({
			threadId: THREAD,
			askId: randomUUID(),
			allow: { kind: "command", rule: "make last", label: "make last" },
		});

		const rules = (await s.allowances.list()).map((a) => a.rule);
		expect([rules.length, rules.at(0), rules.at(-1)]).toEqual([501, "make last", "make t0"]);
	});
});
