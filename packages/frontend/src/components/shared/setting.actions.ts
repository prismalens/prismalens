// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { BrushCleaning, Download, Link2, RotateCcw, X } from "lucide-react";
import {
	defineAction,
	defineObject,
	type Facts,
} from "@/components/kit/actions";
import { copyText } from "@/lib/clipboard";

/** One row on a Settings page. */
export type SettingCtx = {
	/** A link that lands on the row (Settings search's anchor). */
	link: string;
	facts: Facts<"changed" | "linkable">;
} & (
	| {
			reset: () => void;
			clearCaches?: never;
			updateDesktop?: never;
			cancelHeld?: never;
	  }
	| {
			clearCaches: () => Promise<unknown>;
			reset?: never;
			updateDesktop?: never;
			cancelHeld?: never;
	  }
	| {
			updateDesktop: () => Promise<unknown>;
			reset?: never;
			clearCaches?: never;
			cancelHeld?: never;
	  }
	| {
			cancelHeld: () => Promise<unknown>;
			reset?: never;
			clearCaches?: never;
			updateDesktop?: never;
	  }
);

/** The setting object: the context its actions run with and the states they test. */
export const settingObject = defineObject<SettingCtx, "changed" | "linkable">(
	"setting",
);

export const settingReset = defineAction({
	id: "setting.reset",
	label: "Reset to default",
	icon: RotateCcw,
	when: (f) => !!f.is?.changed,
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

export const settingCancelHeldUpdate = defineAction({
	id: "setting.cancelHeldUpdate",
	label: "Cancel the waiting install",
	icon: X,
	placement: "form",
	target: (ctx) => ctx.link,
	run: (ctx) => ctx.cancelHeld?.(),
});

export const settingCopyLink = defineAction({
	id: "setting.copyLink",
	label: "Copy link",
	icon: Link2,
	when: (f) => !!f.is?.linkable,
	run: (c) => void copyText(c.link),
});
