// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ReactNode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContextMeter, ContextTable, MeterRing } from "./ContextMeter";

// The kit popover portals through Radix; render it in place so the content is queryable.
// The breakdown's copy chrome (59f9936d5) reaches the kit menu, which reads the rest of this module.
vi.mock("@/components/kit/Popover", async (actual) => ({
	...(await actual<typeof import("@/components/kit/Popover")>()),
	KitPopover: ({
		trigger,
		open = false,
		children,
		contentProps,
	}: {
		trigger: ReactNode;
		open?: boolean;
		children: ReactNode;
		contentProps?: Record<string, unknown>;
	}) => (
		<>
			{trigger}
			{open && (
				<div data-testid={contentProps?.["data-testid"] as string}>
					{children}
				</div>
			)}
		</>
	),
}));

vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children: ReactNode }) => children,
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function dialogName(el: Element | null): string | null {
	if (!el) return null;
	const ariaLabel = el.getAttribute("aria-label");
	if (ariaLabel) return ariaLabel;
	const labelledBy = el.getAttribute("aria-labelledby");
	if (!labelledBy) return null;
	return labelledBy
		.split(/\s+/)
		.map((id) => document.getElementById(id)?.textContent?.trim() ?? "")
		.filter(Boolean)
		.join(" ");
}

async function renderNode(node: ReactNode) {
	await act(async () => root.render(node));
	await act(async () => {
		await vi.dynamicImportSettled();
	});
}

function ControlledOpenMeter() {
	const [open, setOpen] = useState(true);
	return (
		<ContextMeter
			usage={{ used: 50_000, size: 200_000 }}
			open={open}
			onOpenChange={setOpen}
		/>
	);
}

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("MeterRing", () => {
	it.each([
		[69, "neutral"],
		[70, "warn"],
		[91, "danger"],
	] as const)(
		"MeterRing data-tone is %s for %i percent",
		async (percent, tone) => {
			await act(async () => root.render(<MeterRing percent={percent} />));
			const ring = container.querySelector(
				'[data-testid="context-meter-ring"]',
			);
			expect(ring?.getAttribute("data-tone")).toBe(tone);
		},
	);

	it("MeterRing with autoAt=85 has tone neutral at 74, warn at 75, danger at 85, and tick element present", async () => {
		await act(async () => root.render(<MeterRing percent={74} autoAt={85} />));
		let ring = container.querySelector('[data-testid="context-meter-ring"]');
		expect(ring?.getAttribute("data-tone")).toBe("neutral");
		expect(
			container.querySelector('[data-testid="context-meter-auto"]'),
		).not.toBeNull();

		await act(async () => root.render(<MeterRing percent={75} autoAt={85} />));
		ring = container.querySelector('[data-testid="context-meter-ring"]');
		expect(ring?.getAttribute("data-tone")).toBe("warn");

		await act(async () => root.render(<MeterRing percent={85} autoAt={85} />));
		ring = container.querySelector('[data-testid="context-meter-ring"]');
		expect(ring?.getAttribute("data-tone")).toBe("danger");
	});
});

describe("ContextMeter", () => {
	it("said elsewhere on screen draws no button, keeps its place and still opens", async () => {
		await renderNode(
			<ContextMeter usage={{ used: 142_000, size: 200_000 }} unseen open />,
		);
		const button = container.querySelector('[data-testid="context-meter"]');
		expect(button?.classList.contains("invisible")).toBe(true);
		expect(
			document.querySelector('[data-testid="context-meter-line"]')?.textContent,
		).toContain("142k of 200k");
	});

	it("ContextMeter with usage {used: 142000, size: 200000}, open true: the trigger reads 142k/200k (5cda95060), the dialog line is 142k of 200k (71%)", async () => {
		await renderNode(
			<ContextMeter usage={{ used: 142_000, size: 200_000 }} open={true} />,
		);
		const trigger = container.querySelector('[data-testid="context-meter"]');
		expect(trigger?.textContent).toBe("142k/200k");
		const line = document.querySelector('[data-testid="context-meter-line"]');
		expect(line?.textContent).toBe("142k of 200k (71%)");
	});

	it("Cache warm shows Cache warm", async () => {
		await renderNode(
			<ContextMeter
				usage={{ used: 50_000, size: 200_000 }}
				session={{ cache: "warm" }}
				open={true}
			/>,
		);
		const cache = document.querySelector('[data-testid="context-meter-cache"]');
		expect(cache?.textContent).toBe("Cache warm");
	});

	it("cache unknown says the cache state is not reported (#1101)", async () => {
		await renderNode(
			<ContextMeter
				usage={{ used: 50_000, size: 200_000 }}
				session={{ cache: "unknown" }}
				open={true}
			/>,
		);
		expect(
			document.querySelector('[data-testid="context-meter-cache"]')
				?.textContent,
		).toBe("Cache state not reported");
	});

	it("without compactCommand there is no context-meter-compact", async () => {
		const onCompact = vi.fn();
		await renderNode(
			<ContextMeter
				usage={{ used: 50_000, size: 200_000 }}
				session={{ cache: "unknown", compactCommand: undefined }}
				onCompact={onCompact}
				open={true}
			/>,
		);
		expect(
			document.querySelector('[data-testid="context-meter-compact"]'),
		).toBeNull();
	});

	it("with compactCommand compact and onCompact it shows", async () => {
		const onCompact = vi.fn();
		await renderNode(
			<ContextMeter
				usage={{ used: 50_000, size: 200_000 }}
				session={{ cache: "unknown", compactCommand: "compact" }}
				onCompact={onCompact}
				open={true}
			/>,
		);
		const button = document.querySelector(
			'[data-testid="context-meter-compact"]',
		);
		expect(button?.textContent).toBe("Compact");
	});

	it("without compactTakesFocus there is no context-meter-focus and clicking Compact calls onCompact with undefined", async () => {
		const onCompact = vi.fn();
		await renderNode(
			<ContextMeter
				usage={{ used: 50_000, size: 200_000 }}
				session={{ cache: "unknown", compactCommand: "compact" }}
				onCompact={onCompact}
				compactTakesFocus={false}
				open={true}
			/>,
		);
		expect(
			document.querySelector('[data-testid="context-meter-focus"]'),
		).toBeNull();
		const button = document.querySelector(
			'[data-testid="context-meter-compact"]',
		) as HTMLButtonElement;
		await act(async () => {
			button.click();
		});
		expect(onCompact).toHaveBeenCalledTimes(1);
		expect(onCompact).toHaveBeenCalledWith(undefined);
	});

	it("with compactTakesFocus, typing keep the API notes then Compact calls onCompact with keep the API notes", async () => {
		const onCompact = vi.fn();
		await renderNode(
			<ContextMeter
				usage={{ used: 50_000, size: 200_000 }}
				session={{ cache: "unknown", compactCommand: "compact" }}
				onCompact={onCompact}
				compactTakesFocus={true}
				open={true}
			/>,
		);
		const textarea = document.querySelector(
			'[data-testid="context-meter-focus"]',
		) as HTMLTextAreaElement;
		await act(async () => {
			const set = Object.getOwnPropertyDescriptor(
				HTMLTextAreaElement.prototype,
				"value",
			)?.set;
			set?.call(textarea, "keep the API notes");
			textarea.dispatchEvent(new Event("input", { bubbles: true }));
		});
		expect(textarea.value).toBe("keep the API notes");
		const button = document.querySelector(
			'[data-testid="context-meter-compact"]',
		) as HTMLButtonElement;
		await act(async () => {
			button.click();
		});
		expect(onCompact).toHaveBeenCalledTimes(1);
		expect(onCompact).toHaveBeenCalledWith("keep the API notes");
	});

	it("running disables Compact", async () => {
		const onCompact = vi.fn();
		await renderNode(
			<ContextMeter
				usage={{ used: 50_000, size: 200_000 }}
				session={{ cache: "unknown", compactCommand: "compact" }}
				onCompact={onCompact}
				running={true}
				open={true}
			/>,
		);
		const button = document.querySelector(
			'[data-testid="context-meter-compact"]',
		) as HTMLButtonElement;
		expect(button?.disabled).toBe(true);
	});

	it("ContextMeter with usage null reads 'Context' and line '<agent> does not report its context use.'", async () => {
		await renderNode(
			<ContextMeter usage={null} agent="Claude Code" open={true} />,
		);
		const trigger = container.querySelector('[data-testid="context-meter"]');
		expect(trigger?.textContent).toBe("Context");
		const line = document.querySelector('[data-testid="context-meter-line"]');
		expect(line?.textContent).toBe(
			"Claude Code does not report its context use.",
		);
	});

	it("renders auto line 'Compacts by itself at 170k (85%)' for size 200000 autoAt 85", async () => {
		await renderNode(
			<ContextMeter
				usage={{ used: 50_000, size: 200_000 }}
				autoAt={85}
				open={true}
			/>,
		);
		const autoLine = document.querySelector(
			'[data-testid="context-meter-auto-line"]',
		);
		expect(autoLine?.textContent).toBe("Compacts by itself at 170k (85%)");
	});

	it("renders a Context dialog with no popover and drills down into category items with a back button", async () => {
		const breakdown = {
			used: 142_000,
			size: 200_000,
			free: 58_000,
			rows: [
				{
					category: "messages" as const,
					tokens: 2000,
					percent: 1,
					items: [
						{
							label: "Message “Check the pool”",
							category: "messages" as const,
							tokens: 2000,
						},
					],
				},
				{
					category: "tools" as const,
					tokens: 15_000,
					percent: 8,
					items: [
						{
							label: "runbooks.md",
							category: "tools" as const,
							tokens: 12_000,
						},
						{ label: "search ×2", category: "tools" as const, tokens: 3000 },
					],
				},
			],
			largest: [
				{ label: "runbooks.md", category: "tools" as const, tokens: 12_000 },
			],
			trim: null,
		};

		await renderNode(
			<ContextMeter
				open={true}
				usage={{ used: 142_000, size: 200_000 }}
				breakdown={breakdown}
			/>,
		);

		const dialog = document.querySelector(
			'[role="dialog"][data-testid="context-meter-dialog"]',
		);
		expect(dialog).not.toBeNull();
		expect(dialogName(dialog)).toBe("Context");
		expect(
			document.querySelector('[data-testid="context-meter-popover"]'),
		).toBeNull();

		const messagesRow = document.querySelector(
			'[data-testid="context-category-messages"]',
		) as HTMLButtonElement | null;
		expect(messagesRow?.tagName).toBe("BUTTON");
		expect(messagesRow?.textContent).toContain("Your messages");
		expect(messagesRow?.textContent).toContain("2k");
		expect(messagesRow?.textContent).toContain("1%");

		const toolsRow = document.querySelector(
			'[data-testid="context-category-tools"]',
		) as HTMLButtonElement | null;
		expect(toolsRow?.tagName).toBe("BUTTON");
		expect(toolsRow?.textContent).toContain("Other tool results");
		expect(toolsRow?.textContent).toContain("15k");
		expect(toolsRow?.textContent).toContain("8%");

		await act(async () => {
			toolsRow?.click();
		});

		expect(
			document.querySelector('[data-testid="context-breakdown"]'),
		).toBeNull();
		const itemsBox = document.querySelector(
			'[data-testid="context-category-items"]',
		);
		expect(itemsBox).not.toBeNull();
		expect(itemsBox?.textContent).toContain("runbooks.md");
		expect(itemsBox?.textContent).toContain("12k");
		expect(itemsBox?.textContent).toContain("search ×2");
		expect(itemsBox?.textContent).toContain("3k");
		expect(itemsBox?.textContent).not.toContain("Message “Check the pool”");

		const backBtn = document.querySelector(
			'[data-testid="context-back"]',
		) as HTMLButtonElement | null;
		expect(backBtn?.tagName).toBe("BUTTON");

		await act(async () => {
			backBtn?.click();
		});

		expect(
			document.querySelector('[data-testid="context-breakdown"]'),
		).not.toBeNull();
		expect(
			document.querySelector('[data-testid="context-category-items"]'),
		).toBeNull();
	});

	it("resets the category drill-down when closed by the parent", async () => {
		const breakdown = {
			used: 142_000,
			size: 200_000,
			free: 58_000,
			rows: [
				{
					category: "tools" as const,
					tokens: 15_000,
					percent: 8,
					items: [
						{
							label: "runbooks.md",
							category: "tools" as const,
							tokens: 12_000,
						},
					],
				},
			],
			largest: [
				{ label: "runbooks.md", category: "tools" as const, tokens: 12_000 },
			],
			trim: null,
		};
		const usage = { used: 142_000, size: 200_000 };

		await renderNode(
			<ContextMeter open={true} usage={usage} breakdown={breakdown} />,
		);

		const toolsRow = document.querySelector(
			'[data-testid="context-category-tools"]',
		) as HTMLButtonElement | null;
		expect(toolsRow).not.toBeNull();
		await act(async () => {
			toolsRow?.click();
		});
		expect(
			document.querySelector('[data-testid="context-category-items"]'),
		).not.toBeNull();

		await renderNode(
			<ContextMeter open={false} usage={usage} breakdown={breakdown} />,
		);
		await renderNode(
			<ContextMeter open={true} usage={usage} breakdown={breakdown} />,
		);

		expect(
			document.querySelector('[data-testid="context-breakdown"]'),
		).not.toBeNull();
		expect(
			document.querySelector('[data-testid="context-category-items"]'),
		).toBeNull();
	});

	it("restores focus to the previously focused textarea rather than the context-meter button when closed", async () => {
		const textarea = document.createElement("textarea");
		document.body.appendChild(textarea);
		textarea.focus();
		expect(document.activeElement).toBe(textarea);

		try {
			await renderNode(<ControlledOpenMeter />);
			const dialog = document.querySelector(
				'[role="dialog"][data-testid="context-meter-dialog"]',
			);
			expect(dialog).not.toBeNull();
			const closeButton = Array.from(
				dialog?.querySelectorAll("button") ?? [],
			).find((b) => b.textContent?.trim() === "Close");
			expect(closeButton).not.toBeUndefined();
			await act(async () => {
				closeButton?.click();
			});
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 0));
			});
			expect(
				document.querySelector('[data-testid="context-meter-dialog"]'),
			).toBeNull();
			expect(document.activeElement).toBe(textarea);
		} finally {
			textarea.remove();
		}
	});
});

describe("ContextTable (#1101)", () => {
	it("ContextTable renders a row per category and Largest items", async () => {
		const breakdown = {
			used: 120_000,
			size: 200_000,
			free: 80_000,
			rows: [
				{
					category: "messages" as const,
					tokens: 2000,
					percent: 1,
					items: [
						{
							label: "Message “Check the pool”",
							category: "messages" as const,
							tokens: 2000,
						},
					],
				},
				{
					category: "tools" as const,
					tokens: 10_000,
					percent: 5,
					items: [
						{ label: "runbooks.md", category: "tools" as const, tokens: 6000 },
					],
				},
			],
			largest: [
				{ label: "runbooks.md", category: "tools" as const, tokens: 6000 },
			],
			trim: null,
		};

		await act(async () => {
			root.render(<ContextTable breakdown={breakdown} />);
		});

		const table = container.querySelector('[data-testid="context-breakdown"]');
		expect(table).not.toBeNull();
		const messagesRow = container.querySelector('tr[data-category="messages"]');
		expect(messagesRow?.textContent).toContain("Your messages");
		expect(messagesRow?.textContent).toContain("2k");
		expect(messagesRow?.textContent).toContain("1%");

		const toolsRow = container.querySelector('tr[data-category="tools"]');
		expect(toolsRow?.textContent).toContain("Other tool results");
		expect(toolsRow?.textContent).toContain("10k");
		expect(toolsRow?.textContent).toContain("5%");

		const largest = container.querySelector('[data-testid="context-largest"]');
		expect(largest?.textContent).toContain("Largest items");
		expect(largest?.textContent).toContain("runbooks.md");
		expect(largest?.textContent).toContain("6k");
	});
});
