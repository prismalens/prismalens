// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { CornerDownRight } from "lucide-react";
import {
	defineAction,
	defineObject,
	type Facts,
} from "@/components/kit/actions";

type SendState = "sendable";

/** The words in the box while a thread's line is in use. */
export interface SendCtx {
	/** Names what sending now does to the work, such as "Stops the current work, then sends". */
	label: string;
	sendNow: () => void;
	facts: Facts<SendState>;
}

export const sendObject = defineObject<SendCtx, SendState>("send");

export const sendNow = defineAction({
	id: "send.now",
	label: (c) => c.label,
	icon: CornerDownRight,
	disabled: (f) => (f.is?.sendable ? false : "Write a message first"),
	run: (c) => c.sendNow(),
});
