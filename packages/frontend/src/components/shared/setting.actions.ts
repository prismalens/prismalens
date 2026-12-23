// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	BrushCleaning,
	Copy,
	Download,
	Link2,
	RotateCcw,
	Undo2,
} from "lucide-react";
import {
	defineAction,
	defineObject,
	type Facts,
} from "@/components/kit/actions";
import { copyText } from "@/lib/clipboard";

type SettingFact =
	"changed" | "editable" | "undoable" | "linkable" | "copyable";

/** One row on a Settings page. */
export type SettingCtx = {
	/** Puts back the value before the last change. */
	undo?: () => void;
	/** Its value as words; absent where it has none to copy. */
	value?: string;
	/** A link that lands on the row (Settings search's anchor). */
	link: string;
	facts: Facts<SettingFact>;
} & (
	| { reset: () => void; clearCaches?: never; updateDesktop?: never }
	| {
			clearCaches: () => Promise<unknown>;
			reset?: never;
			updateDesktop?: never;
	  }
	| {
			updateDesktop: () => Promise<unknown>;
			reset?: never;
			clearCaches?: never;
	  }
);

/** The setting object: the context its actions run with and the states they test. */
export const settingObject = defineObject<SettingCtx, SettingFact>("setting");

export const settingUndo = defineAction({
	id: "setting.undo",
	label: "Undo last change",
	icon: Undo2,
	when: (f) => !!f.is?.editable,
	disabled: (f) => !f.is?.undoable,
	run: (c) => c.undo?.(),
});

export const settingReset = defineAction({
	id: "setting.reset",
	label: "Reset to default",
	icon: RotateCcw,
	when: (f) => !!f.is?.editable || !!f.is?.changed,
	disabled: (f) => !f.is?.changed,
	run: (c) => c.reset?.(),
});

export const settingClearCaches = defineAction({
	id: "setting.clearCaches",
	label: "Clear caches",
	icon: BrushCleaning,
	placement: "form",
	target: (ctx) => ctx.link,
	run: (ctx) => ctx.clearCaches?.(),
});

export const settingUpdateDesktop = defineAction({
	id: "setting.updateDesktop",
	label: "Update desktop app",
	icon: Download,
	placement: "form",
	target: (ctx) => ctx.link,
	run: (ctx) => ctx.updateDesktop?.(),
});

export const settingCopyValue = defineAction({
	id: "setting.copyValue",
	label: "Copy value",
	icon: Copy,
	when: (f) => !!f.is?.copyable,
	run: (c) => void copyText(c.value ?? ""),
});

export const settingCopyLink = defineAction({
	id: "setting.copyLink",
	label: "Copy link",
	icon: Link2,
	when: (f) => !!f.is?.linkable,
	run: (c) => void copyText(c.link),
});
