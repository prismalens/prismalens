// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ReactNode } from "react";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Picker, type PickerOption, type PickerRail } from "./Picker";
import { PickerList } from "./PickerList";

vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children: ReactNode }) => children,
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

globalThis.ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
} as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};

describe("Picker", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		window.matchMedia = vi.fn().mockImplementation((query: string) => ({
			matches: false,
			media: query,
			onchange: null,
			addListener: vi.fn(),
			removeListener: vi.fn(),
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
			dispatchEvent: vi.fn(),
		})) as unknown as typeof window.matchMedia;

		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(async () => {
		await act(async () => root.unmount());
		container.remove();
		document.body.innerHTML = "";
	});

	it("renders trigger with aria-disabled true when locked, and clicking it renders no picker-option elements", async () => {
		const options: PickerOption[] = [
			{ id: "opt-1", name: "Option 1" },
			{ id: "opt-2", name: "Option 2" },
		];
		const onChange = vi.fn();

		await act(async () => {
			root.render(
				<Picker
					label="Model"
					options={options}
					value="opt-1"
					onChange={onChange}
					locked="Fixed for this workspace"
					testId="locked-picker"
				/>,
			);
		});

		const trigger = container.querySelector<HTMLButtonElement>(
			'[data-testid="locked-picker"]',
		);
		expect(trigger?.getAttribute("aria-disabled")).toBe("true");

		await act(async () => {
			trigger?.click();
		});

		const renderedOptions = document.querySelectorAll(
			'[data-testid^="picker-option-"]',
		);
		expect(renderedOptions).toHaveLength(0);
	});

	it("hides a compact locked picker on a phone and keeps an ordinary locked one", async () => {
		const options: PickerOption[] = [{ id: "opt-1", name: "Option 1" }];
		await act(async () => {
			root.render(
				<>
					<Picker
						label="Permission"
						options={options}
						value="opt-1"
						onChange={vi.fn()}
						locked="Kept for this run"
						compact
						testId="compact-locked"
					/>
					<Picker
						label="Model"
						options={options}
						value="opt-1"
						onChange={vi.fn()}
						locked="Kept for this run"
						testId="plain-locked"
					/>
				</>,
			);
		});
		const wrapperOf = (id: string) =>
			container
				.querySelector(`[data-testid="${id}"]`)
				?.closest("span.contents");
		expect(wrapperOf("compact-locked")?.className).toBe(
			"contents max-sm:hidden",
		);
		expect(wrapperOf("plain-locked")).toBeNull();
	});

	// happy-dom has no Tailwind layout engine, so this checks the class contract rather than computed px.
	it("gives every phone trigger variant the max-sm:min-w-12! class and never max-sm:min-w-11", async () => {
		const options: PickerOption[] = [{ id: "opt-1", name: "Option 1" }];
		await act(async () => {
			root.render(
				<>
					<Picker
						label="Model"
						options={options}
						value="opt-1"
						onChange={vi.fn()}
						testId="unlocked-picker"
					/>
					<Picker
						label="Effort"
						options={options}
						value="opt-1"
						onChange={vi.fn()}
						compact
						testId="compact-picker"
					/>
					<Picker
						label="Model"
						options={options}
						value="opt-1"
						onChange={vi.fn()}
						locked="Fixed for this workspace"
						testId="locked-picker"
					/>
				</>,
			);
		});

		const unlocked = container.querySelector<HTMLButtonElement>(
			'[data-testid="unlocked-picker"]',
		);
		const compact = container.querySelector<HTMLButtonElement>(
			'[data-testid="compact-picker"]',
		);
		const locked = container.querySelector<HTMLButtonElement>(
			'[data-testid="locked-picker"]',
		);

		expect(unlocked?.classList.contains("max-sm:min-w-12!")).toBe(true);
		expect(unlocked?.classList.contains("max-sm:min-w-11")).toBe(false);
		expect(compact?.classList.contains("max-sm:min-w-12!")).toBe(true);
		expect(compact?.classList.contains("max-sm:min-w-11")).toBe(false);
		expect(locked?.classList.contains("max-sm:min-w-12!")).toBe(true);
		expect(locked?.classList.contains("max-sm:min-w-11")).toBe(false);
	});

	it("renders one option per entry on click when unlocked, marks current with data-on, and calls onChange with clicked id", async () => {
		const options: PickerOption[] = [
			{ id: "opt-1", name: "Option 1" },
			{ id: "opt-2", name: "Option 2" },
			{ id: "opt-3", name: "Option 3" },
		];
		const onChange = vi.fn();

		await act(async () => {
			root.render(
				<Picker
					label="Model"
					options={options}
					value="opt-2"
					onChange={onChange}
					testId="unlocked-picker"
				/>,
			);
		});

		const trigger = container.querySelector<HTMLButtonElement>(
			'[data-testid="unlocked-picker"]',
		);
		expect(trigger?.getAttribute("aria-disabled")).toBeNull();

		await act(async () => {
			trigger?.click();
		});

		const opt1 = document.querySelector<HTMLElement>(
			'[data-testid="picker-option-opt-1"]',
		);
		const opt2 = document.querySelector<HTMLElement>(
			'[data-testid="picker-option-opt-2"]',
		);
		const opt3 = document.querySelector<HTMLElement>(
			'[data-testid="picker-option-opt-3"]',
		);

		expect(
			Array.from(
				document.querySelectorAll('[data-testid^="picker-option-"]'),
				(e) => e.getAttribute("data-testid"),
			),
		).toEqual([
			"picker-option-opt-1",
			"picker-option-opt-2",
			"picker-option-opt-3",
		]);

		expect(opt1?.getAttribute("data-on")).toBeNull();
		expect(opt2?.getAttribute("data-on")).toBe("true");
		expect(opt3?.getAttribute("data-on")).toBeNull();

		await act(async () => {
			opt3?.click();
		});

		expect(onChange).toHaveBeenCalledWith("opt-3");
	});

	it("renders a search input only when there are 9 or more options (testing 8 and 9)", async () => {
		const options8: PickerOption[] = Array.from({ length: 8 }, (_, i) => ({
			id: `opt-${i}`,
			name: `Option ${i}`,
		}));

		await act(async () => {
			root.render(
				<Picker
					label="Model"
					options={options8}
					value="opt-0"
					onChange={vi.fn()}
					testId="picker-8"
				/>,
			);
		});

		const trigger8 = container.querySelector<HTMLButtonElement>(
			'[data-testid="picker-8"]',
		);
		await act(async () => {
			trigger8?.click();
		});

		expect(document.querySelector("[cmdk-input]")).toBeNull();

		await act(async () => root.unmount());
		document.body.innerHTML = "";
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);

		const options9: PickerOption[] = Array.from({ length: 9 }, (_, i) => ({
			id: `opt-${i}`,
			name: `Option ${i}`,
		}));

		await act(async () => {
			root.render(
				<Picker
					label="Model"
					options={options9}
					value="opt-0"
					onChange={vi.fn()}
					testId="picker-9"
				/>,
			);
		});

		const trigger9 = container.querySelector<HTMLButtonElement>(
			'[data-testid="picker-9"]',
		);
		await act(async () => {
			trigger9?.click();
		});

		expect(document.querySelector("[cmdk-input]")).not.toBeNull();
	});

	// With no search field the list itself takes focus, not the Command root (#1197 review).
	it("opens focused on the search when there is one, else on the list", async () => {
		const opts = (n: number): PickerOption[] =>
			Array.from({ length: n }, (_, i) => ({
				id: `o${i}`,
				name: `Option ${i}`,
			}));
		const mount = async (n: number) => {
			await act(async () => {
				root.render(
					<PickerList
						label="Model"
						options={opts(n)}
						values={[]}
						emptyText="None"
						pick={vi.fn()}
					/>,
				);
			});
		};

		await mount(3);
		expect(document.activeElement).toBe(document.querySelector("[cmdk-list]"));

		await act(async () => root.unmount());
		document.body.innerHTML = "";
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);

		await mount(9);
		expect(document.activeElement).toBe(document.querySelector("[cmdk-input]"));
	});

	it("shows a grouped list of 8 rows whole, and caps only a searchable one at 320px", async () => {
		const mount = async (n: number) => {
			await act(async () => {
				root.render(
					<PickerList
						label="Effort"
						options={Array.from({ length: n }, (_, i) => ({
							id: `o${i}`,
							name: `Option ${i}`,
							group: i < n - 2 ? "Effort" : "Context window",
						}))}
						values={[]}
						emptyText="None"
						pick={vi.fn()}
					/>,
				);
			});
			return document.querySelector("[cmdk-list]")?.className;
		};
		expect(await mount(8)).toBe("outline-none");
		await act(async () => root.unmount());
		document.body.innerHTML = "";
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		expect(await mount(9)).toBe("outline-none max-h-[320px] overflow-y-auto");
	});
	it("clears the search and shows the replacement tile's rows when the selected tile disappears", async () => {
		const show = async (value: string) => {
			await act(async () => {
				root.render(
					<Picker
						open
						label="Model"
						value=""
						onChange={vi.fn()}
						options={[{ id: value, name: value }]}
						rail={{
							label: "Agents",
							value,
							items: [{ id: value, name: value }],
							onChange: vi.fn(),
							search: () => (query) => [{ id: "match", name: query }],
						}}
					/>,
				);
				await vi.dynamicImportSettled();
			});
		};
		const input = () =>
			document.querySelector<HTMLInputElement>("[cmdk-input]");
		const rows = () =>
			Array.from(
				document.querySelectorAll('[role="option"]'),
				(row) => row.textContent,
			);
		await show("Alpha");
		const field = input();
		if (!field) throw new Error("Missing model search");
		await act(async () => {
			Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set?.call(field, "opus");
			field.dispatchEvent(new Event("input", { bubbles: true }));
		});
		expect(rows()).toEqual(["opus"]);
		await show("Beta");
		expect(input()?.value).toBe("");
		expect(rows()).toEqual(["Beta"]);
	});

	it("moves along the rail on Up and Down, goes to the search on Right and back on Left, and runs an action tile", async () => {
		const onChange = vi.fn();
		const add = vi.fn();
		await act(async () => {
			root.render(
				<PickerList
					label="Model"
					options={[{ id: "m1", name: "Model one" }]}
					values={[]}
					emptyText="None"
					pick={vi.fn()}
					rail={{
						label: "Agents",
						value: "a",
						onChange,
						items: [
							{ id: "starred", name: "Starred" },
							{ id: "a", name: "Agent A" },
							{ id: "b", name: "Agent B" },
							{ id: "add", name: "Add agent", run: add },
						],
					}}
				/>,
			);
		});
		expect(
			document
				.querySelector('[data-testid="picker-rail"]')
				?.getAttribute("role"),
		).toBe("tablist");
		const input = document.querySelector<HTMLInputElement>("[cmdk-input]");
		expect(document.activeElement).toBe(input);
		const key = (el: HTMLElement | null, k: string) =>
			act(() => {
				el?.dispatchEvent(
					new KeyboardEvent("keydown", { key: k, bubbles: true }),
				);
			});
		await key(input, "ArrowLeft");
		const tab = (id: string) =>
			document.querySelector<HTMLElement>(`[data-testid="rail-${id}"]`);
		expect(document.activeElement).toBe(tab("a"));
		await key(tab("a"), "ArrowDown");
		expect(document.activeElement).toBe(tab("b"));
		expect(onChange).toHaveBeenLastCalledWith("b");
		await key(tab("a"), "ArrowUp");
		expect(onChange).toHaveBeenLastCalledWith("starred");
		await key(tab("a"), "ArrowRight");
		expect(document.activeElement).toBe(input);
		expect(
			document
				.querySelector('[data-testid="rail-a"]')
				?.getAttribute("aria-selected"),
		).toBe("true");
		act(() =>
			document.querySelector<HTMLElement>('[data-testid="rail-add"]')?.click(),
		);
		expect(add).toHaveBeenCalledTimes(1);
		expect(onChange).toHaveBeenCalledTimes(2);
	});

	it("keeps opening focus on the list for a short Picker and supports ArrowDown/Enter, Tab/Shift+Tab dismissal, and Escape", async () => {
		const options: PickerOption[] = [
			{ id: "critical", name: "Critical" },
			{ id: "high", name: "High" },
			{ id: "medium", name: "Medium" },
		];
		const onChange = vi.fn();

		await act(async () => {
			root.render(
				<Picker
					label="Severity"
					options={options}
					value="high"
					onChange={onChange}
					testId="severity-trigger"
				/>,
			);
		});

		const trigger = container.querySelector<HTMLButtonElement>(
			'[data-testid="severity-trigger"]',
		);

		const press = async (
			target: Element | null,
			key: string,
			shiftKey = false,
		) => {
			await act(async () => {
				target?.dispatchEvent(
					new KeyboardEvent("keydown", { key, shiftKey, bubbles: true }),
				);
			});
		};

		// Open on click: focus lands on [cmdk-list], not PopoverContent.
		await act(async () => {
			trigger?.click();
		});
		const list = () => document.querySelector<HTMLElement>("[cmdk-list]");
		expect(list()).not.toBeNull();
		expect(document.activeElement).toBe(list());

		// ArrowDown moves highlight immediately; Enter commits.
		await press(document.activeElement, "ArrowDown");
		await press(document.activeElement, "ArrowDown");
		await press(document.activeElement, "Enter");
		expect(onChange).toHaveBeenCalledWith("medium");
		expect(list()).toBeNull();
		await act(async () => new Promise((r) => setTimeout(r, 0)));

		// Re-open (already loaded): Tab dismisses without preventing default and stages focus on trigger.
		await act(async () => {
			trigger?.click();
		});
		expect(document.activeElement).toBe(list());
		const tabForward = new KeyboardEvent("keydown", {
			key: "Tab",
			bubbles: true,
			cancelable: true,
		});
		await act(async () => {
			document.activeElement?.dispatchEvent(tabForward);
		});
		expect(tabForward.defaultPrevented).toBe(false);
		expect(list()).toBeNull();
		expect(document.activeElement).toBe(trigger);
		await act(async () => new Promise((r) => setTimeout(r, 0)));

		// Re-open: Shift+Tab dismisses without preventing default and stages focus on trigger.
		await act(async () => {
			trigger?.click();
		});
		const tabBackward = new KeyboardEvent("keydown", {
			key: "Tab",
			shiftKey: true,
			bubbles: true,
			cancelable: true,
		});
		await act(async () => {
			document.activeElement?.dispatchEvent(tabBackward);
		});
		expect(tabBackward.defaultPrevented).toBe(false);
		expect(list()).toBeNull();
		expect(document.activeElement).toBe(trigger);
		await act(async () => new Promise((r) => setTimeout(r, 0)));

		// Re-open: Escape dismisses without changing value and returns focus to trigger.
		await act(async () => {
			trigger?.click();
		});
		await press(document.activeElement, "ArrowDown");
		await press(document.activeElement, "Escape");
		expect(list()).toBeNull();
		expect(onChange).toHaveBeenCalledTimes(1);
		await act(async () => new Promise((r) => setTimeout(r, 0)));
		expect(document.activeElement).toBe(trigger);
	});

	it.each([
		["searchable", true],
		["short", false],
	])(
		"highlights the row a tap picks in a %s list that stays open",
		async (_, search) => {
			const pick = vi.fn();
			await act(async () =>
				root.render(
					<PickerList
						label="Model"
						options={["a", "b", "c"].map((id) => ({ id, name: id }))}
						values={["a"]}
						emptyText="None"
						pick={pick}
						search={search}
					/>,
				),
			);
			expect(!!document.querySelector('[data-testid="picker-search"]')).toBe(
				search,
			);
			// A tap sends no hover first.
			await act(async () =>
				document
					.querySelector<HTMLElement>('[data-testid="picker-option-c"]')
					?.click(),
			);
			expect(pick.mock.calls).toEqual([[expect.objectContaining({ id: "c" })]]);
			expect(
				document.querySelector<HTMLElement>('[data-active="true"]')?.dataset
					.testid,
			).toBe("picker-option-c");
		},
	);

	describe("a short list, which has no search field", () => {
		const rows: PickerOption[] = [
			{ id: "low", name: "Low", group: "Effort" },
			{ id: "mid", name: "Medium", group: "Effort" },
			{ id: "high", name: "High", group: "Effort" },
			{ id: "200k", name: "200K", group: "Context" },
			{ id: "1m", name: "1M", group: "Context" },
		];
		/** The row a screen reader is told of, which is also the one drawn highlighted. */
		const active = () => {
			const id = document.activeElement?.getAttribute("aria-activedescendant");
			const row = id ? document.getElementById(id) : null;
			expect(document.querySelector('[data-active="true"]')).toBe(row);
			return row?.dataset.testid;
		};
		const press = async (name: string) => {
			const [key = "", held] = name.split("+").reverse();
			const e = new KeyboardEvent("keydown", {
				key,
				ctrlKey: held === "Control",
				altKey: held === "Alt",
				metaKey: held === "Meta",
				bubbles: true,
				cancelable: true,
			});
			await act(async () => {
				document.activeElement?.dispatchEvent(e);
			});
			expect(e.defaultPrevented).toBe(true);
			return active();
		};
		beforeEach(async () => {
			await act(async () =>
				root.render(
					<Picker
						label="Effort"
						options={rows}
						value={["high", "200k"]}
						onChange={() => {}}
						open
					/>,
				),
			);
			await act(async () => {});
		});

		it("opens with focus on a list named for the picker and its first row announced", () => {
			expect(document.activeElement?.getAttribute("role")).toBe("listbox");
			expect(document.activeElement?.getAttribute("aria-label")).toBe("Effort");
			expect(active()).toBe("picker-option-low");
		});

		it.each([
			[
				"Control with N, J, P and K moves by row, wrapping",
				["Control+n", "Control+j", "Control+p", "Control+k", "Control+k"],
				["mid", "high", "mid", "low", "1m"],
			],
			[
				"Alt with an arrow moves by group, or by row where none is left that way",
				["Alt+ArrowDown", "Alt+ArrowDown", "Alt+ArrowUp", "Alt+ArrowUp"],
				["200k", "1m", "low", "1m"],
			],
			[
				"Meta with an arrow, Home and End go to the ends",
				["Meta+ArrowDown", "Meta+ArrowUp", "End", "Home"],
				["1m", "low", "1m", "low"],
			],
		])("%s", async (_, keys, ids) => {
			const seen = [];
			for (const key of keys) seen.push(await press(key));
			expect(seen).toEqual(ids.map((id) => `picker-option-${id}`));
		});
	});

	describe("with a rail and row controls (Tab leaves, so arrows reach every control)", () => {
		const onChange = vi.fn();
		const onRail = vi.fn();
		const add = vi.fn();
		const star = vi.fn();
		const starButton = (id: string) => (
			<button
				type="button"
				data-testid={`star-${id}`}
				onClick={(e) => {
					e.stopPropagation();
					star(id);
				}}
			>
				Star
			</button>
		);
		const rows: PickerOption[] = [
			{ id: "m1", name: "Model one", trailing: starButton("m1") },
			{ id: "m2", name: "Model two" },
			{ id: "m3", name: "Model three", trailing: starButton("m3") },
		];
		function Harness() {
			const [shown, setShown] = useState("a");
			const rail: PickerRail = {
				label: "Agents",
				value: shown,
				onChange: (id) => {
					onRail(id);
					setShown(id);
				},
				items: [
					{ id: "starred", name: "Starred" },
					{ id: "a", name: "Agent A" },
					{ id: "b", name: "Agent B" },
					{ id: "add", name: "Add agent", run: add },
				],
			};
			return (
				<Picker
					label="Model"
					options={rows}
					value="m2"
					onChange={onChange}
					rail={rail}
					testId="model-trigger"
				/>
			);
		}
		const byId = (id: string) =>
			document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
		const search = () =>
			document.querySelector<HTMLInputElement>('[data-testid="picker-search"]');
		const highlighted = () =>
			document
				.querySelector('[cmdk-item][data-active="true"]')
				?.getAttribute("data-testid");
		const press = async (
			key: string,
			shiftKey = false,
			composing: "isComposing" | "keyCode229" | null = null,
		) => {
			const e = new KeyboardEvent("keydown", {
				key,
				shiftKey,
				isComposing: composing === "isComposing",
				bubbles: true,
				cancelable: true,
			});
			if (composing === "keyCode229")
				Object.defineProperty(e, "keyCode", { value: 229 });
			await act(async () => {
				document.activeElement?.dispatchEvent(e);
			});
			return e;
		};
		const open = async () => {
			onChange.mockClear();
			onRail.mockClear();
			add.mockClear();
			star.mockClear();
			await act(async () => root.render(<Harness />));
			await act(async () => byId("model-trigger")?.click());
		};

		it("opens on the search, and Left at the caret's start focuses the shown tile", async () => {
			await open();
			expect(document.activeElement).toBe(search());
			await press("ArrowLeft");
			expect(document.activeElement).toBe(byId("rail-a"));
		});

		it("walks every tile with Down and Up in visual order, the Add agent tile included, wrapping at both ends", async () => {
			await open();
			await press("ArrowLeft");
			await press("ArrowDown");
			expect(document.activeElement).toBe(byId("rail-b"));
			expect(onRail).toHaveBeenLastCalledWith("b");
			await press("ArrowDown");
			expect(document.activeElement).toBe(byId("rail-add"));
			await press("ArrowDown");
			expect(document.activeElement).toBe(byId("rail-starred"));
			expect(onRail).toHaveBeenLastCalledWith("starred");
			await press("ArrowUp");
			expect(document.activeElement).toBe(byId("rail-add"));
			await press("ArrowUp");
			expect(document.activeElement).toBe(byId("rail-b"));
			expect(onRail.mock.calls).toEqual([["b"], ["starred"], ["b"]]);
		});

		it("moving onto the action tile keeps the shown tile and does not run it; Right from it returns to the search", async () => {
			await open();
			await press("ArrowLeft");
			await press("ArrowDown");
			await press("ArrowDown");
			expect(document.activeElement).toBe(byId("rail-add"));
			expect(onRail.mock.calls).toEqual([["b"]]);
			expect(byId("rail-b")?.getAttribute("aria-selected")).toBe("true");
			expect(add).not.toHaveBeenCalled();
			await press("ArrowRight");
			expect(document.activeElement).toBe(search());
		});

		it("Right from the search at the caret's end focuses the highlighted row's control, and Left returns", async () => {
			await open();
			expect(highlighted()).toBe("picker-option-m1");
			await press("ArrowRight");
			expect(document.activeElement).toBe(byId("star-m1"));
			await press("ArrowLeft");
			expect(document.activeElement).toBe(search());
		});

		it("Right with the caret before the end stays in the search", async () => {
			await open();
			const input = search() as HTMLInputElement;
			await act(async () => {
				const set = Object.getOwnPropertyDescriptor(
					HTMLInputElement.prototype,
					"value",
				)?.set;
				set?.call(input, "Model");
				input.dispatchEvent(new Event("input", { bubbles: true }));
			});
			input.setSelectionRange(2, 2);
			await press("ArrowRight");
			expect(document.activeElement).toBe(input);
		});

		it("Right on a highlighted row with no control stays in the search", async () => {
			await open();
			await press("ArrowDown");
			expect(highlighted()).toBe("picker-option-m2");
			await press("ArrowRight");
			expect(document.activeElement).toBe(search());
		});

		it("Down and Up from a row control return to the search and move the highlight to the next and previous row", async () => {
			await open();
			await press("ArrowRight");
			expect(document.activeElement).toBe(byId("star-m1"));
			await press("ArrowDown");
			expect(document.activeElement).toBe(search());
			expect(highlighted()).toBe("picker-option-m2");
			await press("ArrowDown");
			await press("ArrowRight");
			expect(document.activeElement).toBe(byId("star-m3"));
			await press("ArrowUp");
			expect(document.activeElement).toBe(search());
			expect(highlighted()).toBe("picker-option-m2");
		});

		it("Enter on a focused row control activates that control, picks nothing and leaves the list open", async () => {
			await open();
			await press("ArrowRight");
			const control = byId("star-m1");
			expect(document.activeElement).toBe(control);
			const e = await press("Enter");
			expect(e.defaultPrevented).toBe(false);
			// happy-dom does not turn Enter into a click; model the browser's activation.
			if (!e.defaultPrevented) await act(async () => control?.click());
			expect(star.mock.calls).toEqual([["m1"]]);
			expect(onChange).not.toHaveBeenCalled();
			expect(document.querySelector("[cmdk-list]")).not.toBeNull();
		});

		describe.each([
			["isComposing", "isComposing"],
			["keyCode 229", "keyCode229"],
		] as const)(
			"during IME composition (%s), keys belong to the input method",
			(_, signal) => {
				const type = async (text: string) => {
					const input = search() as HTMLInputElement;
					await act(async () => {
						Object.getOwnPropertyDescriptor(
							HTMLInputElement.prototype,
							"value",
						)?.set?.call(input, text);
						input.dispatchEvent(new Event("input", { bubbles: true }));
					});
					return input;
				};

				it("Right with the caret at the end stays in the search and is not prevented", async () => {
					await open();
					expect(highlighted()).toBe("picker-option-m1");
					const input = search() as HTMLInputElement;
					expect(input.selectionStart).toBe(input.value.length);
					const e = await press("ArrowRight", false, signal);
					expect(e.defaultPrevented).toBe(false);
					expect(document.activeElement).toBe(input);
				});

				it("Left with the caret at the start stays in the search and is not prevented", async () => {
					await open();
					const input = await type("Mo");
					input.setSelectionRange(0, 0);
					const e = await press("ArrowLeft", false, signal);
					expect(e.defaultPrevented).toBe(false);
					expect(document.activeElement).toBe(input);
				});

				it.each([
					["Tab", false],
					["Shift+Tab", true],
				] as const)("%s keeps the picker open", async (__, shiftKey) => {
					await open();
					await press("Tab", shiftKey, signal);
					expect(document.querySelector("[cmdk-list]")).not.toBeNull();
					expect(onChange).not.toHaveBeenCalled();
				});
			},
		);

		it.each([
			["Tab", "the search", 0, false],
			["Tab", "a rail tile", 1, false],
			["Tab", "a row control", 2, false],
			["Shift+Tab", "the search", 0, true],
			["Shift+Tab", "a rail tile", 1, true],
			["Shift+Tab", "a row control", 2, true],
		] as const)(
			"%s from %s closes the picker, leaves the default move to the browser, changes nothing and puts focus back at the trigger",
			async (_, __, where, shiftKey) => {
				await open();
				const moves = ["", "ArrowLeft", "ArrowRight"] as const;
				if (moves[where]) await press(moves[where]);
				const start = document.activeElement;
				expect(start).toBe([search(), byId("rail-a"), byId("star-m1")][where]);
				const e = await press("Tab", shiftKey);
				expect(e.defaultPrevented).toBe(false);
				expect(document.querySelector("[cmdk-list]")).toBeNull();
				expect(document.activeElement).toBe(byId("model-trigger"));
				expect(onChange).not.toHaveBeenCalled();
				expect(onRail).not.toHaveBeenCalled();
				expect(add).not.toHaveBeenCalled();
				await act(async () => new Promise((r) => setTimeout(r, 0)));
			},
		);
	});
});

describe("a row's trailing control, activated through the lifted keyboard copy", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(async () => {
		await act(async () => root.unmount());
		container.remove();
		document.body.innerHTML = "";
	});

	const openWith = async (trailing: ReactNode, onChange: () => void) => {
		await act(async () =>
			root.render(
				<Picker
					label="Model"
					options={[
						{ id: "m1", name: "Model one", trailing },
						{ id: "m2", name: "Model two" },
					]}
					value="m2"
					onChange={onChange}
					testId="lifted-trigger"
				/>,
			),
		);
		await act(async () => {
			document
				.querySelector<HTMLElement>('[data-testid="lifted-trigger"]')
				?.click();
		});
		const lifted = document.querySelector<HTMLButtonElement>(
			'[data-testid="picker-row-control"]',
		);
		if (!lifted) throw new Error("not rendered: picker-row-control");
		return lifted;
	};

	it("stays disabled when the trailing button is disabled, and runs neither of its handlers", async () => {
		const onClick = vi.fn();
		const onKeyDown = vi.fn();
		const lifted = await openWith(
			<button
				type="button"
				aria-label="Star Model one"
				disabled
				onClick={onClick}
				onKeyDown={onKeyDown}
			>
				Star
			</button>,
			vi.fn(),
		);
		expect(lifted.disabled).toBe(true);

		await act(async () => lifted.click());

		expect(onClick.mock.calls).toEqual([]);
		expect(onKeyDown.mock.calls).toEqual([]);
	});

	it("runs a trailing button's onClick when it has no onKeyDown, and does not pick the row", async () => {
		const onClick = vi.fn();
		const onChange = vi.fn();
		const lifted = await openWith(
			<button
				type="button"
				aria-label="Star Model one"
				onClick={(e) => {
					e.stopPropagation();
					onClick();
				}}
			>
				Star
			</button>,
			onChange,
		);

		await act(async () => lifted.click());

		expect(onClick.mock.calls).toEqual([[]]);
		expect(onChange.mock.calls).toEqual([]);
		expect(document.querySelector("[cmdk-list]")).not.toBeNull();
	});
});
