// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Check, CornerDownRight, MonitorSmartphone } from "lucide-react";
import {
	defineAction,
	defineObject,
	type Facts,
} from "@/components/kit/actions";

/** The box's draft: which copy to keep after another device changed it, or sending it now. */
export interface DraftCtx {
	keepMine?: () => void;
	useTheirs?: () => void;
	/** Set on the send button while a thread's line is in use. */
	send?: {
		/** Names what sending now does to the work, such as "Stops the current work, then sends". */
		label: string;
		now: () => void;
	};
	facts: Facts<"sendable">;
}

/** The draft object: the context its actions run with. */
export const draftObject = defineObject<DraftCtx, "sendable">("draft");

export const draftKeepMine = defineAction({
	id: "draft.keepMine",
	label: "Keep mine",
	icon: Check,
	run: (c) => c.keepMine?.(),
});

export const draftUseTheirs = defineAction({
	id: "draft.useTheirs",
	label: "Use theirs",
	icon: MonitorSmartphone,
	run: (c) => c.useTheirs?.(),
});

export const draftSendNow = defineAction({
	id: "draft.sendNow",
	label: (c) => c.send?.label ?? "Send now",
	icon: CornerDownRight,
	disabled: (f) => (f.is?.sendable ? false : "Write a message first"),
	run: (c) => c.send?.now(),
});
