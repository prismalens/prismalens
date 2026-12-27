// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as PopoverPrimitive from "@radix-ui/react-popover";
import { act, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import {
	Toast,
	ToastProvider,
	ToastTitle,
	ToastViewport,
} from "@/components/ui/toast";
import { Menu } from "./Menu";
import { Picker, type PickerOption } from "./Picker";
import { KitPopover } from "./Popover";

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

/** Radix moves focus on a zero-delay timer after a layer opens or closes. */
const settle = () =>
	act(async () => {
		await new Promise((r) => setTimeout(r, 0));
	});

const find = (selector: string) => {
	const el = document.querySelector<HTMLElement>(selector);
	if (!el) throw new Error(`not rendered: ${selector}`);
	return el;
};

const popup = () => document.querySelector('[data-float="pop"]');
const menu = () => document.querySelector('[role="menu"]');
const toast = () => document.querySelector('[data-float="toast"]');

async function pressEscape(init: KeyboardEventInit = {}) {
	const event = new KeyboardEvent("keydown", {
		key: "Escape",
		bubbles: true,
		cancelable: true,
		...init,
	});
	await act(async () => {
		document.activeElement?.dispatchEvent(event);
	});
	await settle();
	return event;
}

function LateToast({ onOpenChange }: { onOpenChange?: (o: boolean) => void }) {
	return (
		<ToastProvider duration={Number.POSITIVE_INFINITY}>
			<Toast defaultOpen onOpenChange={onOpenChange}>
				<ToastTitle>Copied</ToastTitle>
			</Toast>
			<ToastViewport />
		</ToastProvider>
	);
}

/** Takes no focus, so the popup under test keeps it while this is the newest layer. */
function LatePopover() {
	return (
		<PopoverPrimitive.Root defaultOpen>
			<PopoverPrimitive.Anchor />
			<PopoverPrimitive.Portal>
				<PopoverPrimitive.Content
					data-testid="late-popover"
					onOpenAutoFocus={(e) => e.preventDefault()}
				>
					Later
				</PopoverPrimitive.Content>
			</PopoverPrimitive.Portal>
		</PopoverPrimitive.Root>
	);
}

/** Renders `subject`, then lets `later` mount after it opened, so `later` is the newest layer. */
async function openThenMount(
	subject: ReactNode,
	open: () => Promise<void>,
	later: ReactNode,
) {
	await act(async () => root.render(<div>{subject}</div>));
	await open();
	await settle();
	await act(async () =>
		root.render(
			<div>
				{subject}
				{later}
			</div>,
		),
	);
	await settle();
}

const popover = (
	<KitPopover
		family="card"
		label="Details"
		trigger={
			<button type="button" data-testid="trigger">
				Open
			</button>
		}
	>
		<input data-testid="field" />
	</KitPopover>
);

async function openPopover() {
	await act(async () => find('[data-testid="trigger"]').click());
	await settle();
	await act(async () => find('[data-testid="field"]').focus());
}

const kitMenu = (
	<Menu
		label="Actions"
		trigger={
			<button type="button" data-testid="trigger">
				Actions
			</button>
		}
		entries={[{ id: "copy", label: "Copy", onSelect: () => {} }]}
	/>
);

async function openMenu() {
	await act(async () => {
		find('[data-testid="trigger"]').dispatchEvent(
			new PointerEvent("pointerdown", {
				bubbles: true,
				cancelable: true,
				button: 0,
				ctrlKey: false,
			}),
		);
	});
	await settle();
	await act(async () => find('[data-testid="menu-copy"]').focus());
}

const LATER_LAYERS = [
	["a toast", <LateToast key="t" />, '[data-float="toast"]'],
	["another popover", <LatePopover key="p" />, '[data-testid="late-popover"]'],
] as const;

describe("Escape with several dismissable layers", () => {
	it("KitPopover with no other layer closes on Escape and returns focus to its trigger", async () => {
		await openThenMount(popover, openPopover, null);
		expect(document.activeElement).toBe(find('[data-testid="field"]'));

		await pressEscape();

		expect(popup()).toBeNull();
		expect(document.activeElement).toBe(find('[data-testid="trigger"]'));
	});

	it("KitPopover closes on Escape when focus is on its trigger, outside the content", async () => {
		await openThenMount(popover, openPopover, null);
		await act(async () => find('[data-testid="trigger"]').focus());
		await settle();
		expect(document.activeElement).toBe(find('[data-testid="trigger"]'));
		expect(popup()?.getAttribute("aria-label")).toBe("Details");

		await pressEscape();

		expect(popup()).toBeNull();
		expect(document.activeElement).toBe(find('[data-testid="trigger"]'));
	});

	it.each(LATER_LAYERS)(
		"KitPopover holding focus closes on Escape when %s mounted after it",
		async (_name, later, selector) => {
			await openThenMount(popover, openPopover, later);
			expect(document.querySelectorAll(selector)).toHaveLength(1);
			expect(document.activeElement).toBe(find('[data-testid="field"]'));

			await pressEscape();

			expect(popup()).toBeNull();
		},
	);

	it("Picker closes on Escape in its search when a toast mounted after it", async () => {
		const options: PickerOption[] = Array.from({ length: 9 }, (_, i) => ({
			id: `opt-${i}`,
			name: `Option ${i}`,
		}));
		const picker = (
			<Picker
				label="Model"
				options={options}
				value="opt-0"
				onChange={() => {}}
				testId="trigger"
			/>
		);
		await openThenMount(
			picker,
			async () => {
				await act(async () => find('[data-testid="trigger"]').click());
				await settle();
				await act(async () => find('[data-float="pop"] input').focus());
			},
			<LateToast />,
		);
		expect(toast()?.textContent).toBe("Copied");
		expect(document.activeElement).toBe(find('[data-float="pop"] input'));

		await pressEscape();

		expect(popup()).toBeNull();
	});

	it.each(LATER_LAYERS)(
		"Menu holding focus closes on Escape when %s mounted after it",
		async (_name, later, selector) => {
			await openThenMount(kitMenu, openMenu, later);
			expect(document.querySelectorAll(selector)).toHaveLength(1);
			expect(document.activeElement).toBe(find('[data-testid="menu-copy"]'));

			await pressEscape();

			expect(menu()).toBeNull();
		},
	);

	it("a toast stays open when Escape is pressed inside an open KitPopover, and the popover closes", async () => {
		const onToast = vi.fn();
		await openThenMount(
			popover,
			openPopover,
			<LateToast onOpenChange={onToast} />,
		);
		expect(toast()?.textContent).toBe("Copied");

		await pressEscape();

		expect(toast()?.textContent).toBe("Copied");
		expect(onToast.mock.calls).toEqual([]);
		expect(popup()).toBeNull();
	});

	it.each([
		["isComposing", "no other layer", { isComposing: true }, null],
		["keyCode 229", "no other layer", { keyCode: 229 }, null],
		[
			"isComposing",
			"a later toast",
			{ isComposing: true },
			<LateToast key="a" />,
		],
		["keyCode 229", "a later toast", { keyCode: 229 }, <LateToast key="b" />],
	] as const)(
		"KitPopover stays open on a composing Escape (%s) with %s",
		async (_signal, _layer, init, later) => {
			await openThenMount(popover, openPopover, later);
			expect(document.activeElement).toBe(find('[data-testid="field"]'));

			const event = await pressEscape(init);

			expect({
				isComposing: event.isComposing,
				keyCode: event.keyCode,
			}).toMatchObject(init);
			expect(popup()?.getAttribute("aria-label")).toBe("Details");
		},
	);
});

describe("KitPopover when its caller handles Escape", () => {
	const cancel = (e: { key: string; preventDefault: () => void }) => {
		if (e.key === "Escape") e.preventDefault();
	};

	const withProps = (
		contentProps: ComponentProps<typeof KitPopover>["contentProps"],
	) => (
		<KitPopover
			family="card"
			label="Details"
			contentProps={contentProps}
			trigger={
				<button type="button" data-testid="trigger">
					Open
				</button>
			}
		>
			<input data-testid="field" />
		</KitPopover>
	);

	it.each(["onKeyDown", "onEscapeKeyDown"] as const)(
		"stays open when contentProps.%s calls preventDefault on Escape",
		async (prop) => {
			const seen = vi.fn(cancel);
			await openThenMount(withProps({ [prop]: seen }), openPopover, null);
			expect(document.activeElement).toBe(find('[data-testid="field"]'));

			await pressEscape();

			expect(seen.mock.calls.map(([e]) => e.key)).toEqual(["Escape"]);
			expect(popup()?.getAttribute("aria-label")).toBe("Details");
		},
	);

	const LAYERS = [
		["no later layer", null, 0],
		["a later toast", <LateToast key="t" />, 1],
	] as const;

	it.each(LAYERS)(
		"stays open when contentProps.onEscapeKeyDown cancels every key it is given, with %s",
		async (_name, later, toasts) => {
			await openThenMount(
				withProps({ onEscapeKeyDown: (e) => e.preventDefault() }),
				openPopover,
				later,
			);
			expect(document.querySelectorAll('[data-float="toast"]')).toHaveLength(
				toasts,
			);
			expect(document.activeElement).toBe(find('[data-testid="field"]'));

			await pressEscape();

			expect(popup()?.getAttribute("aria-label")).toBe("Details");
		},
	);

	it.each(LAYERS)(
		"closes on Escape when contentProps.onEscapeKeyDown does not cancel it, with %s",
		async (_name, later, toasts) => {
			const onEscapeKeyDown = vi.fn();
			await openThenMount(withProps({ onEscapeKeyDown }), openPopover, later);
			expect(document.querySelectorAll('[data-float="toast"]')).toHaveLength(
				toasts,
			);
			expect(document.activeElement).toBe(find('[data-testid="field"]'));

			await pressEscape();

			expect(popup()).toBeNull();
		},
	);

	it("closes on a plain Escape when neither handler cancels it", async () => {
		const onKeyDown = vi.fn();
		const onEscapeKeyDown = vi.fn();
		await openThenMount(
			withProps({ onKeyDown, onEscapeKeyDown }),
			openPopover,
			null,
		);

		await pressEscape();

		expect(onKeyDown.mock.calls.map(([e]) => e.key)).toEqual(["Escape"]);
		expect(onEscapeKeyDown.mock.calls.map(([e]) => e.key)).toEqual(["Escape"]);
		expect(popup()).toBeNull();
	});
});

describe("Escape with a popover that is not the kit's", () => {
	it("dismisses a toast mounted after a focused ui/Popover, and the popover stays open", async () => {
		const onToast = vi.fn();
		const plain = (
			<Popover>
				<PopoverTrigger asChild>
					<button type="button" data-testid="trigger">
						Open
					</button>
				</PopoverTrigger>
				<PopoverContent aria-label="Plain">
					<input data-testid="field" />
				</PopoverContent>
			</Popover>
		);
		await openThenMount(
			plain,
			openPopover,
			<LateToast onOpenChange={onToast} />,
		);
		expect(toast()?.textContent).toBe("Copied");
		expect(document.activeElement).toBe(find('[data-testid="field"]'));

		await pressEscape();

		expect(onToast.mock.calls).toEqual([[false]]);
		expect(toast()).toBeNull();
		expect(popup()?.getAttribute("aria-label")).toBe("Plain");
	});
});
