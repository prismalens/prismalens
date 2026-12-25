// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { NotifyPrefs } from "@prismalens/contracts";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NotifyChoicesView } from "./NotifyChoices";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Radix Select opens on a pointer event and reads pointer capture.
const domStubs: Record<string, () => unknown> = {
	hasPointerCapture: () => false,
	setPointerCapture: () => undefined,
	releasePointerCapture: () => undefined,
	scrollIntoView: () => undefined,
};
for (const [k, v] of Object.entries(domStubs)) {
	if (!(k in Element.prototype)) Object.assign(Element.prototype, { [k]: v });
}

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
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function basePrefs(overrides: Partial<NotifyPrefs> = {}): NotifyPrefs {
	return {
		mode: "notifications",
		events: { needsYou: true, finished: false, failed: true },
		when: "unfocused",
		...overrides,
	};
}

async function openSelect(testId: string): Promise<HTMLElement> {
	const trigger = container.querySelector(
		`[data-testid="${testId}"]`,
	) as HTMLElement;
	expect(trigger).not.toBeNull();
	await act(async () => {
		trigger.dispatchEvent(
			new PointerEvent("pointerdown", {
				bubbles: true,
				button: 0,
				pointerType: "mouse",
			}),
		);
	});
	return trigger;
}

async function pickOption(label: string) {
	const option = Array.from(
		document.body.querySelectorAll('[role="option"]'),
	).find((o) => o.textContent?.trim() === label) as HTMLElement | undefined;
	expect(option).not.toBeUndefined();
	await act(async () => {
		option?.dispatchEvent(
			new PointerEvent("pointerup", {
				bubbles: true,
				button: 0,
				pointerType: "mouse",
			}),
		);
		option?.click();
	});
}

describe("NotifyChoicesView", () => {
	it("replaces notify-mode and notify-when with only the Threads group select and defaults", async () => {
		await act(async () =>
			root.render(
				createElement(NotifyChoicesView, {
					prefs: basePrefs(),
					onChange: vi.fn(),
					permission: "granted",
					onAllow: vi.fn(),
				}),
			),
		);

		expect(container.querySelector('[data-testid="notify-mode"]')).toBeNull();
		expect(container.querySelector('[data-testid="notify-when"]')).toBeNull();

		expect(
			document
				.getElementById("notify-group-threads")
				?.contains(container.querySelector('[role="combobox"]')),
		).toBe(true);
		const threads = container.querySelector(
			'[data-testid="notify-threads-select"]',
		);
		expect(threads?.textContent?.trim()).toBe("In the background");
		expect(
			container.querySelector('[data-testid="notify-group-pullRequests"]'),
		).toBeNull();
		expect(
			container.querySelector('[data-testid="notify-group-projects"]'),
		).toBeNull();
		expect(
			container.querySelector('[data-testid="notify-group-app"]'),
		).toBeNull();

		expect(container.textContent).toContain("Threads");
		expect(container.textContent).not.toContain("Pull requests");
		expect(container.textContent).not.toContain("Projects and worktrees");

		await openSelect("notify-threads-select");
		const options = Array.from(
			document.body.querySelectorAll('[role="option"]'),
			(o) => o.textContent?.trim(),
		);
		expect(options).toEqual(["Off", "In the background", "Always"]);
	});

	it("preserves legacy mode off opt-out by defaulting Threads to Off", async () => {
		await act(async () =>
			root.render(
				createElement(NotifyChoicesView, {
					prefs: basePrefs({ mode: "off" }),
					onChange: vi.fn(),
					permission: "granted",
					onAllow: vi.fn(),
				}),
			),
		);

		expect(
			container
				.querySelector('[data-testid="notify-threads-select"]')
				?.textContent?.trim(),
		).toBe("Off");
		expect(
			container.querySelector('[data-testid="notify-group-pullRequests"]'),
		).toBeNull();
		expect(
			container.querySelector('[data-testid="notify-group-projects"]'),
		).toBeNull();
		expect(
			container.querySelector('[data-testid="notify-group-app"]'),
		).toBeNull();
	});

	it("toggles sound switch between notifications and both", async () => {
		const onChange = vi.fn();
		const prefs = basePrefs({ mode: "notifications" });

		await act(async () =>
			root.render(
				createElement(NotifyChoicesView, {
					prefs,
					onChange,
					permission: "granted",
					onAllow: vi.fn(),
				}),
			),
		);

		const soundSwitch = container.querySelector(
			'[data-testid="notify-sound"]',
		) as HTMLButtonElement;
		expect(soundSwitch).not.toBeNull();
		expect(soundSwitch.getAttribute("aria-checked")).toBe("false");

		await act(async () => soundSwitch.click());
		expect(onChange).toHaveBeenCalledWith({
			...prefs,
			mode: "both",
		});

		onChange.mockClear();
		const bothPrefs = basePrefs({ mode: "both" });
		await act(async () =>
			root.render(
				createElement(NotifyChoicesView, {
					prefs: bothPrefs,
					onChange,
					permission: "granted",
					onAllow: vi.fn(),
				}),
			),
		);
		expect(soundSwitch.getAttribute("aria-checked")).toBe("true");
		await act(async () => soundSwitch.click());
		expect(onChange).toHaveBeenCalledWith({
			...bothPrefs,
			mode: "notifications",
		});
	});

	it("retains unrelated preferences when editing a group", async () => {
		const onChange = vi.fn();
		const prefs = basePrefs({
			mode: "both",
			events: { needsYou: true, finished: false, failed: true },
			when: "always",
			groups: {
				threads: "background",
				pullRequests: "off",
				projects: "always",
				app: "always",
			},
		});

		await act(async () =>
			root.render(
				createElement(NotifyChoicesView, {
					prefs,
					onChange,
					permission: "granted",
					onAllow: vi.fn(),
				}),
			),
		);

		await openSelect("notify-threads-select");
		await pickOption("Always");

		expect(onChange).toHaveBeenCalledTimes(1);
		expect(onChange).toHaveBeenCalledWith({
			mode: "both",
			events: { needsYou: true, finished: false, failed: true },
			when: "always",
			groups: {
				threads: "always",
				pullRequests: "off",
				projects: "always",
				app: "always",
			},
		});
	});

	it("retains keyboard focus on the edited control after re-render", async () => {
		let current = basePrefs({
			groups: {
				threads: "background",
				pullRequests: "background",
				projects: "background",
				app: "always",
			},
		});
		const onChange = vi.fn((next: NotifyPrefs) => {
			current = next;
		});

		await act(async () =>
			root.render(
				createElement(NotifyChoicesView, {
					prefs: current,
					onChange,
					permission: "granted",
					onAllow: vi.fn(),
				}),
			),
		);

		const trigger = container.querySelector(
			'[data-testid="notify-threads-select"]',
		) as HTMLElement;
		await act(async () => trigger.focus());
		expect(document.activeElement).toBe(trigger);

		await openSelect("notify-threads-select");
		await pickOption("Always");
		await act(async () =>
			root.render(
				createElement(NotifyChoicesView, {
					prefs: current,
					onChange,
					permission: "granted",
					onAllow: vi.fn(),
				}),
			),
		);

		expect(document.activeElement).toBe(trigger);

		const soundSwitch = container.querySelector(
			'[data-testid="notify-sound"]',
		) as HTMLElement;
		await act(async () => soundSwitch.focus());
		expect(document.activeElement).toBe(soundSwitch);
		await act(async () => soundSwitch.click());
		await act(async () =>
			root.render(
				createElement(NotifyChoicesView, {
					prefs: current,
					onChange,
					permission: "granted",
					onAllow: vi.fn(),
				}),
			),
		);
		expect(document.activeElement).toBe(soundSwitch);
	});

	it.each(["default", "denied", "insecure", "unsupported"] as const)(
		"with notifications %s, the row's reason shows every line",
		async (permission) => {
			await act(async () =>
				root.render(
					createElement(NotifyChoicesView, {
						prefs: basePrefs(),
						onChange: vi.fn(),
						permission,
						onAllow: vi.fn(),
					}),
				),
			);
			const why = container.querySelector(
				'[data-testid="notify-permission-why"]',
			) as HTMLElement;
			expect(why.textContent).not.toBe("");
			expect(why.closest(".line-clamp-2")).toBeNull();
		},
	);

	it("keeps event switches, test button, and permission row with Allow action", async () => {
		const onChange = vi.fn();
		const onAllow = vi.fn();
		const prefs = basePrefs();

		await act(async () =>
			root.render(
				createElement(NotifyChoicesView, {
					prefs,
					onChange,
					permission: "default",
					onAllow,
				}),
			),
		);

		const needsYou = container.querySelector(
			'[data-testid="notify-needs-you"]',
		) as HTMLButtonElement;
		const finished = container.querySelector(
			'[data-testid="notify-finished"]',
		) as HTMLButtonElement;
		const failed = container.querySelector(
			'[data-testid="notify-failed"]',
		) as HTMLButtonElement;
		expect(needsYou).not.toBeNull();
		expect(finished).not.toBeNull();
		expect(failed).not.toBeNull();

		await act(async () => finished.click());
		expect(onChange).toHaveBeenCalledWith({
			...prefs,
			events: { ...prefs.events, finished: true },
		});

		const permRow = container.querySelector(
			'[data-testid="notify-permission"]',
		) as HTMLElement;
		expect(permRow).not.toBeNull();
		const allowBtn = Array.from(permRow.querySelectorAll("button")).find((b) =>
			/allow/i.test(b.textContent ?? ""),
		);
		expect(allowBtn).not.toBeUndefined();
		await act(async () => allowBtn?.click());
		expect(onAllow).toHaveBeenCalledTimes(1);

		const testBtn = Array.from(container.querySelectorAll("button")).find(
			(b) => b.textContent?.trim() === "Test",
		);
		expect(testBtn).not.toBeUndefined();
	});

	it("says a child thread's finish counts toward its parent", async () => {
		await act(async () =>
			root.render(
				createElement(NotifyChoicesView, {
					prefs: basePrefs(),
					onChange: vi.fn(),
					permission: "granted",
					onAllow: vi.fn(),
				}),
			),
		);
		const help = container.querySelector<HTMLElement>(
			'[aria-label="About a thread finished"]',
		);
		await act(async () => help?.click());
		await vi.waitFor(() =>
			expect(document.querySelector('[role="dialog"]')?.textContent).toBe(
				"Only threads you started or chose to watch.A child thread's finish counts toward its parent.",
			),
		);
	});

	describe("notify-test with threads off and other groups on", () => {
		async function renderTest(threads: "off" | "background") {
			const onChange = vi.fn();
			await act(async () =>
				root.render(
					createElement(NotifyChoicesView, {
						prefs: basePrefs({
							mode: "notifications",
							groups: {
								threads,
								pullRequests: "always",
								projects: "always",
								app: "always",
							},
						}),
						onChange,
						permission: "granted",
						onAllow: vi.fn(),
					}),
				),
			);
			return {
				onChange,
				button: container.querySelector(
					'[data-testid="notify-test"]',
				) as HTMLButtonElement,
			};
		}

		it("disables Test and ignores a click when Threads is Off", async () => {
			const NotificationSpy = vi.fn();
			vi.stubGlobal(
				"Notification",
				Object.assign(NotificationSpy, { permission: "granted" }),
			);

			const { button, onChange } = await renderTest("off");

			expect(button).not.toBeNull();
			expect(button.disabled).toBe(true);
			await act(async () => button.click());
			expect(NotificationSpy).not.toHaveBeenCalled();
			expect(onChange).not.toHaveBeenCalled();
		});

		it("enables Test when Threads is In the background", async () => {
			const { button } = await renderTest("background");

			expect(button).not.toBeNull();
			expect(button.disabled).toBe(false);
		});
	});
});
