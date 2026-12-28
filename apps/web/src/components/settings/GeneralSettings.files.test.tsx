// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GeneralSettings } from "./GeneralSettings";

const updateSpy = vi.fn();
const VSCODE = {
	id: "vscode",
	label: "VS Code",
	kind: "editor",
	command: "code",
};
let mockEditors: (typeof VSCODE)[] = [VSCODE];
let mockSettings: { prStatus: boolean; editor: string } = {
	prStatus: true,
	editor: "system",
};
const mockOperator = { managesPairing: true };
let mockImportAvailable = false;
let mockDesktopBridge: {
	keepAwake?: (enabled?: boolean) => Promise<boolean | null>;
} | null = null;

vi.mock("@/lib/desktop", () => ({
	desktopBridge: () => mockDesktopBridge,
}));

vi.mock("@/lib/api/hooks/use-project-import", () => ({
	useImportAvailability: () => ({
		data: { available: mockImportAvailable, dismissed: true, agents: [] },
	}),
}));

vi.mock("@tanstack/react-router", () => ({
	Link: ({
		to,
		children,
		...rest
	}: {
		to: string;
		children?: React.ReactNode;
	}) => (
		<a href={to} {...rest}>
			{children}
		</a>
	),
}));

vi.mock("@/lib/api/hooks/use-app-settings-orpc", () => ({
	useEditors: () => ({ data: { editors: mockEditors } }),
	useThreadContextSettings: () => ({ data: mockSettings }),
	useUpdateThreadContextSettings: () => ({
		mutate: updateSpy,
		isPending: false,
	}),
}));

vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useThreadSettings: () => ({
		data: { settleAfterDays: 7 },
		isPending: false,
	}),
	useUpdateThreadSettings: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@/hooks/use-layout-prefs", () => ({
	useLayoutPrefs: () => ({
		sidebarRest: "full",
		setSidebarRest: vi.fn(),
	}),
}));

vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => mockOperator,
}));

vi.mock("@/components/ui/select", async () => {
	const ReactModule = await import("react");
	const Ctx = ReactModule.createContext<{
		value?: string;
		onValueChange?: (v: string) => void;
		disabled?: boolean;
		labels: Map<string, React.ReactNode>;
	}>({ labels: new Map() });

	function collectLabels(
		children: React.ReactNode,
		map: Map<string, React.ReactNode>,
	) {
		ReactModule.Children.forEach(children, (child) => {
			if (!ReactModule.isValidElement(child)) return;
			const props = child.props as {
				value?: unknown;
				children?: React.ReactNode;
			};
			if (props?.value !== undefined && props?.children !== undefined) {
				map.set(String(props.value), props.children);
			}
			if (props?.children) {
				collectLabels(props.children, map);
			}
		});
	}

	return {
		Select: ({
			value,
			onValueChange,
			disabled,
			children,
		}: {
			value?: string;
			onValueChange?: (v: string) => void;
			disabled?: boolean;
			children: React.ReactNode;
		}) => {
			const labels = new Map<string, React.ReactNode>();
			collectLabels(children, labels);
			return (
				<Ctx.Provider value={{ value, onValueChange, disabled, labels }}>
					<div data-testid="select-root" data-value={value}>
						{children}
					</div>
				</Ctx.Provider>
			);
		},
		SelectTrigger: ({
			children,
			className,
			"data-testid": testId,
		}: {
			children?: React.ReactNode;
			className?: string;
			"data-testid"?: string;
		}) => {
			const ctx = ReactModule.useContext(Ctx);
			return (
				<button
					type="button"
					data-testid={testId}
					className={className}
					disabled={ctx.disabled}
				>
					{children}
				</button>
			);
		},
		SelectValue: () => {
			const ctx = ReactModule.useContext(Ctx);
			const label =
				ctx.value != null ? ctx.labels.get(String(ctx.value)) : undefined;
			return <span>{label ?? ctx.value ?? ""}</span>;
		},
		SelectContent: ({ children }: { children: React.ReactNode }) => (
			<div>{children}</div>
		),
		SelectItem: ({
			value,
			children,
		}: {
			value: string;
			children: React.ReactNode;
		}) => {
			const ctx = ReactModule.useContext(Ctx);
			return (
				<button
					type="button"
					data-value={value}
					disabled={ctx.disabled}
					onClick={() => ctx.onValueChange?.(value)}
				>
					{children}
				</button>
			);
		},
	};
});

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	updateSpy.mockClear();
	mockEditors = [VSCODE];
	mockSettings = { prStatus: true, editor: "system" };
	mockOperator.managesPairing = true;
	mockImportAvailable = false;
	mockDesktopBridge = null;
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("GeneralSettings (FilesGroup)", () => {
	it("shows System default in Open files in and calls mutate when choosing an available editor", async () => {
		await act(async () => {
			root.render(<GeneralSettings />);
		});

		const trigger = container.querySelector('[data-testid="general-editor"]');
		expect(trigger?.textContent).toContain("System default");

		const option = container.querySelector<HTMLButtonElement>(
			'button[data-value="vscode"]',
		);
		await act(async () => {
			option?.click();
		});
		expect(updateSpy).toHaveBeenCalledWith({ editor: "vscode" });
	});

	it("offers the editors only, never a terminal", async () => {
		mockEditors = [
			VSCODE,
			{ id: "git-bash", label: "Git Bash", kind: "terminal", command: "gb" },
		];

		await act(async () => {
			root.render(<GeneralSettings />);
		});

		const trigger = container.querySelector('[data-testid="general-editor"]');
		const offered = [
			...(trigger
				?.closest('[data-testid="select-root"]')
				?.querySelectorAll("button[data-value]") ?? []),
		].map((o) => o.getAttribute("data-value"));
		expect(offered).toEqual(["system", "vscode"]);
	});

	it("lists missing editor with not found suffix when saved editor is not on PATH", async () => {
		mockSettings = { prStatus: true, editor: "zed" };
		mockEditors = [];

		await act(async () => {
			root.render(<GeneralSettings />);
		});

		const trigger = container.querySelector('[data-testid="general-editor"]');
		expect(trigger?.textContent).toContain("zed (not found)");

		const option = container.querySelector<HTMLButtonElement>(
			'button[data-value="zed"]',
		);
		expect(option?.textContent).toBe("zed (not found)");
	});
});

describe("GeneralSettings (Projects group, #1239 (e))", () => {
	it("draws no Projects group or welcome link where import is available: Add project reopens import", async () => {
		mockImportAvailable = true;
		await act(async () => {
			root.render(<GeneralSettings />);
		});
		expect([
			container.querySelector('[data-testid="general-projects"]'),
			container.querySelector('a[href="/welcome"]'),
		]).toEqual([null, null]);
	});
});

async function flushMicrotasks() {
	await act(async () => {
		await Promise.resolve();
		await Promise.resolve();
	});
}

function findKeepAwakeRow() {
	return container.querySelector(
		'#general-keep-awake-row, [data-testid="general-keep-awake-row"]',
	);
}

describe("GeneralSettings (Keep awake)", () => {
	it("hides the keep awake row in a browser without desktopBridge", async () => {
		mockDesktopBridge = null;
		await act(async () => {
			root.render(<GeneralSettings />);
		});
		await flushMicrotasks();

		expect(findKeepAwakeRow()).toBeNull();
		expect(container.textContent).not.toContain(
			"Keep the computer awake while agents work",
		);
	});

	it("hides the keep awake row on an older desktop without keepAwake on the bridge", async () => {
		mockDesktopBridge = {};
		await act(async () => {
			root.render(<GeneralSettings />);
		});
		await flushMicrotasks();

		expect(findKeepAwakeRow()).toBeNull();
		expect(container.textContent).not.toContain(
			"Keep the computer awake while agents work",
		);
	});

	it("reads saved keepAwake state on mount and toggles via Radix Switch on Electron", async () => {
		let saved = false;
		const keepAwake = vi.fn(async (enabled?: boolean) => {
			if (enabled !== undefined) saved = enabled;
			return saved;
		});
		mockDesktopBridge = { keepAwake };

		await act(async () => {
			root.render(<GeneralSettings />);
		});
		await flushMicrotasks();

		expect(keepAwake).toHaveBeenCalledWith();
		const row = findKeepAwakeRow();
		expect(row?.textContent).toContain(
			"Keep the computer awake while agents work",
		);

		const toggle = row?.querySelector<HTMLButtonElement>('[role="switch"]');
		expect(toggle?.tagName).toBe("BUTTON");
		expect(toggle?.getAttribute("aria-checked")).toBe("false");
		expect(toggle?.getAttribute("data-state")).toBe("unchecked");

		await act(async () => {
			toggle?.click();
		});
		await flushMicrotasks();

		expect(keepAwake).toHaveBeenCalledWith(true);
		expect(toggle?.getAttribute("aria-checked")).toBe("true");
		expect(toggle?.getAttribute("data-state")).toBe("checked");

		await act(async () => {
			toggle?.click();
		});
		await flushMicrotasks();

		expect(keepAwake).toHaveBeenCalledWith(false);
		expect(toggle?.getAttribute("aria-checked")).toBe("false");
		expect(toggle?.getAttribute("data-state")).toBe("unchecked");
	});

	it("shows an unavailable explanation and no enabled switch when keepAwake returns null", async () => {
		const keepAwake = vi.fn(async () => null);
		mockDesktopBridge = { keepAwake };

		await act(async () => {
			root.render(<GeneralSettings />);
		});
		await flushMicrotasks();

		const row = findKeepAwakeRow();
		expect(row?.textContent).toContain(
			"Keep the computer awake while agents work",
		);
		expect(row?.textContent?.trim()).not.toBe(
			"Keep the computer awake while agents work",
		);
		const enabledSwitch = row?.querySelector(
			'[role="switch"]:not([disabled]):not([aria-disabled="true"])',
		);
		expect(enabledSwitch ?? null).toBeNull();
	});

	it("retains the previous choice when keepAwake fails to persist", async () => {
		const keepAwake = vi
			.fn<(enabled?: boolean) => Promise<boolean | null>>()
			.mockResolvedValueOnce(true)
			.mockRejectedValueOnce(new Error("ipc failed"));
		mockDesktopBridge = { keepAwake };

		await act(async () => {
			root.render(<GeneralSettings />);
		});
		await flushMicrotasks();

		const row = findKeepAwakeRow();
		const toggle = row?.querySelector<HTMLButtonElement>('[role="switch"]');
		expect(toggle?.getAttribute("aria-checked")).toBe("true");

		await act(async () => {
			toggle?.click();
		});
		await flushMicrotasks();

		expect(keepAwake).toHaveBeenCalledWith(false);
		expect(toggle?.getAttribute("aria-checked")).toBe("true");
		expect(toggle?.getAttribute("data-state")).toBe("checked");
	});
});
