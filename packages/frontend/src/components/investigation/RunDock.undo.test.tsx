// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { ToastLayer } from "@/components/ui/toast-layer";
import type { WaitingMessage } from "@/lib/investigation-events";
import { type ApiMap, renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { RunDock } from "./RunDock";

const queued: WaitingMessage[] = [
	{
		key: "m1",
		messageId: "m1",
		text: "Check the logs",
		attachments: [],
		why: "Waiting",
	},
];
const dock = (rows: WaitingMessage[]) => (
	<>
		<RunDock asks={[]} queued={rows} held={null} runId="r1" agent="Claude" />
		<ToastLayer />
	</>
);
const q = (id: string) =>
	document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const press = (id: string) => act(async () => q(id)?.click());
const said = () => document.body.textContent ?? "";

async function withdraw(api: ApiMap) {
	const app = await renderWithApp(dock(queued), { api });
	await press("queued-withdraw");
	await vi.waitFor(() =>
		expect(app.calls).toContain("investigations.withdrawMessage"),
	);
	return app;
}

// The layer portals its toasts into the slot it finds as it mounts.
beforeAll(() => {
	const slot = document.createElement("div");
	slot.id = "toast-slot";
	document.body.append(slot);
});

// The toast store outlives a test, so the case that must show none runs first.
describe("undoing a withdrawn message", () => {
	it("shows no toast when the server offers no undo", async () => {
		await withdraw({
			"investigations.withdrawMessage": { state: "withdrawn" },
		});
		await waitForUi(() => expect(q("dock-queued")).toBeNull());
		await act(() => new Promise((done) => setTimeout(done, 200)));
		expect(said()).not.toContain("Message withdrawn");
		expect(q("queued-undo")).toBeNull();
	});

	it("offers Undo after the list has gone, and Undo restores that message", async () => {
		const restored: Record<string, string>[] = [];
		const app = await withdraw({
			"investigations.withdrawMessage": { state: "withdrawn", undoMs: 8000 },
			"investigations.restoreMessage": (r) => {
				restored.push(r.params);
				return { state: "queued" };
			},
		});
		await app.rerender(dock([]));
		await waitForUi(() => expect(q("queued-undo")?.textContent).toBe("Undo"));
		expect(said()).toContain("Message withdrawn");
		expect(q("dock-queued")).toBeNull();

		await press("queued-undo");

		await vi.waitFor(() =>
			expect(restored).toEqual([{ id: "r1", messageId: "m1" }]),
		);
		await app.rerender(dock(queued));
		await waitForUi(() =>
			expect(q("composer-queued")?.textContent).toContain("Check the logs"),
		);
		expect(said()).not.toContain("Not undone");
	});

	it("says why in the server's words when the undo fails", async () => {
		const words = "It was withdrawn too long ago to undo. Send it again.";
		await withdraw({
			"investigations.withdrawMessage": { state: "withdrawn", undoMs: 8000 },
			"investigations.restoreMessage": () => {
				throw new Error(words);
			},
		});
		await waitForUi(() => expect(q("queued-undo")).not.toBeNull());

		await press("queued-undo");

		await waitForUi(() => expect(said()).toContain("Not undone"));
		expect(said()).toContain(words);
	});
});
