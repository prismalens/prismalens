// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ReactNode, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Menu } from "@/components/kit/Menu";
import { renderWithApp } from "@/test/render";
import { Confirm, type ConfirmProps } from "./Confirm";

globalThis.ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
} as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};

const settle = () => act(async () => new Promise((r) => setTimeout(r, 30)));
const press = async (el: Element | null) => {
	await act(async () => (el as HTMLElement).click());
};
const byId = (id: string) =>
	document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
const dialog = () => document.querySelector<HTMLElement>("[role=alertdialog]");
const pressEscape = () =>
	act(async () => {
		document.activeElement?.dispatchEvent(
			new KeyboardEvent("keydown", {
				key: "Escape",
				bubbles: true,
				cancelable: true,
			}),
		);
	});
const scrim = () =>
	act(async () => {
		document
			.querySelector<HTMLElement>("[data-float=scrim]")
			?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
	});

function deferred() {
	let resolve!: () => void;
	let reject!: (e: Error) => void;
	const promise = new Promise<void>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

/** A real opener button, so the dialog has somewhere to return focus. */
function Host(
	props: Partial<ConfirmProps> & {
		onClosed?: () => void;
		hideOpener?: boolean;
	},
) {
	const [open, setOpen] = useState(false);
	const { onClosed, hideOpener, ...rest } = props;
	return (
		<>
			{!hideOpener && (
				<button
					type="button"
					data-testid="opener"
					onClick={() => setOpen(true)}
				>
					Open
				</button>
			)}
			<button type="button" data-testid="after">
				After
			</button>
			<Confirm
				open={open}
				onOpenChange={(next) => {
					setOpen(next);
					if (!next) onClosed?.();
				}}
				title="Remove demo-shop?"
				description="It stops."
				confirmLabel="Remove"
				onConfirm={async () => {}}
				testId="c"
				{...rest}
			/>
		</>
	);
}

function Gone() {
	const [open, setOpen] = useState(false);
	const [shown, setShown] = useState(true);
	return (
		<>
			{shown && (
				<button
					type="button"
					data-testid="opener"
					onClick={() => setOpen(true)}
				>
					Open
				</button>
			)}
			<button type="button" data-testid="off" disabled>
				Off
			</button>
			<button type="button" data-testid="next">
				Next
			</button>
			<Confirm
				open={open}
				onOpenChange={setOpen}
				title="Remove?"
				description="x"
				confirmLabel="Remove"
				onConfirm={async () => setShown(false)}
				testId="c"
			/>
		</>
	);
}

function Late() {
	const [open, setOpen] = useState(false);
	const [shown, setShown] = useState(true);
	return (
		<>
			{shown && (
				<button
					type="button"
					data-testid="opener"
					onClick={() => setOpen(true)}
				>
					Open
				</button>
			)}
			<button type="button" data-testid="next">
				Next
			</button>
			<button type="button" data-testid="drop" onClick={() => setShown(false)}>
				Drop
			</button>
			<Confirm
				open={open}
				onOpenChange={setOpen}
				title="Remove?"
				description="x"
				confirmLabel="Remove"
				onConfirm={async () => {}}
				testId="c"
			/>
		</>
	);
}

function WithMenu() {
	const [open, setOpen] = useState(false);
	return (
		<>
			<Menu
				label="Actions"
				trigger={
					<button type="button" data-testid="menu-trigger">
						More
					</button>
				}
				entries={[
					{ id: "remove", label: "Remove", onSelect: () => setOpen(true) },
				]}
			/>
			<Confirm
				open={open}
				onOpenChange={setOpen}
				title="Remove?"
				description="x"
				confirmLabel="Remove"
				onConfirm={async () => {}}
				testId="c"
			/>
		</>
	);
}

async function open(ui: ReactNode) {
	const app = await renderWithApp(ui);
	byId("opener")?.focus();
	await press(byId("opener"));
	await settle();
	return app;
}

describe("Confirm", () => {
	it("draws a danger alertdialog by default with Cancel focused @behaviour:confirm#focus-by-tone", async () => {
		await open(<Host />);
		expect(dialog()?.getAttribute("data-behaviour")).toBe("confirm");
		expect(dialog()?.getAttribute("data-tone")).toBe("danger");
		expect(document.activeElement).toBe(byId("c-cancel"));
	});

	it("focuses the main button when the tone is plain @behaviour:confirm#focus-by-tone", async () => {
		await open(<Host tone="plain" />);
		expect(dialog()?.getAttribute("data-tone")).toBe("plain");
		expect(document.activeElement).toBe(byId("c-ok"));
		expect(byId("c-ok")?.textContent).toBe("Remove");
	});

	it("closes on Escape @behaviour:confirm#dismiss", async () => {
		const onClosed = vi.fn();
		await open(<Host onClosed={onClosed} />);
		await pressEscape();
		await settle();
		expect(dialog()).toBeNull();
		expect(onClosed).toHaveBeenCalledTimes(1);
	});

	it("closes on a press on the scrim @behaviour:confirm#dismiss", async () => {
		const onClosed = vi.fn();
		await open(<Host onClosed={onClosed} />);
		await scrim();
		await settle();
		expect(dialog()).toBeNull();
		expect(onClosed).toHaveBeenCalledTimes(1);
	});

	it("closes on Cancel without running the action @behaviour:confirm#dismiss", async () => {
		const onConfirm = vi.fn(async () => {});
		await open(<Host onConfirm={onConfirm} />);
		await press(byId("c-cancel"));
		await settle();
		expect(dialog()).toBeNull();
		expect(onConfirm).not.toHaveBeenCalled();
	});

	it("stays open on Escape, the scrim and Cancel while the action works, then closes when it resolves @behaviour:confirm#held-while-working", async () => {
		const work = deferred();
		const onClosed = vi.fn();
		await open(<Host onClosed={onClosed} onConfirm={() => work.promise} />);
		await press(byId("c-ok"));
		expect(dialog()?.getAttribute("aria-busy")).toBe("true");
		await pressEscape();
		await scrim();
		await press(byId("c-cancel"));
		await settle();
		expect(dialog()).not.toBeNull();
		expect(onClosed).not.toHaveBeenCalled();
		await act(async () => work.resolve());
		await settle();
		expect(dialog()).toBeNull();
		expect(onClosed).toHaveBeenCalledTimes(1);
	});

	it("calls the action once when the main button is pressed twice while working @behaviour:confirm#held-while-working", async () => {
		const work = deferred();
		const onConfirm = vi.fn(() => work.promise);
		await open(<Host onConfirm={onConfirm} />);
		await press(byId("c-ok"));
		await press(byId("c-ok"));
		expect(onConfirm).toHaveBeenCalledTimes(1);
		await act(async () => work.resolve());
		await settle();
	});

	it("shows a rejection inside as an alert with its message, and the same button runs it again to success @behaviour:confirm#failure-inside", async () => {
		const onConfirm = vi
			.fn<() => Promise<void>>()
			.mockRejectedValueOnce(new Error("Disk is full"))
			.mockResolvedValueOnce(undefined);
		await open(<Host onConfirm={onConfirm} />);
		const ok = byId("c-ok");
		await press(ok);
		await settle();
		const alert = dialog()?.querySelector("[role=alert]");
		expect(alert?.textContent).toContain("Disk is full");
		expect(dialog()?.getAttribute("aria-busy")).toBe("false");
		expect(onConfirm).toHaveBeenCalledTimes(1);
		await press(byId("c-ok"));
		await settle();
		expect(byId("c-ok")).toBeNull();
		expect(onConfirm).toHaveBeenCalledTimes(2);
		expect(dialog()).toBeNull();
	});

	it("shows an error prop inside as an alert with its message @behaviour:confirm#failure-inside", async () => {
		await open(<Host error={new Error("Preview did not load")} />);
		expect(dialog()?.querySelector("[role=alert]")?.textContent).toContain(
			"Preview did not load",
		);
	});

	it("draws a second action between Cancel and the main button that settles like the main one @behaviour:confirm#second-action", async () => {
		const second = vi
			.fn<() => Promise<void>>()
			.mockRejectedValueOnce(new Error("Second broke"))
			.mockResolvedValueOnce(undefined);
		const onConfirm = vi.fn(async () => {});
		await open(
			<Host
				onConfirm={onConfirm}
				second={{ label: "Keep both", onConfirm: second }}
			/>,
		);
		const buttons = Array.from(
			dialog()?.querySelectorAll("button") ?? [],
			(b) => b.getAttribute("data-testid"),
		);
		expect(buttons).toEqual(["c-cancel", "c-second", "c-ok"]);
		expect(byId("c-second")?.textContent).toBe("Keep both");
		await press(byId("c-second"));
		await settle();
		expect(dialog()?.querySelector("[role=alert]")?.textContent).toContain(
			"Second broke",
		);
		await press(byId("c-second"));
		await settle();
		expect(second).toHaveBeenCalledTimes(2);
		expect(onConfirm).not.toHaveBeenCalled();
		expect(dialog()).toBeNull();
	});

	it("returns focus to the opener on close @behaviour:confirm#focus-returns", async () => {
		await open(<Host />);
		await press(byId("c-cancel"));
		await settle();
		expect(document.activeElement).toBe(byId("opener"));
	});

	it("moves focus to the next usable control when the opener is gone, skipping disabled ones @behaviour:confirm#focus-returns", async () => {
		await open(<Gone />);
		await press(byId("c-ok"));
		await settle();
		expect(byId("opener")).toBeNull();
		expect(document.activeElement).toBe(byId("next"));
	});

	it("keeps the hold when the opener is removed shortly after the close @behaviour:confirm#focus-returns", async () => {
		await open(<Late />);
		await press(byId("c-ok"));
		await settle();
		expect(document.activeElement).toBe(byId("opener"));
		await act(async () =>
			byId("drop")?.dispatchEvent(new MouseEvent("click", { bubbles: true })),
		);
		await settle();
		expect(byId("opener")).toBeNull();
		expect(document.activeElement).toBe(byId("next"));
	});

	it("returns focus to a kit Menu's trigger when opened from one of its items @behaviour:confirm#focus-returns", async () => {
		await renderWithApp(<WithMenu />);
		const trigger = byId("menu-trigger");
		trigger?.focus();
		await act(async () => {
			trigger?.dispatchEvent(
				new PointerEvent("pointerdown", {
					bubbles: true,
					cancelable: true,
					button: 0,
					ctrlKey: false,
				}),
			);
		});
		await settle();
		await press(byId("menu-remove"));
		await settle();
		expect(dialog()).not.toBeNull();
		await press(byId("c-cancel"));
		await settle();
		expect(dialog()).toBeNull();
		expect(document.activeElement).toBe(byId("menu-trigger"));
	});

	it("holds the main button until the exact confirm word is typed", async () => {
		const onConfirm = vi.fn(async () => {});
		await open(<Host confirmWord="demo-shop" onConfirm={onConfirm} />);
		const input = dialog()?.querySelector<HTMLInputElement>("input");
		expect(byId("c-ok")?.disabled).toBe(true);
		const type = async (value: string) => {
			await act(async () => {
				const set = Object.getOwnPropertyDescriptor(
					HTMLInputElement.prototype,
					"value",
				)?.set;
				set?.call(input, value);
				input?.dispatchEvent(new Event("input", { bubbles: true }));
			});
		};
		await type("demo-sho");
		expect(byId("c-ok")?.disabled).toBe(true);
		await type("Demo-shop");
		expect(byId("c-ok")?.disabled).toBe(true);
		await type("demo-shop");
		expect(byId("c-ok")?.disabled).toBe(false);
		await press(byId("c-ok"));
		await settle();
		expect(onConfirm).toHaveBeenCalledTimes(1);
	});

	it("renders a list in the body as rows inside the description", async () => {
		await open(
			<Host
				description={
					<ul>
						<li>Two runs</li>
						<li>One schedule</li>
					</ul>
				}
			/>,
		);
		const described = document.getElementById(
			dialog()?.getAttribute("aria-describedby") ?? "",
		);
		const items = Array.from(
			described?.querySelectorAll("li") ?? [],
			(li) => li.textContent,
		);
		expect(items).toEqual(["Two runs", "One schedule"]);
	});

	it("scrolls the body and keeps the title and the buttons in view", async () => {
		await open(<Host>{<p data-testid="impact">3 runs go with it</p>}</Host>);
		const region = byId("impact")?.parentElement;
		expect(region?.classList.contains("overflow-y-auto")).toBe(true);
		expect(
			region?.contains(
				document.getElementById(
					dialog()?.getAttribute("aria-describedby") ?? "",
				),
			),
		).toBe(true);
		expect(region?.querySelectorAll("h2, button").length).toBe(0);
		expect(dialog()?.classList.contains("overflow-hidden")).toBe(true);
		expect(dialog()?.classList.contains("overflow-y-auto")).toBe(false);
	});

	it("renders children in the body", async () => {
		await open(<Host>{<p data-testid="impact">3 runs go with it</p>}</Host>);
		expect(byId("impact")?.textContent).toBe("3 runs go with it");
	});
});
