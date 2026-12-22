// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:core

import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";
import { hoverShifts, measurePage, measureShape } from "./page-measure";

// The matrix's tap-overlap count followed wherever the shot left the scroll: turn rows under the
// sticky header or the composer counted against their controls (#1238). This page holds that
// scroll still: one row fully under a sticky header, one 8 px under a fixed composer, and one
// hanging 14 px past its scroll pane's edge over the control below it.
const PAGE = `<!doctype html><style>
	body { margin: 0; font: 14px sans-serif; }
	button { border: 0; padding: 0; }
	header { position: sticky; top: 0; height: 34px; background: #222; z-index: 2; }
	header button { width: 40px; height: 34px; }
	.row { position: absolute; left: 0; width: 300px; height: 34px; }
	footer { position: fixed; bottom: 0; left: 0; right: 0; height: 48px; background: #222; z-index: 2; }
	footer button { width: 80px; height: 38px; }
	.pair { position: absolute; top: 300px; left: 20px; display: flex; gap: 2px; }
	.pair button { position: relative; width: 36px; height: 36px; }
	.pair button::after { content: ""; position: absolute; width: 48px; height: 48px; left: -6px; top: -6px; }
	.pane { position: absolute; top: 360px; left: 0; width: 390px; height: 100px; overflow: auto; }
	.pane > div { position: relative; height: 300px; }
	.send { position: absolute; top: 460px; left: 0; width: 80px; height: 38px; }
</style>
<header><button>Menu</button></header>
<main>
	<button class="row" style="top: 0">Under the header</button>
	<button class="row" style="top: 526px">Under the composer</button>
	<div class="pair"><button>Copy</button><button>Fork</button></div>
	<div class="pane"><div><button class="row" style="top: 80px">Past the pane's edge</button></div></div>
	<button class="send">Send</button>
</main>
<footer><button>Reply</button></footer>`;

test.use({ viewport: { width: 390, height: 600 } });

test("a control under a sticky header or a fixed composer is no tap overlap, and a real one still counts (#1238)", async ({
	page,
}) => {
	await page.setContent(PAGE);
	const { tapOverlaps } = await page.evaluate(measurePage);
	expect(tapOverlaps).toEqual(["Copy / Fork 10x48"]);
});

// One list and one box, drawn right and then with one rule broken at a time.
const threads = (o: {
	tall?: boolean;
	shove?: boolean;
	cover?: boolean;
	bare?: boolean;
	pink?: boolean;
}) => `<!doctype html><style>
	body { margin: 0; font: 14px sans-serif; }
	a { display: flex; width: 300px; height: 50px; }
	[data-testid=row-title] { flex: 1; }
	i { display: none; width: 40px; }
	${o.shove ? "a:hover i { display: block; }" : ""}
	${o.cover ? "a { position: relative; } a:hover i { display: block; position: absolute; inset: 0 0 0 auto; width: 60px; background: #ddd; }" : ""}
	svg { width: 14px; height: 14px; }
</style>
${[
	o.cover ? "Rotate the secrets in every region today" : "Rotate the secrets",
	"Draft the rollback",
]
	.map(
		(title, n) => `<div data-testid="thread-row-wrap"><a href="#" data-list-row>
	<span data-status="question" style="color: ${o.pink && n ? "rgb(255, 0, 128)" : "rgb(200, 120, 0)"}"><svg></svg></span>
	<span data-testid="row-title">${title}</span><i>Settle</i></a>${o.tall && n ? "<p style='margin: 0; height: 20px'>Run it?</p>" : ""}</div>`,
	)
	.join("")
	.replaceAll(o.bare ? /data-testid="[^"]*"/g : /$^/g, "")}
<a data-status="active" style="color: red">Home</a><a data-status="active" style="color: blue">Settings</a>
<section data-testid="details-card"><div data-block="workspace"></div><div data-block="code"></div></section>`;

test.describe("the thread surfaces' constant shape", () => {
	test("rows without the marks the measures read are named, not passed over", async ({
		page,
	}) => {
		await page.setContent(threads({ bare: true }));
		const { unwrappedRows } = await page.evaluate(measureShape);
		expect(unwrappedRows).toBe(2);
		expect(await hoverShifts(page)).toEqual([
			"Rotate the secrets: no row-title to read",
			"Draft the rollback: no row-title to read",
		]);
	});

	test("rows of one height, still titles and one colour a state measure as no fault", async ({
		page,
	}) => {
		await page.setContent(threads({}));
		expect(await page.evaluate(measureShape)).toEqual({
			rowHeights: ["50 px: Rotate the secretsSettle"],
			unwrappedRows: 0,
			stateLooks: [],
			boxBlocks: ["workspace", "code"],
		});
		expect(await hoverShifts(page)).toEqual([]);
	});

	test("a row that grows with its question is a second row height", async ({
		page,
	}) => {
		await page.setContent(threads({ tall: true }));
		const { rowHeights } = await page.evaluate(measureShape);
		expect(rowHeights).toEqual([
			"50 px: Rotate the secretsSettle",
			"70 px: Draft the rollbackSettle",
		]);
	});

	test("a title that hover buttons push narrower is a shift on each row", async ({
		page,
	}) => {
		await page.setContent(threads({ shove: true }));
		expect(await hoverShifts(page)).toEqual([
			"Rotate the secrets: moved 0 px, width -40 px",
			"Draft the rollback: moved 0 px, width -40 px",
		]);
	});

	test("a title whose end a hover button covers is named, and a short one beside it is not", async ({
		page,
	}) => {
		await page.setContent(threads({ cover: true }));
		expect(await hoverShifts(page)).toEqual([
			"Rotate the secrets in every region today: covered",
		]);
	});

	test("one state in two colours is named with both", async ({ page }) => {
		await page.setContent(threads({ pink: true }));
		const { stateLooks } = await page.evaluate(measureShape);
		expect(stateLooks).toEqual([
			"question: rgb(200, 120, 0) / rgb(255, 0, 128)",
		]);
	});
});
