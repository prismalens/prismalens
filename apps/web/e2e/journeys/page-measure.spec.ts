// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:core

import { expect, type Page } from "@playwright/test";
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

// A thread list, a plain list and a box, drawn right and then with one rule broken at a time.
type Break = "tall" | "shove" | "cover" | "bare" | "pink" | "plain";
const listPage = (broken?: Break) => `<!doctype html><style>
	body { margin: 0; font: 14px sans-serif; }
	a, li, .row { display: flex; width: 300px; height: 50px; }
	ul { margin: 0; padding: 0; }
	[data-testid=thread-row] { flex: 1; }
	i { display: none; width: 40px; }
	svg { width: 14px; height: 14px; }
	${broken === "shove" ? ".row:hover i { display: block; }" : ""}
	${broken === "cover" ? ".row { position: relative; } .row:hover i { display: block; position: absolute; inset: 0 0 0 auto; width: 60px; background: #ddd; }" : ""}
	${broken === "plain" ? "li + li { height: 64px; } li:hover { padding-left: 6px; }" : ""}
</style>
${["Rotate the secrets in every region today", "Draft the rollback"]
	.map(
		(title, n) => `<div data-testid="thread-row-wrap"><div class="row">
	<span data-status="question" style="color: ${broken === "pink" && n ? "rgb(255, 0, 128)" : "rgb(200, 120, 0)"}"><svg></svg></span>
	<a href="#" data-testid="thread-row" data-list-row>${title}</a><i>Settle</i></div>${broken === "tall" && n ? "<p style='margin: 0; height: 20px'></p>" : ""}</div>`,
	)
	.join("")
	.replaceAll(broken === "bare" ? /data-testid="[^"]*"/g : /$^/g, "")}
<ul aria-label="Devices"><li><b>Laptop</b><button>Remove</button></li><li><b>Phone</b><button>Remove</button></li></ul>
<ul data-at="1"><li><button>Copy</button></li><li style="height: 90px"><button>Copy</button></li></ul>
<ul data-testid="transcript"><li><button>Retry</button></li><li style="height: 90px"><button>Retry</button></li></ul>
<a data-status="active" style="color: red">Home</a>
<section data-testid="details-card"><div data-block="workspace"></div><div data-block="code"></div></section>`;

test.describe("constant shape on every list", () => {
	const read = async (page: Page, broken?: Break) => {
		await page.setContent(listPage(broken));
		const shape = await page.evaluate(measureShape);
		return { ...shape, hover: await hoverShifts(page) };
	};

	test("lists of even rows with still titles have no fault, and a conversation's items may differ", async ({
		page,
	}) => {
		expect(await read(page)).toEqual({
			rowHeights: [],
			looks: { question: ["rgb(200, 120, 0)"] },
			boxBlocks: ["workspace", "code"],
			hover: [],
		});
	});

	test("on a page of several boxes the fullest one's order is read, not all of them end to end", async ({
		page,
	}) => {
		const box = (...blocks: string[]) =>
			`<section data-testid="details-card">${blocks.map((b) => `<div data-block="${b}"></div>`).join("")}</section>`;
		await page.setContent(
			box("project") +
				box("project", "context", "scripts") +
				box("project", "scripts"),
		);
		expect((await page.evaluate(measureShape)).boxBlocks).toEqual([
			"project",
			"context",
			"scripts",
		]);
	});

	test("a thread row that grows with its question is named with both heights", async ({
		page,
	}) => {
		expect((await read(page, "tall")).rowHeights).toEqual([
			"threads: 70 px beside 50 px: Draft the rollbackSettle",
		]);
	});

	test("a plain list is held to the same rules as the threads", async ({
		page,
	}) => {
		const { rowHeights, hover } = await read(page, "plain");
		expect(rowHeights).toEqual(["Devices: 64 px beside 50 px: PhoneRemove"]);
		expect(hover).toEqual([
			"Laptop: moved 6,0 px, width 0 px",
			"Phone: moved 6,0 px, width 0 px",
		]);
	});

	test("a title that hover buttons push narrower is a shift on each row", async ({
		page,
	}) => {
		expect((await read(page, "shove")).hover).toEqual([
			"Rotate the secrets in every region today: moved 0,0 px, width -40 px",
			"Draft the rollback: moved 0,0 px, width -40 px",
		]);
	});

	test("a title whose end a hover button covers is named, and a short one beside it is not", async ({
		page,
	}) => {
		expect((await read(page, "cover")).hover).toEqual([
			"Rotate the secrets in every region today: covered",
		]);
	});

	test("thread rows without the mark their height is read on are named, not passed over", async ({
		page,
	}) => {
		expect((await read(page, "bare")).rowHeights).toEqual([
			"threads: no thread-row-wrap: Rotate the secrets in every region today",
			"threads: no thread-row-wrap: Draft the rollback",
		]);
	});

	test("one state in two colours is read with both", async ({ page }) => {
		expect((await read(page, "pink")).looks).toEqual({
			question: ["rgb(200, 120, 0)", "rgb(255, 0, 128)"],
		});
	});
});
