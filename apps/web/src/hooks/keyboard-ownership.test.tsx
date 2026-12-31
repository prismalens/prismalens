// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TagInput } from "@/components/shared/TagInput";
import { ListSearch } from "@/components/shell/ListSearch";
import { useAskKeys as useRowAskKeys } from "@/components/shell/use-row-pop";
import { FindBar } from "@/components/thread/find/FindBar";
import { EditableMessage, EditProvider } from "@/components/thread/rewind-edit";
import {
	Dialog,
	DialogContent,
	DialogTitle,
} from "@/components/ui/dialog-impl";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { setListSearch } from "@/lib/list-search";
import { matches, setRemaps, takenBy } from "@/lib/shortcuts";
import { renderWithApp } from "@/test/render";
import { listenKeys } from "./use-global-shortcuts";

afterEach(() => {
	setRemaps({});
});

function press(target: EventTarget, init: KeyboardEventInit) {
	const e = new KeyboardEvent("keydown", {
		bubbles: true,
		cancelable: true,
		...init,
	});
	act(() => void target.dispatchEvent(e));
	return e;
}

describe("keys an input method is composing with", () => {
	it("never reach a shared key listener, while a dead key's chord still does", () => {
		const seen: string[] = [];
		const off = listenKeys((e) =>
			seen.push(e.ctrlKey ? `Ctrl+${e.key}` : e.key),
		);
		press(window, { key: "Escape", isComposing: true });
		press(window, { key: "Enter", keyCode: 229 });
		press(window, {
			key: "Dead",
			code: "Backquote",
			keyCode: 229,
			ctrlKey: true,
		});
		press(window, { key: "a" });
		off();
		expect(seen).toEqual(["Ctrl+Dead", "a"]);
	});

	it("never reach a kit input's or textarea's own handler", async () => {
		const seen: string[] = [];
		const { container } = await renderWithApp(
			<>
				<Input onKeyDown={(e) => seen.push(`input ${e.key}`)} />
				<Textarea onKeyDown={(e) => seen.push(`textarea ${e.key}`)} />
			</>,
		);
		for (const tag of ["input", "textarea"]) {
			const field = container.querySelector(tag) as HTMLElement;
			press(field, { key: "Escape", isComposing: true });
			press(field, { key: "Enter", ctrlKey: true, keyCode: 229 });
			press(field, { key: "Enter" });
		}
		expect(seen).toEqual(["input Enter", "textarea Enter"]);
	});

	it("do not add a tag", async () => {
		const onChange = vi.fn();
		const { container } = await renderWithApp(
			<TagInput tags={[]} onChange={onChange} />,
		);
		const field = container.querySelector("input") as HTMLInputElement;
		act(() => {
			Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set?.call(field, "nihon");
			field.dispatchEvent(new Event("input", { bubbles: true }));
		});
		press(field, { key: "Enter", isComposing: true });
		expect(onChange.mock.calls).toEqual([]);
		press(field, { key: "Enter" });
		expect(onChange.mock.calls).toEqual([[["nihon"]]]);
	});

	it("do not open a sidebar result or move through find's matches", async () => {
		const onMore = vi.fn();
		const next = vi.fn();
		const onClose = vi.fn();
		act(() => setListSearch("nihon"));
		const find = {
			open: true,
			focus: 0,
			query: "nihon",
			status: "ready",
			total: 2,
			active: 0,
			hits: [],
			scope: "all",
			matchCase: false,
			next,
			prev: vi.fn(),
		};
		const { container } = await renderWithApp(
			<>
				<ListSearch onMore={onMore} />
				<FindBar find={find as never} onClose={onClose} />
			</>,
		);
		const [search, box] = Array.from(container.querySelectorAll("input"));
		press(search, { key: "Enter", isComposing: true });
		press(box, { key: "Enter", isComposing: true });
		press(box, { key: "Escape", isComposing: true });
		expect([onMore, next, onClose].map((f) => f.mock.calls.length)).toEqual([
			0, 0, 0,
		]);
		press(search, { key: "Enter" });
		press(box, { key: "Enter" });
		press(box, { key: "Escape" });
		expect([onMore, next, onClose].map((f) => f.mock.calls.length)).toEqual([
			1, 1, 1,
		]);
		act(() => setListSearch(""));
	});

	it("do not discard a message being edited", async () => {
		const { container } = await renderWithApp(
			<EditProvider edit={{ block: null, send: vi.fn() }}>
				<EditableMessage itemKey="m1" seq={1} text="retry">
					{(edit) => (
						<button type="button" onClick={edit?.run}>
							Edit
						</button>
					)}
				</EditableMessage>
			</EditProvider>,
		);
		act(() => container.querySelector("button")?.click());
		const field = () => container.querySelector("textarea");
		press(field() as HTMLElement, { key: "Escape", isComposing: true });
		expect(field()?.value).toBe("retry");
		press(field() as HTMLElement, { key: "Escape" });
		expect(field()).toBeNull();
	});

	it("do not close a dialog on the Escape that cancels them", async () => {
		const onOpenChange = vi.fn();
		await renderWithApp(
			<Dialog open onOpenChange={onOpenChange}>
				<DialogContent aria-describedby={undefined}>
					<DialogTitle>Name</DialogTitle>
					<input />
				</DialogContent>
			</Dialog>,
		);
		const field = document.querySelector("input") as HTMLInputElement;
		press(field, { key: "Escape", isComposing: true });
		expect(onOpenChange.mock.calls).toEqual([]);
		press(field, { key: "Escape" });
		expect(onOpenChange.mock.calls).toEqual([[false]]);
	});
});

describe("typed characters and taken keys", () => {
	const altGr = (key: string, code: string) => {
		const e = new KeyboardEvent("keydown", {
			key,
			code,
			ctrlKey: true,
			altKey: true,
		});
		Object.defineProperty(e, "getModifierState", {
			value: (m: string) => ["AltGraph", "Control", "Alt"].includes(m),
		});
		return e;
	};

	it("AltGr characters and dead keys run no Ctrl+Alt shortcut", () => {
		setRemaps({ "selection.quote": "Mod+Alt+L" });
		expect(matches(altGr("ł", "KeyL"), "selection.quote")).toBe(false);
		expect(matches(altGr("Dead", "KeyL"), "selection.quote")).toBe(false);
		expect(matches(altGr("l", "KeyL"), "selection.quote")).toBe(true);
	});

	it("names who holds Alt+Y, Alt+N and the diff's C, so a remap cannot share them", () => {
		expect(takenBy("Alt+Y", "selection.quote")?.id).toBe("ask-approve");
		expect(takenBy("Alt+N", "selection.quote")?.id).toBe("ask-decline");
		expect(takenBy("C", "selection.quote")?.id).toBe("diff-compare");
	});

	it("an open row card leaves y and n to the Browser pane's page", async () => {
		const approve = vi.fn();
		const decline = vi.fn();
		const ask = { ask: { kind: "permission" }, approve, decline };
		function Card() {
			useRowAskKeys(true, ask as never);
			return <div role="application" tabIndex={-1} />;
		}
		const { container } = await renderWithApp(<Card />);
		const page = container.querySelector("[role=application]") as HTMLElement;
		expect(press(page, { key: "y" }).defaultPrevented).toBe(false);
		expect(press(page, { key: "n" }).defaultPrevented).toBe(false);
		expect([approve.mock.calls.length, decline.mock.calls.length]).toEqual([
			0, 0,
		]);
		press(document.body, { key: "y" });
		expect(approve.mock.calls.length).toBe(1);
	});
});
