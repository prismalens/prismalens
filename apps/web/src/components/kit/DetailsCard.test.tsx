// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderWithApp } from "@/test/render";
import { DetailsDock } from "./DetailsCard";
import type { BoxSlot, DetailsRow } from "./details";

const LAYOUT: readonly BoxSlot[] = [{ id: "work", rows: 1 }];
const ROWS: DetailsRow[] = [
	{ id: "branch", group: "work", priority: 1, label: "main" },
];

describe("DetailsDock", () => {
	let realRO: typeof globalThis.ResizeObserver;
	let roCallback: ResizeObserverCallback | null = null;

	beforeEach(() => {
		realRO = globalThis.ResizeObserver;
		roCallback = null;
		globalThis.ResizeObserver = class {
			constructor(cb: ResizeObserverCallback) {
				roCallback = cb;
			}
			observe() {}
			unobserve() {}
			disconnect() {}
		} as unknown as typeof globalThis.ResizeObserver;
	});

	afterEach(() => {
		globalThis.ResizeObserver = realRO;
	});

	const resize = async (width: number) => {
		await act(async () => {
			roCallback?.(
				[{ contentRect: { width, height: 400 } } as ResizeObserverEntry],
				{} as ResizeObserver,
			);
		});
	};

	it("renders details-button when narrow by default, and hides both card and button when button={false}", async () => {
		const app = await renderWithApp(
			<DetailsDock rows={ROWS} layout={LAYOUT} button={false}>
				<div data-testid="transcript-col">Transcript</div>
			</DetailsDock>,
		);

		await resize(600);
		expect(
			app.container.querySelector('[data-testid="transcript-col"]'),
		).not.toBeNull();
		expect(
			app.container.querySelector('[data-testid="details-button"]'),
		).toBeNull();
		expect(
			app.container.querySelector('[data-testid="details-card"]'),
		).toBeNull();
		expect(
			app.container
				.querySelector('[data-testid="details-dock"]')
				?.getAttribute("data-dock"),
		).toBe("off");

		await app.rerender(
			<DetailsDock rows={ROWS} layout={LAYOUT}>
				<div data-testid="transcript-col">Transcript</div>
			</DetailsDock>,
		);
		expect(
			app.container
				.querySelector('[data-testid="details-dock"]')
				?.getAttribute("data-dock"),
		).toBe("button");
		expect(
			app.container.querySelector('[data-testid="details-button"]'),
		).not.toBeNull();
	});

	it("still docks the card beside the transcript when wide even with button={false}", async () => {
		const app = await renderWithApp(
			<DetailsDock rows={ROWS} layout={LAYOUT} button={false}>
				<div data-testid="transcript-col">Transcript</div>
			</DetailsDock>,
		);

		await resize(900);
		expect(
			app.container
				.querySelector('[data-testid="details-dock"]')
				?.getAttribute("data-dock"),
		).toBe("docked");
		expect(
			app.container.querySelector('[data-testid="details-card"]'),
		).not.toBeNull();
		expect(
			app.container.querySelector('[data-testid="details-button"]'),
		).toBeNull();
	});

	it("docks the card when resized from narrow to wide with button={false}", async () => {
		const app = await renderWithApp(
			<DetailsDock rows={ROWS} layout={LAYOUT} button={false}>
				<div data-testid="transcript-col">Transcript</div>
			</DetailsDock>,
		);

		await resize(600);
		expect(
			app.container
				.querySelector('[data-testid="details-dock"]')
				?.getAttribute("data-dock"),
		).toBe("off");
		expect(
			app.container.querySelector('[data-testid="details-button"]'),
		).toBeNull();
		expect(
			app.container.querySelector('[data-testid="details-card"]'),
		).toBeNull();

		await resize(900);
		expect(
			app.container
				.querySelector('[data-testid="details-dock"]')
				?.getAttribute("data-dock"),
		).toBe("docked");
		expect(
			app.container.querySelector('[data-testid="details-card"]'),
		).not.toBeNull();
		expect(
			app.container.querySelector('[data-testid="details-button"]'),
		).toBeNull();
	});
});
