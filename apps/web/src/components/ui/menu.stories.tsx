// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, screen, waitFor, within } from "storybook/test";
import { focused, input, inView } from "@/test/story";
import { Button } from "./button";
import {
	Dialog,
	DialogBody,
	DialogContent,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "./dialog.sdk";
import { Input } from "./input";
import {
	Menu,
	MenuContent,
	MenuContextTrigger,
	MenuItem,
	MenuSeparator,
	MenuSub,
	MenuSubContent,
	MenuSubTrigger,
	MenuTrigger,
} from "./menu";

// The states a menu is drawn in come first; after them, one story per row of its keyboard and
// focus table (`menu.behaviour.ts`), whose `play` is that row's test.

interface Props {
	onRename: () => void;
	onPin: () => void;
	onSettle: () => void;
	onAfter: () => void;
	/** Rows of filler after Archive. */
	more?: number;
}

function Items({ onRename, onPin, onSettle, more = 0 }: Props) {
	return (
		<MenuContent aria-label="Thread actions" data-testid="thread-menu">
			<MenuItem onSelect={onRename}>Rename</MenuItem>
			<MenuItem disabled onSelect={onPin}>
				Pin
			</MenuItem>
			<MenuSub>
				<MenuSubTrigger>Move to</MenuSubTrigger>
				<MenuSubContent aria-label="Move to">
					<MenuItem>Alpha</MenuItem>
					<MenuItem>Beta</MenuItem>
				</MenuSubContent>
			</MenuSub>
			<MenuSeparator />
			<MenuItem closeOnSelect={false} onSelect={onSettle}>
				Settle
			</MenuItem>
			<MenuItem>Share</MenuItem>
			<MenuItem danger>Archive</MenuItem>
			{Array.from({ length: more }, (_, i) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: fixed filler rows
				<MenuItem key={i}>Thread {i + 1}</MenuItem>
			))}
		</MenuContent>
	);
}

function ThreadMenu(props: Props) {
	return (
		<Menu>
			<MenuTrigger render={<Button variant="secondary" />}>
				Thread actions
			</MenuTrigger>
			<Items {...props} />
		</Menu>
	);
}

/** The menu between two page controls, so a test can see where Tab and a press outside land. */
function Page(props: Props) {
	return (
		<div className="flex items-center gap-2">
			<Button variant="text">Before</Button>
			<ThreadMenu {...props} />
			<Button variant="text" onClick={props.onAfter}>
				After
			</Button>
		</div>
	);
}

const meta = {
	title: "ui/Menu",
	component: Page,
	args: { onRename: fn(), onPin: fn(), onSettle: fn(), onAfter: fn() },
} satisfies Meta<typeof Page>;
export default meta;
type Story = StoryObj<typeof meta>;

const trigger = () => screen.getByRole("button", { name: "Thread actions" });
const menu = (name = "Thread actions") => screen.findByRole("menu", { name });
const item = (name: string) => screen.getByRole("menuitem", { name });
const closed = (name = "Thread actions") =>
	waitFor(() => expect(screen.queryByRole("menu", { name })).toBeNull());

/** Opens the menu with a key on its trigger. */
async function open(key = "{Enter}") {
	const user = await input();
	trigger().focus();
	await user.press(key);
	return { user, list: await menu() };
}

export const Default: Story = {};

export const LongContent: Story = { args: { more: 40 } };

function RowWithMenu() {
	return (
		<Menu>
			<MenuContextTrigger render={<Button variant="secondary" />}>
				Fix the flaky test
			</MenuContextTrigger>
			<MenuContent aria-label="Row actions" align="start">
				<MenuItem>Open</MenuItem>
				<MenuItem>Rename</MenuItem>
			</MenuContent>
		</Menu>
	);
}

export const OnRightClick: Story = { render: () => <RowWithMenu /> };

function InDialog(props: Props) {
	return (
		<Dialog>
			<DialogTrigger render={<Button variant="secondary" />}>
				Thread details
			</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Thread details</DialogTitle>
				</DialogHeader>
				<DialogBody>
					<ThreadMenu {...props} />
				</DialogBody>
			</DialogContent>
		</Dialog>
	);
}

export const InADialog: Story = { render: (args) => <InDialog {...args} /> };

function OpensDialog() {
	const [renaming, setRenaming] = useState(false);
	return (
		<>
			<Menu>
				<MenuTrigger render={<Button variant="secondary" />}>
					Thread actions
				</MenuTrigger>
				<MenuContent aria-label="Thread actions">
					<MenuItem onSelect={() => setRenaming(true)}>Rename</MenuItem>
					<MenuItem>Settle</MenuItem>
				</MenuContent>
			</Menu>
			<Dialog open={renaming} onOpenChange={setRenaming}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Rename thread</DialogTitle>
					</DialogHeader>
					<DialogBody>
						<Input aria-label="Name" defaultValue="Fix the flaky test" />
					</DialogBody>
				</DialogContent>
			</Dialog>
		</>
	);
}

export const ItemOpensADialog: Story = { render: () => <OpensDialog /> };

/** A menu with no trigger that code opens at a point, as a hand-made context menu does. */
function AtPoint({ byKey = false }: { byKey?: boolean }) {
	const [at, setAt] = useState<{ x: number; y: number } | null>(null);
	return (
		<>
			<Button variant="secondary" onClick={() => setAt({ x: 120, y: 80 })}>
				Open at a point
			</Button>
			{at && (
				<Menu open onOpenChange={(open) => !open && setAt(null)}>
					<MenuContent
						aria-label="Thread actions"
						at={at}
						align="start"
						sideOffset={0}
						openedBy={byKey ? "key" : "press"}
					>
						<MenuItem>Rename</MenuItem>
						<MenuItem>Settle</MenuItem>
					</MenuContent>
				</Menu>
			)}
		</>
	);
}

export const OpenedAtAPoint: Story = { render: () => <AtPoint /> };

function InScroller(props: Props) {
	return (
		<div
			data-testid="scroller"
			className="h-40 w-80 overflow-y-auto rounded-control bg-surface-2 p-2"
		>
			<div className="h-96 text-body text-text-2">Older threads</div>
			<ThreadMenu {...props} />
			<div className="h-96" />
		</div>
	);
}

export const InScrolledContainer: Story = {
	render: (args) => <InScroller {...args} />,
};

export const Named: Story = {
	name: "The trigger says it has a menu, whether it is open and which menu it controls, and the menu carries its label @behaviour:ui-menu#named",
	play: async () => {
		await expect(trigger()).toHaveAttribute("aria-haspopup", "menu");
		await expect(trigger()).toHaveAttribute("aria-expanded", "false");
		const { list } = await open();
		await expect(trigger()).toHaveAttribute("aria-expanded", "true");
		await expect(trigger()).toHaveAttribute("aria-controls", list.id);
		await expect(list).toHaveAccessibleName("Thread actions");
		await expect(list).toBe(screen.getByTestId("thread-menu"));
	},
};

export const OpensOnFirst: Story = {
	name: "Enter, Space and ArrowDown on the trigger each open the menu on its first item @behaviour:ui-menu#opens-first",
	play: async () => {
		const { user } = await open("{Enter}");
		await expect(focused()).toBe(item("Rename"));
		await user.press("{Escape}");
		await closed();
		await user.press(" ");
		await menu();
		await expect(focused()).toBe(item("Rename"));
		await user.press("{Escape}");
		await closed();
		await user.press("{ArrowDown}");
		await menu();
		await expect(focused()).toBe(item("Rename"));
	},
};

export const UpOpensOnLast: Story = {
	name: "ArrowUp on the trigger opens the menu on its last item @behaviour:ui-menu#up-opens-last",
	play: async () => {
		await open("{ArrowUp}");
		await expect(focused()).toBe(item("Archive"));
	},
};

export const ClickOpens: Story = {
	name: "A click on the trigger opens the menu with focus on the menu, and a second click closes it @behaviour:ui-menu#click-opens",
	play: async () => {
		const user = await input();
		await user.click(trigger());
		await expect(focused()).toBe(await menu());
		await user.click(trigger());
		await closed();
		await expect(focused()).toBe(trigger());
	},
};

export const ArrowsWrap: Story = {
	name: "ArrowDown walks Rename, Pin, Move to, Settle, Share, Archive past the separator and wraps to Rename, and ArrowUp wraps back to Archive @behaviour:ui-menu#arrows-wrap",
	play: async () => {
		const { user } = await open();
		await expect(focused()).toBe(item("Rename"));
		await user.press("{ArrowDown}");
		await expect(focused()).toBe(item("Pin"));
		await user.press("{ArrowDown}");
		await expect(focused()).toBe(item("Move to"));
		await user.press("{ArrowDown}");
		await expect(focused()).toBe(item("Settle"));
		await user.press("{ArrowDown}");
		await expect(focused()).toBe(item("Share"));
		await user.press("{ArrowDown}");
		await expect(focused()).toBe(item("Archive"));
		await user.press("{ArrowDown}");
		await expect(focused()).toBe(item("Rename"));
		await user.press("{ArrowUp}");
		await expect(focused()).toBe(item("Archive"));
	},
};

export const HomeEnd: Story = {
	name: "End moves to Archive and Home back to Rename @behaviour:ui-menu#home-end",
	play: async () => {
		const { user } = await open();
		await user.press("{End}");
		await expect(focused()).toBe(item("Archive"));
		await user.press("{Home}");
		await expect(focused()).toBe(item("Rename"));
	},
};

export const Typeahead: Story = {
	name: "Typing s moves to Settle, the next item that starts with it, and typing sh at once moves to Share @behaviour:ui-menu#typeahead",
	play: async () => {
		const { user } = await open();
		await user.press("s");
		await expect(focused()).toBe(item("Settle"));
		await user.press("{Escape}");
		await closed();
		await user.press("{Enter}");
		await menu();
		await user.press("sh");
		await expect(focused()).toBe(item("Share"));
	},
};

export const DisabledItem: Story = {
	name: "A disabled item takes focus and says it is disabled, and Enter on it runs nothing and leaves the menu open @behaviour:ui-menu#disabled",
	play: async ({ args }) => {
		const { user, list } = await open();
		await user.press("{ArrowDown}");
		await expect(focused()).toBe(item("Pin"));
		await expect(item("Pin")).toHaveAttribute("aria-disabled", "true");
		await user.press("{Enter}");
		await expect(args.onPin).toHaveBeenCalledTimes(0);
		await expect(list).toHaveAttribute("data-state", "open");
		await expect(focused()).toBe(item("Pin"));
	},
};

export const Runs: Story = {
	name: "Enter, Space and a click on an item each run it once, close the menu and return focus to the trigger @behaviour:ui-menu#runs",
	play: async ({ args }) => {
		const { user } = await open();
		await user.press("{Enter}");
		await closed();
		await expect(args.onRename).toHaveBeenCalledTimes(1);
		await expect(focused()).toBe(trigger());
		await user.press("{Enter}");
		await menu();
		await user.press(" ");
		await closed();
		await expect(args.onRename).toHaveBeenCalledTimes(2);
		await expect(focused()).toBe(trigger());
		await user.press("{Enter}");
		await menu();
		await user.click(item("Rename"));
		await closed();
		await expect(args.onRename).toHaveBeenCalledTimes(3);
		await expect(focused()).toBe(trigger());
	},
};

export const KeepsOpen: Story = {
	name: "An item with closeOnSelect off runs and leaves the menu open with focus on it @behaviour:ui-menu#keeps-open",
	play: async ({ args }) => {
		const { user, list } = await open();
		await user.press("s");
		await user.press("{Enter}");
		await expect(args.onSettle).toHaveBeenCalledTimes(1);
		await expect(list).toHaveAttribute("data-state", "open");
		await expect(focused()).toBe(item("Settle"));
	},
};

export const EscapeReturns: Story = {
	name: "Escape closes the menu, runs nothing and returns focus to the trigger @behaviour:ui-menu#escape-returns",
	play: async ({ args }) => {
		const { user } = await open();
		await user.press("{Escape}");
		await closed();
		await expect(focused()).toBe(trigger());
		await expect(args.onRename).toHaveBeenCalledTimes(0);
	},
};

export const TabCloses: Story = {
	name: "Tab closes the menu, runs nothing and moves focus to the stop after the trigger, and Shift+Tab to the stop before it @behaviour:ui-menu#tab-closes",
	play: async ({ args }) => {
		const { user } = await open();
		await user.press("{Tab}");
		await closed();
		await expect(focused()).toBe(screen.getByRole("button", { name: "After" }));
		await open();
		await user.press("{Shift>}{Tab}{/Shift}");
		await closed();
		await expect(focused()).toBe(
			screen.getByRole("button", { name: "Before" }),
		);
		await expect(args.onRename).toHaveBeenCalledTimes(0);
	},
};

export const OutsidePress: Story = {
	name: "A press outside closes the menu and still presses and focuses what it hit @behaviour:ui-menu#outside-press",
	play: async ({ args }) => {
		const { user } = await open();
		const after = screen.getByRole("button", { name: "After" });
		await user.click(after);
		await closed();
		await expect(args.onAfter).toHaveBeenCalledTimes(1);
		await expect(focused()).toBe(after);
	},
};

export const Submenu: Story = {
	name: "ArrowRight and Enter open a submenu on its first item, its arrows wrap inside it, and ArrowLeft and Escape each close it alone and return focus to its item @behaviour:ui-menu#submenu",
	play: async () => {
		const { user, list } = await open();
		await user.press("m");
		await expect(focused()).toBe(item("Move to"));
		await user.press("{ArrowRight}");
		await menu("Move to");
		await expect(focused()).toBe(item("Alpha"));
		await user.press("{ArrowDown}");
		await expect(focused()).toBe(item("Beta"));
		await user.press("{ArrowDown}");
		await expect(focused()).toBe(item("Alpha"));
		await user.press("{ArrowLeft}");
		await closed("Move to");
		await expect(focused()).toBe(item("Move to"));
		await expect(list).toHaveAttribute("data-state", "open");
		await user.press("{Enter}");
		await menu("Move to");
		await expect(focused()).toBe(item("Alpha"));
		await user.press("{Escape}");
		await closed("Move to");
		await expect(focused()).toBe(item("Move to"));
		await expect(list).toHaveAttribute("data-state", "open");
	},
};

export const ContextKeys: Story = {
	name: "Shift+F10 and the Menu key on a focused area each open its menu on the first item, and Escape returns focus to the area @behaviour:ui-menu#context-keys",
	render: () => <RowWithMenu />,
	play: async () => {
		const user = await input();
		const row = screen.getByText("Fix the flaky test");
		row.focus();
		await user.press("{Shift>}{F10}{/Shift}");
		await menu("Row actions");
		await expect(focused()).toBe(item("Open"));
		await user.press("{Escape}");
		await closed("Row actions");
		await expect(focused()).toBe(row);
		await user.press("{ContextMenu}");
		await menu("Row actions");
		await expect(focused()).toBe(item("Open"));
		await user.press("{Escape}");
		await closed("Row actions");
		await expect(focused()).toBe(row);
	},
};

export const ContextPress: Story = {
	name: "A right-click on an area opens its menu with focus on the menu, and Escape returns focus to the area @behaviour:ui-menu#context-press",
	render: () => <RowWithMenu />,
	play: async () => {
		const user = await input();
		const row = screen.getByText("Fix the flaky test");
		await user.rightClick(row);
		await expect(focused()).toBe(await menu("Row actions"));
		await user.press("{Escape}");
		await closed("Row actions");
		await expect(focused()).toBe(row);
	},
};

export const MenuInDialog: Story = {
	name: "In a dialog, Escape closes the menu alone and returns focus to its trigger, and the dialog stays open @behaviour:ui-menu#in-dialog",
	render: (args) => <InDialog {...args} />,
	play: async () => {
		const user = await input();
		screen.getByRole("button", { name: "Thread details" }).focus();
		await user.press("{Enter}");
		const box = await screen.findByRole("dialog", { name: "Thread details" });
		await expect(focused()).toBe(trigger());
		await user.press("{Enter}");
		await menu();
		await expect(focused()).toBe(item("Rename"));
		await expect(inView(item("Rename"))).toBe(true);
		await user.press("{Escape}");
		await closed();
		await expect(focused()).toBe(trigger());
		await expect(box).toHaveAttribute("data-state", "open");
	},
};

export const OpensADialog: Story = {
	name: "An item that opens a dialog closes the menu and moves focus into the dialog, and closing the dialog returns focus to the menu's trigger @behaviour:ui-menu#opens-dialog",
	render: () => <OpensDialog />,
	play: async () => {
		const { user } = await open();
		await user.press("{Enter}");
		const box = await screen.findByRole("dialog", { name: "Rename thread" });
		await closed();
		await expect(focused()).toBe(within(box).getByRole("textbox"));
		await user.press("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await expect(focused()).toBe(trigger());
	},
};

export const AtAPoint: Story = {
	name: "A menu code opens at a point is drawn there with focus on the menu, ArrowDown moves to its first item, and Escape returns focus to the control that had it @behaviour:ui-menu#opened-at-point",
	render: () => <AtPoint />,
	play: async () => {
		const user = await input();
		const opener = screen.getByRole("button", { name: "Open at a point" });
		await user.click(opener);
		const list = await menu();
		await expect(focused()).toBe(list);
		await expect(list).toContainElement(
			document.elementFromPoint(122, 82) as HTMLElement,
		);
		await expect(document.elementFromPoint(118, 78)).not.toBe(list);
		await user.press("{ArrowDown}");
		await expect(focused()).toBe(item("Rename"));
		await user.press("{Escape}");
		await closed();
		await expect(focused()).toBe(opener);
	},
};

export const OpenedForAKey: Story = {
	name: "A menu code opens for a key lands on its first item @behaviour:ui-menu#opened-by-key",
	render: () => <AtPoint byKey />,
	play: async () => {
		const user = await input();
		screen.getByRole("button", { name: "Open at a point" }).focus();
		await user.press("{Enter}");
		await menu();
		await waitFor(() => expect(focused()).toBe(item("Rename")));
	},
};

export const Reopens: Story = {
	name: "Reopened with Enter while its closing motion still runs, the menu opens on its first item again @behaviour:ui-menu#reopens",
	play: async () => {
		const { user } = await open();
		await user.press("{Escape}");
		await expect(focused()).toBe(trigger());
		await user.press("{Enter}");
		await waitFor(() => expect(focused()).toBe(item("Rename")));
		await expect(trigger()).toHaveAttribute("aria-expanded", "true");
	},
};

export const LongList: Story = {
	name: "A list taller than the room beside its trigger scrolls inside the menu, and End brings the last item into view @behaviour:ui-menu#long",
	args: { more: 40 },
	play: async () => {
		const { user } = await open();
		await expect(inView(item("Rename"))).toBe(true);
		await expect(inView(item("Thread 40"))).toBe(false);
		await user.press("{End}");
		await expect(focused()).toBe(item("Thread 40"));
		await expect(inView(item("Thread 40"))).toBe(true);
		await expect(inView(item("Rename"))).toBe(false);
	},
};

export const FromScroller: Story = {
	name: "Opened from a scrolled container, the menu is drawn over it uncut and the container keeps its scroll position @behaviour:ui-menu#in-scroller",
	render: (args) => <InScroller {...args} />,
	play: async () => {
		const scroller = screen.getByTestId("scroller");
		scroller.scrollTop = 300;
		await expect(inView(trigger())).toBe(true);
		const { user } = await open();
		await expect(inView(item("Rename"))).toBe(true);
		await expect(inView(item("Archive"))).toBe(true);
		await expect(scroller.scrollTop).toBe(300);
		await user.press("{Escape}");
		await closed();
		await expect(scroller.scrollTop).toBe(300);
	},
};
