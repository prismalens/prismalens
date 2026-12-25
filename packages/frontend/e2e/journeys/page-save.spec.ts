// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

/**
 * A page an agent published is static in the app and in the saved file: nothing in it
 * opens a tab, leaves the frame or reaches the network, and Save writes what the person saw.
 * It reads well in both themes, whatever colours it sets.
 */

import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { pathToFileURL } from "node:url";
import {
	type Browser,
	type BrowserContext,
	expect,
	type FrameLocator,
	type Locator,
	type Page,
} from "@playwright/test";
import type { CanonicalEvent } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { test } from "../steps/fixtures";
import {
	INVESTIGATION_ID,
	installStreamDouble,
	RUN_ID,
	serveChat,
} from "./live-stream-fixtures";

const TITLE = "Pool état 01h05";
const FILE_NAME = "Pool état 01h05.html";
const KEPT = "Kept text";
const FAILED = "Couldn’t save this page. Try again, or pick another folder.";

async function startSink() {
	let requests = 0;
	let connections = 0;
	const server = createServer((_, res) => {
		requests++;
		res.end("sink");
	});
	server.on("connection", () => connections++);
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	return {
		url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
		seen: () => ({ requests, connections }),
		close: () => {
			server.closeAllConnections();
			server.close();
		},
	};
}

async function serveArtifact(page: Page, html: string): Promise<void> {
	const at = "2026-10-10T01:05:00.000Z";
	const event: CanonicalEvent = {
		kind: "artifact_published",
		runId: RUN_ID,
		branchId: "main",
		path: [],
		seq: 0,
		ts: at,
		artifact: { id: "a1", title: TITLE, html, at },
	};
	await installStreamDouble(page);
	await serveChat(page, [event]);
}

async function openThread(page: Page, html: string): Promise<void> {
	await serveArtifact(page, html);
	await page.goto(threadPath(INVESTIGATION_ID));
	await expect(page.getByTestId("artifact-frame")).toBeVisible();
}

const noPickers = (page: Page) =>
	page.addInitScript(() => {
		Reflect.deleteProperty(window, "showSaveFilePicker");
		Reflect.deleteProperty(window, "showOpenFilePicker");
	});

/** Clicks Save by download and returns where the file landed. */
async function save(
	page: Page,
	scope: "artifact-card" | "artifact-preview",
): Promise<string> {
	const started = page.waitForEvent("download");
	await page.getByTestId(scope).getByTestId("artifact-save").click();
	const download = await started;
	expect(download.suggestedFilename()).toBe(FILE_NAME);
	const path = test.info().outputPath(`${scope}-${FILE_NAME}`);
	await download.saveAs(path);
	return path;
}

/** The saved file, opened from disk in a browser that has never seen the app. */
async function openFile(
	browser: Browser,
	path: string,
	options: Parameters<Browser["newContext"]>[0] = {},
) {
	const context = await browser.newContext(options);
	const page = await context.newPage();
	await page.goto(pathToFileURL(path).href);
	return { context, page };
}

/** Plain, middle and ctrl click on the top left of the page, then what came of them. */
async function poke(
	page: Page,
	context: BrowserContext,
	frameSelector: string,
	sink: Awaited<ReturnType<typeof startSink>>,
) {
	const iframe = page.locator(frameSelector);
	const frame = page.frameLocator(frameSelector);
	await expect(frame.getByText(KEPT)).toBeVisible();
	const opened: Page[] = [];
	const onPage = (p: Page) => opened.push(p);
	context.on("page", onPage);
	const handle = await iframe.elementHandle();
	const content = await handle?.contentFrame();
	for (const click of ["plain", "middle", "ctrl"] as const) {
		await page.bringToFront();
		await iframe.scrollIntoViewIfNeeded();
		const box = await iframe.boundingBox();
		if (!box) throw new Error("the frame has no box");
		if (click === "ctrl") await page.keyboard.down("Control");
		await page.mouse.click(box.x + 30, box.y + 20, {
			button: click === "middle" ? "middle" : "left",
		});
		if (click === "ctrl") await page.keyboard.up("Control");
		// Nothing to wait on: the claim is that nothing happens.
		await page.waitForTimeout(150);
	}
	await page.waitForTimeout(400);
	context.off("page", onPage);
	const seen = {
		...sink.seen(),
		newPages: opened.length,
		frameUrl: content?.url(),
		scriptRan: (await frame.locator("body").innerText()).includes("SCRIPT RAN"),
	};
	for (const p of opened) await p.close();
	return seen;
}

const INERT = {
	requests: 0,
	connections: 0,
	newPages: 0,
	frameUrl: "about:srcdoc",
	scriptRan: false,
};

/** 200×60 at the top left, where `poke` clicks. */
const HIT = "display:block;width:200px;height:60px";
const at = (html: string) =>
	`<div style="position:absolute;left:0;top:0;width:200px;height:60px">${html}</div>`;
const link = (attrs: string) => at(`<a ${attrs} style="${HIT}">Go</a>`);
const svg = (inner: string) =>
	at(`<svg width="200" height="60" viewBox="0 0 200 60">${inner}</svg>`);
const svgText = `<rect width="200" height="60" fill="#ddd"/><text x="10" y="30">Go</text>`;
const PNG =
	"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

type Word =
	| "links"
	| "forms"
	| "scripts"
	| "embedded pages"
	| "media"
	| "remote files"
	| "other content";

/** `[name, the page given the sink's address, what the sentence says was left out]`; none, no sentence. */
const ROWS: [string, (s: string) => string, Word[]][] = [
	["a link", (s) => link(`href="${s}/self"`), ["links"]],
	["target=_blank", (s) => link(`href="${s}/b" target="_blank"`), ["links"]],
	["target=_top", (s) => link(`href="${s}/t" target="_top"`), ["links"]],
	[
		"an in-page link",
		() => `${link(`href="#sec"`)}<p id="sec">S</p>`,
		["links"],
	],
	[
		"an area map",
		(s) =>
			at(
				`<img src="${PNG}" width="200" height="60" usemap="#m" alt="Go"><map name="m"><area shape="rect" coords="0,0,200,60" href="${s}/area" alt="Go"></map>`,
			),
		["links"],
	],
	[
		"a MathML href",
		() => `<math><mi href="#sec">x</mi></math><p id="sec">S</p>`,
		["links"],
	],
	["an SVG link", (s) => svg(`<a href="${s}/svg">${svgText}</a>`), ["links"]],
	[
		"an SVG animated href",
		(s) =>
			svg(
				`<a><set attributeName="href" to="${s}/set"/><animate attributeName="href" values="${s}/anim;${s}/anim" dur="1s" repeatCount="indefinite"/>${svgText}</a>`,
			),
		["other content"],
	],
	[
		"a meta refresh",
		(s) => `<meta http-equiv="refresh" content="0;url=${s}/refresh">`,
		[],
	],
	[
		"a form",
		(s) =>
			at(
				`<form action="${s}/form" target="_blank"><button style="${HIT}">Go</button></form>`,
			),
		["forms"],
	],
	[
		"a formaction",
		(s) =>
			at(
				`<form><button formaction="${s}/fa" formtarget="_blank" style="${HIT}">Go</button></form>`,
			),
		["forms"],
	],
	[
		"a popup",
		(s) =>
			at(
				`<div onclick="window.open('${s}/popup','_blank')" style="${HIT}">Go</div>`,
			),
		["scripts"],
	],
	[
		"embedded frames",
		(s) =>
			`<iframe src="${s}/iframe"></iframe><object data="${s}/object"></object><embed src="${s}/embed"><iframe srcdoc="<img src='${s}/nested'><a href='${s}/na'>n</a>"></iframe>`,
		["embedded pages"],
	],
	[
		"a base URL",
		(s) => `<base href="${s}/base/">${link(`href="rel"`)}<img src="rel.png">`,
		["links", "remote files"],
	],
	[
		"CSS fetches",
		(s) =>
			`<style>@import url("${s}/i.css");@font-face{font-family:f;src:url(${s}/f.woff2)}body{font-family:f;background-image:url(${s}/bg.png)}div{cursor:url(${s}/c.cur),auto}</style>${at(`<div style="${HIT};background:url(${s}/in.png)">Go</div>`)}`,
		["remote files"],
	],
	[
		"link hints",
		(s) =>
			["stylesheet", "preload", "prefetch", "preconnect"]
				.map((rel) => `<link rel="${rel}" href="${s}/${rel}" as="style">`)
				.join(""),
		["remote files"],
	],
	[
		"SVG references",
		(s) =>
			svg(
				`<image href="${s}/image.png" width="10" height="10"/><use href="${s}/use.svg#i"/><filter id="f"><feImage href="${s}/fe.png"/></filter><rect width="200" height="60" filter="url(${s}/filter.svg#f)" fill="url(${s}/fill.svg#f)" mask="url(${s}/mask.svg#m)"/>`,
			),
		["remote files"],
	],
	[
		"media and remote images",
		(s) =>
			`<video src="${s}/v.mp4" poster="${s}/poster.png" autoplay></video><audio src="${s}/a.mp3" autoplay></audio><picture><source srcset="${s}/src.png"><img srcset="${s}/set.png 1x"></picture><table background="${s}/table.png"><tr><td>c</td></tr></table>`,
		["media", "remote files"],
	],
	[
		"script and onerror",
		(s) =>
			`<script>document.body.append("SCRIPT RAN")</script><script src="${s}/s.js"></script><img src="data:image/png;base64,AAAA" onerror="document.body.append('SCRIPT RAN')">`,
		["scripts"],
	],
];

const rowPage = (html: string) =>
	`${html}<p style="margin-top:90px">${KEPT}</p>`;

test.describe("a published page is static", () => {
	for (const [name, html, leftOut] of ROWS)
		test(name, async ({ page, context, browser }) => {
			const sink = await startSink();
			try {
				await noPickers(page);
				await openThread(page, rowPage(html(sink.url)));
				const said = leftOut.length
					? [`Left out of this page: ${leftOut.join(", ")}.`]
					: [];
				const app = {
					...(await poke(
						page,
						context,
						'[data-testid="artifact-frame"]',
						sink,
					)),
					said: await page.getByTestId("artifact-left-out").allInnerTexts(),
				};
				expect(app, "in the app").toEqual({ ...INERT, said });

				const file = await openFile(browser, await save(page, "artifact-card"));
				const saved = {
					...(await poke(file.page, file.context, "iframe", sink)),
					said: await file.page.locator("body > p").allInnerTexts(),
				};
				expect(saved, "in the saved file").toEqual({ ...INERT, said });
				await file.context.close();
			} finally {
				sink.close();
			}
		});
});

test("a MathML href is gone from the preview and the saved file", async ({
	page,
	browser,
}) => {
	await noPickers(page);
	await openThread(
		page,
		`<math><mi href="#sec">x</mi></math><p id="sec">S</p>`,
	);
	const href = (frame: FrameLocator) =>
		frame.locator("mi").evaluate((mi) => mi.getAttribute("href"));
	expect(
		await href(page.frameLocator('[data-testid="artifact-frame"]')),
	).toBeNull();
	const file = await openFile(browser, await save(page, "artifact-card"));
	expect(await href(file.page.frameLocator("iframe"))).toBeNull();
	await file.context.close();
});

test.describe("an image srcset", () => {
	for (const [name, srcset, kept, said] of [
		[
			"keeps its data candidates and drops a remote one",
			`${PNG} 1x, https://remote.test/b.png 2x`,
			`${PNG} 1x`,
			["Left out of this page: remote files."],
		],
		[
			"drops a remote candidate that follows a fragment",
			"#a 1x, https://remote.test/b.png 2x",
			"#a 1x",
			["Left out of this page: remote files."],
		],
		[
			"keeps a data URL whose commas are its own",
			`data:image/svg+xml,a,b 1x, ${PNG} 2x`,
			`data:image/svg+xml,a,b 1x, ${PNG} 2x`,
			[],
		],
	] as const)
		test(name, async ({ page }) => {
			await openThread(page, `<img alt="i" srcset="${srcset}">`);
			const img = page
				.frameLocator('[data-testid="artifact-frame"]')
				.locator("img");
			expect(await img.getAttribute("srcset")).toBe(kept);
			expect(
				await page.getByTestId("artifact-left-out").allInnerTexts(),
			).toEqual(said);
		});
});

const STYLED = `<style>.rule{color:rgb(10,20,30)}td{padding:7px;border:2px solid rgb(1,2,3)}</style>
<body class="themed" style="letter-spacing:2px">
<style>.themed{margin:13px}</style>
<p class="rule">${KEPT}</p>
<table><tr><td>cell</td></tr></table>
<svg width="40" height="40"><defs><rect id="dot" width="20" height="10" fill="rgb(4,5,6)"/></defs><use id="used" href="#dot"/></svg>
<img alt="dot" src="${PNG}" width="12" height="12">
</body>`;

const looks = (frame: FrameLocator) =>
	frame.locator("body").evaluate((body) => {
		const one = (selector: string) => {
			const el = body.querySelector(selector);
			if (!el) throw new Error(`no ${selector}`);
			return el;
		};
		const css = (el: Element) => getComputedStyle(el);
		const used = one("#used").getBoundingClientRect();
		return {
			// biome-ignore lint/performance/useDomNodeTextContent: the rendered text is the claim.
			text: (body as HTMLElement).innerText,
			scheme: css(body.ownerDocument.documentElement).colorScheme,
			background: css(body.ownerDocument.documentElement).backgroundColor,
			ink: css(body).color,
			body: [css(body).marginTop, css(body).letterSpacing],
			rule: css(one(".rule")).color,
			cell: [css(one("td")).paddingTop, css(one("td")).borderTopColor],
			used: [used.width, used.height],
			image: (one("img") as HTMLImageElement).naturalWidth,
		};
	});

/** The commonest colour of a drawn element, and the contrast of its boldest pixel against it. */
async function reads(scratch: Page, el: Locator) {
	const png = (await el.screenshot()).toString("base64");
	return scratch.evaluate(async (data) => {
		const image = new Image();
		image.src = `data:image/png;base64,${data}`;
		await image.decode();
		const canvas = document.createElement("canvas");
		canvas.width = image.width;
		canvas.height = image.height;
		const draw = canvas.getContext("2d");
		if (!draw) throw new Error("no canvas");
		draw.drawImage(image, 0, 0);
		const { data: px } = draw.getImageData(0, 0, image.width, image.height);
		const count = new Map<string, number>();
		for (let i = 0; i < px.length; i += 4) {
			const key = `${px[i]},${px[i + 1]},${px[i + 2]}`;
			count.set(key, (count.get(key) ?? 0) + 1);
		}
		const light = (key: string) => {
			const [r = 0, g = 0, b = 0] = key.split(",").map((v) => {
				const c = Number(v) / 255;
				return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
			});
			return 0.2126 * r + 0.7152 * g + 0.0722 * b;
		};
		const [ground = ""] = [...count].sort((a, b) => b[1] - a[1])[0] ?? [];
		const g = light(ground);
		const contrast = Math.max(
			...[...count.keys()].map((key) => {
				const l = light(key);
				return (Math.max(l, g) + 0.05) / (Math.min(l, g) + 0.05);
			}),
		);
		return { ground, dark: g < 0.05, contrast };
	}, png);
}

const BODY = `<h1>${KEPT}</h1><button>Press</button>`;
/** `[name, the page, whether it is dark in the dark app]` */
const COLOURS = [
	["no colours", BODY, false],
	[
		"dark text and a white button",
		`<style>body{color:#1a1a1a}button{background:#fff;border:0}</style>${BODY}`,
		false,
	],
	[
		"a dark side by color-scheme",
		`<style>:root{color-scheme:light dark}</style>${BODY}`,
		true,
	],
	[
		"a dark side by a meta tag",
		`<meta name="color-scheme" content="light dark">${BODY}`,
		true,
	],
	[
		"a dark side by a media query",
		`<style>@media (prefers-color-scheme: dark){body{background:#101418;color:#eee}}</style>${BODY}`,
		true,
	],
] as const;

/** Waits out the fade of a view that opens over the page: mid-fade, a picture blends both. */
const settled = (frame: Locator) =>
	expect
		.poll(() =>
			frame.evaluate((el) => {
				let opacity = 1;
				let running = 0;
				for (let at: Element | null = el; at; at = at.parentElement) {
					opacity *= Number(getComputedStyle(at).opacity);
					running += at
						.getAnimations()
						.filter((a) => a.playState === "running").length;
				}
				return { opacity, running };
			}),
		)
		.toEqual({ opacity: 1, running: 0 });

test.describe("a published page reads well", () => {
	// Playwright's own scheme reaches inside the frame, over the one the app gives it.
	test.use({ colorScheme: null });

	for (const theme of ["light", "dark"] as const)
		for (const [name, html, hasDark] of COLOURS)
			test(`in the ${theme} theme with ${name}`, async ({
				page,
				context,
				baseURL,
			}) => {
				await context.addCookies([
					{ name: "prismalens-theme", value: theme, url: baseURL },
				]);
				await openThread(page, html);
				const scratch = await context.newPage();
				await page.bringToFront();
				const ground = {
					...(hasDark && theme === "dark"
						? { dark: true }
						: { ground: "255,255,255" }),
				};
				const check = async (id: string) => {
					const frame = page.frameLocator(`[data-testid="${id}"]`);
					await expect(frame.getByText(KEPT), id).toBeVisible();
					await settled(page.getByTestId(id));
					const heading = await reads(scratch, frame.locator("h1"));
					const button = await reads(scratch, frame.locator("button"));
					expect(heading, `${id} heading`).toMatchObject(ground);
					expect(heading.contrast, `${id} heading`).toBeGreaterThan(7);
					expect(button.contrast, `${id} button`).toBeGreaterThan(4.5);
				};
				await check("artifact-frame");
				await page.getByTestId("artifact-open").click();
				await check("artifact-frame-larger");
				await page.keyboard.press("Escape");
				await page.getByTestId("artifact-open-beside").click();
				await check("page-pane-frame");
			});
});

test("only a scheme leaves a color-scheme meta tag, and the page's own CSS beats it", async ({
	page,
}) => {
	await openThread(
		page,
		`<meta name="color-scheme" content="dark}body{color:red"><meta name="color-scheme" content="dark"><meta name="color-scheme" content="light"><style>html{color-scheme:light}</style>${BODY}`,
	);
	const html = page
		.frameLocator('[data-testid="artifact-frame"]')
		.locator("html");
	expect(
		await html.evaluate((el) => [
			[...el.querySelectorAll("style")].map((s) => s.textContent),
			getComputedStyle(el).colorScheme,
			el.querySelectorAll('meta[name="color-scheme"]').length,
		]),
	).toEqual([
		[":where(:root){color-scheme:dark}", "html{color-scheme:light}"],
		"light",
		0,
	]);
});

test.describe("saving a published page", () => {
	for (const theme of ["light", "dark"] as const)
		for (const scope of ["artifact-card", "artifact-preview"] as const)
			test(`from the ${scope} in ${theme} keeps what the app shows`, async ({
				page,
				context,
				browser,
				baseURL,
			}) => {
				await context.addCookies([
					{ name: "prismalens-theme", value: theme, url: baseURL },
				]);
				await noPickers(page);
				await openThread(page, STYLED);
				if (scope === "artifact-preview")
					await page.getByTestId("artifact-open").click();
				const app = page.frameLocator(
					scope === "artifact-card"
						? '[data-testid="artifact-frame"]'
						: '[data-testid="artifact-frame-larger"]',
				);
				await expect(app.getByText(KEPT)).toBeVisible();
				const shown = await looks(app);
				expect(shown).toMatchObject({
					scheme: "normal",
					body: ["13px", "2px"],
					rule: "rgb(10, 20, 30)",
					cell: ["7px", "rgb(1, 2, 3)"],
					used: [20, 10],
					image: 1,
				});

				const path = await save(page, scope);
				const other = theme === "light" ? "dark" : "light";
				const context2 = await browser.newContext({ colorScheme: other });
				const file = await context2.newPage();
				const fetched: string[] = [];
				context2.on("request", (r) => {
					if (!/^(file|data|about):/.test(r.url())) fetched.push(r.url());
				});
				await file.goto(pathToFileURL(path).href);
				const saved = file.frameLocator("iframe");
				await expect(saved.getByText(KEPT)).toBeVisible();
				expect(await looks(saved)).toEqual(shown);
				expect(await file.title()).toBe(TITLE);
				expect(fetched).toEqual([]);
				await context2.close();
			});

	/** Stubs the save picker with a real file in the origin's private file system. */
	const stubPicker = (page: Page, first: "save" | "cancel" | "fail") =>
		page.addInitScript((mode) => {
			const asked: string[] = [];
			Object.assign(window, {
				asked,
				showSaveFilePicker: async (options: { suggestedName: string }) => {
					asked.push(options.suggestedName);
					if (mode === "cancel")
						throw new DOMException("cancelled", "AbortError");
					const root = await navigator.storage.getDirectory();
					const handle = await root.getFileHandle("saved.html", {
						create: true,
					});
					if (mode === "fail" && asked.length === 1)
						handle.createWritable = () =>
							Promise.reject(new DOMException("full", "QuotaExceededError"));
					return handle;
				},
			});
		}, first);

	const asked = (page: Page) =>
		page.evaluate(() => (window as unknown as { asked: string[] }).asked);
	const written = (page: Page) =>
		page.evaluate(async () => {
			const root = await navigator.storage.getDirectory();
			const handle = await root.getFileHandle("saved.html");
			return (await handle.getFile()).text();
		});
	const press = (page: Page) =>
		page.getByTestId("artifact-card").getByTestId("artifact-save").click();

	test("writes the same file through the save picker", async ({ page }) => {
		await stubPicker(page, "save");
		await openThread(page, STYLED);
		await press(page);
		await expect.poll(() => written(page).catch(() => "")).toContain("</html>");
		expect(await asked(page)).toEqual([FILE_NAME]);
		const picked = await written(page);

		await page.evaluate(() => {
			Reflect.deleteProperty(window, "showSaveFilePicker");
		});
		await noPickers(page);
		await page.reload();
		const downloaded = await readFile(
			await save(page, "artifact-card"),
			"utf8",
		);
		expect(picked).toBe(downloaded);
	});

	test("says nothing when the picker is cancelled", async ({ page }) => {
		await stubPicker(page, "cancel");
		await openThread(page, STYLED);
		await press(page);
		await expect.poll(() => asked(page)).toEqual([FILE_NAME]);
		await page.waitForTimeout(500);
		await expect(page.getByTestId("state-problem")).toHaveCount(0);
	});

	test("says a failed write, and Retry saves", async ({ page }) => {
		await stubPicker(page, "fail");
		await openThread(page, STYLED);
		await press(page);
		const problem = page.getByTestId("state-problem");
		await expect(problem).toContainText(FAILED);
		await problem.getByRole("button", { name: "Retry" }).click();
		await expect(problem).toHaveCount(0);
		await expect.poll(() => written(page).catch(() => "")).toContain("</html>");
		expect(await asked(page)).toEqual([FILE_NAME, FILE_NAME]);
	});

	test("Save is reached with Tab and runs on Enter", async ({ page }) => {
		await noPickers(page);
		await openThread(page, STYLED);
		const button = page
			.getByTestId("artifact-card")
			.getByTestId("artifact-save");
		for (let i = 0; i < 150; i++) {
			if (await button.evaluate((el) => el === document.activeElement)) break;
			await page.keyboard.press("Tab");
		}
		await expect(button).toBeFocused();
		const started = page.waitForEvent("download");
		await page.keyboard.press("Enter");
		expect((await started).suggestedFilename()).toBe(FILE_NAME);
	});

	test("Save fits a 390 px phone", async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await openThread(
			page,
			`<table width="900"><tr><td>${"wide ".repeat(60)}</td></tr></table>`,
		);
		await expect(
			page.getByTestId("artifact-card").getByTestId("artifact-save"),
		).toBeInViewport({ ratio: 1 });
		expect(
			await page.evaluate(
				() =>
					document.documentElement.scrollWidth -
					document.documentElement.clientWidth,
			),
		).toBe(0);
	});
});
