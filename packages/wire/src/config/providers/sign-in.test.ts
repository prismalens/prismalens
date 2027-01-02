// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	HARNESS_IDS,
	HARNESS_REGISTRY,
	harnessAuthPath,
} from "./harness.js";

describe("sign-in methods against the launch rows", () => {
	it("names only env vars its launch row passes to the agent, so a run's env can carry them", () => {
		const unread = HARNESS_IDS.flatMap((id) => {
			const row = HARNESS_REGISTRY[id];
			return row.signIn.methods.flatMap((m) =>
				(m.env ?? [])
					.filter((e) => !row.providerKeys.includes(e.name))
					.map((e) => `${id}.${m.id}: ${e.name}`),
			);
		});
		expect(unread).toEqual([]);
	});

	it("links each method's ACP id to a method its launch row sends", () => {
		const unsent = HARNESS_IDS.flatMap((id) => {
			const row = HARNESS_REGISTRY[id];
			const sends = (row.authenticate ?? []).map((a) => a.methodId);
			return row.signIn.methods
				.filter((m) => m.acp && !sends.includes(m.acp))
				.map((m) => `${id}.${m.id}: ${m.acp}`);
		});
		expect(unsent).toEqual([]);
	});

	it("runs Antigravity on the key when GEMINI_API_KEY is set, because its row then sends gemini-api-key", () => {
		expect([
			harnessAuthPath("antigravity", { GEMINI_API_KEY: "AIza-k" })?.id,
			harnessAuthPath("antigravity", {})?.id,
		]).toEqual(["api-key", "login"]);
	});
});
