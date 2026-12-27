// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { askRefusal } from "./ask-refusal";

describe("ask-refusal", () => {
	describe("askRefusal", () => {
		it("returns null when onHost is true", () => {
			expect(
				askRefusal(
					{ kind: "permission", requiresHost: true },
					true, // onHost
				),
			).toBe(null);
		});

		it("returns null when a paired device may answer it", () => {
			expect(
				askRefusal(
					{ kind: "permission", requiresHost: false },
					false, // onHost
				),
			).toBe(null);
		});

		it("refuses a tool's ask with the toolAsk sentence", () => {
			const res = askRefusal(
				{ kind: "permission", requiresHost: true },
				false,
			);
			expect(res).toEqual({
				reason: "toolAsk",
				text: "Only the computer running PrismaLens can answer this: a PrismaLens tool asked, and its answers stay on that computer.",
			});
		});

		it("refuses a secret on a paired device with the secret sentence", () => {
			expect(
				askRefusal({ kind: "secret", requiresHost: false }, false),
			).toEqual({
				reason: "secret",
				text: "Only the computer running PrismaLens can answer this: a secret is typed on that computer, never sent from a paired device.",
			});
		});
	});
});
