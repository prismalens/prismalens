// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { FailMark } from "./FailMark";

it.each([
	[60, 60, "60 failed, then passed"],
	[3, 1, "3 failed, 1 then passed"],
	[3, undefined, "3 failed"],
])("names %i failures with %s made good", (n, fixed, name) => {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	act(() =>
		root.render(
			<TooltipProvider>
				<FailMark n={n} fixed={fixed} />
			</TooltipProvider>,
		),
	);
	const mark = host.querySelector('[data-testid="tools-failed"]');
	expect(mark?.getAttribute("aria-label")).toBe(name);
	act(() => root.unmount());
	host.remove();
});
