// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	CircleDot,
	Eye,
	Lock,
	Pencil,
	Shield,
	ShieldOff,
	Signal,
	SignalHigh,
	SignalLow,
	SignalMedium,
	TriangleAlert,
} from "lucide-react";
import { describe, expect, it } from "vitest";
import { effortIcon, modeIcon, modeIsDanger } from "./picker-icons";

describe("modeIcon", () => {
	it("returns Lock for default, manual and ask", () => {
		expect(modeIcon("default")).toBe(Lock);
		expect(modeIcon("manual")).toBe(Lock);
		expect(modeIcon("ask")).toBe(Lock);
	});

	it("returns Pencil for acceptEdits, accept-edits and autoEdit", () => {
		expect(modeIcon("acceptEdits")).toBe(Pencil);
		expect(modeIcon("accept-edits")).toBe(Pencil);
		expect(modeIcon("autoEdit")).toBe(Pencil);
	});

	it("returns Eye for plan and read-only", () => {
		expect(modeIcon("plan")).toBe(Eye);
		expect(modeIcon("read-only")).toBe(Eye);
	});

	it("returns Shield for auto", () => {
		expect(modeIcon("auto")).toBe(Shield);
	});

	it("returns ShieldOff for bypassPermissions, full-access, full and yolo", () => {
		for (const id of ["bypassPermissions", "full-access", "full", "yolo"]) {
			expect(modeIcon(id)).toBe(ShieldOff);
		}
		expect(modeIcon("yolo")).not.toBe(TriangleAlert);
	});

	it("returns CircleDot for something-else", () => {
		expect(modeIcon("something-else")).toBe(CircleDot);
	});
});

describe("modeIsDanger", () => {
	it("is true for full access and the bypass family", () => {
		expect(modeIsDanger("full-access")).toBe(true);
		expect(modeIsDanger("bypassPermissions")).toBe(true);
		expect(modeIsDanger("yolo")).toBe(true);
	});

	it("is false for supervised and the ask-first modes", () => {
		expect(modeIsDanger("supervised")).toBe(false);
		expect(modeIsDanger("default")).toBe(false);
		expect(modeIsDanger("manual")).toBe(false);
		expect(modeIsDanger("ask")).toBe(false);
	});
});

describe("effortIcon", () => {
	it("returns SignalLow for low, SignalMedium for medium, SignalHigh for high, and Signal for max", () => {
		expect(effortIcon("low")).toBe(SignalLow);
		expect(effortIcon("medium")).toBe(SignalMedium);
		expect(effortIcon("high")).toBe(SignalHigh);
		expect(effortIcon("max")).toBe(Signal);
	});
});
