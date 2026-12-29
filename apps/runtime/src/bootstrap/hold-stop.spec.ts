// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, it } from "vitest";
import { holdStop } from "./hold-stop.js";

it("answers the first signal that came while it held them, and listens no more", () => {
	const before = process.listenerCount("SIGUSR2");
	const release = holdStop(["SIGUSR2", "SIGWINCH"]);
	process.emit("SIGUSR2", "SIGUSR2");
	process.emit("SIGWINCH", "SIGWINCH");

	expect(release()).toBe("SIGUSR2");
	expect(process.listenerCount("SIGUSR2")).toBe(before);
});

it("answers nothing when no signal came", () => {
	expect(holdStop(["SIGUSR2"])()).toBeUndefined();
});
