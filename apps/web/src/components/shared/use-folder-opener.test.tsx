// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppChoice, FolderOpener } from "@/components/kit/folder-opener";
import { sendFeedbackTo } from "@/lib/feedback";
import { type RenderedApp, renderWithApp } from "@/test/render";
import { OpenFolder } from "./OpenFolder";
import { type OpensFolder, useFolderOpener } from "./use-folder-opener";

const h = vi.hoisted(() => ({
	update: vi.fn(),
	editors: vi.fn(),
	settings: vi.fn(),
}));

vi.mock("@/lib/api/orpc-client", () => ({
	orpc: {
		settings: {
			editors: {
				list: {
					queryOptions: () => ({
						queryKey: ["editors"],
						queryFn: () => h.editors(),
					}),
				},
			},
			threadContext: {
				get: {
					queryKey: () => ["threadContext"],
					queryOptions: () => ({
						queryKey: ["threadContext"],
						queryFn: () => h.settings(),
					}),
				},
				update: { call: h.update },
			},
		},
	},
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function Harness({
	at,
	result,
}: {
	at: OpensFolder | null;
	result: { current: FolderOpener | undefined };
}) {
	result.current = useFolderOpener(at);
	return null;
}

function mount(
	open: (app?: AppChoice) => void,
	over: Partial<OpensFolder> | null = {},
) {
	const result = { current: undefined as FolderOpener | undefined };
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	const at = over && { os: "linux" as const, owner: true, open, ...over };
	let app: RenderedApp | undefined;
	return {
		result,
		client,
		render: async () => {
			const ui = <Harness at={at} result={result} />;
			if (app) await app.rerender(ui);
			else app = await renderWithApp(ui, { queryClient: client });
		},
	};
}

const defer = () => {
	let resolve!: (v: unknown) => void;
	let reject!: (e: unknown) => void;
	const promise = new Promise((a, b) => {
		resolve = a;
		reject = b;
	});
	return { promise, resolve, reject };
};

/** Lets both reads land and the hook re-render with them. */
const settle = () =>
	act(async () => {
		await new Promise((r) => setTimeout(r, 25));
	});

beforeEach(() => {
	h.update.mockReset();
	h.editors.mockReset().mockResolvedValue({
		editors: [
			{ id: "vscode", label: "VS Code", kind: "editor" },
			{ id: "cursor", label: "Cursor", kind: "editor" },
			{ id: "git-bash", label: "Git Bash", kind: "terminal" },
		],
	});
	h.settings.mockReset().mockResolvedValue({ editor: "system", keep: 1 });
});

describe("useFolderOpener default saves (#1176)", () => {
	it("lets the latest pick win when an earlier save fails while a later one is queued", async () => {
		const first = defer();
		const second = defer();
		const third = defer();
		h.update
			.mockReturnValueOnce(first.promise)
			.mockReturnValueOnce(second.promise)
			.mockReturnValueOnce(third.promise);
		const { result, render } = mount(vi.fn());
		await render();
		await settle();

		await act(async () => {
			result.current?.openIn("vscode");
			result.current?.openIn("cursor");
		});
		await act(async () => {
			first.reject(new Error("save failed"));
		});
		// Back to the saved default while the Cursor save is still queued or in flight.
		await act(async () => {
			result.current?.openIn("system");
		});
		await act(async () => {
			second.resolve({ editor: "cursor", keep: 1 });
			third.resolve({ editor: "system", keep: 1 });
		});

		expect(h.update.mock.calls.map(([body]) => body.editor)).toEqual([
			"vscode",
			"cursor",
			"system",
		]);
	});
});

describe("useFolderOpener saves read the cache (#1176)", () => {
	it("sends the settings as the cache holds them when the save goes out", async () => {
		const first = defer();
		h.update
			.mockReturnValueOnce(first.promise)
			.mockResolvedValue({ editor: "cursor", keep: 2 });
		const { result, render } = mount(vi.fn());
		await render();
		await settle();

		await act(async () => {
			result.current?.openIn("vscode");
			result.current?.openIn("cursor");
		});
		await act(async () => {
			first.resolve({ editor: "vscode", keep: 2 });
		});
		await settle();

		// `keep` changed after the second pick was made; the second save carries it.
		expect(h.update.mock.calls[1]?.[0]).toEqual({ editor: "cursor", keep: 2 });
	});

	it("lets a completed pick be made again once the default was changed elsewhere", async () => {
		h.update.mockImplementation(async (body) => body);
		const { result, client, render } = mount(vi.fn());
		await render();
		await settle();

		await act(async () => {
			result.current?.openIn("vscode");
		});
		await settle();
		// Another tab sets Cursor; the refreshed default reaches this one.
		await act(async () => {
			client.setQueryData(["threadContext"], { editor: "cursor", keep: 1 });
		});
		await settle();
		await act(async () => {
			result.current?.openIn("vscode");
		});
		await settle();

		expect(h.update.mock.calls.map(([body]) => body.editor)).toEqual([
			"vscode",
			"vscode",
		]);
	});
});

describe("useFolderOpener's Open folder (#1176)", () => {
	it("lets the host pick its saved default while a read is pending", async () => {
		h.settings.mockReturnValue(new Promise(() => {}));
		const open = vi.fn<(app?: AppChoice) => void>();
		const { result, render } = mount(open);
		await render();
		result.current?.open();
		expect(open).toHaveBeenCalledExactlyOnceWith(undefined);
	});

	it("lets the host pick its saved default when a read failed, not the file manager", async () => {
		h.settings.mockRejectedValue(new Error("no settings"));
		const open = vi.fn<(app?: AppChoice) => void>();
		const { result, render } = mount(open);
		await render();
		await settle();
		result.current?.open();
		expect(open).toHaveBeenCalledExactlyOnceWith(undefined);
	});

	it("falls back to the file manager once both reads finish and the saved editor is gone", async () => {
		h.settings.mockResolvedValue({ editor: "zed" });
		const open = vi.fn<(app?: AppChoice) => void>();
		const { result, render } = mount(open);
		await render();
		await settle();
		result.current?.open();
		expect(open).toHaveBeenCalledWith("system");
	});
});

describe("useFolderOpener's apps and picks", () => {
	const saves = () => h.update.mock.calls.map(([body]) => body.editor);
	const ready = async (
		over: Partial<OpensFolder> = {},
		saved: Record<string, unknown> = { editor: "system", keep: 1 },
	) => {
		h.settings.mockResolvedValue(saved);
		h.update.mockImplementation(async (body) => body);
		const open = vi.fn<(app?: AppChoice) => void>();
		const m = mount(open, over);
		await m.render();
		await settle();
		return { ...m, open };
	};
	const pick = async (
		m: { result: { current: FolderOpener | undefined } },
		app: AppChoice,
	) => {
		await act(async () => {
			m.result.current?.openIn(app);
		});
		await settle();
	};

	it("gives nothing, and reads nothing, where the folder can't open here", async () => {
		const m = mount(vi.fn(), null);
		await m.render();
		await settle();
		expect(m.result.current).toBeUndefined();
		expect(h.editors).not.toHaveBeenCalled();
		expect(h.settings).not.toHaveBeenCalled();
	});

	it.each([
		["windows", "File Explorer"],
		["macos", "Finder"],
		["linux", "Files"],
		["other", "Files"],
	] as const)(
		"lists the apps found on %s, then the file manager as %s",
		async (os, files) => {
			const m = await ready({ os });
			expect(m.result.current?.apps).toEqual([
				{ id: "vscode", label: "VS Code" },
				{ id: "cursor", label: "Cursor" },
				{ id: "git-bash", label: "Git Bash" },
				{ id: "system", label: files },
			]);
		},
	);

	it("passes on the terminal, and that this is not the owner", async () => {
		const terminal = vi.fn();
		const m = await ready({ terminal, owner: false });
		expect(m.result.current?.terminal).toBe(terminal);
		expect(m.result.current?.owner).toBe(false);
	});

	it("opens the saved editor from Open folder", async () => {
		const m = await ready({}, { editor: "cursor", keep: 1 });
		expect(m.result.current?.current).toBe("cursor");
		m.result.current?.open();
		expect(m.open).toHaveBeenCalledExactlyOnceWith("cursor");
	});

	it("opens an owner's editor and saves it as the default", async () => {
		const m = await ready();
		await pick(m, "vscode");
		expect(m.open).toHaveBeenCalledExactlyOnceWith("vscode");
		expect(h.update.mock.calls.map(([body]) => body)).toEqual([
			{ editor: "vscode", keep: 1 },
		]);
		expect(m.result.current?.current).toBe("vscode");
	});

	it("saves the file manager as the default when an owner picks it", async () => {
		const m = await ready({}, { editor: "vscode", keep: 1 });
		await pick(m, "system");
		expect(m.open).toHaveBeenCalledExactlyOnceWith("system");
		expect(saves()).toEqual(["system"]);
	});

	it("opens a terminal app and never makes it the default", async () => {
		const m = await ready({}, { editor: "vscode", keep: 1 });
		await pick(m, "git-bash");
		expect(m.open).toHaveBeenCalledExactlyOnceWith("git-bash");
		expect(saves()).toEqual([]);
		expect(m.result.current?.current).toBe("vscode");
	});

	it("opens another device's pick without saving it", async () => {
		const m = await ready({ owner: false });
		await pick(m, "vscode");
		expect(m.open).toHaveBeenCalledExactlyOnceWith("vscode");
		expect(saves()).toEqual([]);
	});

	it("keeps the saved default and says so when the save fails", async () => {
		const said: string[] = [];
		sendFeedbackTo(({ onOpenChange: _, ...t }) => {
			said.push(String(t.title));
			return { id: "t", dismiss: () => {}, update: () => {} };
		});
		const m = await ready();
		h.update.mockRejectedValue(new Error("disk full"));
		await pick(m, "vscode");
		expect(m.result.current?.current).toBe("system");
		expect(said).toEqual(["The default did not change"]);
		// The failed pick is dropped, so it can be made again.
		await pick(m, "vscode");
		expect(saves()).toEqual(["vscode", "vscode"]);
	});
});

describe("the folder button names no provisional default (#1176)", () => {
	const folderButton = (c: HTMLElement) =>
		c.querySelector<HTMLButtonElement>('[data-testid="details-open-folder"]');

	function Split() {
		const folder = useFolderOpener({ os: "linux", owner: true, open: vi.fn() });
		return folder ? <OpenFolder folder={folder} /> : null;
	}

	async function renderSplit() {
		const { container } = await renderWithApp(<Split />);
		return container;
	}

	/** What the folder button's hint says once a pointer rests on it. */
	const hinted = async (button: HTMLButtonElement | null) => {
		await act(async () => {
			button?.dispatchEvent(
				new PointerEvent("pointermove", {
					bubbles: true,
					pointerType: "mouse",
				}),
			);
			await new Promise((r) => setTimeout(r, 450));
		});
		return document.querySelector('[data-testid="hint"]')?.textContent;
	};

	it("explains a pending read in the button's hint", async () => {
		h.settings.mockReturnValue(new Promise(() => {}));
		const container = await renderSplit();
		expect(await hinted(folderButton(container))).toBe("Reading editors");
	});

	it("explains a failed read in the button's hint", async () => {
		h.editors.mockRejectedValue(new Error("no editors"));
		const container = await renderSplit();
		await settle();
		expect(await hinted(folderButton(container))).toBe(
			"Editors unavailable; saved default opens",
		);
	});

	it("keeps the button's element when the read lands", async () => {
		const read = defer();
		h.settings.mockReturnValue(read.promise);
		const container = await renderSplit();
		const before = folderButton(container);
		expect(before?.getAttribute("data-read")).toBe("loading");
		await act(async () => {
			read.resolve({ editor: "vscode", keep: 1 });
		});
		await settle();
		expect(folderButton(container)?.getAttribute("aria-label")).toBe(
			"Open in VS Code",
		);
		expect(folderButton(container)).toBe(before);
		expect(before?.isConnected).toBe(true);
	});

	it("says 'Open folder', not Files, while a read is pending", async () => {
		h.settings.mockReturnValue(new Promise(() => {}));
		const container = await renderSplit();
		expect(folderButton(container)?.getAttribute("aria-label")).toBe(
			"Open folder",
		);
		// The button shows it is still reading, with no editor named.
		expect(folderButton(container)?.getAttribute("data-read")).toBe("loading");
		expect(folderButton(container)?.getAttribute("aria-busy")).toBe("true");
	});

	it("says 'Open folder', not Files, when a read failed", async () => {
		h.editors.mockRejectedValue(new Error("no editors"));
		const container = await renderSplit();
		await settle();
		expect(folderButton(container)?.getAttribute("aria-label")).toBe(
			"Open folder",
		);
		expect(folderButton(container)?.getAttribute("data-read")).toBe("failed");
		expect(folderButton(container)?.getAttribute("aria-busy")).toBe("false");
	});

	it("shows the failed state when only the saved default could not be read", async () => {
		h.settings.mockRejectedValue(new Error("no settings"));
		const container = await renderSplit();
		await settle();
		expect(folderButton(container)?.getAttribute("data-read")).toBe("failed");
	});

	it("names the saved editor once both reads land", async () => {
		h.settings.mockResolvedValue({ editor: "vscode" });
		const container = await renderSplit();
		await settle();
		expect(folderButton(container)?.getAttribute("aria-label")).toBe(
			"Open in VS Code",
		);
		expect(folderButton(container)?.hasAttribute("data-read")).toBe(false);
	});

	it("opens the list of apps while the saved default is still read", async () => {
		h.settings.mockReturnValue(new Promise(() => {}));
		const container = await renderSplit();
		const button = container.querySelector<HTMLButtonElement>(
			'[data-testid="details-open-with"]',
		);
		expect(button?.getAttribute("aria-haspopup")).toBe("menu");
		await act(async () => {
			button?.dispatchEvent(
				new PointerEvent("pointerdown", {
					bubbles: true,
					button: 0,
					ctrlKey: false,
				}),
			);
		});
		await settle();
		expect(button?.getAttribute("aria-expanded")).toBe("true");
	});
});
