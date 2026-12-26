// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { expect, it, vi } from "vitest";
import type { AppCtx } from "@/components/shell/app.actions";
import { FaultBoundary } from "@/components/shell/Fault";
import { renderWithApp } from "@/test/render";
import { SurfaceList } from "./Surface";

vi.mock("./SurfaceMenus", () => {
	throw new Error("offline");
});

it("a list whose code does not load gives way to the panel's notice, which can load it again", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	await renderWithApp(
		<FaultBoundary place="panel">
			<SurfaceList
				id="pane.open"
				ctx={{ facts: { is: {} } } as AppCtx}
				testId="panel-open"
			/>
		</FaultBoundary>,
	);
	await act(async () => {
		await vi.dynamicImportSettled();
	});
	expect(document.querySelectorAll('[data-testid="fault-retry"]')).toHaveLength(
		1,
	);
});
