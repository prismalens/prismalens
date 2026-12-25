// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	applied,
	BATCH,
	byId,
	clearToasts,
	counted,
	press,
	refuse,
	region,
	settle,
	THREAD,
	Toasts,
	until,
} from "@/test/batch";
import { type ApiMap, type ApiRequest, renderWithApp } from "@/test/render";
import { DeleteThreadDialog } from "./DeleteThreadDialog";

vi.setConfig({ testTimeout: 20_000 });
afterEach(clearToasts);

const dialog = () => byId("delete-thread-dialog");
const button = (name: string) =>
	Array.from(dialog()?.querySelectorAll("button") ?? []).find(
		(b) => b.textContent?.trim() === name,
	) ?? null;
const canDelete = () => {
	const b = button("Delete");
	return !!b && !b.disabled && b.getAttribute("aria-disabled") !== "true";
};

async function open(api: ApiMap, title: string | null = "Fix login") {
	const events: string[] = [];
	const counts: unknown[] = [];
	const applies: string[] = [];
	const undos: string[] = [];
	const spied: ApiMap = {
		"threads.countBatch": (req: ApiRequest) => {
			counts.push(req.body);
			return counted("delete", 1);
		},
		"threads.applyBatch": (req: ApiRequest) => {
			applies.push(req.params.batchId as string);
			return applied("delete");
		},
		"threads.undoBatch": (req: ApiRequest) => {
			undos.push(req.params.batchId as string);
			return { batchId: BATCH, restored: 1 };
		},
		...api,
	};
	// The dialog's owner unmounts it on close, as the thread's menu does.
	function Owner() {
		const [open, setOpen] = useState(true);
		return open ? (
			<DeleteThreadDialog
				thread={{ id: THREAD, title }}
				onClose={() => {
					events.push("close");
					setOpen(false);
				}}
				onDeleted={() => events.push("deleted")}
			/>
		) : null;
	}
	const app = await renderWithApp(
		<Toasts>
			<Owner />
		</Toasts>,
		{ api: spied },
	);
	await until(() => !!dialog());
	return { app, events, counts, applies, undos };
}

describe("the delete thread dialog", () => {
	it("counts a delete of its thread once when it opens", async () => {
		const { counts } = await open({});
		await until(canDelete);
		await settle();
		expect(counts).toEqual([{ action: "delete", ids: [THREAD] }]);
	});

	it("names the thread in its title", async () => {
		await open({});
		expect(dialog()?.querySelector("h2")?.textContent).toBe(
			"Delete Fix login?",
		);
	});

	it("asks about this thread when it has no title", async () => {
		await open({}, null);
		expect(dialog()?.querySelector("h2")?.textContent).toBe(
			"Delete this thread?",
		);
	});

	it("does not apply a Delete pressed before the count answers", async () => {
		let answer = () => {};
		const held = new Promise<void>((r) => {
			answer = r;
		});
		const { applies, events } = await open({
			"threads.countBatch": async () => {
				await held;
				return counted("delete", 1);
			},
		});
		expect([!!button("Delete"), canDelete()]).toEqual([true, false]);
		await press(button("Delete"));
		expect([applies, events]).toEqual([[], []]);
		answer();
		await until(canDelete);
	});

	it("applies the counted batch, then closes, calls onDeleted and offers Undo", async () => {
		const { applies, events } = await open({});
		await until(canDelete);
		await press(button("Delete"));
		await until(() => !!byId("batch-undo"));
		expect(applies).toEqual([BATCH]);
		expect([[...new Set(events)].sort(), !!dialog()]).toEqual([
			["close", "deleted"],
			false,
		]);
	});

	it("undoes the applied batch from the toast", async () => {
		const { undos } = await open({});
		await until(canDelete);
		await press(button("Delete"));
		await until(() => !!byId("batch-undo"));
		expect(undos).toEqual([]);
		await press(byId("batch-undo"));
		await until(() => undos.length > 0);
		await settle();
		expect(undos).toEqual([BATCH]);
		expect(region()).not.toContain("Not undone");
	});

	it("says Not undone when the Undo is refused", async () => {
		await open({ "threads.undoBatch": refuse("Too late to undo") });
		await until(canDelete);
		await press(button("Delete"));
		await until(() => !!byId("batch-undo"));
		await press(byId("batch-undo"));
		await until(() => region().includes("Not undone"));
		expect(region()).toContain("Too late to undo");
	});

	it("shows why a count failed and applies nothing", async () => {
		const { applies, events } = await open({
			"threads.countBatch": refuse("Count is unavailable"),
		});
		await until(
			() => !!dialog()?.textContent?.includes("Count is unavailable"),
		);
		await press(button("Delete"));
		expect([applies, events, !!byId("batch-undo")]).toEqual([[], [], false]);
	});

	it("stays open with the refusal when the apply fails", async () => {
		const { events } = await open({
			"threads.applyBatch": refuse("The host refused this change"),
		});
		await until(canDelete);
		await press(button("Delete"));
		await until(
			() => !!dialog()?.textContent?.includes("The host refused this change"),
		);
		expect([events, !!byId("batch-undo")]).toEqual([[], false]);
		expect(region()).not.toMatch(/deleted/i);
	});

	it("claims no success when the apply refuses the thread", async () => {
		let applies = 0;
		const { events } = await open({
			"threads.applyBatch": () => {
				applies++;
				return applied("delete", "refused");
			},
		});
		await until(canDelete);
		await press(button("Delete"));
		await until(() => applies === 1);
		await settle();
		expect([!!dialog(), events, !!byId("batch-undo")]).toEqual([
			true,
			[],
			false,
		]);
		expect(region()).not.toMatch(/deleted/i);
	});
});

describe("the delete thread dialog over messages still waiting", () => {
	it.each<[number, number, string[]]>([
		[1, 0, ["1 message is still waiting and will be deleted"]],
		[
			2,
			1,
			[
				"2 messages are still waiting and will be deleted",
				"1 unfinished edit will be lost",
			],
		],
		[
			2,
			2,
			[
				"2 messages are still waiting and will be deleted",
				"2 unfinished edits will be lost",
			],
		],
		[0, 0, []],
	])(
		"says what goes with the thread (%i waiting, %i being edited)",
		async (waiting, editing, lines) => {
			await open({
				"threads.countBatch": () => ({
					...counted("delete", 1),
					waiting,
					editing,
				}),
			});
			await until(canDelete);

			expect(
				Array.from(
					byId("delete-thread-lines")?.querySelectorAll("li") ?? [],
					(li) => li.textContent,
				),
			).toEqual(lines);
		},
	);
});
