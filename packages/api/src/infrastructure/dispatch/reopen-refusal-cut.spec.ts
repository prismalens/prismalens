// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { reopenRefusalCut } from "./dispatch.service.js";

describe("reopenRefusalCut (#1334 L3-04)", () => {
	it.each([
		["auth", { cause: "sign_in", text: "Codex needs you to sign in again before it can reopen this thread's session." }],
		["timeout", { cause: "reopen", text: "Codex did not answer within 120s when asked to reopen this thread's session. Resume asks again." }],
		["unclassified", { cause: "reopen", text: "Codex refused to reopen this thread's session: boom. Resume asks again; PrismaLens never starts a new session on its own." }],
	] as const)("a %s refusal cuts the turn with its exact reason", (kind, cut) => {
		expect(reopenRefusalCut(kind, "Codex", "boom")).toEqual(cut);
	});

	it.each(["missing", "provider", "exit"] as const)("a %s refusal leaves no cut: it has its own path", (kind) => {
		expect(reopenRefusalCut(kind, "Codex", "boom")).toBeNull();
	});
});
