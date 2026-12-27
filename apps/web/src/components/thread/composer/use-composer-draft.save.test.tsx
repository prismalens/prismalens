// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type ComposerDoc,
	type ComposerDraft,
	type ComposerScope,
	docText,
	textDoc,
} from "@prismalens/wire";
import { QueryClient, useQueryClient } from "@tanstack/react-query";
import { act, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type RenderedApp, renderWithApp } from "@/test/render";
import { type DraftContent, readJournal, writeJournal } from "./draft-store";
import { DRAFT_DEBOUNCE_MS, useComposerDraft } from "./use-composer-draft";

type Saved = { rev: number; generation: number };
type SaveCall = {
	baseRev: number;
	text: string;
	draftKey?: string | null;
	attachments?: string[];
	quotes?: unknown[];
	references?: unknown[];
	done: (s: Saved) => void;
	fail: (e: unknown) => void;
};
const saves: SaveCall[] = [];

let serverNow: ComposerDraft | null = null;
/** How `sent()` reads the server back; a test can hold it to make the read land late. */
let serverRead: () => Promise<ComposerDraft | null> = async () => serverNow;

vi.mock("@/lib/api/hooks/use-drafts-orpc", () => ({
	fetchServerDraft: () => serverRead(),
	useServerDraft: () => ({ data: null, isPending: false }),
	useSaveDraft: () => ({
		mutateAsync: (body: {
			baseRev: number;
			text: string;
			draftKey?: string | null;
			attachments?: string[];
			quotes?: unknown[];
			references?: unknown[];
		}) =>
			new Promise<Saved>((done, fail) => {
				saves.push({
					baseRev: body.baseRev,
					text: body.text,
					draftKey: body.draftKey,
					attachments: body.attachments,
					quotes: body.quotes,
					references: body.references,
					done,
					fail,
				});
			}),
	}),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let _container: HTMLDivElement;
let app: RenderedApp | undefined;
let api: ReturnType<typeof useComposerDraft>;

const content = (text: string): DraftContent => ({
	doc: textDoc(text),
});

function Harness({
	text,
	draftContent,
	scope = "new:home",
}: {
	scope?: ComposerScope;
	text?: string;
	draftContent?: DraftContent;
}) {
	api = useComposerDraft({
		client: useQueryClient(),
		scope,
		content: draftContent ?? content(text ?? ""),
		files: [],
		onRestore: () => {},
	});
	return null;
}

const show = async (target: string | DraftContent, scope?: ComposerScope) => {
	const ui =
		typeof target === "string" ? (
			<Harness text={target} scope={scope} />
		) : (
			<Harness draftContent={target} />
		);
	if (app) await app.rerender(ui);
	else app = await renderWithApp(ui, { queryClient: host });
	_container = app.container;
};
/** A box as the page holds it: a restored draft becomes its content. */
function Reopened({ scope }: { scope: ComposerScope }) {
	const [held, setHeld] = useState(content(""));
	api = useComposerDraft({
		client: useQueryClient(),
		scope,
		content: held,
		files: [],
		onRestore: ({ doc, draftKey }) => setHeld({ doc, draftKey }),
	});
	return <p>{docText(held.doc)}</p>;
}
const close = async () => {
	await app?.unmount();
	app = undefined;
};
const wait = (ms: number) => act(async () => vi.advanceTimersByTime(ms));

let host = new QueryClient();
beforeEach(() => {
	host = new QueryClient();
	vi.useFakeTimers();
	window.localStorage.clear();
	serverNow = null;
	serverRead = async () => serverNow;
	saves.length = 0;
	app = undefined;
});

afterEach(async () => {
	vi.useRealTimers();
});

describe("saving a draft (#1024)", () => {
	it("a draft the server refuses says why at the box, is kept here, and is not sent again unchanged", async () => {
		const why = "This device can view and answer, not change this.";
		const box = "thread:refused";
		const held = () => docText(readJournal(host, box)?.doc ?? textDoc(""));
		const hide = vi.fn(async (..._args: unknown[]) => new Response("{}"));
		await show("", box);
		expect(api.refused).toBeUndefined();
		await show("a", box);
		await wait(DRAFT_DEBOUNCE_MS);
		await act(async () =>
			saves[0]?.fail({ code: "FORBIDDEN", status: 403, message: why }),
		);
		expect([api.refused, api.conflict, api.unsaved, held()]).toEqual([
			why,
			null,
			false,
			"a",
		]);

		await act(async () => {
			await api.sendFields();
		});
		await act(async () => api.release());
		await wait(DRAFT_DEBOUNCE_MS * 2);
		vi.stubGlobal("fetch", hide);
		window.dispatchEvent(new Event("pagehide"));
		vi.unstubAllGlobals();
		expect(saves.map((s) => s.text)).toEqual(["a"]);
		expect(hide).not.toHaveBeenCalled();
		expect([api.refused, held()]).toEqual([why, "a"]);
		expect(await api.sendFields()).toEqual({ draftScope: box });
	});

	it("a refused draft that is shortened is saved, and its line goes only then", async () => {
		const box = "thread:refused-shortened";
		await show("too long", box);
		await wait(DRAFT_DEBOUNCE_MS);
		await act(async () =>
			saves[0]?.fail({ status: 413, message: "Too long." }),
		);
		await show("short", box);
		await wait(DRAFT_DEBOUNCE_MS);
		expect([api.refused, saves.map((s) => s.text)]).toEqual([
			"Too long.",
			["too long", "short"],
		]);
		await act(async () => saves[1]?.done({ rev: 1, generation: 0 }));
		expect(api.refused).toBe(undefined);
	});

	it("after a refused draft is sent, the next draft saves", async () => {
		const box = "thread:refused-then-sent";
		await show("too long", box);
		await wait(DRAFT_DEBOUNCE_MS);
		await act(async () =>
			saves[0]?.fail({ status: 413, message: "Too long." }),
		);
		await act(async () => {
			await api.sendFields();
		});
		await act(async () => api.sent());
		expect(api.refused).toBe(undefined);
		await show("", box);
		await show("next", box);
		await wait(DRAFT_DEBOUNCE_MS);
		expect(saves.map((s) => s.text)).toEqual(["too long", "next"]);
	});

	it("emptying the box ends the refusal, so the same words typed again are tried again", async () => {
		const box = "thread:refused-emptied";
		await show("a", box);
		await wait(DRAFT_DEBOUNCE_MS);
		await act(async () =>
			saves[0]?.fail({ status: 413, message: "Too long." }),
		);
		await show("", box);
		expect(api.refused).toBe(undefined);
		await show("a", box);
		await wait(DRAFT_DEBOUNCE_MS);
		expect(saves.map((s) => s.text)).toEqual(["a", "a"]);
	});

	it("text the server refused is kept as never sent, through later edits, a reload and until a save lands", async () => {
		const box = "thread:refused-kept";
		await show("a", box);
		await wait(DRAFT_DEBOUNCE_MS);
		expect(readJournal(host, box)?.refused).toBe(undefined);
		await act(async () =>
			saves[0]?.fail({ status: 403, message: "Not from this device." }),
		);
		expect(readJournal(host, box)?.refused).toBe(true);
		await show("ab", box);
		expect([
			readJournal(host, box)?.refused,
			docText(readJournal(host, box)?.doc ?? textDoc("")),
		]).toEqual([true, "ab"]);

		await close();
		app = await renderWithApp(<Reopened scope={box} />);
		expect([
			app.container.textContent,
			readJournal(host, box)?.refused,
		]).toEqual(["ab", true]);
		await wait(DRAFT_DEBOUNCE_MS);
		expect(saves.map((s) => s.text)).toEqual(["a", "ab"]);
		await act(async () => saves[1]?.done({ rev: 1, generation: 0 }));
		expect(readJournal(host, box)?.refused).toBe(undefined);
	});

	it("a refusal that answers after the box was emptied is dropped, and the same words are tried again", async () => {
		const box = "thread:refused-after-emptied";
		await show("a", box);
		await wait(DRAFT_DEBOUNCE_MS);
		await show("", box);
		await act(async () =>
			saves[0]?.fail({ status: 413, message: "Too long." }),
		);
		expect([api.refused, readJournal(host, box)?.refused]).toEqual([
			undefined,
			undefined,
		]);
		await show("a", box);
		await wait(DRAFT_DEBOUNCE_MS);
		expect(saves.map((s) => s.text)).toEqual(["a", "a"]);
	});

	it("text refused before the page loaded stays marked until a save lands", async () => {
		const box = "thread:refused-before";
		writeJournal(host, box, {
			...content("a"),
			baseRev: 0,
			generation: 0,
			dirty: true,
			at: 1,
			files: [],
			refused: true,
		});
		await show("a", box);
		expect(readJournal(host, box)?.refused).toBe(true);
		await wait(DRAFT_DEBOUNCE_MS);
		await act(async () => saves[0]?.done({ rev: 1, generation: 0 }));
		expect(readJournal(host, box)?.refused).toBe(undefined);
	});

	it("a message that went out ends the refusal, so the old draft the server kept is emptied", async () => {
		const box = "thread:refused-sent";
		await show("a", box);
		await wait(DRAFT_DEBOUNCE_MS);
		await act(async () => saves[0]?.done({ rev: 5, generation: 0 }));
		await show("ab", box);
		await wait(DRAFT_DEBOUNCE_MS);
		await act(async () =>
			saves[1]?.fail({ status: 413, message: "Too long." }),
		);
		expect(api.refused).toBe("Too long.");
		saves.length = 0;
		serverNow = {
			rev: 5,
			generation: 0,
			version: 2,
			doc: textDoc("a"),
			text: "a",
			quotes: [],
			references: [],
			choice: {},
			attachments: [],
			draftKey: null,
			scope: box,
			updatedAt: "2026-11-11T10:00:00.000Z",
		};

		await act(async () => {
			await api.sendFields();
		});
		const sent = act(async () => api.sent());
		await show("", box);
		await sent;
		await wait(0);
		expect([api.refused, saves.map((s) => [s.baseRev, s.text])]).toEqual([
			undefined,
			[[5, ""]],
		]);
	});

	it("a box opened again on the same page still says its draft was refused, and another box saves", async () => {
		const box = "thread:refused-again";
		await show("a", box);
		await wait(DRAFT_DEBOUNCE_MS);
		await act(async () =>
			saves[0]?.fail({ status: 403, message: "Not from this device." }),
		);
		await close();
		saves.length = 0;

		await show("a", box);
		await wait(DRAFT_DEBOUNCE_MS);
		expect([api.refused, saves.length]).toEqual(["Not from this device.", 0]);

		await close();
		await show("b", "thread:other");
		await wait(DRAFT_DEBOUNCE_MS);
		expect([api.refused, saves.map((s) => s.text)]).toEqual([undefined, ["b"]]);
	});

	it("a box opened again before the refusal arrives says it too", async () => {
		const box = "thread:refused-late";
		await show("a", box);
		await wait(DRAFT_DEBOUNCE_MS);
		await close();
		await show("a", box);
		expect(api.refused).toBeUndefined();
		await act(async () =>
			saves[0]?.fail({ status: 403, message: "Not from this device." }),
		);
		expect(api.refused).toBe("Not from this device.");
	});

	it.each([
		["an unreachable server", new Error("Unable to connect to API server")],
		["a server fault", { status: 500, message: "Broken" }],
	])("after %s says nothing and saves the next edit", async (_name, error) => {
		await show("");
		await show("a");
		await wait(DRAFT_DEBOUNCE_MS);
		await act(async () => saves[0]?.fail(error));
		await show("ab");
		await wait(DRAFT_DEBOUNCE_MS);
		expect([api.refused, saves.map((s) => s.text)]).toEqual([
			undefined,
			["a", "ab"],
		]);
	});

	it("starts the second save only after the first returned, from the revision it returned", async () => {
		await show("");
		await show("a");
		await wait(DRAFT_DEBOUNCE_MS);
		expect(saves.map((s) => [s.baseRev, s.text])).toEqual([[0, "a"]]);

		await show("ab");
		await wait(DRAFT_DEBOUNCE_MS);
		// The first save is still in flight: the second waits rather than reusing revision 0.
		expect(saves).toHaveLength(1);

		await act(async () => saves[0]?.done({ rev: 4, generation: 0 }));
		await wait(0);
		expect(saves.map((s) => [s.baseRev, s.text])).toEqual([
			[0, "a"],
			[4, "ab"],
		]);
		expect(api.conflict).toBeNull();
	});

	it("a send waits for the save in flight and carries the revision it returned", async () => {
		await show("");
		await show("plain chat");
		await wait(DRAFT_DEBOUNCE_MS);
		expect(saves.map((s) => [s.baseRev, s.text])).toEqual([[0, "plain chat"]]);

		let fields: Awaited<ReturnType<typeof api.sendFields>> | null = null;
		const reading = act(async () => {
			fields = await api.sendFields();
		});
		await act(async () => saves[0]?.done({ rev: 3, generation: 0 }));
		await reading;
		expect(fields).toEqual({ draftScope: "new:home", draftRev: 3 });
	});

	it("sends no save while a send is out, so the sent text never comes back as a draft", async () => {
		await show("");
		await show("plain chat");
		await wait(DRAFT_DEBOUNCE_MS);
		await act(async () => saves[0]?.done({ rev: 2, generation: 0 }));
		saves.length = 0;

		await show("plain chat, edited");
		await act(async () => {
			await api.sendFields();
		});
		await wait(DRAFT_DEBOUNCE_MS * 2);
		expect(saves).toEqual([]);

		await act(async () => api.sent());
		await show("");
		await wait(DRAFT_DEBOUNCE_MS * 2);
		expect(saves).toEqual([]);
	});

	it("a page-hide save waits out a send, so it cannot land between the send's revision and its consume", async () => {
		const fetched = vi.fn(async (..._args: unknown[]) => new Response("{}"));
		await show("");
		vi.stubGlobal("fetch", fetched);
		await show("plain chat");
		await wait(DRAFT_DEBOUNCE_MS);
		await act(async () => saves[0]?.done({ rev: 2, generation: 0 }));
		await show("plain chat, edited");

		await act(async () => {
			await api.sendFields();
		});
		window.dispatchEvent(new Event("pagehide"));
		expect(fetched).not.toHaveBeenCalled();

		await act(async () => api.release());
		window.dispatchEvent(new Event("pagehide"));
		expect(fetched).toHaveBeenCalledTimes(1);
		const [url, init] = fetched.mock.calls[0] as [string, { body: string }];
		expect(url).toBe("/api/drafts/new%3Ahome");
		expect(JSON.parse(init.body)).toMatchObject({
			scope: "new:home",
			text: "plain chat, edited",
			baseRev: 2,
			generation: 0,
		});
		vi.unstubAllGlobals();
	});

	it("after a send that failed, saves the text it left in the box", async () => {
		await show("");
		await show("kept text");
		await wait(DRAFT_DEBOUNCE_MS);
		await act(async () => saves[0]?.done({ rev: 2, generation: 0 }));
		saves.length = 0;

		await act(async () => {
			await api.sendFields();
		});
		await act(async () => api.release());
		await wait(0);
		expect(saves.map((s) => [s.baseRev, s.text])).toEqual([[2, "kept text"]]);
	});

	it("writes no empty draft after a send, so another device's newer text is not wiped", async () => {
		await show("");
		await show("hello");
		await wait(DRAFT_DEBOUNCE_MS);
		await act(async () => saves[0]?.done({ rev: 5, generation: 0 }));
		saves.length = 0;

		await act(async () => api.sent());
		await show("");
		await wait(DRAFT_DEBOUNCE_MS * 2);
		expect(saves).toEqual([]);

		await show("next message");
		await wait(DRAFT_DEBOUNCE_MS);
		expect(saves.map((s) => s.text)).toEqual(["next message"]);
	});

	it("after a send that kept another device's newer draft, offers it instead of saving over it", async () => {
		await show("");
		await show("hello");
		await wait(DRAFT_DEBOUNCE_MS);
		await act(async () => saves[0]?.done({ rev: 5, generation: 0 }));
		saves.length = 0;
		serverNow = {
			rev: 6,
			generation: 0,
			version: 2,
			doc: textDoc("from the laptop"),
			text: "from the laptop",
			quotes: [],
			references: [],
			choice: {},
			attachments: [],
			draftKey: null,
			scope: "new:home",
			updatedAt: "2026-11-11T10:00:00.000Z",
		};

		await act(async () => api.sent());
		await show("");
		await wait(0);
		expect(api.conflict?.theirs.text).toBe("from the laptop");

		await show("typed after");
		await wait(DRAFT_DEBOUNCE_MS * 2);
		expect(saves).toEqual([]);
	});

	it("when a save conflicts with a newer nonempty draft another device wrote after a send, offers both and saves nothing over it", async () => {
		await show("");
		await show("hello");
		await wait(DRAFT_DEBOUNCE_MS);
		await act(async () => saves[0]?.done({ rev: 5, generation: 0 }));
		await show("hello again");
		await wait(DRAFT_DEBOUNCE_MS);
		expect(saves.map((s) => [s.baseRev, s.text])).toEqual([
			[0, "hello"],
			[5, "hello again"],
		]);
		await act(async () =>
			saves[1]?.fail({
				code: "CONFLICT",
				data: {
					current: {
						rev: 9,
						generation: 2,
						version: 2,
						doc: textDoc("typed on the laptop"),
						text: "typed on the laptop",
						quotes: [],
						references: [],
						choice: {},
						attachments: [],
						draftKey: null,
						scope: "new:home",
						updatedAt: "2026-11-11T10:00:00.000Z",
					},
				},
			}),
		);
		await wait(DRAFT_DEBOUNCE_MS * 2);
		expect(saves).toHaveLength(2);
		expect(api.conflict?.theirs.text).toBe("typed on the laptop");
		expect(api.conflict?.mine.doc).toEqual(textDoc("hello again"));
	});

	it("after a send the server tombstoned, saves from the revision and generation it holds", async () => {
		await show("");
		await show("hello");
		await wait(DRAFT_DEBOUNCE_MS);
		await act(async () => saves[0]?.done({ rev: 5, generation: 0 }));
		saves.length = 0;
		serverNow = {
			rev: 8,
			generation: 3,
			version: 2,
			doc: textDoc(""),
			text: "",
			quotes: [],
			references: [],
			choice: {},
			attachments: [],
			draftKey: null,
			scope: "new:home",
			updatedAt: "2026-11-11T10:00:00.000Z",
		};

		await act(async () => api.sent());
		await show("");
		await wait(0);
		expect(api.conflict).toBeNull();

		await show("next");
		await wait(DRAFT_DEBOUNCE_MS);
		expect(saves.map((s) => [s.baseRev, s.text])).toEqual([[8, "next"]]);
	});

	it("after a send the page answered itself (an aside), empties the kept draft from its revision and raises no conflict", async () => {
		await show("");
		await show("/btw why");
		await wait(DRAFT_DEBOUNCE_MS);
		await act(async () => saves[0]?.done({ rev: 5, generation: 0 }));
		saves.length = 0;
		// No server send happened, so the server still holds the draft as it was.
		serverNow = {
			rev: 5,
			generation: 0,
			version: 2,
			doc: textDoc("/btw why"),
			text: "/btw why",
			quotes: [],
			references: [],
			choice: {},
			attachments: [],
			draftKey: null,
			scope: "new:home",
			updatedAt: "2026-11-11T10:00:00.000Z",
		};

		await show("");
		await act(async () => api.sent());
		await wait(0);
		expect(saves.map((s) => [s.baseRev, s.text])).toEqual([[5, ""]]);
		expect(api.conflict).toBeNull();
	});

	it("a server read that lands after a newer save does not roll the revision back", async () => {
		await show("");
		await show("hello");
		await wait(DRAFT_DEBOUNCE_MS);
		await act(async () => saves[0]?.done({ rev: 5, generation: 0 }));
		saves.length = 0;
		let answer: (d: ComposerDraft | null) => void = () => {};
		serverRead = () =>
			new Promise((r) => {
				answer = r;
			});

		await show("");
		await act(async () => api.sent());
		// The user types and that save lands before the read of the server returns.
		await show("next");
		await wait(DRAFT_DEBOUNCE_MS);
		await act(async () => saves[0]?.done({ rev: 7, generation: 1 }));
		await act(async () =>
			answer({
				rev: 6,
				generation: 1,
				version: 2,
				doc: textDoc(""),
				text: "",
				quotes: [],
				references: [],
				choice: {},
				attachments: [],
				draftKey: null,
				scope: "new:home",
				updatedAt: "2026-11-11T10:00:00.000Z",
			}),
		);
		await show("next two");
		await wait(DRAFT_DEBOUNCE_MS);
		expect(saves.map((s) => [s.baseRev, s.text])).toEqual([
			[6, "next"],
			[7, "next two"],
		]);
		expect(api.conflict).toBeNull();
	});

	it("the PUT body carries draftKey and exactly the uploaded ids", async () => {
		const docWithChips: ComposerDoc = {
			type: "doc",
			content: [
				{
					type: "paragraph",
					content: [
						{ type: "text", text: "report with files " },
						{
							type: "chip",
							attrs: {
								chip: "file",
								key: "k1",
								name: "uploaded.log",
								type: "text/plain",
								size: 100,
								id: "11111111-1111-4111-8111-000000000001",
							},
						},
						{ type: "text", text: " " },
						{
							type: "chip",
							attrs: {
								chip: "file",
								key: "k2",
								name: "pending.log",
								type: "text/plain",
								size: 200,
							},
						},
						{ type: "text", text: " " },
						{
							type: "chip",
							attrs: {
								chip: "file",
								key: "k3",
								name: "refused.log",
								type: "text/plain",
								size: 300,
								id: "11111111-1111-4111-8111-000000000002",
								refusal: "File too large",
							},
						},
						{ type: "text", text: " " },
						{
							type: "chip",
							attrs: {
								chip: "file",
								key: "k4",
								name: "uploaded2.png",
								type: "image/png",
								size: 400,
								id: "11111111-1111-4111-8111-000000000003",
							},
						},
					],
				},
			],
		};

		await show("");
		await show({
			doc: docWithChips,
			draftKey: "0b3c2f1e-1111-4222-8333-444455556666",
		});
		await wait(DRAFT_DEBOUNCE_MS);

		expect(saves).toHaveLength(1);
		expect(saves[0]?.draftKey).toBe("0b3c2f1e-1111-4222-8333-444455556666");
		expect(saves[0]?.attachments).toEqual([
			"11111111-1111-4111-8111-000000000001",
			"11111111-1111-4111-8111-000000000003",
		]);
	});
});

describe("a long draft", () => {
	it("is saved whole, with every one of its eleven files", async () => {
		const ids = Array.from({ length: 11 }, (_, i) => `file-${i + 1}`);
		const long = "a".repeat(20_000);
		const doc: ComposerDoc = {
			type: "doc",
			content: [
				{
					type: "paragraph",
					content: [
						{ type: "text", text: long },
						...ids.map((id) => ({
							type: "chip" as const,
							attrs: {
								chip: "file" as const,
								key: id,
								id,
								name: `${id}.log`,
								type: "text/plain",
								size: 1,
							},
						})),
					],
				},
			],
		};
		await show({ doc });
		await wait(DRAFT_DEBOUNCE_MS);
		// The flat text names each file chip after the typed words.
		expect(docText(doc).startsWith(long)).toBe(true);
		expect(saves.map((s) => [s.text, s.attachments])).toEqual([
			[docText(doc), ids],
		]);
	});

	it("is saved with every one of its 11 quotes and 21 references", async () => {
		const threadId = "22222222-2222-4222-8222-222222222222";
		const quotes = Array.from({ length: 11 }, (_, i) => ({
			source: { threadId, kind: "transcript" as const },
			text: `quote ${i + 1}`,
		}));
		const references = Array.from({ length: 21 }, (_, i) => ({
			kind: "file" as const,
			id: `src/file-${i + 1}.ts`,
			label: `file-${i + 1}.ts`,
		}));
		const doc: ComposerDoc = {
			type: "doc",
			content: [
				{
					type: "paragraph",
					content: [
						...quotes.map((quote) => ({
							type: "chip" as const,
							attrs: { chip: "quote" as const, quote, cut: false },
						})),
						...references.map((ref) => ({
							type: "chip" as const,
							attrs: {
								chip: "ref" as const,
								ref,
								url: null,
								tone: null,
							},
						})),
					],
				},
			],
		};
		await show({ doc });
		await wait(DRAFT_DEBOUNCE_MS);
		expect(saves.map((s) => [s.quotes, s.references])).toEqual([
			[quotes, references],
		]);
	});
});
