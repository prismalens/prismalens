// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Copy, Eye, EyeOff, ListChecks, SquareTerminal } from "lucide-react";
import { defineAction } from "@/components/kit/actions";
import { copyText } from "@/lib/clipboard";

export const overShowCommands = defineAction({
	id: "details.showCommands",
	label: "Show commands",
	icon: SquareTerminal,
	when: (f) => !!f.is?.commands,
	run: (c) => c.over?.show(),
});

export const overCopyCommand = defineAction({
	id: "details.copyCommand",
	label: "Copy the newest",
	icon: Copy,
	when: (f) => !!f.is?.commands && !!f.is.copies,
	run: (c) => void copyText(c.over?.copy ?? ""),
});

export const overShowWatches = defineAction({
	id: "details.showWatches",
	label: "Show watches",
	icon: Eye,
	when: (f) => !!f.is?.watches,
	run: (c) => c.over?.show(),
});

export const overUnwatchAll = defineAction({
	id: "details.unwatchAll",
	label: "Stop watching all",
	icon: EyeOff,
	when: (f) => !!f.is?.watches,
	run: (c) => c.over?.unwatchAll?.(),
});

export const overShowPlan = defineAction({
	id: "details.showPlan",
	label: "Show plan",
	icon: ListChecks,
	when: (f) => !!f.is?.plan,
	run: (c) => c.over?.show(),
});

export const overCopyPlan = defineAction({
	id: "details.copyPlan",
	label: "Copy plan",
	icon: Copy,
	when: (f) => !!f.is?.plan,
	run: (c) => void copyText(c.over?.copy ?? ""),
});
