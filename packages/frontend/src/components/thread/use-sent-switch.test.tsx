// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type SentSwitch, useSentSwitch } from "./use-sent-switch";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const refresh = vi.fn();
let sent: SentSwitch | null;
let send: (s: SentSwitch) => void;
let root: Root;
function Probe({ harness, active }: { harness: string; active: boolean }) {
	[sent, send] = useSentSwitch({ harness, active, refresh });
	return null;
}
const draw = (harness: string, active: boolean) =>
	act(async () => root.render(<Probe harness={harness} active={active} />));

beforeEach(async () => {
	vi.useFakeTimers();
	refresh.mockClear();
	root = createRoot(document.createElement("div"));
	await draw("claude-code", false);
	await act(async () => send({ harness: "opencode" }));
});
afterEach(async () => {
	await act(async () => root.unmount());
	vi.useRealTimers();
});

describe("a thread switched to another agent", () => {
	it("shows the new agent at once and reads the row every 2 s until it names that agent", async () => {
		expect(sent).toEqual({ harness: "opencode" });
		await act(async () => vi.advanceTimersByTime(4_000));
		expect(refresh).toHaveBeenCalledTimes(2);
		await draw("opencode", true);
		expect(sent).toBeNull();
		await act(async () => vi.advanceTimersByTime(10_000));
		expect(refresh).toHaveBeenCalledTimes(2);
	});

	it("goes back to the thread's own agent when the run ends without switching", async () => {
		await draw("claude-code", true);
		expect(sent).toEqual({ harness: "opencode" });
		await draw("claude-code", false);
		expect(sent).toBeNull();
	});
});
