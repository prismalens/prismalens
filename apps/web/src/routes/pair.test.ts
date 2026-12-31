// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { claimStops, PairView } from "./pair";

describe("PairView revocation copy (f6)", () => {
	it("shows 'This device was revoked...' when server indicates revoked cookie", () => {
		const html = renderToStaticMarkup(
			React.createElement(PairView, {
				token: "",
				operatorReason: "revoked",
				redeem: { isError: false, error: null },
				onPaste: () => undefined,
			}),
		);

		expect(html).toContain(
			"This device was revoked on the machine running PrismaLens. Ask for a new pairing link.",
		);
		expect(html).not.toContain("Nothing to pair");
	});

	it("shows 'Nothing to pair' when request has no token and is not revoked", () => {
		const html = renderToStaticMarkup(
			React.createElement(PairView, {
				token: "",
				operatorReason: null,
				redeem: { isError: false, error: null },
				onPaste: () => undefined,
			}),
		);

		expect(html).toContain("Nothing to pair");
		expect(html).not.toContain("This device was revoked");
	});
});

describe("claimStops", () => {
	const refused = (reason: string, message: string) =>
		Object.assign(new Error(message), { data: { reason } });
	const page = (refusal: unknown) =>
		renderToStaticMarkup(
			React.createElement(PairView, {
				token: "t",
				redeem: { isError: true, error: claimStops(refusal) },
				onPaste: () => undefined,
			}),
		);

	it("lets an operator's link opened away from the host pair this browser", () => {
		expect(claimStops(refused("not-host", "Only on the host."))).toBeNull();
	});

	it("stops at a device's link under Could not pair, which does not call that link invalid", () => {
		const html = page(refused("invalid", "Not an operator link."));
		expect(html).toContain("Could not pair");
		expect(html).toContain("Not an operator link.");
		expect(html).not.toContain("This link is not valid.");
	});

	it("says a used link was used", () => {
		expect(page(refused("used", "Used."))).toContain(
			"This link has been used.",
		);
	});
});
