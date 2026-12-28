// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { waitForUi } from "@/test/wait-for-ui";
import { ArtifactCard } from "./artifact-lazy";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

describe("a published page shown for the first time", () => {
	it("holds its title and the page's room until the card draws the page", async () => {
		const host = document.body.appendChild(document.createElement("div"));
		const root = createRoot(host);
		const q = (id: string) => host.querySelector(`[data-testid="${id}"]`);
		act(() =>
			root.render(
				<TooltipProvider>
					<ul>
						<ArtifactCard
							artifact={{
								id: "a1",
								title: "Latency report",
								html: "<p>slow</p>",
								at: "2026-01-02T03:04:00.000Z",
							}}
						/>
					</ul>
				</TooltipProvider>,
			),
		);
		const standIn = q("artifact-card-loading");
		expect(standIn?.querySelector(".truncate")?.textContent).toBe(
			"Latency report",
		);
		expect(standIn?.querySelector(".h-80")?.childElementCount).toBe(0);
		await waitForUi(() => expect(q("artifact-frame")?.tagName).toBe("IFRAME"));
		expect(q("artifact-card-loading")).toBeNull();
		act(() => root.unmount());
		host.remove();
	});
});
