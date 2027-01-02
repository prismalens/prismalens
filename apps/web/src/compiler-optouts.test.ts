// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";

const files = import.meta.glob<string>(
	["./{components,hooks,routes}/**/*.tsx", "!**/*.test.tsx"],
	{ query: "?raw", import: "default", eager: true },
);

// These answer from state React Compiler cannot see, so a compiled caller keeps the first answer.
const LIVE =
	/(?<![.\w])(?<!function )(actionPending|isPending|liveRow|entryOf|surfaceEntries|statusReason|infoReason|cronWords)\(/;

describe("React Compiler opt-outs", () => {
	it("every component that reads action or cron-word state while drawing opts out", () => {
		const callers = Object.entries(files).filter(([, source]) =>
			LIVE.test(source),
		);
		expect(
			callers
				.filter(([, source]) => !/^"use no memo";/m.test(source))
				.map(([file]) => file),
		).toEqual([]);
		// The pattern still finds the readers, so an empty list above means something.
		expect(callers.map(([file]) => file)).toContain(
			"./components/kit/ActionButton.tsx",
		);
	});
});
