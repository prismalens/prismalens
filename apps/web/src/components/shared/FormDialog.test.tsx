// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, useState } from "react";
import { createPortal } from "react-dom";
import { describe, expect, it, vi } from "vitest";
import { Checkbox } from "@/components/ui/checkbox";
import { renderWithApp } from "@/test/render";
import { FormDialog, type FormDialogProps } from "./FormDialog";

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
	document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const dialog = () =>
	document.querySelector<HTMLElement>("[data-behaviour=form-dialog]");
const discard = () => document.querySelector<HTMLElement>("[role=alertdialog]");
const closeButton = () =>
	Array.from(dialog()?.querySelectorAll("button") ?? []).find(
		(b) => b.textContent === "Close",
	) ?? null;
const buttonNamed = (root: Element | null, name: string) =>
	Array.from(root?.querySelectorAll("button") ?? []).find(
		(b) => b.textContent === name,
	) ?? null;
const key = (target: Element | null, init: KeyboardEventInit) =>
	act(async () => {
		target?.dispatchEvent(
			new KeyboardEvent("keydown", {
				bubbles: true,
				cancelable: true,
				...init,
			}),
		);
	});
const pressEscape = () => key(document.activeElement, { key: "Escape" });
const scrim = () =>
	act(async () => {
		const el = document.querySelector<HTMLElement>("[data-float=scrim]");
		for (const type of ["pointerdown", "pointerup", "click"]) {
			el?.dispatchEvent(
				new PointerEvent(type, { bubbles: true, cancelable: true, button: 0 }),
			);
		}
	});
const typeInto = (input: HTMLInputElement | null, value: string) =>
	act(async () => {
		Object.getOwnPropertyDescriptor(
			HTMLInputElement.prototype,
			"value",
		)?.set?.call(input, value);
		input?.dispatchEvent(new Event("input", { bubbles: true }));
	});

function deferred<T = void>() {
	let resolve!: (v: T) => void;
	let reject!: (e: Error) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

type HostProps = Partial<
	Omit<FormDialogProps, "open" | "onOpenChange" | "dirty">
> & {
	onClosed?: () => void;
	trackDirty?: boolean;
};

/** A real opener button, a controlled field, and a link in the description. */
function Host(props: HostProps) {
	const [open, setOpen] = useState(false);
	const [name, setName] = useState("");
	const { onClosed, trackDirty, ...rest } = props;
	return (
		<>
			<button type="button" data-testid="opener" onClick={() => setOpen(true)}>
				Open
			</button>
			<FormDialog
				open={open}
				onOpenChange={(next) => {
					setOpen(next);
					if (!next) onClosed?.();
				}}
				title="Add script"
				description={
					<>
						See <a href="https://example.com/docs">the docs</a>.
					</>
				}
				submitLabel="Add"
				onSubmit={async () => {}}
				dirty={trackDirty ? name !== "" : false}
				testId="f"
				{...rest}
			>
				<input
					data-testid="name"
					value={name}
					onChange={(e) => setName(e.target.value)}
				/>
			</FormDialog>
		</>
	);
}

async function open(ui: React.ReactNode) {
	const app = await renderWithApp(ui);
	byId("opener")?.focus();
	await press(byId("opener"));
	await settle();
	return app;
}

describe("FormDialog", () => {
	it("closes on Escape without submitting when nothing is typed @behaviour:form-dialog#dismiss", async () => {
		const onSubmit = vi.fn();
		const onClosed = vi.fn();
		await open(<Host onSubmit={onSubmit} onClosed={onClosed} />);
		await pressEscape();
		await settle();
		expect(dialog()).toBeNull();
		expect(onClosed).toHaveBeenCalledTimes(1);
		expect(onSubmit).not.toHaveBeenCalled();
	});

	it("closes on a press on the scrim without submitting when nothing is typed @behaviour:form-dialog#dismiss", async () => {
		const onSubmit = vi.fn();
		const onClosed = vi.fn();
		await open(<Host onSubmit={onSubmit} onClosed={onClosed} />);
		await scrim();
		await settle();
		expect(dialog()).toBeNull();
		expect(onClosed).toHaveBeenCalledTimes(1);
		expect(onSubmit).not.toHaveBeenCalled();
	});

	it("closes on Cancel without submitting when nothing is typed @behaviour:form-dialog#dismiss", async () => {
		const onSubmit = vi.fn();
		const onClosed = vi.fn();
		await open(<Host onSubmit={onSubmit} onClosed={onClosed} />);
		expect(byId("f-cancel")?.textContent).toBe("Cancel");
		await press(byId("f-cancel"));
		await settle();
		expect(dialog()).toBeNull();
		expect(onClosed).toHaveBeenCalledTimes(1);
		expect(onSubmit).not.toHaveBeenCalled();
	});

	it("closes on the Close button without submitting when nothing is typed @behaviour:form-dialog#dismiss", async () => {
		const onSubmit = vi.fn();
		const onClosed = vi.fn();
		await open(<Host onSubmit={onSubmit} onClosed={onClosed} />);
		await press(closeButton());
		await settle();
		expect(dialog()).toBeNull();
		expect(onClosed).toHaveBeenCalledTimes(1);
		expect(onSubmit).not.toHaveBeenCalled();
	});

	it("asks Discard changes? on Escape when dirty, and Discard closes it @behaviour:form-dialog#discard-changes", async () => {
		const onClosed = vi.fn();
		await open(<Host trackDirty onClosed={onClosed} />);
		await typeInto(byId("name") as HTMLInputElement, "my-script");
		await pressEscape();
		await settle();
		expect(dialog()).not.toBeNull();
		expect(onClosed).not.toHaveBeenCalled();
		const ask = discard();
		expect(
			document.getElementById(ask?.getAttribute("aria-labelledby") ?? "")
				?.textContent,
		).toBe("Discard changes?");
		expect(
			Array.from(ask?.querySelectorAll("button") ?? [], (b) => b.textContent),
		).toEqual(["Cancel", "Discard"]);
		await press(buttonNamed(ask, "Discard"));
		await settle();
		expect(onClosed).toHaveBeenCalledTimes(1);
		expect(dialog()).toBeNull();
	});

	it("asks Discard changes? on Cancel when dirty, and its Cancel keeps the form open with the text intact @behaviour:form-dialog#discard-changes", async () => {
		const onClosed = vi.fn();
		await open(<Host trackDirty onClosed={onClosed} />);
		await typeInto(byId("name") as HTMLInputElement, "my-script");
		await press(byId("f-cancel"));
		await settle();
		const ask = discard();
		expect(
			document.getElementById(ask?.getAttribute("aria-labelledby") ?? "")
				?.textContent,
		).toBe("Discard changes?");
		await press(buttonNamed(ask, "Cancel"));
		await settle();
		expect(discard()).toBeNull();
		expect(dialog()).not.toBeNull();
		expect((byId("name") as HTMLInputElement).value).toBe("my-script");
		expect(onClosed).not.toHaveBeenCalled();
	});

	it("holds Escape, the scrim and Cancel while submit works, then closes when it resolves @behaviour:form-dialog#held-while-working", async () => {
		const work = deferred();
		const onClosed = vi.fn();
		await open(<Host onClosed={onClosed} onSubmit={() => work.promise} />);
		await press(byId("f-submit"));
		expect(dialog()?.getAttribute("aria-busy")).toBe("true");
		await pressEscape();
		await scrim();
		await press(byId("f-cancel"));
		await settle();
		expect(dialog()).not.toBeNull();
		expect(onClosed).not.toHaveBeenCalled();
		await act(async () => work.resolve());
		await settle();
		expect(dialog()).toBeNull();
		expect(onClosed).toHaveBeenCalledTimes(1);
	});

	it("calls onSubmit once when submit is pressed twice while working @behaviour:form-dialog#held-while-working", async () => {
		const work = deferred();
		const onSubmit = vi.fn(() => work.promise);
		await open(<Host onSubmit={onSubmit} />);
		await press(byId("f-submit"));
		await press(byId("f-submit"));
		expect(onSubmit).toHaveBeenCalledTimes(1);
		await act(async () => work.resolve());
		await settle();
	});

	it("shows a rejection inside as an alert with its message, stays open, and submit runs again to success @behaviour:form-dialog#failure-inside", async () => {
		const onClosed = vi.fn();
		const onSubmit = vi
			.fn<() => Promise<void>>()
			.mockRejectedValueOnce(new Error("Disk is full"))
			.mockResolvedValueOnce(undefined);
		await open(<Host onSubmit={onSubmit} onClosed={onClosed} />);
		await press(byId("f-submit"));
		await settle();
		expect(dialog()?.querySelector("[role=alert]")?.textContent).toContain(
			"Disk is full",
		);
		expect(dialog()?.getAttribute("aria-busy")).toBe("false");
		expect(onSubmit).toHaveBeenCalledTimes(1);
		expect(onClosed).not.toHaveBeenCalled();
		await press(byId("f-submit"));
		await settle();
		expect(onSubmit).toHaveBeenCalledTimes(2);
		expect(onClosed).toHaveBeenCalledTimes(1);
		expect(dialog()).toBeNull();
	});

	it("shows an error prop inside the dialog as an alert with its message @behaviour:form-dialog#failure-inside", async () => {
		await open(<Host error={new Error("Preview did not load")} />);
		expect(dialog()?.querySelector("[role=alert]")?.textContent).toContain(
			"Preview did not load",
		);
	});

	it("keeps the dialog open without an alert when submit resolves false @behaviour:form-dialog#failure-inside", async () => {
		const onClosed = vi.fn();
		const onSubmit = vi.fn(async () => false);
		await open(<Host onSubmit={onSubmit} onClosed={onClosed} />);
		await press(byId("f-submit"));
		await settle();
		expect(onSubmit).toHaveBeenCalledTimes(1);
		expect(dialog()).not.toBeNull();
		expect(dialog()?.querySelector("[role=alert]")).toBeNull();
		expect(dialog()?.getAttribute("aria-busy")).toBe("false");
		expect(onClosed).not.toHaveBeenCalled();
	});

	it("puts the field and the type=submit button in one form, and submitting that form calls onSubmit once @behaviour:form-dialog#submit-keys", async () => {
		const onSubmit = vi.fn(async () => {});
		await open(<Host onSubmit={onSubmit} />);
		const input = byId("name") as HTMLInputElement;
		const submit = byId("f-submit") as HTMLButtonElement;
		expect(input.form).not.toBeNull();
		expect(input.form).toBe(submit.form);
		expect(submit.type).toBe("submit");
		await act(async () => input.form?.requestSubmit());
		await settle();
		expect(onSubmit).toHaveBeenCalledTimes(1);
	});

	it("submits once on Ctrl+Enter in a text input @behaviour:form-dialog#submit-keys", async () => {
		const onSubmit = vi.fn(async () => {});
		await open(<Host onSubmit={onSubmit} />);
		await key(byId("name"), { key: "Enter", code: "Enter", ctrlKey: true });
		await settle();
		expect(onSubmit).toHaveBeenCalledTimes(1);
	});

	it("blocks the submit button, Enter and Ctrl+Enter while submitDisabled @behaviour:form-dialog#submit-keys", async () => {
		const onSubmit = vi.fn(async () => {});
		await open(<Host onSubmit={onSubmit} submitDisabled />);
		expect((byId("f-submit") as HTMLButtonElement).disabled).toBe(true);
		await press(byId("f-submit"));
		await key(byId("name"), { key: "Enter", code: "Enter" });
		await key(byId("name"), { key: "Enter", code: "Enter", ctrlKey: true });
		await settle();
		expect(onSubmit).not.toHaveBeenCalled();
	});

	it("draws a submit-type button with the submit label @behaviour:form-dialog#submit-keys", async () => {
		await open(<Host submitLabel="Add script" />);
		expect(byId("f-submit")?.getAttribute("type")).toBe("submit");
		expect(byId("f-submit")?.textContent).toBe("Add script");
	});

	it("focuses the first field on open, not the link in the description nor Close @behaviour:form-dialog#focus", async () => {
		await open(<Host />);
		expect(dialog()?.getAttribute("role")).toBe("dialog");
		expect(dialog()?.getAttribute("data-testid")).toBe("f");
		expect(document.activeElement).toBe(byId("name"));
		expect(document.activeElement).not.toBe(closeButton());
		expect(document.activeElement?.tagName).toBe("INPUT");
	});

	it("returns focus to the button that opened it on close @behaviour:form-dialog#focus-returns", async () => {
		await open(<Host />);
		await press(byId("f-cancel"));
		await settle();
		expect(dialog()).toBeNull();
		expect(document.activeElement).toBe(byId("opener"));
	});

	it("draws Cancel, the second action, then submit in that order @behaviour:form-dialog#second-action", async () => {
		await open(
			<Host
				second={{ label: "Save anyway", onClick: () => {}, testId: "f-second" }}
			/>,
		);
		const ids = Array.from(dialog()?.querySelectorAll("button") ?? [], (b) =>
			b.getAttribute("data-testid"),
		).filter((id) => id !== null);
		expect(ids).toEqual(["f-cancel", "f-second", "f-submit"]);
		expect(byId("f-second")?.textContent).toBe("Save anyway");
	});

	it("runs the second action's onClick, not onSubmit, and holds the dialog while its promise is pending @behaviour:form-dialog#second-action", async () => {
		const work = deferred();
		const onClick = vi.fn(() => work.promise);
		const onSubmit = vi.fn(async () => {});
		const onClosed = vi.fn();
		await open(
			<Host
				onSubmit={onSubmit}
				onClosed={onClosed}
				second={{ label: "Save anyway", onClick, testId: "f-second" }}
			/>,
		);
		await press(byId("f-second"));
		await press(byId("f-second"));
		expect(onClick).toHaveBeenCalledTimes(1);
		expect(onSubmit).not.toHaveBeenCalled();
		expect(dialog()?.getAttribute("aria-busy")).toBe("true");
		await pressEscape();
		await press(byId("f-cancel"));
		await settle();
		expect(dialog()).not.toBeNull();
		expect(onClosed).not.toHaveBeenCalled();
		await act(async () => work.resolve());
		await settle();
		expect(onClosed).toHaveBeenCalledTimes(1);
		expect(dialog()).toBeNull();
	});

	it("keeps the dialog open when the second action resolves false @behaviour:form-dialog#second-action", async () => {
		const onClick = vi.fn(async () => false);
		const onClosed = vi.fn();
		await open(
			<Host
				onClosed={onClosed}
				second={{ label: "Back", onClick, testId: "f-second" }}
			/>,
		);
		await press(byId("f-second"));
		await settle();
		expect(onClick).toHaveBeenCalledTimes(1);
		expect(dialog()).not.toBeNull();
		expect(dialog()?.querySelector("[role=alert]")).toBeNull();
		expect(onClosed).not.toHaveBeenCalled();
	});
});

function Bare({
	onSubmit,
	children,
}: {
	onSubmit: () => unknown;
	children: React.ReactNode;
}) {
	const [open, setOpen] = useState(false);
	return (
		<>
			<button type="button" data-testid="opener" onClick={() => setOpen(true)}>
				Open
			</button>
			<FormDialog
				open={open}
				onOpenChange={setOpen}
				title="Add script"
				submitLabel="Add"
				onSubmit={onSubmit}
				testId="f"
			>
				{children}
			</FormDialog>
		</>
	);
}

describe("FormDialog children", () => {
	it("does not submit when a form inside a child portal is submitted @behaviour:form-dialog#submit-keys", async () => {
		const onSubmit = vi.fn(async () => {});
		const onInner = vi.fn();
		await open(
			<Bare onSubmit={onSubmit}>
				{createPortal(
					<form
						data-testid="inner"
						onSubmit={(e) => {
							e.preventDefault();
							onInner();
						}}
					>
						<input data-testid="inner-field" />
					</form>,
					document.body,
				)}
			</Bare>,
		);
		const inner = byId("inner") as HTMLFormElement;
		await act(async () => inner.requestSubmit());
		await settle();
		expect(onInner).toHaveBeenCalledTimes(1);
		expect(onSubmit).not.toHaveBeenCalled();
	});

	it("asks Discard changes? on Escape after a checkbox is clicked without typing @behaviour:form-dialog#discard-changes", async () => {
		await open(
			<Bare onSubmit={() => {}}>
				<Checkbox aria-label="Include tests" />
			</Bare>,
		);
		await press(document.querySelector("[role=checkbox]"));
		await pressEscape();
		await settle();
		expect(dialog()).not.toBeNull();
		expect(discard()).not.toBeNull();
	});

	it("asks Discard changes? on Escape after an aria-pressed button is clicked without typing @behaviour:form-dialog#discard-changes", async () => {
		function Toggle() {
			const [on, setOn] = useState(false);
			return (
				<button
					type="button"
					aria-pressed={on}
					data-testid="toggle"
					onClick={() => setOn(!on)}
				>
					Star
				</button>
			);
		}
		await open(
			<Bare onSubmit={() => {}}>
				<Toggle />
			</Bare>,
		);
		await press(byId("toggle"));
		await pressEscape();
		await settle();
		expect(dialog()).not.toBeNull();
		expect(discard()).not.toBeNull();
	});
});

/** A field that is drawn only once what it needs has been read. */
function LateHost({ ready }: { ready: Promise<void> }) {
	const [open, setOpen] = useState(false);
	const [read, setRead] = useState(false);
	return (
		<>
			<button
				type="button"
				data-testid="opener"
				onClick={() => {
					setOpen(true);
					void ready.then(() => setRead(true));
				}}
			>
				Open
			</button>
			<FormDialog
				open={open}
				onOpenChange={setOpen}
				title="Share server"
				submitLabel="Share"
				onSubmit={async () => {}}
				testId="f"
			>
				{read && <input data-testid="name" />}
			</FormDialog>
		</>
	);
}

describe("FormDialog with a field read after it opened", () => {
	it("moves focus to the field when it arrives @behaviour:form-dialog#focus", async () => {
		const ready = deferred();
		await open(<LateHost ready={ready.promise} />);
		expect(byId("name")).toBeNull();
		await act(async () => ready.resolve());
		await settle();
		expect(document.activeElement?.getAttribute("data-testid")).toBe("name");
	});

	it("leaves focus where the person moved it", async () => {
		const ready = deferred();
		await open(<LateHost ready={ready.promise} />);
		await act(async () => byId("f-cancel")?.focus());
		await act(async () => closeButton()?.focus());
		await act(async () => ready.resolve());
		await settle();
		expect(document.activeElement).toBe(closeButton());
	});
});
