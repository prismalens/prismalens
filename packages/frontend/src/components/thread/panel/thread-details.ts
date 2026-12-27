// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadContext } from "@prismalens/contracts";

const OS_WORD: Record<ThreadContext["machine"]["os"], string> = {
	windows: "Windows",
	macos: "macOS",
	linux: "Linux",
	other: "",
};

/** The computer a thread works on, by its name and system. */
export function machineName({ machine }: Pick<ThreadContext, "machine">) {
	const os = OS_WORD[machine.os];
	return os ? `${machine.hostName} · ${os}` : machine.hostName;
}
