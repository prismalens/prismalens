// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ArrowUp, Check, ListEnd, type LucideIcon } from "lucide-react";

/** What Enter does with the box's words. */
export type SendFace = "send" | "queue" | "save";

/** The send button shows the icon alone; the words are its hint and its name. */
export const SEND_FACE: Record<SendFace, { label: string; icon: LucideIcon }> =
	{
		send: { label: "Send", icon: ArrowUp },
		queue: { label: "Add to queue", icon: ListEnd },
		save: { label: "Save", icon: Check },
	};
