// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, screen, waitFor } from "storybook/test";
import { focused, input, inView, keydown } from "@/test/story";
import { Button } from "./button";
import {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxGroup,
	ComboboxItem,
	ComboboxLabel,
	ComboboxList,
	ComboboxSearch,
	ComboboxTrigger,
	ComboboxValue,
} from "./combobox";
import {
	Dialog,
	DialogBody,
	DialogContent,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "./dialog.sdk";

// The states a combobox is drawn in come first; after them, one story per row of its keyboard
// and focus table (`combobox.behaviour.ts`), whose `play` is that row's test.

interface Props {
	onValueChange: (value: string | null) => void;
	onAfter: () => void;
	/** The choice at first; none shows the placeholder. */
	chosen?: string;
	disabled?: boolean;
	/** Rows of filler after Sol. */
	more?: number;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
}

function ModelPicker({
	onValueChange,
	chosen = "sonnet",
	disabled,
	more = 0,
	open,
	onOpenChange,
}: Props) {
	return (
		<Combobox
			defaultValue={chosen || null}
			onValueChange={onValueChange}
			disabled={disabled}
			open={open}
			onOpenChange={onOpenChange}
		>
			<ComboboxTrigger
				aria-label="Model"
				render={<Button variant="secondary" />}
			>
				<ComboboxValue placeholder="Pick a model" />
			</ComboboxTrigger>
			<ComboboxContent data-testid="model-picker">
				<ComboboxSearch
					aria-label="Search models"
					placeholder="Search models"
				/>
				<ComboboxEmpty>No model matches</ComboboxEmpty>
				<ComboboxList aria-label="Models">
					<ComboboxGroup>
						<ComboboxLabel>Fast</ComboboxLabel>
						<ComboboxItem value="haiku">Haiku</ComboboxItem>
						<ComboboxItem value="flash" disabled>
							Flash
						</ComboboxItem>
					</ComboboxGroup>
					<ComboboxGroup>
						<ComboboxLabel>Careful</ComboboxLabel>
						<ComboboxItem value="sonnet">Sonnet</ComboboxItem>
						<ComboboxItem value="opus">Opus</ComboboxItem>
						<ComboboxItem value="sol" keywords={["gpt"]}>
							Sol
						</ComboboxItem>
						{Array.from({ length: more }, (_, i) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: fixed filler rows
							<ComboboxItem key={i} value={`preview-${i + 1}`}>
								Preview {i + 1}, a model whose name runs past the list's width
							</ComboboxItem>
						))}
					</ComboboxGroup>
				</ComboboxList>
			</ComboboxContent>
		</Combobox>
	);
}

/** The combobox between page controls, so a test can see where Tab and a press outside land. */
function Page(props: Props) {
	return (
		<div className="flex items-center gap-2">
			<Button variant="text">Before</Button>
			<ModelPicker {...props} />
			<Button variant="text" onClick={props.onAfter}>
				After
			</Button>
			<span className="text-body text-text-2">Plain text</span>
		</div>
	);
}

const meta = {
	title: "ui/Combobox",
	component: Page,
	args: { onValueChange: fn(), onAfter: fn() },
} satisfies Meta<typeof Page>;
export default meta;
type Story = StoryObj<typeof meta>;

const trigger = () => screen.getByRole("button", { name: /^Model/ });
const search = () => screen.findByRole("combobox", { name: "Search models" });
const option = (name: string) => screen.getByRole("option", { name });
/** The options on screen, in order. */
const shown = () =>
	screen.getAllByRole("option").map((each) => each.textContent);
/** The option the arrows are on: the search field keeps focus and points at it. */
const highlighted = (field: HTMLElement) =>
	document.getElementById(field.getAttribute("aria-activedescendant") ?? "");
const closed = () =>
	waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());

/** Opens the combobox with a key on its button, and waits until the popup has drawn. */
async function open(key = "{Enter}") {
	const user = await input();
	trigger().focus();
	await user.press(key);
	const field = await search();
	await waitFor(() => expect(field).toBeVisible());
	return { user, field };
}

export const Default: Story = {};

export const NothingChosen: Story = { args: { chosen: "" } };

export const LongContent: Story = { args: { more: 60 } };

export const Disabled: Story = { args: { disabled: true } };

function InDialog(props: Props) {
	return (
		<Dialog>
			<DialogTrigger render={<Button variant="secondary" />}>
				Thread settings
			</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Thread settings</DialogTitle>
				</DialogHeader>
				<DialogBody>
					<ModelPicker {...props} />
				</DialogBody>
			</DialogContent>
		</Dialog>
	);
}

export const InADialog: Story = { render: (args) => <InDialog {...args} /> };

/** A combobox its parent opens, as a shortcut would: the open state is the parent's. */
function OpenedByCode(props: Props) {
	const [open, setOpen] = useState(false);
	return (
		<div className="flex items-center gap-2">
			<Button variant="text" onClick={() => setOpen(true)}>
				Change model
			</Button>
			<ModelPicker {...props} open={open} onOpenChange={setOpen} />
		</div>
	);
}

export const OpenedByItsOpenProp: Story = {
	render: (args) => <OpenedByCode {...args} />,
};

/** A parent that opens the list when asked, declines every close, and closes it itself on a choice. */
function ClosedByParent(props: Props) {
	const [open, setOpen] = useState(false);
	return (
		<ModelPicker
			{...props}
			open={open}
			onOpenChange={(next) => next && setOpen(true)}
			onValueChange={(value) => {
				props.onValueChange(value);
				setOpen(false);
			}}
		/>
	);
}

export const ClosedByItsParent: Story = {
	render: (args) => <ClosedByParent {...args} />,
};

function InScroller(props: Props) {
	return (
		<div
			data-testid="scroller"
			className="h-40 w-80 overflow-y-auto rounded-control bg-surface-2 p-2"
		>
			<div className="h-96 text-body text-text-2">Older threads</div>
			<ModelPicker {...props} />
			<div className="h-96" />
		</div>
	);
}

export const InScrolledContainer: Story = {
	render: (args) => <InScroller {...args} />,
};

export const Named: Story = {
	name: "The button is named by its label and its choice, says it opens a list and whether it is open, the search field points at the list and at the highlighted option, and only the chosen option says it is selected @behaviour:ui-combobox#named",
	play: async () => {
		await expect(trigger()).toHaveAccessibleName("Model Sonnet");
		await expect(trigger()).toHaveAttribute("aria-haspopup", "listbox");
		await expect(trigger()).toHaveAttribute("aria-expanded", "false");
		await expect(trigger()).toHaveTextContent("Sonnet");
		const { field } = await open();
		const list = screen.getByRole("listbox", { name: "Models" });
		await expect(trigger()).toHaveAttribute("aria-expanded", "true");
		await expect(field).toHaveAttribute("aria-controls", list.id);
		await expect(field).toHaveAttribute(
			"aria-activedescendant",
			option("Sonnet").id,
		);
		await expect(
			screen
				.getAllByRole("option", { selected: true })
				.map((each) => each.textContent),
		).toEqual(["Sonnet"]);
		await expect(
			screen.getByRole("group", { name: "Careful" }),
		).toContainElement(option("Sonnet"));
		await expect(screen.getByTestId("model-picker")).toContainElement(list);
	},
};

export const Opens: Story = {
	name: "Enter, Space, ArrowDown, ArrowUp and a click on the button each open the list with focus in the search field and the highlight on the chosen option @behaviour:ui-combobox#opens",
	play: async () => {
		const { user, field } = await open("{Enter}");
		await expect(focused()).toBe(field);
		await expect(highlighted(field)).toBe(option("Sonnet"));
		await user.press("{Escape}");
		await closed();
		await user.press(" ");
		await expect(focused()).toBe(await search());
		await expect(highlighted(await search())).toBe(option("Sonnet"));
		await user.press("{Escape}");
		await closed();
		await user.press("{ArrowDown}");
		await expect(focused()).toBe(await search());
		await expect(highlighted(await search())).toBe(option("Sonnet"));
		await user.press("{Escape}");
		await closed();
		await user.press("{ArrowUp}");
		await expect(focused()).toBe(await search());
		await expect(highlighted(await search())).toBe(option("Sonnet"));
		await user.press("{Escape}");
		await closed();
		await user.click(trigger());
		await expect(focused()).toBe(await search());
		await expect(highlighted(await search())).toBe(option("Sonnet"));
	},
};

export const OpensOnFirst: Story = {
	name: "With nothing chosen the button shows its placeholder and the list opens with the highlight on the first option @behaviour:ui-combobox#opens-first",
	args: { chosen: "" },
	play: async () => {
		await expect(trigger()).toHaveTextContent("Pick a model");
		const { field } = await open();
		await expect(highlighted(field)).toBe(option("Haiku"));
	},
};

export const ArrowsWrap: Story = {
	name: "ArrowDown moves the highlight Sonnet, Opus, Sol, wraps to Haiku and skips the disabled Flash, ArrowUp wraps back to Sol, and focus stays in the search field @behaviour:ui-combobox#arrows-wrap",
	play: async () => {
		const { user, field } = await open();
		await expect(highlighted(field)).toBe(option("Sonnet"));
		await user.press("{ArrowDown}");
		await expect(highlighted(field)).toBe(option("Opus"));
		await user.press("{ArrowDown}");
		await expect(highlighted(field)).toBe(option("Sol"));
		await user.press("{ArrowDown}");
		await expect(highlighted(field)).toBe(option("Haiku"));
		await user.press("{ArrowDown}");
		await expect(highlighted(field)).toBe(option("Sonnet"));
		await user.press("{ArrowUp}");
		await expect(highlighted(field)).toBe(option("Haiku"));
		await user.press("{ArrowUp}");
		await expect(highlighted(field)).toBe(option("Sol"));
		await expect(focused()).toBe(field);
	},
};

export const CaretKeys: Story = {
	name: "Home and End move the caret in the search text and leave the highlight on the second match, where ArrowDown put it @behaviour:ui-combobox#caret-keys",
	play: async () => {
		const { user, field } = await open();
		const text = field as HTMLInputElement;
		await user.press("so");
		await expect(shown()).toEqual(["Sonnet", "Sol"]);
		await user.press("{ArrowDown}");
		await expect(highlighted(field)).toBe(option("Sol"));
		await user.press("{Home}");
		await expect(text.selectionStart).toBe(0);
		await expect(highlighted(field)).toBe(option("Sol"));
		await user.press("{End}");
		await expect(text.selectionStart).toBe(2);
		await expect(highlighted(field)).toBe(option("Sol"));
	},
};

export const Filters: Story = {
	name: "Typing narrows the list to the options whose label or keyword holds the text, drops a group with no match and highlights the first match @behaviour:ui-combobox#filters",
	play: async () => {
		const { user, field } = await open();
		await expect(shown()).toEqual(["Haiku", "Flash", "Sonnet", "Opus", "Sol"]);
		await user.press("op");
		await expect(shown()).toEqual(["Opus"]);
		await expect(highlighted(field)).toBe(option("Opus"));
		await expect(screen.queryByRole("group", { name: "Fast" })).toBeNull();
		await expect(screen.getByRole("group", { name: "Careful" })).toBeVisible();
		await user.press("{Backspace}{Backspace}gpt");
		await expect(shown()).toEqual(["Sol"]);
		await expect(highlighted(field)).toBe(option("Sol"));
	},
};

export const NoMatch: Story = {
	name: "Text that matches nothing shows the empty line and no option, and Enter then chooses nothing and leaves the list open @behaviour:ui-combobox#no-match",
	play: async ({ args }) => {
		const { user, field } = await open();
		await user.press("zz");
		await expect(screen.getByText("No model matches")).toBeVisible();
		await expect(screen.queryAllByRole("option")).toEqual([]);
		await user.press("{Enter}");
		await expect(args.onValueChange).toHaveBeenCalledTimes(0);
		await expect(focused()).toBe(field);
		await expect(trigger()).toHaveAttribute("aria-expanded", "true");
	},
};

export const Picks: Story = {
	name: "Enter on the highlighted option and a click on an option each choose it once, close the list, put its label on the button and in the button's name, and return focus to the button @behaviour:ui-combobox#picks",
	play: async ({ args }) => {
		const { user } = await open();
		await user.press("{ArrowDown}");
		await user.press("{Enter}");
		await closed();
		await expect(args.onValueChange).toHaveBeenCalledTimes(1);
		await expect(args.onValueChange).toHaveBeenLastCalledWith("opus");
		await expect(trigger()).toHaveTextContent("Opus");
		await expect(trigger()).toHaveAccessibleName("Model Opus");
		await expect(focused()).toBe(trigger());
		await user.click(trigger());
		await search();
		await user.click(option("Haiku"));
		await closed();
		await expect(args.onValueChange).toHaveBeenCalledTimes(2);
		await expect(args.onValueChange).toHaveBeenLastCalledWith("haiku");
		await expect(trigger()).toHaveTextContent("Haiku");
		await expect(trigger()).toHaveAccessibleName("Model Haiku");
		await expect(focused()).toBe(trigger());
	},
};

export const ComposingEnter: Story = {
	name: "Enter that ends an input method's composition chooses nothing and leaves the list open @behaviour:ui-combobox#composing-enter",
	play: async ({ args }) => {
		const { user, field } = await open();
		await user.press("{ArrowDown}");
		await expect(highlighted(field)).toBe(option("Opus"));
		keydown(field, "Enter", true);
		await expect(args.onValueChange).toHaveBeenCalledTimes(0);
		await expect(trigger()).toHaveAttribute("aria-expanded", "true");
		await user.press("{Enter}");
		await expect(args.onValueChange).toHaveBeenCalledTimes(1);
	},
};

export const DisabledOption: Story = {
	name: "A disabled option says it is disabled, and a click on it chooses nothing and leaves the list open @behaviour:ui-combobox#disabled-option",
	play: async ({ args }) => {
		const { user, field } = await open();
		await expect(option("Flash")).toHaveAttribute("aria-disabled", "true");
		await user.clickDisabled(option("Flash"));
		await expect(args.onValueChange).toHaveBeenCalledTimes(0);
		await expect(trigger()).toHaveAttribute("aria-expanded", "true");
		await expect(focused()).toBe(field);
	},
};

export const EscapeReturns: Story = {
	name: "Escape closes the list, keeps the choice and returns focus to the button @behaviour:ui-combobox#escape-returns",
	play: async ({ args }) => {
		const { user } = await open();
		await user.press("{ArrowDown}");
		await user.press("{Escape}");
		await closed();
		await expect(focused()).toBe(trigger());
		await expect(trigger()).toHaveTextContent("Sonnet");
		await expect(args.onValueChange).toHaveBeenCalledTimes(0);
	},
};

export const TabCloses: Story = {
	name: "Tab closes the list, keeps the choice and moves focus to the stop after the button, and Shift+Tab to the button @behaviour:ui-combobox#tab-closes",
	play: async ({ args }) => {
		const { user } = await open();
		await user.press("{ArrowDown}");
		await user.press("{Tab}");
		await closed();
		await expect(focused()).toBe(screen.getByRole("button", { name: "After" }));
		await open();
		await user.press("{Shift>}{Tab}{/Shift}");
		await closed();
		await expect(focused()).toBe(trigger());
		await expect(trigger()).toHaveTextContent("Sonnet");
		await expect(args.onValueChange).toHaveBeenCalledTimes(0);
	},
};

export const OutsidePress: Story = {
	name: "A press outside closes the list and still presses and focuses what it hit, and a press on plain text returns focus to the button, whether a key or a click opened the list @behaviour:ui-combobox#outside-press",
	play: async ({ args }) => {
		const { user } = await open();
		const after = screen.getByRole("button", { name: "After" });
		await user.click(after);
		await closed();
		await expect(args.onAfter).toHaveBeenCalledTimes(1);
		await expect(focused()).toBe(after);
		await open();
		await user.click(screen.getByText("Plain text"));
		await closed();
		await waitFor(() => expect(focused()).toBe(trigger()));
		// Opened by a click, with focus somewhere else on the page before it.
		await user.click(screen.getByRole("button", { name: "Before" }));
		await user.click(trigger());
		await search();
		await user.click(after);
		await closed();
		await expect(args.onAfter).toHaveBeenCalledTimes(2);
		await expect(focused()).toBe(after);
		await user.click(screen.getByRole("button", { name: "Before" }));
		await user.click(trigger());
		await search();
		await user.click(screen.getByText("Plain text"));
		await closed();
		await waitFor(() => expect(focused()).toBe(trigger()));
		await expect(args.onValueChange).toHaveBeenCalledTimes(0);
	},
};

export const ButtonCloses: Story = {
	name: "A click on the button while the list is open closes it and leaves focus on the button @behaviour:ui-combobox#button-closes",
	play: async () => {
		const user = await input();
		await user.click(trigger());
		await search();
		await user.click(trigger());
		await closed();
		await expect(focused()).toBe(trigger());
	},
};

export const StartsFresh: Story = {
	name: "Each opening starts with an empty search field and the whole list @behaviour:ui-combobox#starts-fresh",
	play: async () => {
		const { user } = await open();
		await user.press("op");
		await expect(shown()).toEqual(["Opus"]);
		await user.press("{Escape}");
		await closed();
		await user.press("{Enter}");
		await expect(await search()).toHaveValue("");
		await expect(shown()).toEqual(["Haiku", "Flash", "Sonnet", "Opus", "Sol"]);
	},
};

export const ByCodeStartsFresh: Story = {
	name: "Opened by its open prop after a search, it starts with focus in an empty search field and the whole list @behaviour:ui-combobox#opened-by-code",
	render: (args) => <OpenedByCode {...args} />,
	play: async () => {
		const { user } = await open();
		await user.press("op");
		await expect(shown()).toEqual(["Opus"]);
		await user.press("{Escape}");
		await closed();
		await user.click(screen.getByRole("button", { name: "Change model" }));
		const field = await search();
		await expect(focused()).toBe(field);
		await expect(field).toHaveValue("");
		await expect(shown()).toEqual(["Haiku", "Flash", "Sonnet", "Opus", "Sol"]);
	},
};

export const KeptOpen: Story = {
	name: "While its parent keeps it open, Escape leaves the list open with focus in the search field, and once the parent closes it focus is on the button @behaviour:ui-combobox#kept-open",
	render: (args) => <ClosedByParent {...args} />,
	play: async ({ args }) => {
		const { user, field } = await open();
		await user.press("{Escape}");
		await expect(await search()).toBe(field);
		await expect(focused()).toBe(field);
		await user.press("{ArrowDown}{Enter}");
		await closed();
		await expect(args.onValueChange).toHaveBeenCalledTimes(1);
		await expect(args.onValueChange).toHaveBeenLastCalledWith("opus");
		await expect(focused()).toBe(trigger());
	},
};

export const LongList: Story = {
	name: "A list taller than the room under its button scrolls under the search field, which stays in view, and ArrowUp from the first option brings the last into view @behaviour:ui-combobox#long",
	args: { more: 60, chosen: "haiku" },
	play: async () => {
		const { user, field } = await open();
		const last = screen.getByRole("option", { name: /^Preview 60,/ });
		await expect(inView(option("Haiku"))).toBe(true);
		await expect(inView(last)).toBe(false);
		await user.press("{ArrowUp}");
		await expect(highlighted(field)).toBe(last);
		await waitFor(() => expect(inView(last)).toBe(true));
		await expect(inView(option("Haiku"))).toBe(false);
		await expect(inView(field)).toBe(true);
	},
};

export const FromScroller: Story = {
	name: "Opened from a scrolled container, the list is drawn over it uncut and the container keeps its scroll position @behaviour:ui-combobox#in-scroller",
	render: (args) => <InScroller {...args} />,
	play: async () => {
		const scroller = screen.getByTestId("scroller");
		scroller.scrollTop = 300;
		await expect(inView(trigger())).toBe(true);
		const { user, field } = await open();
		await expect(inView(field)).toBe(true);
		await expect(inView(option("Sol"))).toBe(true);
		await expect(scroller.scrollTop).toBe(300);
		await user.press("{Escape}");
		await closed();
		await expect(scroller.scrollTop).toBe(300);
	},
};

export const ComboboxInDialog: Story = {
	name: "In a dialog, the list is drawn over the dialog, and Escape closes the list alone and returns focus to its button while the dialog stays open @behaviour:ui-combobox#in-dialog",
	render: (args) => <InDialog {...args} />,
	play: async () => {
		const user = await input();
		screen.getByRole("button", { name: "Thread settings" }).focus();
		await user.press("{Enter}");
		const box = await screen.findByRole("dialog", { name: "Thread settings" });
		await expect(focused()).toBe(trigger());
		await user.press("{Enter}");
		const field = await search();
		await expect(focused()).toBe(field);
		await expect(inView(field)).toBe(true);
		await user.press("{ArrowDown}");
		await expect(highlighted(field)).toBe(option("Opus"));
		await user.press("{Escape}");
		await closed();
		await expect(focused()).toBe(trigger());
		await expect(box).toHaveAttribute("data-state", "open");
		await user.press("{Enter}");
		await user.press("{ArrowDown}");
		await user.press("{Enter}");
		await closed();
		await expect(trigger()).toHaveTextContent("Opus");
		await expect(focused()).toBe(trigger());
		await expect(box).toHaveAttribute("data-state", "open");
	},
};

export const DisabledCombobox: Story = {
	name: "A disabled combobox's button is disabled and does not open the list @behaviour:ui-combobox#disabled",
	args: { disabled: true },
	play: async () => {
		const user = await input();
		await expect(trigger()).toBeDisabled();
		await user.clickDisabled(trigger());
		await expect(screen.queryByRole("listbox")).toBeNull();
		await expect(trigger()).toHaveAttribute("aria-expanded", "false");
	},
};
