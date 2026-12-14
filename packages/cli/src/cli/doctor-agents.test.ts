// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import consola from "consola";
import { afterEach, describe, expect, it, vi } from "vitest";
import doctor from "./doctor.js";

const LINES = vi.hoisted(() => [
	"Claude Code: Ready (shared sign-in)",
	"Codex: codex missing. Install: https://www.npmjs.com/package/@openai/codex",
]);
vi.mock("@prismalens/api/agent-doctor", () => ({ agentDoctor: async () => LINES }));
vi.mock("@prismalens/api/clean", () => ({ cleanFromCli: async () => ({ bytes: 0, skipped: [] }) }));

afterEach(() => vi.restoreAllMocks());

describe("pl doctor agents (#1486)", () => {
	it("logs each agent line in order, then points at Settings", async () => {
		const log = vi.spyOn(consola, "log").mockImplementation(() => {});
		for (const level of ["success", "warn", "error"] as const)
			vi.spyOn(consola, level).mockImplementation(() => {});
		vi.spyOn(process, "exit").mockImplementation((() => {}) as never);

		await doctor.run?.({ args: { _: [] }, cmd: doctor, rawArgs: [] } as never);

		const logged = log.mock.calls.map(([line]) => String(line));
		expect(logged.filter((l) => l !== "")).toEqual([
			...LINES,
			"To add or check a coding agent, open Settings → Agents.",
		]);
	});
});
