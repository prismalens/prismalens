// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { runAppCommand } from "@/lib/app-commands";

const h = vi.hoisted(() => ({ navigate: vi.fn(), setTheme: vi.fn() }));

vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => h.navigate,
	Link: () => null,
}));
vi.mock("@tanstack/react-query", () => ({
	useQuery: () => ({ data: undefined }),
}));
vi.mock("@/lib/api/orpc-client", () => {
	const route = { queryOptions: () => ({}) };
	return {
		orpc: { schedules: { list: route }, threads: { searchMessages: route } },
	};
});
vi.mock("@/lib/providers/theme-provider", () => ({
	useTheme: () => ({ theme: "dark", setTheme: h.setTheme }),
}));
vi.mock("@/hooks/use-media-query", () => ({
	PHONE: "phone",
	useMediaQuery: () => false,
}));
vi.mock("@/lib/api/hooks", () => ({
	useRepositories: () => ({ data: undefined }),
}));
vi.mock("@/components/shell/ThreadMenu", () => ({
	useThreadCtx: () => ({ ctx: { facts: { is: {} } } }),
}));
vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useThreadAskState: () => ({ statusFor: (_: string, now: unknown) => now }),
	useThreadFeed: () => ({
		data: {
			pages: [
				{
					units: [
						{
							threads: [
								{ id: "t1", title: "Why the cache" },
								{ id: "t2", title: "Checkout down" },
							],
						},
					],
				},
			],
		},
	}),
	useSettleThread: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/lib/thread-rows", () => ({
	rowContext: () => null,
	rowLine: () => null,
	threadLink: (t: { id: string }) => ({ to: "/threads/$id", id: t.id }),
}));

const find = (id: string) =>
	document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const input = () => find("thread-search-input") as HTMLInputElement;
const highlighted = () =>
	document.querySelector("[cmdk-item][data-highlighted] span[dir]")
		?.textContent;
const settle = () =>
	act(async () => {
		await new Promise((done) => setTimeout(done, 20));
	});
const press = (key: string, more: KeyboardEventInit = {}) =>
	act(async () => {
		(document.activeElement ?? document.body).dispatchEvent(
			new KeyboardEvent("keydown", {
				key,
				bubbles: true,
				cancelable: true,
				...more,
			}),
		);
	});
const type = (text: string) =>
	act(async () => {
		Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set?.call(input(), text);
		input().dispatchEvent(new Event("input", { bubbles: true }));
	});

// The first import transforms the whole palette, which a loaded machine takes seconds over.
beforeAll(async () => {
	await import("./SearchDialog");
}, 60_000);

let root: Root;
let container: HTMLElement;
beforeEach(async () => {
	h.navigate.mockClear();
	h.setTheme.mockClear();
	const { SearchHost } = await import("./SearchHost");
	container = document.createElement("div");
	document.body.append(container);
	root = createRoot(container);
	await act(async () =>
		root.render(
			<SearchHost enabled>
				<textarea data-testid="box" />
			</SearchHost>,
		),
	);
	find("box")?.focus();
});
const { getAnimations } = Element.prototype;
afterEach(async () => {
	Element.prototype.getAnimations = getAnimations;
	await act(async () => root.unmount());
	container.remove();
});
/** Keeps the window's exit animation running until the returned call. */
const holdExit = () => {
	let finish = () => {};
	const animation = {
		pending: true,
		finished: new Promise<void>((done) => {
			finish = done;
		}),
		effect: { getComputedTiming: () => ({ endTime: 60_000, localTime: 0 }) },
	};
	Element.prototype.getAnimations = () => [animation as unknown as Animation];
	return () => finish();
};
const openSearch = async () => {
	await act(async () => {
		runAppCommand("search");
	});
	await vi.waitFor(async () => {
		await settle();
		expect(document.activeElement).toBe(input());
	});
};

describe("Search from the keyboard", () => {
	it("puts focus in its field, and gives it back to the box it came from on one Escape, typed words or not", async () => {
		await openSearch();
		expect(document.activeElement).toBe(input());
		await press("Escape");
		await settle();
		expect(find("thread-search")).toBeNull();
		expect(document.activeElement).toBe(find("box"));

		await openSearch();
		await type("cache");
		await press("Escape");
		await settle();
		expect(find("thread-search")).toBeNull();
		expect(document.activeElement).toBe(find("box"));

		await openSearch();
		expect(input().value).toBe("");
	});

	it("moves the highlight with Down and Up, and Enter opens that thread", async () => {
		await openSearch();
		expect(highlighted()).toBe("Why the cache");
		await press("ArrowDown");
		expect(highlighted()).toBe("Checkout down");
		await press("ArrowUp");
		expect(highlighted()).toBe("Why the cache");
		await press("ArrowDown");
		await press("Enter");
		await settle();
		expect(h.navigate.mock.calls).toEqual([[{ to: "/threads/$id", id: "t2" }]]);
		expect(find("thread-search")).toBeNull();
	});

	it("leaves Enter, Escape, Tab and Down to an input method that is composing", async () => {
		await openSearch();
		for (const key of ["Enter", "Escape", "Tab", "ArrowDown"])
			await press(key, { isComposing: true });
		await settle();
		expect(h.navigate.mock.calls).toEqual([]);
		expect(document.activeElement).toBe(input());
		expect(
			document.querySelector('[role="tab"][aria-selected="true"]')?.textContent,
		).toBe("All");
		expect(highlighted()).toBe("Why the cache");
	});

	it("steps back from a thread's actions on the first Escape and closes on the second", async () => {
		await openSearch();
		await press("Enter", { altKey: true });
		expect(input().placeholder).toBe("Actions for Why the cache");
		await press("Escape");
		expect(input().placeholder).toBe("Search threads, messages, schedules");
		expect(highlighted()).toBe("Why the cache");
		await press("Escape");
		await settle();
		expect(find("thread-search")).toBeNull();
		expect(document.activeElement).toBe(find("box"));
	});

	it("gives focus back after an action that leaves the page as it was", async () => {
		await openSearch();
		await type("theme");
		expect(highlighted()).toBe("Use the light theme");
		await press("Enter");
		await settle();
		expect(h.setTheme.mock.calls).toEqual([["light"]]);
		expect(find("thread-search")).toBeNull();
		expect(document.activeElement).toBe(find("box"));
	});

	it("leaves focus where an action put it while Search closed", async () => {
		await openSearch();
		await type("theme");
		const other = document.createElement("button");
		container.append(other);
		const finish = holdExit();
		await press("Enter");
		expect(find("thread-search")?.dataset.state).toBe("closed");
		other.focus();
		finish();
		await settle();
		expect(find("thread-search")).toBeNull();
		expect(document.activeElement).toBe(other);
	});

	it("remembers the box it came from when it is opened again while it closes after an action", async () => {
		await openSearch();
		await type("theme");
		holdExit();
		await press("Enter");
		expect(find("thread-search")?.dataset.state).toBe("closed");
		expect(document.activeElement).toBe(document.body);
		await openSearch();
		Element.prototype.getAnimations = getAnimations;
		await press("Escape");
		await settle();
		expect(find("thread-search")).toBeNull();
		expect(document.activeElement).toBe(find("box"));
	});

	it("gives focus to no earlier box when it was opened with nothing focused", async () => {
		await openSearch();
		await press("Escape");
		await settle();
		find("box")?.blur();
		await openSearch();
		await press("Escape");
		await settle();
		expect(find("thread-search")).toBeNull();
		expect(document.activeElement).toBe(document.body);
	});

	it("comes back focused and empty when it is opened again while it closes", async () => {
		await openSearch();
		await type("cache");
		holdExit();
		await press("Escape");
		await settle();
		expect(find("thread-search")?.dataset.state).toBe("closed");
		await openSearch();
		expect(document.activeElement).toBe(input());
		expect(input().value).toBe("");
	});
});

describe("Search while its code loads", () => {
	it("keeps Tab in it, closes on Escape and gives focus back without an error", async () => {
		vi.doMock("@/components/shell/SearchDialog", () => new Promise(() => {}));
		const { SearchHost } = await vi.importActual<typeof import("./SearchHost")>(
			"./SearchHost?loading",
		);
		await act(async () =>
			root.render(
				<SearchHost enabled>
					<textarea data-testid="box" />
				</SearchHost>,
			),
		);
		find("box")?.focus();
		await act(async () => {
			runAppCommand("search");
		});
		expect(find("thread-search-loading")?.textContent).toBe(
			"Search threads, messages, schedules",
		);
		const field = document.activeElement as HTMLInputElement;
		const prevented = [false, true].map(
			(shiftKey) =>
				!field.dispatchEvent(
					new KeyboardEvent("keydown", {
						key: "Tab",
						shiftKey,
						cancelable: true,
					}),
				),
		);
		expect(prevented).toEqual([true, true]);
		expect(document.activeElement).toBe(field);
		await press("Escape");
		expect(find("thread-search-loading")).toBeNull();
		expect(document.activeElement).toBe(find("box"));
	});
});
