// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DeletionImpactSection } from "./DeletionImpactSection";

const empty = { connections: [], repositories: [] };

describe("DeletionImpactSection (#831 w6-7)", () => {
	it("says the empty line when nothing is affected", () => {
		const html = renderToStaticMarkup(
			<DeletionImpactSection
				impact={empty}
				showConnections={false}
				emptyLine="Nothing uses this token."
			/>,
		);
		expect(html).toContain("Nothing uses this token.");
		expect(html).not.toContain("cannot be undone");
	});

	it("names the repository that falls back to Auto, and that it cannot be undone", () => {
		const html = renderToStaticMarkup(
			<DeletionImpactSection
				impact={{
					...empty,
					repositories: [
						{
							id: "00000000-0000-4000-8000-000000000001",
							fullName: "acme/booklogr",
						},
					],
				}}
				showConnections={false}
				emptyLine="Nothing uses this token."
			/>,
		);
		expect(html).toContain("acme/booklogr");
		expect(html).toContain("falls back to Auto");
		expect(html).toContain("This cannot be undone.");
		expect(html).not.toContain("Nothing uses this token.");
	});
});
