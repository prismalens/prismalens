// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * An agent and a person in one desktop tab (#1411), in a real Electron: the app's own guest
 * window and relay, the backend's own channel and Playwright, joined in memory where the
 * packed app uses IPC. Started by `launch-browser-isolation.mjs`, phase `agent`.
 */

import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, webContents } from "electron";
import {
	DESKTOP_BROWSER,
	resolveWindowsPowerShell,
} from "prismalens/host/config";
import {
	attachBrowser,
	guardAppWindow,
	hideWhileInUse,
	serveBrowser,
} from "../dist/browser-pane.js";
import { prepareBrowserSession } from "../dist/browser-session.js";

const report =
	process.env.PL_BROWSER_REPORT ??
	new URL("../dist/browser-isolation.txt", import.meta.url);
const log = (line) => appendFileSync(report, `${line}\n`);
setTimeout(() => {
	log("FAIL timed out");
	app.exit(2);
}, 180_000).unref();
app.on("window-all-closed", () => {});
app.setName("PrismaLens");
prepareBrowserSession();
app
	.whenReady()
	.then(main)
	.catch((e) => {
		log(`FAIL ${e?.stack ?? e}`);
		app.exit(1);
	});

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(ready, ms = 5_000) {
	const end = Date.now() + ms;
	for (;;) {
		if (await ready()) return true;
		if (Date.now() > end) return false;
		await wait(25);
	}
}
/** The API's own limit on one act (`ACTION_MS`). */
const ACTION = { timeout: 5_000 };

const FORM = (
	frame,
) => `<!doctype html><title>form</title><body style="margin:0;height:2000px;background:#00f">
<input id=i style="position:absolute;left:10px;top:10px;width:200px;height:30px">
<button id=b style="position:absolute;left:10px;top:50px;width:200px;height:30px">Go</button>
<select id=s style="position:absolute;left:10px;top:90px"><option>one<option>two</select>
<div id=h style="position:absolute;left:100px;top:90px;width:80px;height:24px">hover</div>
<form onsubmit="n.submit++;return false"><input id=q style="position:absolute;left:10px;top:125px;width:200px;height:24px"></form>
${frame ? `<iframe src="${frame}" style="position:absolute;left:10px;top:170px;width:300px;height:100px;border:0"></iframe>` : ""}
<script>window.ev=[];window.n={click:0,dbl:0,hover:0,submit:0};
for(const t of ["mousedown","mouseup","keydown","keyup"])addEventListener(t,e=>ev.push([t,e.key??e.clientX]),true);
b.onclick=()=>{n.click++;document.body.style.background=n.click%2?"#f00":"#00f"};b.ondblclick=()=>n.dbl++;h.onmouseenter=()=>n.hover++;</script>`;

const TYPIST = `Add-Type @'
using System; using System.Runtime.InteropServices;
public class K {
 [DllImport("user32.dll")] public static extern IntPtr FindWindowEx(IntPtr p, IntPtr a, string n, string t);
 [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr w, uint m, IntPtr p, IntPtr l);
 public static void X(IntPtr w) {
  IntPtr t = FindWindowEx(w, IntPtr.Zero, "Chrome_RenderWidgetHostHWND", null); if (t == IntPtr.Zero) t = w;
  PostMessage(t, 0x100, (IntPtr)0x58, (IntPtr)0x2d0001);
  PostMessage(t, 0x101, (IntPtr)0x58, (IntPtr)unchecked((int)0xc02d0001)); } }
'@
[Console]::Out.WriteLine("ready")
while ($l = [Console]::In.ReadLine()) { [K]::X([IntPtr][long]$l); [Console]::Out.WriteLine("ok") }`;

/**
 * Presses X with the window's own key messages, which Chromium routes by its real focus;
 * `sendInputEvent` names its page and would hide a key that went to the wrong one.
 */
async function windowsTypist(win) {
	if (process.platform !== "win32") return null;
	const shell = spawn(
		resolveWindowsPowerShell(),
		[
			"-NoProfile",
			"-EncodedCommand",
			Buffer.from(TYPIST, "utf16le").toString("base64"),
		],
		// PowerShell keeps its caches in the working folder when the profile is a scratch one.
		{ cwd: tmpdir(), stdio: ["pipe", "pipe", "ignore"], windowsHide: true },
	);
	const lines = createInterface({ input: shell.stdout })[
		Symbol.asyncIterator
	]();
	await lines.next();
	const handle = win.getNativeWindowHandle().readUInt32LE();
	return {
		x: async () => {
			shell.stdin.write(`${handle}\n`);
			await lines.next();
		},
		stop: () => shell.kill(),
	};
}

async function main() {
	log("phase agent");
	let failed = 0;
	const check = (name, ok, detail) => {
		if (!ok) failed++;
		log(
			`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(detail)}`}`,
		);
	};
	const server = createServer((req, res) => {
		res.setHeader("content-type", "text/html");
		const port = server.address().port;
		if (req.url === "/app")
			return res.end(
				'<title>app</title><body style="margin:0"><input id=composer style="position:absolute;bottom:0">',
			);
		if (req.url === "/frame")
			return res.end(
				'<body style="margin:0"><input id=f style="width:200px;height:40px">',
			);
		res.end(FORM(req.url === "/framed" && `http://localhost:${port}/frame`));
	});
	await new Promise((r) => server.listen(0, "127.0.0.1", r));
	const base = `http://127.0.0.1:${server.address().port}`;

	const win = new BrowserWindow({
		show: false,
		width: 620,
		height: 460,
		webPreferences: {
			contextIsolation: true,
			nodeIntegration: false,
			webviewTag: true,
			additionalArguments: ["--pl-browser"],
			preload: fileURLToPath(new URL("../dist/preload.cjs", import.meta.url)),
		},
	});
	guardAppWindow(win, () => base);
	attachBrowser(win, () => base, true);
	hideWhileInUse(win, () => false);
	const app$ = (code) => win.webContents.executeJavaScript(code);

	const { DesktopBrowser } = await import(
		"../../runtime/dist/src/host/browser/desktop-browser.js"
	);
	let hear = () => {};
	const backend = Object.assign(new EventEmitter(), {
		connected: true,
		send: (message) => setImmediate(() => hear(structuredClone(message))),
	});
	serveBrowser(backend);
	const desktop = new DesktopBrowser({
		send: (c) =>
			setImmediate(() =>
				backend.emit("message", { kind: DESKTOP_BROWSER, ...c }),
			),
		listen: (l) => {
			hear = l;
			return () => {};
		},
	});

	await win.loadURL(`${base}/app`);
	// The app's guest layer: one webview per slot, shown in place or parked behind the page.
	const SHOWN = "position:fixed;left:0;top:0;width:560px;height:330px;";
	const PARKED = `${SHOWN}opacity:.01;pointer-events:none;z-index:-1;`;
	await app$(`window.style=${JSON.stringify(PARKED)};window.prismalensDesktop.browser.onGuests((list) => {
		for (const v of [...document.querySelectorAll("webview")])
			if (!list.some((g) => g.token === v.dataset.token)) v.remove();
		for (const g of list) {
			if (document.querySelector('[data-token="' + g.token + '"]')) continue;
			const v = document.createElement("webview");
			v.dataset.token = g.token; v.style.cssText = window.style;
			v.setAttribute("src", "about:blank#" + g.token);
			document.body.append(v);
		} });0`);
	const place = (style) =>
		app$(
			`window.style=${JSON.stringify(style)};document.querySelectorAll("webview").forEach((v) => (v.style.cssText = window.style));0`,
		);
	check(
		"the app page's guest layer makes the window ready",
		await until(() => desktop.ready),
		desktop.ready,
	);

	const seen = { human: 0, gone: 0, popups: [], guest: null };
	const open = async () => {
		const tab = await desktop.open("agent");
		tab?.on({
			page: (url, title, loading, guest) => {
				seen.guest = { url, title, loading, guest };
			},
			humanInput: () => seen.human++,
			popup: (url) => seen.popups.push(url),
			gone: () => seen.gone++,
		});
		return tab;
	};
	const tab = await open();
	if (!tab) {
		check("a tab attaches in a window nobody has seen yet", false, seen);
		return app.exit(1);
	}
	const { page } = tab;
	tab.inUse(true);
	await page.goto(`${base}/form`, ACTION);

	/** Every `pl_browser_act` kind, the snapshot and both screenshots, each inside the API's limit. */
	const acts = async (state) => {
		await app$('composer.value="";composer.focus();0');
		const was = await page.evaluate(() => ({ ...n }));
		const bad = {};
		const ms = {};
		const act = async (name, run) => {
			const start = performance.now();
			try {
				const got = await run();
				if (got !== true) bad[name] = got;
			} catch (e) {
				bad[name] = String(e.message).split("\n")[0];
			}
			ms[name] = Math.round(performance.now() - start);
		};
		const value = (id) => page.locator(id).inputValue(ACTION);
		await act("snapshot", async () =>
			(await page.ariaSnapshot({ mode: "ai", ...ACTION })).includes(
				'button "Go"',
			),
		);
		await act("click", async () => {
			await page.locator("#b").click(ACTION);
			return (await page.evaluate(() => n.click)) === was.click + 1;
		});
		await act("double click", async () => {
			await page.locator("#b").dblclick(ACTION);
			return (await page.evaluate(() => n.dbl)) === was.dbl + 1;
		});
		await act("type", async () => {
			await page.locator("#i").fill(state, ACTION);
			return (await value("#i")) === state;
		});
		await act("press", async () => {
			await page.locator("#i").press("ControlOrMeta+a", ACTION);
			await page.locator("#i").press("Shift+Q", ACTION);
			await page.keyboard.press("r");
			await page.keyboard.press("Space");
			await page.keyboard.press("ArrowLeft");
			await page.keyboard.press("Backspace");
			return (await value("#i")) === "Q " || (await value("#i"));
		});
		await act("submit", async () => {
			await page.locator("#q").press("Enter", ACTION);
			return (await page.evaluate(() => n.submit)) === was.submit + 1;
		});
		await act("select", async () => {
			const to = (await value("#s")) === "one" ? "two" : "one";
			await page.locator("#s").selectOption(to, ACTION);
			return (await value("#s")) === to;
		});
		await act("hover", async () => {
			await page.mouse.move(400, 300);
			await page.locator("#h").hover(ACTION);
			return (await page.evaluate(() => n.hover)) > was.hover;
		});
		await act("scroll", async () => {
			await page.mouse.wheel(0, 200);
			await page.waitForFunction(() => scrollY > 0, null, ACTION);
			await page.evaluate(() => scrollTo(0, 0));
			return true;
		});
		await act(
			"screenshot",
			async () =>
				(await page.screenshot({ type: "jpeg", ...ACTION })).length > 500,
		);
		await act(
			"element screenshot",
			async () =>
				(await page.locator("#b").screenshot({ type: "jpeg", ...ACTION }))
					.length > 100,
		);
		const composer = await app$("[composer.value, document.activeElement.id]");
		if (composer[0] !== "" || composer[1] !== "composer")
			bad.composer = composer;
		log(`     ${state}: ${JSON.stringify(ms)}`);
		check(
			`${state}: every act, the snapshot and both screenshots work, and the composer keeps its focus and text`,
			Object.keys(bad).length === 0,
			bad,
		);
	};
	await acts("window never shown");
	win.show();
	await wait(300);
	await acts("panel closed");
	await place(SHOWN);
	check(
		"a tab opened hidden and then shown keeps its page and typed text",
		(await page.locator("#i").inputValue()) === "Q " &&
			(await page.evaluate(
				() => performance.getEntriesByType("navigation").length,
			)) === 1,
		await page.locator("#i").inputValue(),
	);
	await acts("panel open");
	win.minimize();
	// Xvfb has no window manager, so nothing minimises there.
	if (await until(() => win.isMinimized())) {
		await acts("minimised");
		win.restore();
		check("the window restores", await until(() => !win.isMinimized()));
	} else if (process.platform === "linux")
		console.log("skip: minimised, no window manager minimises the window");
	else check("the window minimises", false);
	win.close();
	await until(() => !win.isVisible());
	check(
		"closing the window while an agent uses a tab hides it",
		!win.isDestroyed() && !win.isVisible(),
	);
	await acts("window hidden to the tray");
	win.show();
	await wait(300);

	for (const [name, style] of [
		["panel open", SHOWN],
		["panel closed", PARKED],
	]) {
		await place(style);
		await page.goto(`${base}/framed`, ACTION);
		await app$('composer.value="";composer.focus();0');
		const inner = page.frameLocator("iframe").locator("#f");
		const got = await (async () => {
			await inner.click(ACTION);
			await inner.pressSequentially("abc", ACTION);
			return inner.inputValue(ACTION);
		})().catch((e) => String(e.message).split("\n")[0]);
		check(
			`${name}: a click and keys reach a cross-site frame`,
			got === "abc" && (await app$("composer.value")) === "",
			{ got, composer: await app$("composer.value") },
		);
	}

	const contents = webContents
		.getAllWebContents()
		.find((c) => c.getType() === "webview");
	const typist = await windowsTypist(win);
	await page.goto(`${base}/form`, ACTION);
	if (!typist)
		log(
			"skip the person types in the composer while the agent works (real key messages are sent on Windows only)",
		);
	for (const [name, style, busy] of typist
		? [
				["panel open", SHOWN, 0],
				["panel closed", PARKED, 0],
				// A slow app page is where focus and a key in flight can pass each other.
				["panel closed, the app page busy", PARKED, 30],
			]
		: []) {
		await place(style);
		await app$(
			`clearInterval(globalThis.busy);if(${busy})globalThis.busy=setInterval(()=>{const end=performance.now()+${busy};while(performance.now()<end);},${busy + 10});0`,
		);
		let result;
		// Another program taking the keyboard mid-run loses the person's keys before they reach the app.
		for (let tries = 0; tries < 3; tries++) {
			win.focus();
			win.webContents.focus();
			await app$('composer.value="";composer.focus();0');
			await page.locator("#i").fill("", ACTION);
			seen.human = 0;
			let blurred = 0;
			const onBlur = () => blurred++;
			win.on("blur", onBlur);
			let working = true;
			let typed = 0;
			const person = (async () => {
				while (working) {
					await typist.x();
					typed++;
					await wait(15);
				}
			})();
			let error = null;
			for (let k = 0; k < 10 && !error; k++)
				await (async () => {
					await page.locator("#b").click(ACTION);
					await page.locator("#i").click(ACTION);
					await page.locator("#i").pressSequentially("qrs", ACTION);
				})().catch((e) => {
					error = e.message;
				});
			working = false;
			await person;
			const all = await until(
				async () => (await app$("composer.value.length")) === typed,
			);
			win.off("blur", onBlur);
			const composer = await app$("composer.value");
			const field = await page.locator("#i").inputValue();
			result = {
				ok:
					all &&
					composer === "x".repeat(typed) &&
					[...field].sort().join("") ===
						"q".repeat(10) + "r".repeat(10) + "s".repeat(10) &&
					seen.human === 0,
				typed,
				composer: composer.length,
				field,
				human: seen.human,
				error,
				blurred,
			};
			if (result.ok || !blurred) break;
			log(`     ${name}: the window lost the keyboard, again`);
		}
		check(
			`${name}: the person types in the composer while the agent clicks and types: every key lands in its own field`,
			result.ok,
			result,
		);
	}

	typist?.stop();
	await app$("clearInterval(globalThis.busy);0");

	// Another window is in front: the agent's work never raises the app.
	const other = new BrowserWindow({ width: 300, height: 200 });
	other.focus();
	if (await until(() => other.isFocused(), 2_000)) {
		let raised = 0;
		win.on("focus", () => raised++);
		await page.locator("#b").click(ACTION);
		await page.locator("#i").pressSequentially("qrs", ACTION);
		await wait(200);
		check(
			"the agent's click and keys never bring the app in front of another window",
			raised === 0 && other.isFocused(),
			{ raised, other: other.isFocused() },
		);
	} else log("skip no window here takes focus: whether the app stays behind");
	other.destroy();
	win.focus();

	// Control.
	seen.human = 0;
	await page.locator("#b").click(ACTION);
	check(
		"the agent's own click and keys never take control from it",
		seen.human === 0,
		seen.human,
	);
	await page.evaluate(() => {
		ev.length = 0;
	});
	const agent = (async () => {
		for (;;) await page.keyboard.press("a");
	})().catch((e) => e.message);
	await wait(60);
	contents.sendInputEvent({ type: "rawKeyDown", keyCode: "x" });
	contents.sendInputEvent({ type: "char", keyCode: "x" });
	contents.sendInputEvent({ type: "keyUp", keyCode: "x" });
	const stopped = await Promise.race([
		agent,
		wait(3_000).then(() => "still typing"),
	]);
	await wait(200);
	const events = await page.evaluate(() => ev);
	const at = events.findIndex(([t, k]) => t === "keydown" && k === "x");
	check(
		"one key press by the person takes control at once, and no agent key press reaches the page after it",
		seen.human === 1 &&
			/user has control/.test(stopped) &&
			at >= 0 &&
			!events.slice(at + 1).some(([t, k]) => t === "keydown" && k !== "x"),
		{ stopped, human: seen.human, events: events.slice(Math.max(0, at - 2)) },
	);
	const count = (t) => events.filter((e) => e[0] === t).length;
	check(
		"no key stays held after the takeover",
		count("keydown") === count("keyup"),
		events,
	);
	const refused = await page.goto(`${base}/app`, ACTION).then(
		() => "navigated",
		(e) => e.message,
	);
	check(
		"the agent cannot navigate a tab the person has",
		/user has control/.test(refused),
		refused,
	);
	tab.owner("agent");
	await until(
		async () =>
			await page.keyboard.press("b").then(
				() => true,
				() => false,
			),
	);
	check(
		"hand back lets the agent act again",
		(await page.evaluate(() => ev.at(-1))).join() === "keyup,b",
		await page.evaluate(() => ev.at(-1)),
	);
	// After the person worked in the page it keeps the focus, and the agent's keys take another path.
	seen.human = 0;
	await place(SHOWN);
	win.focus();
	win.webContents.focus();
	await app$('document.querySelector("webview").focus();0');
	if (await until(() => !!contents.focusedFrame, 2_000)) {
		await page.locator("#i").fill("", ACTION);
		await page.locator("#i").pressSequentially("qrs", ACTION);
		await wait(200);
		const field = await page.locator("#i").inputValue();
		check(
			"the agent's keys in a page that has the focus arrive and never take control from it",
			field === "qrs" && seen.human === 0,
			{ field, human: seen.human },
		);
	} else
		log("skip no page here takes focus: the agent's keys in a focused page");

	// Popup, lost tab.
	await page.evaluate((u) => void window.open(u), `${base}/popup`);
	await until(() => seen.popups.length > 0);
	check(
		"a popup opens no window and is offered as a tab",
		seen.popups.join() === `${base}/popup` &&
			BrowserWindow.getAllWindows().length === 1,
		seen.popups,
	);
	win.webContents.reload();
	check(
		"a reload of the app page tells the backend its tab is gone",
		await until(() => seen.gone === 1),
		seen.gone,
	);

	log(failed ? `agent: ${failed} failed` : "agent: all passed");
	server.close();
	app.exit(failed ? 1 : 0);
}
