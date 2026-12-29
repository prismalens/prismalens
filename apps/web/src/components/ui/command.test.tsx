// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ComponentProps, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "./command";

let container: HTMLDivElement;
let root: Root;
const ran = vi.fn();
const changed = vi.fn();

function Rows({
	names,
	off = [],
	start = null,
	...props
}: {
	names: string[];
	off?: string[];
	start?: string | null;
} & Omit<ComponentProps<typeof Command>, "value" | "onValueChange">) {
	const [value, setValue] = useState(start);
	const [query, setQuery] = useState("");
	return (
		<Command
			label="Things"
			filter={false}
			value={value}
			onValueChange={(v) => {
				changed(v);
				setValue(v);
			}}
			query={query}
			onQueryChange={setQuery}
			{...props}
		>
			<CommandInput autoFocus placeholder="Find" data-testid="input" />
			<CommandList>
				<CommandEmpty>Nothing found</CommandEmpty>
				<CommandGroup heading="Group">
					{names.map((n) => (
						<CommandItem
							key={n}
							value={n}
							disabled={off.includes(n)}
							onSelect={() => ran(n)}
							data-testid={`row-${n}`}
						>
							{n}
						</CommandItem>
					))}
				</CommandGroup>
			</CommandList>
		</Command>
	);
}

const show = (props: ComponentProps<typeof Rows>) =>
	act(async () => root.render(<Rows {...props} />));
const input = () => document.querySelector("input") as HTMLInputElement;
const highlighted = () =>
	Array.from(document.querySelectorAll("[data-highlighted]"), (r) =>
		r.getAttribute("data-value"),
	);
const announced = () =>
	document
		.getElementById(input().getAttribute("aria-activedescendant") ?? "")
		?.getAttribute("data-value");
const press = async (key: string, init: KeyboardEventInit = {}) => {
	const e = new KeyboardEvent("keydown", {
		key,
		bubbles: true,
		cancelable: true,
		...init,
	});
	await act(async () => {
		input().dispatchEvent(e);
	});
	return e;
};

beforeEach(() => {
	ran.mockClear();
	changed.mockClear();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("Command", () => {
	it("names its field, takes focus and tells the caller its first row is highlighted", async () => {
		await show({ names: ["a", "b"] });
		expect(document.activeElement).toBe(input());
		expect(input().getAttribute("aria-label")).toBe("Things");
		expect(highlighted()).toEqual(["a"]);
		expect(announced()).toBe("a");
		expect(changed.mock.calls).toEqual([["a"]]);
	});

	it("highlights the first enabled row when the value names no row", async () => {
		await show({ names: ["a", "b", "c"], off: ["a"], start: "gone" });
		expect(highlighted()).toEqual(["b"]);
		expect(changed.mock.calls).toEqual([["b"]]);
	});

	it("keeps the value's own row, and moves to the first when that row leaves or is disabled", async () => {
		await show({ names: ["a", "b", "c"], start: "b" });
		expect(highlighted()).toEqual(["b"]);
		expect(changed).not.toHaveBeenCalled();
		await show({ names: ["a", "c"], start: "b" });
		expect(highlighted()).toEqual(["a"]);
		await show({ names: ["a", "c"], off: ["a"], start: "b" });
		expect(highlighted()).toEqual(["c"]);
	});

	it("highlights the first row to arrive in an empty list", async () => {
		await show({ names: [] });
		expect(highlighted()).toEqual([]);
		await show({ names: ["x", "y"] });
		expect(highlighted()).toEqual(["x"]);
	});

	it("moves with the arrows past a disabled row, stops at the ends, and wraps with loop", async () => {
		await show({ names: ["a", "b", "c"], off: ["b"] });
		await press("ArrowUp");
		expect(highlighted()).toEqual(["a"]);
		await press("ArrowDown");
		expect(highlighted()).toEqual(["c"]);
		await press("ArrowDown");
		expect(highlighted()).toEqual(["c"]);
		await show({ names: ["a", "b", "c"], off: ["b"], loop: true });
		await press("ArrowDown");
		expect(highlighted()).toEqual(["a"]);
	});

	it("goes to its last and first rows on End and Home, and runs the highlighted one on Enter", async () => {
		await show({ names: ["a", "b", "c"] });
		await press("End");
		expect(highlighted()).toEqual(["c"]);
		await press("Enter");
		expect(ran.mock.calls).toEqual([["c"]]);
		await press("Home");
		expect(highlighted()).toEqual(["a"]);
	});

	it("steps with Control+N and J, back with Control+P and K, past a disabled row, stops at the ends, and wraps with loop", async () => {
		const ctrl = { ctrlKey: true };
		const names = ["a", "b", "c", "d"];
		await show({ names, off: ["b"] });
		expect((await press("p", ctrl)).defaultPrevented).toBe(true);
		expect(highlighted()).toEqual(["a"]);
		await press("n", ctrl);
		expect(highlighted()).toEqual(["c"]);
		await press("j", ctrl);
		await press("j", ctrl);
		expect(highlighted()).toEqual(["d"]);
		await press("k", ctrl);
		expect(highlighted()).toEqual(["c"]);
		await press("p", ctrl);
		expect(highlighted()).toEqual(["a"]);
		expect((await press("n")).defaultPrevented).toBe(false);
		expect(highlighted()).toEqual(["a"]);
		await show({ names, off: ["b"], loop: true });
		await press("k", ctrl);
		expect(highlighted()).toEqual(["d"]);
		await press("n", ctrl);
		expect(highlighted()).toEqual(["a"]);
	});

	it("goes to the first row of the next group with Alt+Down and of the one above with Alt+Up, past a group with none to pick, else moves one row", async () => {
		const alt = { altKey: true };
		await act(async () =>
			root.render(
				<Command label="Things" filter={false}>
					<CommandInput autoFocus />
					<CommandList>
						{[["a", "b"], ["off"], ["c", "d"]].map((names) => (
							<CommandGroup key={names[0]} heading={names[0]}>
								{names.map((n) => (
									<CommandItem key={n} value={n} disabled={n === "off"}>
										{n}
									</CommandItem>
								))}
							</CommandGroup>
						))}
					</CommandList>
				</Command>,
			),
		);
		await press("ArrowDown");
		expect(highlighted()).toEqual(["b"]);
		await press("ArrowDown", alt);
		expect(highlighted()).toEqual(["c"]);
		await press("ArrowDown", alt);
		expect(highlighted()).toEqual(["d"]);
		await press("ArrowDown", alt);
		expect(highlighted()).toEqual(["d"]);
		await press("ArrowUp", alt);
		expect(highlighted()).toEqual(["a"]);
		await press("ArrowUp", alt);
		expect(highlighted()).toEqual(["a"]);
	});

	it("moves by its own keys without a warning from the SDK", async () => {
		const logs = [vi.spyOn(console, "warn"), vi.spyOn(console, "error")];
		await show({ names: ["a", "b"] });
		await press("End");
		await press("Home");
		await press("n", { ctrlKey: true });
		expect(highlighted()).toEqual(["b"]);
		expect(logs.flatMap((l) => l.mock.calls)).toEqual([]);
		for (const l of logs) l.mockRestore();
	});

	it("asks for the row a key reaches to be scrolled into view, and not for one the pointer reaches", async () => {
		const seen: (string | null)[] = [];
		const scroll = vi
			.spyOn(Element.prototype, "scrollIntoView")
			.mockImplementation(function (this: Element) {
				seen.push(this.getAttribute("data-value"));
			});
		await show({ names: ["a", "b", "c"] });
		await press("ArrowDown");
		await press("End");
		expect(seen).toEqual(["b", "c"]);
		await act(async () => {
			document
				.querySelector('[data-testid="row-a"]')
				?.dispatchEvent(
					new PointerEvent("pointermove", { bubbles: true, movementY: 1 }),
				);
		});
		expect(highlighted()).toEqual(["a"]);
		expect(seen).toEqual(["b", "c"]);
		scroll.mockRestore();
	});

	it("runs the caller's key handler first, once, and does nothing with a key it prevents", async () => {
		const seen = vi.fn();
		await show({
			names: ["a", "b"],
			onKeyDown: (e) => {
				seen(e.key);
				if (e.key === "Enter" && e.altKey) e.preventDefault();
				if (e.key === "End") e.preventDefault();
			},
		});
		await press("Enter", { altKey: true });
		await press("End");
		expect(seen.mock.calls).toEqual([["Enter"], ["End"]]);
		expect(ran).not.toHaveBeenCalled();
		expect(highlighted()).toEqual(["a"]);
	});

	// Safari's confirming Enter comes after composition ends, marked only by its key code.
	it.each([
		["ArrowDown", "isComposing", { isComposing: true }],
		["End", "isComposing", { isComposing: true }],
		["Enter", "isComposing", { isComposing: true }],
		["Enter", "key code 229", { keyCode: 229 }],
	])(
		"leaves %s to an input method that is composing, by %s",
		async (key, _, init) => {
			await show({ names: ["a", "b"] });
			expect((await press(key, init)).defaultPrevented).toBe(false);
			expect(highlighted()).toEqual(["a"]);
			expect(ran).not.toHaveBeenCalled();
		},
	);

	it("marks each row's disabled state in words, and a click runs only an enabled one", async () => {
		await show({ names: ["a", "b"], off: ["b"] });
		const row = (n: string) =>
			document.querySelector<HTMLElement>(`[data-testid="row-${n}"]`);
		expect(row("a")?.getAttribute("data-disabled")).toBe("false");
		expect(row("b")?.getAttribute("data-disabled")).toBe("true");
		await act(async () => row("b")?.click());
		await act(async () => row("a")?.click());
		expect(ran.mock.calls).toEqual([["a"]]);
	});

	it("speaks its empty line only when no row is left", async () => {
		await show({ names: ["a"] });
		const empty = () => document.querySelector("[cmdk-empty]");
		expect(empty()?.textContent).toBe("");
		await show({ names: [] });
		expect(empty()?.textContent).toBe("Nothing found");
		expect(empty()?.hasAttribute("data-empty")).toBe(true);
	});
});
