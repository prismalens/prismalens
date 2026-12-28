// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ORPCError } from "@orpc/client";
import { act, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { toast } from "@/hooks/use-toast";
import { resetFeedback } from "@/lib/feedback";
import {
	applied,
	BATCH,
	byId,
	counted,
	press,
	region,
	scheduleList,
	THREAD,
	Toasts,
	threadSchedule,
} from "@/test/batch";
import { type ApiMap, type ApiRequest, renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { DeleteThreadDialog } from "./DeleteThreadDialog";

afterEach(async () => {
	// The toast list lives in module memory: leave it holding one closed, empty toast.
	await act(async () => toast({}).dismiss());
	resetFeedback();
});

const dialog = () => byId("delete-thread-dialog");
const ok = () => byId("delete-thread-dialog-ok") as HTMLButtonElement | null;
const lines = () =>
	Array.from(
		byId("delete-thread-lines")?.querySelectorAll("li") ?? [],
		(li) => li.textContent,
	);
const ready = () => waitForUi(() => expect(ok()?.disabled).toBe(false));
const retry = () =>
	Array.from(dialog()?.querySelectorAll("button") ?? []).find(
		(b) => b.textContent === "Retry",
	) ?? null;
const refuse = (message: string) => () => {
	throw new Error(message);
};

async function open(api: ApiMap = {}, title: string | null = "Fix login") {
	const events: string[] = [];
	const counts: unknown[] = [];
	const applies: string[] = [];
	const undos: string[] = [];
	const spied: ApiMap = {
		"threads.countBatch": (req: ApiRequest) => {
			counts.push(req.body);
			return counted();
		},
		"threads.applyBatch": (req: ApiRequest) => {
			applies.push(req.params.batchId as string);
			return applied();
		},
		"threads.undoBatch": (req: ApiRequest) => {
			undos.push(req.params.batchId as string);
			return { batchId: BATCH, restored: 1 };
		},
		"schedules.list": scheduleList(),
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
	await waitForUi(() => expect(dialog()).not.toBeNull());
	return { app, events, counts, applies, undos };
}

const removeAndSee = async () => {
	await ready();
	await press(ok());
	await waitForUi(() =>
		expect(byId("thread-delete-undo")?.textContent).toBe("Undo"),
	);
};

describe("the delete thread dialog", () => {
	it("counts a delete of its one thread once", async () => {
		const { counts } = await open();
		await ready();
		expect(counts).toEqual([{ action: "delete", ids: [THREAD] }]);
		expect(dialog()?.textContent).toContain(
			"Its messages and attachments are removed. You can undo for 8 seconds.",
		);
	});

	it.each([
		["Fix login", "Delete Fix login?"],
		[null, "Delete this thread?"],
	])("asks about the thread titled %s", async (title, asked) => {
		await open({}, title);
		expect(dialog()?.querySelector("h2")?.textContent).toBe(asked);
	});

	it("holds Delete until the count and the schedules answer", async () => {
		let answer = () => {};
		const held = new Promise<void>((r) => {
			answer = r;
		});
		const { applies } = await open({
			"schedules.list": async () => {
				await held;
				return scheduleList();
			},
		});
		expect(ok()?.disabled).toBe(true);
		await press(ok());
		expect(applies).toEqual([]);
		await act(async () => answer());
		await ready();
	});

	it("says which of the thread's schedules go and which stay, and no other thread's", async () => {
		await open({
			"schedules.list": scheduleList([
				threadSchedule(1, "agent"),
				threadSchedule(2, "agent"),
				threadSchedule(3, "user"),
				threadSchedule(4, "user", "another-thread"),
			]),
		});
		await ready();
		expect(lines()).toEqual([
			"Also deletes 2 schedules its agent made",
			"1 schedule you made stays, without a thread",
		]);
	});

	it("says the schedules could not be read, and Retry reads them", async () => {
		let asked = 0;
		await open({
			"schedules.list": () => {
				asked++;
				if (asked === 1) throw new Error("Host is busy");
				return scheduleList([threadSchedule(1, "user")]);
			},
		});
		await waitForUi(() =>
			expect(byId("state-problem")?.textContent).toBe(
				"Couldn't check its schedules.Retry",
			),
		);
		expect([lines(), ok()?.disabled]).toEqual([[], false]);
		await press(retry());
		await waitForUi(() =>
			expect(lines()).toEqual(["1 schedule you made stays, without a thread"]),
		);
		expect([asked, byId("state-problem")]).toEqual([2, null]);
	});

	it("says why a count failed, holds Delete, and Retry counts again", async () => {
		let asked = 0;
		const { applies } = await open({
			"threads.countBatch": () => {
				asked++;
				if (asked === 1) throw new Error("Count is unavailable");
				return counted({ waiting: 1 });
			},
		});
		await waitForUi(() =>
			expect(byId("state-problem")?.textContent).toBe(
				"Count is unavailableRetry",
			),
		);
		expect([ok()?.disabled, applies]).toEqual([true, []]);
		await press(retry());
		await waitForUi(() =>
			expect(lines()).toEqual([
				"1 message is still waiting and will be deleted",
			]),
		);
		expect([asked, ok()?.disabled]).toEqual([2, false]);
	});

	it("applies the counted batch, closes, leaves and offers Undo", async () => {
		const { applies, events, undos } = await open();
		await removeAndSee();
		expect([applies, events, dialog()]).toEqual([
			[BATCH],
			["deleted", "close"],
			null,
		]);
		expect(region()).toContain("1 thread deleted");
		await press(byId("thread-delete-undo"));
		await waitForUi(() => expect(undos).toEqual([BATCH]));
		expect(region()).not.toContain("Not undone");
	});

	it("says Already ended for an Undo after its deadline", async () => {
		await open({
			"threads.undoBatch": () => {
				throw new ORPCError("CONFLICT", { message: "Already ended" });
			},
		});
		await removeAndSee();
		await press(byId("thread-delete-undo"));
		await waitForUi(() => expect(region()).toContain("Not undone"));
		expect(region()).toContain("Already ended");
	});

	it.each<[string, ApiMap[string], string]>([
		["the apply fails", refuse("The host refused"), "The host refused"],
		[
			"the server skips the thread",
			applied("skipped"),
			"It was already deleted.",
		],
	])("stays open and says why when %s", async (_, answer, why) => {
		const { events } = await open({ "threads.applyBatch": answer });
		await ready();
		await press(ok());
		await waitForUi(() => expect(dialog()?.textContent).toContain(why));
		expect([events, byId("thread-delete-undo")]).toEqual([[], null]);
		expect(region()).not.toContain("deleted");
	});
});
