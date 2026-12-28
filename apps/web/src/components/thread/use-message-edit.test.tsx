// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Editing a waiting message: what is asked of the server, and where the words end up. */
import { ORPCError } from "@orpc/client";
import { act } from "react";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { ToastLayer } from "@/components/ui/toast-layer";
import type { SendEnvelope } from "@/lib/composer-send";
import type { WaitingMessage } from "@/lib/thread-events";
import { type ApiMap, renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { type MessageEditing, useMessageEdit } from "./use-message-edit";

const THREAD = "aaaaaaaa-0000-4000-8000-000000000101";
const MESSAGE = "bbbbbbbb-0000-4000-8000-000000000001";
const EDIT = "cccccccc-0000-4000-8000-000000000001";
const SECOND_EDIT = "cccccccc-0000-4000-8000-000000000002";

const waiting = (over: Partial<WaitingMessage> = {}): WaitingMessage => ({
	key: MESSAGE,
	messageId: MESSAGE,
	text: "check the pool",
	attachments: [],
	at: "2026-12-20T00:00:00.000Z",
	...over,
});
const words = (text: string): SendEnvelope => ({
	text,
	attachments: [],
	quotes: [],
	references: [],
});
const refusal = (code: string) => () => {
	throw new ORPCError(code, { status: 409 });
};

let asked: { route: string; body: unknown }[] = [];
const record = (route: string, answer: unknown) => (req: { body: unknown }) => {
	asked.push({ route, body: req.body });
	return answer;
};
const api = (over: ApiMap = {}): ApiMap => ({
	"threadRuns.openEdit": record("open", {
		editId: EDIT,
		text: "check the pool",
		attachments: [],
		quotes: [],
		references: [],
	}),
	"threadRuns.keepEdit": record("keep", { state: "kept" }),
	"threadRuns.cancelEdit": record("cancel", { state: "queued" }),
	"threadRuns.editMessage": record("save", { state: "edited" }),
	...over,
});

const lost = vi.fn();
const closed = vi.fn();
let editing: MessageEditing;
function Probe() {
	editing = useMessageEdit(THREAD, lost, closed);
	return <ToastLayer />;
}

// The layer portals its toasts into the slot it finds as it mounts.
beforeAll(() => {
	const slot = document.createElement("div");
	slot.id = "toast-slot";
	document.body.append(slot);
});
beforeEach(() => {
	asked = [];
	lost.mockClear();
	closed.mockClear();
	localStorage.clear();
});
afterEach(() => {
	vi.useRealTimers();
});

const mount = (over: ApiMap = {}) =>
	renderWithApp(<Probe />, { api: api(over) });
const opened = async () => {
	await act(async () => editing.start(waiting()));
	await vi.waitFor(() => expect(editing.open?.editId).toBe(EDIT));
};
const sentTo = (route: string) =>
	asked.filter((a) => a.route === route).map((a) => a.body);
const said = () => document.body.textContent ?? "";

describe("opening a waiting message", () => {
	it("puts its words, file, quote and reference in the box's document", async () => {
		const file = {
			id: "dddddddd-0000-4000-8000-000000000001",
			name: "notes.txt",
			mimeType: "text/plain",
			size: 4,
		};
		const quote = {
			source: { threadId: THREAD, kind: "transcript" },
			text: "the quoted line",
		};
		await mount({
			"threadRuns.openEdit": {
				editId: EDIT,
				text: "look at this",
				attachments: [file],
				quotes: [quote],
				references: [],
			},
		});

		await opened();

		const doc = JSON.stringify(editing.open?.doc);
		expect(doc).toContain("look at this");
		expect(doc).toContain("the quoted line");
		expect([...(editing.open?.uploads.values() ?? [])]).toEqual([file]);
	});

	it("says it is too late once the agent has it, and leaves the box alone", async () => {
		await mount({
			"threadRuns.openEdit": refusal("ALREADY_DELIVERED"),
		});

		await act(async () => editing.start(waiting()));

		await waitForUi(() =>
			expect(said()).toContain("Too late, the agent has it"),
		);
		expect(editing.open).toBeNull();
		expect(lost).not.toHaveBeenCalled();
	});

	it("tells an edit this device left from one on another device, and takes over the one shown", async () => {
		await mount();
		expect(editing.placeOf(waiting({ editId: EDIT }))).toBe("elsewhere");
		await opened();
		expect(editing.placeOf(waiting({ editId: EDIT }))).toBe("here");

		const app = await renderWithApp(<Probe />, { api: api() });
		expect(editing.placeOf(waiting({ editId: EDIT }))).toBe("left");
		expect(editing.placeOf(waiting({ editId: SECOND_EDIT }))).toBe("elsewhere");
		expect(editing.placeOf(waiting())).toBeNull();

		asked = [];
		await act(async () => editing.start(waiting({ editId: SECOND_EDIT })));
		await vi.waitFor(() =>
			expect(sentTo("open")).toEqual([{ replaces: SECOND_EDIT }]),
		);
		app.acknowledgeUnmocked();
	});
});

describe("unfinished words", () => {
	it("are stored half a second after the last change, not before", async () => {
		await mount();
		await opened();
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

		act(() => editing.changed(words("check")));
		await act(() => vi.advanceTimersByTimeAsync(400));
		act(() => editing.changed(words("check the cache")));
		await act(() => vi.advanceTimersByTimeAsync(499));
		expect(sentTo("keep")).toEqual([]);

		await act(() => vi.advanceTimersByTimeAsync(1));
		vi.useRealTimers();

		await vi.waitFor(() =>
			expect(sentTo("keep")).toEqual([
				{
					editId: EDIT,
					text: "check the cache",
					attachments: [],
					quotes: [],
					references: [],
				},
			]),
		);
	});

	it("are stored when the page is left", async () => {
		const app = await mount();
		await opened();
		// The half-second timer never fires, so only leaving can store them.
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		act(() => editing.changed(words("half written")));
		vi.useRealTimers();

		await app.rerender(<ToastLayer />);

		await vi.waitFor(() =>
			expect(sentTo("keep")).toEqual([
				expect.objectContaining({ editId: EDIT, text: "half written" }),
			]),
		);
	});
});

describe("saving an edit", () => {
	it.each([
		["in place", false, {}],
		["and sending it now", true, { now: true }],
	])("saves it %s and closes the box", async (_how, now, extra) => {
		await mount();
		await opened();

		await act(() => editing.save(words("check the cache"), now));

		expect(sentTo("save")).toEqual([
			{
				editId: EDIT,
				text: "check the cache",
				attachments: [],
				quotes: [],
				references: [],
				...extra,
			},
		]);
		expect(editing.open).toBeNull();
		expect(closed).toHaveBeenCalledTimes(1);
		expect(lost).not.toHaveBeenCalled();
	});

	it("saves only the words of a message the run holds, also on Send now", async () => {
		await mount();
		await act(async () => editing.start(waiting({ at: undefined })));
		await vi.waitFor(() => expect(editing.open?.messageId).toBe(MESSAGE));

		await act(() => editing.save(words("check the cache"), true));

		expect(sentTo("save")).toEqual([{ text: "check the cache" }]);
		expect(editing.open).toBeNull();
	});

	it.each([
		["EDIT_MOVED", "Edited on another device. Your words are still here."],
		["ALREADY_DELIVERED", "Too late, the agent has it"],
	])("gives the words back with the reason on %s", async (code, why) => {
		await mount({ "threadRuns.editMessage": refusal(code) });
		await opened();

		await act(() => editing.save(words("check the cache"), false));

		expect(lost.mock.calls).toEqual([["check the cache", why]]);
		expect(editing.open).toBeNull();
	});

	it("keeps the box open when the save fails for another reason", async () => {
		await mount({
			"threadRuns.editMessage": () => {
				throw new Error("The server is off.");
			},
		});
		await opened();

		await act(async () => {
			await expect(editing.save(words("x"), false)).rejects.toThrow();
		});

		expect(editing.open?.editId).toBe(EDIT);
		expect(lost).not.toHaveBeenCalled();
	});

	it("cancels the open edit by its id", async () => {
		await mount();
		await opened();

		await act(async () => editing.cancel());

		await vi.waitFor(() =>
			expect(sentTo("cancel")).toEqual([{ editId: EDIT }]),
		);
		expect(editing.open).toBeNull();
		expect(sentTo("save")).toEqual([]);
	});
});
