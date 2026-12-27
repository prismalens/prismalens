// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ContextMenu,
	commandEntries,
	Menu,
	type MenuEntry,
	orderEntries,
} from "./Menu";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

globalThis.ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
} as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};
globalThis.DOMRect ??= class DOMRect {
	bottom = 0;
	left = 0;
	right = 0;
	top = 0;
	width = 0;
	height = 0;
	x = 0;
	y = 0;
	toJSON() {
		return JSON.stringify(this);
	}
	static fromRect() {
		return new DOMRect();
	}
} as unknown as typeof DOMRect;
if (!Element.prototype.getBoundingClientRect) {
	Element.prototype.getBoundingClientRect = () => new DOMRect();
}

/** In happy-dom / jsdom, Radix DropdownMenu trigger listens to pointerdown (button 0, ctrlKey false). */
function openDropdownMenu(trigger: HTMLElement) {
	trigger.dispatchEvent(
		new PointerEvent("pointerdown", {
			bubbles: true,
			cancelable: true,
			button: 0,
			ctrlKey: false,
		}),
	);
}

describe("Menu and ContextMenu", () => {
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
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("orderEntries: a danger entry listed first ends last, behind exactly one separator with id sep-danger; leading, trailing and doubled separators are dropped", () => {
		const entries: MenuEntry[] = [
			{ id: "sep-lead-1", separator: true },
			{ id: "sep-lead-2", separator: true },
			{ id: "delete", label: "Delete", danger: true, onSelect: () => {} },
			{ id: "sep-mid-1", separator: true },
			{ id: "sep-mid-2", separator: true },
			{ id: "copy", label: "Copy", onSelect: () => {} },
			{ id: "sep-mid-3", separator: true },
			{ id: "edit", label: "Edit", onSelect: () => {} },
			{ id: "sep-trail-1", separator: true },
			{ id: "sep-trail-2", separator: true },
		];

		const ordered = orderEntries(entries);
		const ids = ordered.map((e) => e.id);

		expect(ids).toEqual(["copy", "sep-mid-3", "edit", "sep-danger", "delete"]);
	});

	it("commandEntries returns the ordered entries without separators", () => {
		const entries: MenuEntry[] = [
			{ id: "sep-lead", separator: true },
			{ id: "delete", label: "Delete", danger: true, onSelect: () => {} },
			{ id: "sep-1", separator: true },
			{ id: "copy", label: "Copy", onSelect: () => {} },
			{ id: "sep-2", separator: true },
			{ id: "edit", label: "Edit", onSelect: () => {} },
			{ id: "sep-trail", separator: true },
		];

		const cmds = commandEntries(entries);
		const ids = cmds.map((e) => e.id);

		expect(ids).toEqual(["copy", "edit", "delete"]);
	});

	it("ContextMenu: pressing Shift+F10 on a focused button inside the trigger opens the menu (role=menu with aria-label equal to the label prop) and lists the entries in order (exact data-testid list menu-<id>)", async () => {
		const entries: MenuEntry[] = [
			{ id: "edit", label: "Edit", onSelect: () => {} },
			{ id: "copy", label: "Copy", onSelect: () => {} },
			{ id: "delete", label: "Delete", danger: true, onSelect: () => {} },
		];

		await act(async () => {
			root.render(
				<ContextMenu entries={entries} label="Item actions">
					<button type="button" data-testid="target-btn">
						Target
					</button>
				</ContextMenu>,
			);
		});

		const btn = container.querySelector<HTMLButtonElement>(
			'[data-testid="target-btn"]',
		);
		expect(btn).not.toBeNull();
		btn?.focus();

		await act(async () => {
			btn?.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "F10",
					shiftKey: true,
					bubbles: true,
					cancelable: true,
				}),
			);
		});

		const menu = document.querySelector('[role="menu"]');
		expect(menu).not.toBeNull();
		expect(menu?.getAttribute("aria-label")).toBe("Item actions");

		const renderedIds = Array.from(
			document.querySelectorAll<HTMLElement>('[data-testid^="menu-"]'),
		)
			.map((el) => el.getAttribute("data-testid"))
			.filter((id): id is string => id !== null && !id.endsWith("-keys"));

		expect(renderedIds).toEqual(["menu-edit", "menu-copy", "menu-delete"]);
	});

	it("ContextMenu: pressing ContextMenu key on a focused button inside the trigger opens the menu and lists the entries in order", async () => {
		const entries: MenuEntry[] = [
			{ id: "first", label: "First", onSelect: () => {} },
			{ id: "second", label: "Second", onSelect: () => {} },
			{ id: "remove", label: "Remove", danger: true, onSelect: () => {} },
		];

		await act(async () => {
			root.render(
				<ContextMenu entries={entries} label="Context key actions">
					<button type="button" data-testid="context-key-btn">
						Target
					</button>
				</ContextMenu>,
			);
		});

		const btn = container.querySelector<HTMLButtonElement>(
			'[data-testid="context-key-btn"]',
		);
		expect(btn).not.toBeNull();
		btn?.focus();

		await act(async () => {
			btn?.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "ContextMenu",
					shiftKey: false,
					bubbles: true,
					cancelable: true,
				}),
			);
		});

		const menu = document.querySelector('[role="menu"]');
		expect(menu).not.toBeNull();
		expect(menu?.getAttribute("aria-label")).toBe("Context key actions");

		const renderedIds = Array.from(
			document.querySelectorAll<HTMLElement>('[data-testid^="menu-"]'),
		)
			.map((el) => el.getAttribute("data-testid"))
			.filter((id): id is string => id !== null && !id.endsWith("-keys"));

		expect(renderedIds).toEqual(["menu-first", "menu-second", "menu-remove"]);
	});

	it("ContextMenu: a touch held 700 ms opens the menu and lifting it clicks nothing under it; a shorter touch stays a tap", async () => {
		const clicked = vi.fn();
		const chosen = vi.fn();
		await act(async () => {
			root.render(
				<ContextMenu
					entries={[{ id: "open", label: "Open", onSelect: chosen }]}
					label="Held actions"
				>
					<div>
						<button type="button" onClick={clicked}>
							Row
						</button>
					</div>
				</ContextMenu>,
			);
		});
		const row = container.querySelector("button") as HTMLButtonElement;
		const point = (type: string) =>
			row.dispatchEvent(
				new PointerEvent(type, { bubbles: true, pointerType: "touch" }),
			);
		const down = () => act(async () => void point("pointerdown"));
		const hold = (ms: number) =>
			act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
		/** As a browser does it: a touch whose end nobody cancels becomes a click. */
		const lift = () =>
			act(async () => {
				point("pointerup");
				const end = new Event("touchend", { bubbles: true, cancelable: true });
				if (row.dispatchEvent(end)) row.click();
			});
		const menu = () =>
			document.querySelector("[role=menu]")?.getAttribute("aria-label") ?? null;
		vi.useFakeTimers();
		try {
			await down();
			await hold(699);
			expect(menu()).toBeNull();
			await lift();
			await hold(1_000);
			expect(menu()).toBeNull();
			expect(clicked).toHaveBeenCalledTimes(1);

			await down();
			await hold(700);
			expect(menu()).toBe("Held actions");
			await lift();
			expect(clicked).toHaveBeenCalledTimes(1);
			expect(chosen).not.toHaveBeenCalled();
			expect(menu()).toBe("Held actions");

			await down();
			await lift();
			expect(clicked).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it("ContextMenu: a touch held in a nested row opens only that row's menu", async () => {
		await act(async () => {
			root.render(
				<ContextMenu
					entries={[{ id: "move", label: "Move", onSelect: vi.fn() }]}
					label="Section actions"
				>
					<div>
						<ContextMenu
							entries={[{ id: "run", label: "Run", onSelect: vi.fn() }]}
							label="Row actions"
						>
							<div>
								<button type="button">Row</button>
							</div>
						</ContextMenu>
					</div>
				</ContextMenu>,
			);
		});
		const row = container.querySelector("button") as HTMLButtonElement;
		vi.useFakeTimers();
		try {
			await act(async () => {
				row.dispatchEvent(
					new PointerEvent("pointerdown", {
						bubbles: true,
						pointerType: "touch",
					}),
				);
			});
			await act(async () => void (await vi.advanceTimersByTimeAsync(700)));
			expect(
				[...document.querySelectorAll("[role=menu]")].map((m) =>
					m.getAttribute("aria-label"),
				),
			).toEqual(["Row actions"]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("ContextMenu: letting go of the right button where it opened picks nothing; a release further on picks its row", async () => {
		const chosen = vi.fn();
		await act(async () => {
			root.render(
				<ContextMenu
					entries={[{ id: "open", label: "Open", onSelect: chosen }]}
					label="Pressed actions"
				>
					<button type="button">Row</button>
				</ContextMenu>,
			);
		});
		await act(async () => {
			container.querySelector("button")?.dispatchEvent(
				new MouseEvent("contextmenu", {
					bubbles: true,
					cancelable: true,
					button: 2,
					clientX: 100,
					clientY: 40,
				}),
			);
		});
		const release = (clientX: number, clientY: number) =>
			act(async () => {
				document.querySelector('[data-testid="menu-open"]')?.dispatchEvent(
					new PointerEvent("pointerup", {
						bubbles: true,
						cancelable: true,
						button: 2,
						clientX,
						clientY,
					}),
				);
			});
		await release(101, 41);
		expect(chosen).toHaveBeenCalledTimes(0);
		expect(document.querySelector('[role="menu"]')).not.toBeNull();
		await release(130, 60);
		expect(chosen).toHaveBeenCalledTimes(1);
	});

	it("Menu and ContextMenu given the same entries render the same menu-<id> test ids in the same order", async () => {
		const entries: MenuEntry[] = [
			{ id: "cut", label: "Cut", onSelect: () => {} },
			{ id: "copy", label: "Copy", onSelect: () => {} },
			{ id: "destroy", label: "Destroy", danger: true, onSelect: () => {} },
		];

		// 1. Render Menu (the ⋯ dropdown menu) and open it
		await act(async () => {
			root.render(
				<Menu
					trigger={
						<button type="button" data-testid="menu-trigger">
							Open Menu
						</button>
					}
					entries={entries}
					label="Actions"
				/>,
			);
		});

		const menuTrigger = container.querySelector<HTMLButtonElement>(
			'[data-testid="menu-trigger"]',
		);
		expect(menuTrigger).not.toBeNull();

		await act(async () => {
			if (menuTrigger) openDropdownMenu(menuTrigger);
		});

		const menuItems = Array.from(
			document.querySelectorAll<HTMLElement>(
				'[role="menu"] [data-testid^="menu-"]',
			),
		)
			.map((el) => el.getAttribute("data-testid"))
			.filter((id): id is string => id !== null && !id.endsWith("-keys"));

		// Clean up Menu
		await act(async () => root.unmount());
		document.body.innerHTML = "";
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);

		// 2. Render ContextMenu and open it
		await act(async () => {
			root.render(
				<ContextMenu entries={entries} label="Actions">
					<button type="button" data-testid="context-trigger">
						Target
					</button>
				</ContextMenu>,
			);
		});

		const contextTrigger = container.querySelector<HTMLButtonElement>(
			'[data-testid="context-trigger"]',
		);
		expect(contextTrigger).not.toBeNull();
		contextTrigger?.focus();

		await act(async () => {
			contextTrigger?.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "F10",
					shiftKey: true,
					bubbles: true,
					cancelable: true,
				}),
			);
		});

		const contextItems = Array.from(
			document.querySelectorAll<HTMLElement>(
				'[role="menu"] [data-testid^="menu-"]',
			),
		)
			.map((el) => el.getAttribute("data-testid"))
			.filter((id): id is string => id !== null && !id.endsWith("-keys"));

		expect(menuItems).toEqual(["menu-cut", "menu-copy", "menu-destroy"]);
		expect(contextItems).toEqual(["menu-cut", "menu-copy", "menu-destroy"]);
		expect(menuItems).toEqual(contextItems);
	});

	it("A danger entry has data-danger and is the last item in both menus", async () => {
		const entries: MenuEntry[] = [
			{
				id: "danger-first",
				label: "Delete First",
				danger: true,
				onSelect: () => {},
			},
			{ id: "normal-a", label: "Normal A", onSelect: () => {} },
			{ id: "normal-b", label: "Normal B", onSelect: () => {} },
		];

		// Check in Menu
		await act(async () => {
			root.render(
				<Menu
					trigger={
						<button type="button" data-testid="menu-trig">
							Trigger
						</button>
					}
					entries={entries}
					label="Menu Test"
				/>,
			);
		});

		const menuTrig = container.querySelector<HTMLButtonElement>(
			'[data-testid="menu-trig"]',
		);
		expect(menuTrig).not.toBeNull();

		await act(async () => {
			if (menuTrig) openDropdownMenu(menuTrig);
		});

		const menuEls = Array.from(
			document.querySelectorAll<HTMLElement>(
				'[role="menu"] [data-testid^="menu-"]',
			),
		).filter((el) => !el.getAttribute("data-testid")?.endsWith("-keys"));

		const lastMenuItem = menuEls.at(-1);
		expect(lastMenuItem?.getAttribute("data-testid")).toBe("menu-danger-first");
		expect(lastMenuItem?.getAttribute("data-danger")).toBe("true");

		// Clean up
		await act(async () => root.unmount());
		document.body.innerHTML = "";
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);

		// Check in ContextMenu
		await act(async () => {
			root.render(
				<ContextMenu entries={entries} label="Context Test">
					<button type="button" data-testid="cm-trig">
						Trigger
					</button>
				</ContextMenu>,
			);
		});

		const cmBtn = container.querySelector<HTMLButtonElement>(
			'[data-testid="cm-trig"]',
		);
		expect(cmBtn).not.toBeNull();
		cmBtn?.focus();

		await act(async () => {
			cmBtn?.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "ContextMenu",
					shiftKey: false,
					bubbles: true,
					cancelable: true,
				}),
			);
		});

		const contextEls = Array.from(
			document.querySelectorAll<HTMLElement>(
				'[role="menu"] [data-testid^="menu-"]',
			),
		).filter((el) => !el.getAttribute("data-testid")?.endsWith("-keys"));

		const lastContextItem = contextEls.at(-1);
		expect(lastContextItem?.getAttribute("data-testid")).toBe(
			"menu-danger-first",
		);
		expect(lastContextItem?.getAttribute("data-danger")).toBe("true");
	});

	it("An entry with keys: Mod+F shows Ctrl+F in menu-<id>-keys (navigator.platform not Mac in jsdom) and has aria-keyshortcuts=Control+F", async () => {
		vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");

		const entries: MenuEntry[] = [
			{ id: "find", label: "Find", keys: "Mod+F", onSelect: () => {} },
		];

		await act(async () => {
			root.render(
				<Menu
					trigger={
						<button type="button" data-testid="mod-trig">
							Open
						</button>
					}
					entries={entries}
					label="Shortcuts"
				/>,
			);
		});

		const trig = container.querySelector<HTMLButtonElement>(
			'[data-testid="mod-trig"]',
		);
		expect(trig).not.toBeNull();

		await act(async () => {
			if (trig) openDropdownMenu(trig);
		});

		const findItem = document.querySelector<HTMLElement>(
			'[data-testid="menu-find"]',
		);
		expect(findItem).not.toBeNull();
		expect(findItem?.getAttribute("aria-keyshortcuts")).toBe("Control+F");

		const keysKbd = document.querySelector<HTMLElement>(
			'[data-testid="menu-find-keys"]',
		);
		expect(keysKbd).not.toBeNull();
		expect(keysKbd?.textContent).toBe("Ctrl+F");
	});

	it("Menu reopened with Enter while its closed content is still mounted takes focus into the menu again", async () => {
		// An exit animation keeps closed content mounted; happy-dom runs no CSS, so name one per state.
		const real = window.getComputedStyle.bind(window);
		vi.stubGlobal("getComputedStyle", (el: Element) => {
			const style = real(el as HTMLElement);
			if (el.getAttribute("role") !== "menu") return style;
			return new Proxy(style, {
				get(target, prop) {
					if (prop === "animationName")
						return el.getAttribute("data-state") === "open" ? "in" : "out";
					const v = Reflect.get(target, prop);
					return typeof v === "function" ? v.bind(target) : v;
				},
			});
		});
		const tick = () =>
			act(async () => {
				await new Promise((r) => setTimeout(r, 0));
			});
		const key = async (k: string) => {
			await act(async () => {
				document.activeElement?.dispatchEvent(
					new KeyboardEvent("keydown", {
						key: k,
						bubbles: true,
						cancelable: true,
					}),
				);
			});
			await tick();
		};
		await act(async () => {
			root.render(
				<Menu
					trigger={
						<button type="button" data-testid="reopen-trig">
							Open
						</button>
					}
					entries={[{ id: "copy", label: "Copy", onSelect: () => {} }]}
					label="Reopen"
				/>,
			);
		});
		const trigger = container.querySelector<HTMLButtonElement>(
			'[data-testid="reopen-trig"]',
		) as HTMLButtonElement;
		trigger.focus();
		const menu = () => document.querySelector<HTMLElement>('[role="menu"]');

		await key("Enter");
		expect(menu()?.contains(document.activeElement)).toBe(true);
		await key("Escape");
		expect(menu()?.getAttribute("data-state")).toBe("closed");
		expect(document.activeElement).toBe(trigger);
		await key("Enter");

		expect(menu()?.getAttribute("data-state")).toBe("open");
		expect(document.activeElement).not.toBe(trigger);
		expect(menu()?.contains(document.activeElement)).toBe(true);
	});

	it("Selecting an entry calls its onSelect once", async () => {
		const onSelectSpy = vi.fn();
		const entries: MenuEntry[] = [
			{ id: "item-click", label: "Clickable Item", onSelect: onSelectSpy },
		];

		await act(async () => {
			root.render(
				<Menu
					trigger={
						<button type="button" data-testid="select-trig">
							Open
						</button>
					}
					entries={entries}
					label="Select Test"
				/>,
			);
		});

		const trig = container.querySelector<HTMLButtonElement>(
			'[data-testid="select-trig"]',
		);
		expect(trig).not.toBeNull();

		await act(async () => {
			if (trig) openDropdownMenu(trig);
		});

		const item = document.querySelector<HTMLElement>(
			'[data-testid="menu-item-click"]',
		);
		expect(item).not.toBeNull();

		await act(async () => {
			item?.click();
		});

		expect(onSelectSpy).toHaveBeenCalledTimes(1);
	});

	it("Menu: a disabled entry shows why at its end in place of its keys; an enabled one keeps its keys", async () => {
		const entries: MenuEntry[] = [
			{ id: "pin", label: "Pin", keys: "P", onSelect: () => {} },
			{
				id: "archive",
				label: "Archive",
				keys: "E",
				disabled: true,
				why: "Stop the run first",
				onSelect: () => {},
			},
		];
		await act(async () => {
			root.render(
				<Menu
					trigger={
						<button type="button" data-testid="menu-trigger">
							More
						</button>
					}
					entries={entries}
					label="Actions"
				/>,
			);
		});
		const trigger = container.querySelector<HTMLButtonElement>(
			'[data-testid="menu-trigger"]',
		);
		await act(async () => {
			if (trigger) openDropdownMenu(trigger);
		});
		expect(
			document.querySelector('[data-testid="menu-archive-why"]')?.textContent,
		).toBe("Stop the run first");
		expect(
			document.querySelector('[data-testid="menu-archive-keys"]'),
		).toBeNull();
		expect(
			document.querySelector('[data-testid="menu-pin-keys"]')?.textContent,
		).toBe("P");
	});
});

describe("a menu row with items", () => {
	let container: HTMLDivElement;
	let root: Root;
	const picked = vi.fn();
	const self = vi.fn();

	beforeEach(async () => {
		picked.mockReset();
		self.mockReset();
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		await act(async () => {
			root.render(
				<Menu
					label="Row actions"
					trigger={<button type="button">More</button>}
					entries={[
						{
							id: "openIn",
							label: "Open in",
							onSelect: self,
							items: ["a", "b"].map((id) => ({
								id: `openIn.${id}`,
								label: id.toUpperCase(),
								onSelect: () => picked(id),
							})),
						},
						{ id: "copy", label: "Copy", onSelect: () => {} },
					]}
				/>,
			);
		});
		await act(async () => {
			const trigger = container.querySelector("button");
			trigger?.focus();
			if (trigger) openDropdownMenu(trigger);
		});
	});

	afterEach(async () => {
		await act(async () => root.unmount());
		container.remove();
		document.body.innerHTML = "";
	});

	const at = (id: string) =>
		document.body.querySelector<HTMLElement>(`[data-testid="menu-${id}"]`);
	const menus = () => document.body.querySelectorAll('[role="menu"]').length;
	const later = () =>
		act(async () => {
			await new Promise((r) => setTimeout(r, 150));
		});
	const key = async (el: Element | null, name: string) => {
		await act(async () => {
			el?.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: name,
					bubbles: true,
					cancelable: true,
				}),
			);
		});
		await later();
	};
	const openSub = async (name = "ArrowRight") => {
		await act(async () => at("openIn")?.focus());
		await key(at("openIn"), name);
	};

	it.each(["Enter", "ArrowRight"])(
		"opens its submenu on %s, on the first choice",
		async (name) => {
			expect(at("openIn.a")).toBeNull();
			await openSub(name);
			expect(menus()).toBe(2);
			expect(document.activeElement).toBe(at("openIn.a"));
			expect(self).not.toHaveBeenCalled();
		},
	);

	it("opens its submenu under the mouse", async () => {
		await act(async () => {
			at("openIn")?.dispatchEvent(
				new PointerEvent("pointermove", {
					bubbles: true,
					pointerType: "mouse",
				}),
			);
		});
		await later();
		expect(menus()).toBe(2);
		expect(at("openIn.b")?.textContent).toBe("B");
	});

	it("returns to its row on Left, the menu still open", async () => {
		await openSub();
		await key(at("openIn.a"), "ArrowLeft");
		expect(menus()).toBe(1);
		expect(document.activeElement).toBe(at("openIn"));
	});

	it.each(["Escape", "Tab"])(
		"closes all of it on %s from a choice, focus back on the trigger",
		async (name) => {
			await openSub();
			await key(at("openIn.a"), name);
			expect(menus()).toBe(0);
			expect(document.activeElement).toBe(container.querySelector("button"));
		},
	);

	it("runs a pick and closes all of it", async () => {
		await openSub();
		await act(async () => at("openIn.b")?.click());
		await later();
		expect(picked.mock.calls).toEqual([["b"]]);
		expect(self).not.toHaveBeenCalled();
		expect(menus()).toBe(0);
	});

	it("is listed by commandEntries as its choices under its name", () => {
		const run = () => {};
		const listed = commandEntries([
			{
				id: "openIn",
				label: "Open in",
				onSelect: run,
				items: [
					{ id: "openIn.vscode", label: "VS Code", onSelect: run },
					{ id: "sep", separator: true },
					{ id: "openIn.system", label: "Files", onSelect: run },
				],
			},
			{ id: "copy", label: "Copy", onSelect: run },
		]);
		expect(listed.map((e) => [e.id, e.label])).toEqual([
			["openIn.vscode", "Open in VS Code"],
			["openIn.system", "Open in Files"],
			["copy", "Copy"],
		]);
	});
});
