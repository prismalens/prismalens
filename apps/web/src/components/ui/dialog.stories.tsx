// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Meta, StoryObj } from "@storybook/react-vite";
import { useRef, useState } from "react";
import { expect, fn, screen, waitFor, within } from "storybook/test";
import { focused, input, inView, keydown } from "@/test/story";
import { Button } from "./button";
import {
	Dialog,
	DialogBody,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "./dialog.sdk";
import { Input } from "./input";

// The states a dialog is drawn in come first; after them, one story per row of its keyboard and
// focus table (`dialog.behaviour.ts`), whose `play` is that row's test.

type Props = React.ComponentProps<typeof Dialog> & {
	/** Focus opens on Cancel, in place of the first control. */
	opensOnCancel?: boolean;
	lines?: number;
	/** Before was pressed. */
	onBefore?: () => void;
	/** The page is taller than the window, so it can scroll. */
	tall?: boolean;
};

function RenameDialog({
	opensOnCancel,
	lines = 0,
	...props
}: Omit<Props, "onBefore" | "tall">) {
	const cancel = useRef<HTMLButtonElement>(null);
	return (
		<Dialog {...props}>
			<DialogTrigger render={<Button variant="secondary" />}>
				Rename thread
			</DialogTrigger>
			<DialogContent initialFocus={opensOnCancel ? cancel : undefined}>
				<DialogHeader>
					<DialogTitle>Rename thread</DialogTitle>
					<DialogDescription>The name shows in the list.</DialogDescription>
				</DialogHeader>
				<DialogBody data-testid="body">
					<Input aria-label="Name" defaultValue="Fix the flaky test" />
					{Array.from({ length: lines }, (_, i) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: fixed filler lines
						<p key={i} className="text-body text-text-2">
							Earlier name {i + 1}
						</p>
					))}
				</DialogBody>
				<DialogFooter>
					<DialogClose ref={cancel} render={<Button variant="text" />}>
						Cancel
					</DialogClose>
					<Button variant="primary">Rename</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

/** The dialog between two page controls, so a test can see focus and presses stay off them. */
function Page({ onBefore, tall, ...props }: Props) {
	return (
		<div className={tall ? "h-[200vh]" : undefined}>
			<div className="flex items-center gap-2">
				<Button variant="text" onClick={onBefore}>
					Before
				</Button>
				<RenameDialog {...props} />
				<Button variant="text">After</Button>
			</div>
		</div>
	);
}

const meta = {
	title: "ui/Dialog",
	component: Dialog,
	render: (args) => <Page {...args} />,
} satisfies Meta<Props>;
export default meta;
type Story = StoryObj<typeof meta>;

const trigger = () => screen.getByRole("button", { name: "Rename thread" });
const dialog = () => screen.findByRole("dialog", { name: "Rename thread" });
/** The enter animation starts transparent: shown is once it has drawn. */
const shown = async () => {
	const box = await dialog();
	await waitFor(() => expect(box).toBeVisible());
};
const inside = (el: HTMLElement, name: string) =>
	within(el).getByRole("button", { name });
const gone = () =>
	waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
const scrim = () =>
	document.querySelector<HTMLElement>('[data-float="scrim"]') as HTMLElement;

/** Opens the dialog from the keyboard and returns it. */
async function open() {
	const user = await input();
	trigger().focus();
	await user.press("{Enter}");
	return { user, box: await dialog() };
}

export const Default: Story = {};

export const LongContent: Story = { args: { lines: 60 } };

export const Held: Story = {
	args: { dismissible: false, onDismissAttempt: fn() },
};

function NestedDialogs() {
	return (
		<Dialog>
			<DialogTrigger render={<Button variant="secondary" />}>
				Project settings
			</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Project settings</DialogTitle>
				</DialogHeader>
				<DialogBody>
					<Dialog>
						<DialogTrigger render={<Button variant="danger" />}>
							Remove project
						</DialogTrigger>
						<DialogContent size="sm">
							<DialogHeader>
								<DialogTitle>Remove this project?</DialogTitle>
								<DialogDescription>Its threads stay.</DialogDescription>
							</DialogHeader>
							<DialogFooter>
								<DialogClose render={<Button variant="text" />}>
									Cancel
								</DialogClose>
								<Button variant="danger-fill">Remove</Button>
							</DialogFooter>
						</DialogContent>
					</Dialog>
				</DialogBody>
				<DialogFooter>
					<DialogClose render={<Button variant="text" />}>Done</DialogClose>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

export const Nested: Story = { render: () => <NestedDialogs /> };

function InScroller() {
	return (
		<div
			data-testid="scroller"
			className="h-40 w-80 overflow-y-auto rounded-control bg-surface-2 p-2"
		>
			<div className="h-96 text-body text-text-2">Older threads</div>
			<RenameDialog />
			<div className="h-96" />
		</div>
	);
}

export const InScrolledContainer: Story = { render: () => <InScroller /> };

function OpenedByCode() {
	const [open, setOpen] = useState(false);
	return (
		<div className="flex items-center gap-2">
			<Button variant="secondary" onClick={() => setOpen(true)}>
				Rename from a shortcut
			</Button>
			<Dialog open={open} onOpenChange={setOpen}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Rename thread</DialogTitle>
					</DialogHeader>
					<DialogBody>
						<Input aria-label="Name" defaultValue="Fix the flaky test" />
					</DialogBody>
				</DialogContent>
			</Dialog>
			<Button variant="text">After</Button>
		</div>
	);
}

export const OpenedByItsOpenProp: Story = { render: () => <OpenedByCode /> };

function Rows() {
	const [rows, setRows] = useState(["Alpha", "Beta", "Gamma"]);
	return (
		<ul className="flex flex-col gap-1">
			{rows.map((row) => (
				<li key={row} className="flex items-center gap-2 text-body">
					<span className="w-16">{row}</span>
					<Dialog>
						<DialogTrigger render={<Button variant="danger" />}>
							Remove {row}
						</DialogTrigger>
						<DialogContent size="sm">
							<DialogHeader>
								<DialogTitle>Remove {row}?</DialogTitle>
							</DialogHeader>
							<DialogFooter>
								<DialogClose render={<Button variant="text" />}>
									Cancel
								</DialogClose>
								<DialogClose
									render={<Button variant="danger-fill" />}
									onClick={() => setRows(rows.filter((r) => r !== row))}
								>
									Remove
								</DialogClose>
							</DialogFooter>
						</DialogContent>
					</Dialog>
				</li>
			))}
		</ul>
	);
}

export const OpenerRemoved: Story = { render: () => <Rows /> };

export const Opens: Story = {
	name: "Enter, Space and a click on the trigger each open the dialog @behaviour:ui-dialog#opens",
	play: async () => {
		const user = await input();
		trigger().focus();
		await user.press("{Enter}");
		await shown();
		await user.press("{Escape}");
		await gone();
		await user.press(" ");
		await shown();
		await user.press("{Escape}");
		await gone();
		await user.click(trigger());
		await shown();
	},
};

export const Named: Story = {
	name: "The dialog is modal, named by its title and described by its description @behaviour:ui-dialog#named",
	play: async () => {
		const { box } = await open();
		await expect(box).toHaveAttribute("aria-modal", "true");
		await expect(box).toHaveAccessibleName("Rename thread");
		await expect(box).toHaveAccessibleDescription(
			"The name shows in the list.",
		);
	},
};

export const FocusFirst: Story = {
	name: "Opening moves focus to the first control inside @behaviour:ui-dialog#focus-first",
	play: async () => {
		const { box } = await open();
		await expect(focused()).toBe(within(box).getByRole("textbox"));
	},
};

export const FocusNamed: Story = {
	name: "Opening moves focus to the control initialFocus names @behaviour:ui-dialog#focus-named",
	args: { opensOnCancel: true },
	play: async () => {
		const { box } = await open();
		await expect(focused()).toBe(inside(box, "Cancel"));
	},
};

export const TabStays: Story = {
	name: "Tab walks Name, Cancel, Rename, Close and wraps to Name, and Shift+Tab wraps back to Close @behaviour:ui-dialog#tab-stays",
	play: async () => {
		const { user, box } = await open();
		const name = within(box).getByRole("textbox");
		await expect(focused()).toBe(name);
		await user.press("{Tab}");
		await expect(focused()).toBe(inside(box, "Cancel"));
		await user.press("{Tab}");
		await expect(focused()).toBe(inside(box, "Rename"));
		await user.press("{Tab}");
		await expect(focused()).toBe(inside(box, "Close"));
		await user.press("{Tab}");
		await expect(focused()).toBe(name);
		await user.press("{Shift>}{Tab}{/Shift}");
		await expect(focused()).toBe(inside(box, "Close"));
	},
};

export const EscapeReturns: Story = {
	name: "Escape closes the dialog and returns focus to the trigger @behaviour:ui-dialog#escape-returns",
	play: async () => {
		const { user } = await open();
		await user.press("{Escape}");
		await gone();
		await expect(focused()).toBe(trigger());
	},
};

export const ComposingEscape: Story = {
	name: "Escape that an input method is composing with leaves the dialog open, and the same key uncomposed closes it @behaviour:ui-dialog#composing-escape",
	args: { onOpenChange: fn() },
	play: async ({ args }) => {
		const { box } = await open();
		const field = within(box).getByRole("textbox");
		await expect(args.onOpenChange).toHaveBeenCalledTimes(1);
		keydown(field, "Escape", true);
		await expect(args.onOpenChange).toHaveBeenCalledTimes(1);
		await shown();
		keydown(field, "Escape", false);
		await expect(args.onOpenChange).toHaveBeenCalledTimes(2);
		await expect(args.onOpenChange).toHaveBeenLastCalledWith(false);
		await gone();
	},
};

export const ScrimCloses: Story = {
	name: "A press on the scrim closes the dialog and returns focus to the trigger @behaviour:ui-dialog#scrim-closes",
	play: async () => {
		const { user } = await open();
		await user.click(scrim(), { x: 8, y: 8 });
		await gone();
		await expect(focused()).toBe(trigger());
	},
};

export const CloseReturns: Story = {
	name: "Cancel and the corner Close each close the dialog and return focus to the trigger @behaviour:ui-dialog#close-returns",
	play: async () => {
		const first = await open();
		await first.user.click(inside(first.box, "Cancel"));
		await gone();
		await expect(focused()).toBe(trigger());
		const second = await open();
		await second.user.click(inside(second.box, "Close"));
		await gone();
		await expect(focused()).toBe(trigger());
	},
};

export const PageInert: Story = {
	name: "While open, a control behind the dialog takes no focus and no press, and the wheel that scrolled the page no longer does @behaviour:ui-dialog#page-inert",
	args: { tall: true, onBefore: fn() },
	play: async ({ args }) => {
		const user = await input();
		const before = screen.getByRole("button", { name: "Before" });
		await user.wheel(before, 200);
		await waitFor(() => expect(window.scrollY).toBe(200));
		window.scrollTo(0, 0);
		const { box } = await open();
		const name = within(box).getByRole("textbox");
		before.focus();
		await expect(focused()).toBe(name);
		await expect(inView(before)).toBe(false);
		await user.wheel(box, 200);
		await new Promise(requestAnimationFrame);
		await new Promise(requestAnimationFrame);
		await expect(window.scrollY).toBe(0);
		// The press lands on the scrim over the button, which closes the dialog.
		await user.clickDisabled(before);
		await gone();
		await expect(args.onBefore).toHaveBeenCalledTimes(0);
		await user.wheel(before, 200);
		await waitFor(() => expect(window.scrollY).toBe(200));
	},
};

export const HeldOpen: Story = {
	name: "With dismissible off, Escape and the scrim leave it open and report each try, and Cancel still closes it @behaviour:ui-dialog#held",
	args: { dismissible: false, onDismissAttempt: fn() },
	play: async ({ args }) => {
		const { user, box } = await open();
		await user.press("{Escape}");
		await expect(args.onDismissAttempt).toHaveBeenCalledTimes(1);
		await expect(box).toHaveAttribute("data-state", "open");
		await user.click(scrim(), { x: 8, y: 8 });
		await expect(args.onDismissAttempt).toHaveBeenCalledTimes(2);
		await expect(box).toHaveAttribute("data-state", "open");
		await user.click(inside(box, "Cancel"));
		await gone();
	},
};

export const NestedEscape: Story = {
	name: "Escape in a dialog opened from a dialog closes only that one and returns focus to its trigger, and a second Escape closes the outer one @behaviour:ui-dialog#nested",
	render: () => <NestedDialogs />,
	play: async () => {
		const user = await input();
		const outerTrigger = screen.getByRole("button", {
			name: "Project settings",
		});
		outerTrigger.focus();
		await user.press("{Enter}");
		const outer = await screen.findByRole("dialog", {
			name: "Project settings",
		});
		const innerTrigger = inside(outer, "Remove project");
		await expect(focused()).toBe(innerTrigger);
		await user.press("{Enter}");
		const inner = await screen.findByRole("dialog", {
			name: "Remove this project?",
		});
		await expect(focused()).toBe(inside(inner, "Cancel"));
		await user.press("{Escape}");
		await waitFor(() =>
			expect(
				screen.queryByRole("dialog", { name: "Remove this project?" }),
			).toBeNull(),
		);
		await expect(outer).toHaveAttribute("data-state", "open");
		await expect(focused()).toBe(innerTrigger);
		await user.press("{Escape}");
		await gone();
		await expect(focused()).toBe(outerTrigger);
	},
};

export const BodyScrolls: Story = {
	name: "With long content only the body scrolls, and the title, Cancel, Rename and Close stay in view @behaviour:ui-dialog#body-scrolls",
	args: { lines: 60 },
	play: async () => {
		const { box } = await open();
		const body = within(box).getByTestId("body");
		const first = within(body).getByText("Earlier name 1");
		const last = within(body).getByText("Earlier name 60");
		await expect(inView(first)).toBe(true);
		await expect(inView(last)).toBe(false);
		body.scrollTop = body.scrollHeight;
		await expect(inView(last)).toBe(true);
		await expect(inView(first)).toBe(false);
		await expect(box.scrollHeight).toBe(box.clientHeight);
		await expect(
			inView(within(box).getByRole("heading", { name: "Rename thread" })),
		).toBe(true);
		await expect(inView(inside(box, "Cancel"))).toBe(true);
		await expect(inView(inside(box, "Rename"))).toBe(true);
		await expect(inView(inside(box, "Close"))).toBe(true);
	},
};

export const FromScroller: Story = {
	name: "Opened from a scrolled container, the dialog covers the middle of the window and the container keeps its scroll position @behaviour:ui-dialog#in-scroller",
	render: () => <InScroller />,
	play: async () => {
		const scroller = screen.getByTestId("scroller");
		scroller.scrollTop = 300;
		await expect(inView(trigger())).toBe(true);
		const { user, box } = await open();
		await expect(
			box.contains(document.elementFromPoint(innerWidth / 2, innerHeight / 2)),
		).toBe(true);
		await expect(scroller.scrollTop).toBe(300);
		await user.press("{Escape}");
		await gone();
		await expect(scroller.scrollTop).toBe(300);
		await expect(focused()).toBe(trigger());
	},
};

export const ByCodeReturns: Story = {
	name: "A dialog opened by its open prop returns focus to the control that had it @behaviour:ui-dialog#opened-by-code",
	render: () => <OpenedByCode />,
	play: async () => {
		const user = await input();
		const opener = screen.getByRole("button", {
			name: "Rename from a shortcut",
		});
		opener.focus();
		await user.press("{Enter}");
		const box = await dialog();
		await expect(focused()).toBe(within(box).getByRole("textbox"));
		await user.press("{Escape}");
		await gone();
		await expect(focused()).toBe(opener);
	},
};

export const OpenerGone: Story = {
	name: "Closing after the opener left the page moves focus to the next control @behaviour:ui-dialog#opener-gone",
	render: () => <Rows />,
	play: async () => {
		const user = await input();
		screen.getByRole("button", { name: "Remove Beta" }).focus();
		await user.press("{Enter}");
		const box = await screen.findByRole("dialog", { name: "Remove Beta?" });
		await user.click(inside(box, "Remove"));
		await gone();
		await expect(screen.queryByRole("button", { name: "Remove Beta" })).toBe(
			null,
		);
		await expect(focused()).toBe(
			screen.getByRole("button", { name: "Remove Gamma" }),
		);
	},
};
