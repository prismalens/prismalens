// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { beforeEach, describe, expect, it } from "vitest";
import type { PrCtx } from "@/components/thread/panel/pr.actions";
import { resetAdmission } from "./admission";
import { entryOf, runAction } from "./registry";

function ctx(refresh: () => unknown): PrCtx {
	return {
		url: "https://example.test/pr/1",
		openPanel: () => undefined,
		refresh: refresh as () => void,
		draftFix: () => undefined,
		fixChecks: () => undefined,
		fixComments: () => undefined,
		facts: { is: { refreshable: true } },
	};
}

describe("runAction", () => {
	beforeEach(() => {
		resetAdmission();
	});

	it("returns true and sends nothing when the target is already running, and entryOf shows pending and Running @behaviour:action#busy-consumed", async () => {
		let release: (value: string) => void = () => {};
		const held = new Promise<string>((resolve) => {
			release = resolve;
		});
		let calls = 0;
		const target = ctx(() => {
			calls += 1;
			return held;
		});
		const first = runAction("pr.refresh", target);
		const second = runAction("pr.refresh", target);
		const entry = entryOf("pr.refresh", target);
		expect(first).toBe(true);
		expect(second).toBe(true);
		expect(calls).toBe(1);
		expect(entry?.id).toBe("refresh");
		expect(entry?.label).toBe("Refresh");
		expect(entry?.disabled).toBe(true);
		expect(entry?.pending).toBe(true);
		expect(entry?.why).toBe("Running");
		release("done");
		await held;
	});
});
