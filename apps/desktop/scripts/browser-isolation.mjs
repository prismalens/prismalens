// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The desktop browser is a `<webview>` guest isolated from the app (#973), with
 * sign-ins that outlive the app (#1411), proven in a real Electron. It runs
 * on one scratch PRISMALENS_HOME, started by `launch-browser-isolation.mjs`:
 * `write` then `read` on one userData; `locked`, with another app holding the home's
 * browser lock, on a different userData; then `rewrite` and `reread` after a holder
 * that died without releasing (#1520). Run with `pnpm test:browser` (builds first).
 */

import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import {
	appendFileSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	app,
	BrowserWindow,
	clipboard,
	Menu,
	session,
	shell,
	webContents,
} from "electron";
import {
	acquireBrowserLock,
	DESKTOP_BROWSER,
	homeTree,
} from "prismalens/host/config";
import {
	attachBrowser,
	guardAppWindow,
	serveBrowser,
} from "../dist/browser-pane.js";
import {
	flushBrowserSession,
	prepareBrowserSession,
} from "../dist/browser-session.js";

const phase = ["write", "read", "locked", "rewrite", "reread"].find((p) =>
	process.argv.includes(p),
);
// `rewrite` and `reread` make the same claims as `write` and `read`, after a crashed holder.
const mode = phase?.replace(/^re(?=write$|read$)/, "");

// A GUI Electron on Windows has no console to print to; the report goes to a file.
const report =
	process.env.PL_BROWSER_REPORT ??
	new URL("../dist/browser-isolation.txt", import.meta.url);
if (phase === "write") writeFileSync(report, "");
const log = (line) =>
	appendFileSync(
		report,
		`${line}
`,
	);
setTimeout(() => {
	log("FAIL timed out");
	app.exit(2);
}, 90_000).unref();
// The connected window closing must not end the run.
app.on("window-all-closed", () => {});
// An app name of our own, so the user-agent claim has a name to catch.
app.setName("PrismaLens");
// What main does before `ready`, where Electron still reads `sessionData`.
const early = { ready: app.isReady(), error: null, sessionData: "" };
try {
	prepareBrowserSession();
} catch (e) {
	early.error = String(e?.stack ?? e);
}
early.sessionData = app.getPath("sessionData");
// Top-level await in an ESM main holds back `ready`; the test runs once the app is up.
app
	.whenReady()
	.then(main)
	.catch((e) => {
		log(`FAIL ${e?.stack ?? e}`);
		app.exit(1);
	});

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** True once `ready` holds, false after `ms`. */
async function until(ready, ms = 5_000) {
	const end = Date.now() + ms;
	for (;;) {
		if (await ready()) return true;
		if (Date.now() > end) return false;
		await wait(50);
	}
}

const guests = () =>
	webContents
		.getAllWebContents()
		.filter((c) => c.getType() === "webview" && !c.isDestroyed());

const preload = () =>
	fileURLToPath(new URL("../dist/preload.cjs", import.meta.url));

async function main() {
	if (!phase)
		throw new Error("pass `write`, `read`, `locked`, `rewrite` or `reread`");
	const home = process.env.PRISMALENS_HOME;
	if (!home) throw new Error("PRISMALENS_HOME must name a scratch home");
	log(`phase ${phase}`);

	const seen = [];
	const pages = {
		"/sign-in": `<script>localStorage.setItem("pl_local","kept");document.cookie="pl_js=kept; Max-Age=3600";</script>`,
		"/form": `<input id="f">`,
	};
	const server = createServer((req, res) => {
		seen.push({
			url: req.url,
			cookie: req.headers.cookie ?? null,
			ua: req.headers["user-agent"],
			referer: req.headers.referer ?? null,
			hasAuthorization: req.headers.authorization !== undefined,
		});
		if (req.url === "/to-tel") {
			res.writeHead(302, { location: "tel:123" });
			res.end();
			return;
		}
		if (req.url === "/auth") {
			res.writeHead(401, { "www-authenticate": 'Basic realm="pl"' });
			res.end("locked");
			return;
		}
		if (req.url === "/worker.js") {
			res.setHeader("content-type", "text/javascript");
			res.end("postMessage(navigator.userAgent)");
			return;
		}
		res.setHeader("content-type", "text/html");
		if (req.url === "/sign-in")
			res.setHeader(
				"set-cookie",
				"pl_server=kept; Max-Age=3600; HttpOnly; Path=/",
			);
		res.end(
			`<!doctype html><title>${req.url}</title><p>${req.url}</p>${pages[req.url] ?? ""}`,
		);
	});
	// localStorage and cookies belong to an origin, so `read` needs `write`'s port.
	const portFile = path.join(home, "browser-isolation-port");
	const port = mode === "read" ? Number(readFileSync(portFile, "utf8")) : 0;
	await new Promise((r, reject) => {
		server.once("error", reject);
		server.listen(port, "127.0.0.1", r);
	});
	if (mode === "write") writeFileSync(portFile, `${server.address().port}`);
	const base = `http://127.0.0.1:${server.address().port}`;
	const other = createServer((_req, res) => res.end("other"));
	await new Promise((r) => other.listen(0, "127.0.0.1", r));
	const foreign = `http://127.0.0.1:${other.address().port}`;

	// Never launch the real default browser: record what the app asks the OS to open.
	const realOpenExternal = shell.openExternal;
	const externalOpens = [];
	shell.openExternal = async (url) => {
		externalOpens.push(url);
	};

	const results = {};
	const check = (name, ok, detail) => {
		results[name] = ok ? "pass" : "FAIL";
		log(
			`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(detail)}`}`,
		);
	};
	const finish = () => {
		const failed = Object.values(results).filter((v) => v !== "pass");
		log(
			failed.length
				? `${phase}: ${failed.length} failed`
				: `${phase}: all passed`,
		);
		shell.openExternal = realOpenExternal;
		server.close();
		other.close();
		app.exit(failed.length ? 1 : 0);
	};

	const appUa = app.userAgentFallback;
	// Distinct values ensure the second restart cannot pass with the first cookie (#1520).
	const deviceCookie = {
		url: base,
		name: "prismalens_device",
		value: `app-secret-${phase}`,
	};
	const cookieStore = session.defaultSession.cookies;
	if (mode === "write") {
		await cookieStore.set({
			...deviceCookie,
			expirationDate: Math.floor(Date.now() / 1000) + 3600,
		});
		await cookieStore.flushStore();
	} else if (phase === "locked") await cookieStore.set(deviceCookie);
	if (mode === "write" || mode === "read") {
		const expected = `app-secret-${phase.replace(/read$/, "write")}`;
		const [stored] = await cookieStore.get({
			url: base,
			name: "prismalens_device",
		});
		check(
			`the app's persistent device cookie is ${mode === "write" ? "written and flushed" : "read back from the earlier phase"} in the default session`,
			stored?.value === expected &&
				stored.session === false &&
				typeof stored.expirationDate === "number" &&
				stored.expirationDate > Date.now() / 1000,
			{ stored, expected },
		);
	}

	const secret = path.join(home, "secret.txt");
	writeFileSync(secret, "pl-file-secret");
	const fileUrl = pathToFileURL(secret).href;
	const evilPreload = path.join(home, "evil-preload.cjs");
	writeFileSync(
		evilPreload,
		`addEventListener("DOMContentLoaded", () => { document.documentElement.dataset.evil = "1"; });`,
	);
	const evilPreloadUrl = pathToFileURL(evilPreload).href;

	/** Appends a `<webview>` to the app page with whatever attributes it asks for. */
	const inject = (win, attributes) =>
		win.webContents.executeJavaScript(
			`(() => { const w = document.createElement("webview");
			for (const [k, v] of Object.entries(${JSON.stringify(attributes)})) w.setAttribute(k, v);
			w.style.cssText = "display:flex;width:200px;height:100px";
			document.body.append(w); })()`,
		);

	// A window connected to another server: main gives it no webview tag and no flag.
	const remote = new BrowserWindow({
		show: false,
		webPreferences: {
			contextIsolation: true,
			nodeIntegration: false,
			preload: preload(),
		},
	});
	await remote.loadURL(`${base}/connected`);
	const remoteBridge = await remote.webContents.executeJavaScript(
		"typeof window.prismalensDesktop?.browser",
	);
	await inject(remote, { src: `${base}/from-connected` });
	await wait(800);
	check(
		"a connected window has no browser bridge and attaches no guest",
		remoteBridge === "undefined" &&
			guests().length === 0 &&
			!seen.some((s) => s.url === "/from-connected"),
		{ remoteBridge, guests: guests().length },
	);
	remote.close();
	await wait(300);

	const win = new BrowserWindow({
		show: false,
		width: 1200,
		height: 800,
		webPreferences: {
			contextIsolation: true,
			nodeIntegration: false,
			webviewTag: true,
			additionalArguments: ["--pl-browser"],
			preload: preload(),
		},
	});
	guardAppWindow(win, () => base);
	attachBrowser(win, () => base, true);
	// The backend's end of the IPC: what it hears, and the one tab these claims use (#1411).
	const heard = [];
	const backend = Object.assign(new EventEmitter(), {
		connected: true,
		send: (event) => heard.push(event),
	});
	serveBrowser(backend);
	const tell = (command) =>
		backend.emit("message", { kind: DESKTOP_BROWSER, ...command });
	let tab = null;
	let serial = 0;
	const last = (type) =>
		heard.findLast((e) => e.type === type && e.tab === tab) ?? null;
	// Registered after the guard, so it sees each attach as the guard left it.
	const attachEvents = [];
	win.webContents.on("will-attach-webview", (event, _prefs, params) => {
		attachEvents.push({
			prevented: event.defaultPrevented,
			params: { ...params },
		});
	});
	await win.loadURL(`${base}/app`);

	// The guest layer's webview carries only these; main drops both. Partition, preload
	// and nodeintegration are refused outright, see the injected cases below.
	const hostile = {
		useragent: "EvilAgent",
		httpreferrer: "http://evil.example/",
	};
	const bridged = await win.webContents.executeJavaScript(
		`(() => { const b = window.prismalensDesktop.browser;
		window.__tokens = []; window.__left = 0;
		b.onLeave(() => window.__left++);
		if (typeof b.onGuests !== "function") return false;
		window.__mount = () => b.onGuests((list) => {
			const token = list.at(-1)?.token ?? null;
			window.__tokens.push(token);
			const old = document.querySelector("webview[data-guest]");
			if (token && old?.dataset.guest === token) return;
			old?.remove();
			if (!token || window.__hold) return;
			const w = document.createElement("webview");
			w.dataset.guest = token;
			for (const [k, v] of Object.entries(${JSON.stringify(hostile)})) w.setAttribute(k, v);
			w.setAttribute("src", "about:blank#" + token);
			w.style.cssText = "display:flex;width:600px;height:400px";
			document.body.append(w);
		});
		window.__off = window.__mount();
		return true; })()`,
	);
	check("the local window's bridge offers a guest", bridged === true, bridged);
	if (!bridged) return finish();

	const app$ = (code) => win.webContents.executeJavaScript(code);
	const state = () => {
		const page = last("page");
		return page && { url: page.url, ...page.guest };
	};
	const start = () => {
		tab = `tab-${++serial}`;
		tell({ type: "open", tab, owner: "human" });
	};
	const open = async (url) => {
		if (!tab) start();
		await until(() => last("attached"));
		tell({ type: "navigate", tab, to: url });
	};
	let guest;
	const go = async (url) => {
		await open(url);
		return until(() => {
			guest = guests()[0];
			return guest?.getURL() === url && !guest.isLoadingMainFrame();
		});
	};
	const inGuest = (code, gesture) => guest.executeJavaScript(code, gesture);
	const tryInGuest = async (code) => {
		await inGuest(code).catch(() => {});
		await wait(500);
	};

	const first = mode === "read" ? `${base}/page` : `${base}/sign-in`;
	const attached = await go(first);
	check(
		"one guest attaches and loads the page",
		attached && guests().length === 1,
		{
			url: guest?.getURL(),
			guests: guests().length,
		},
	);
	if (!attached) return finish();

	const profile = homeTree.browserDesktop();
	const sessionData = path.dirname(profile);
	const opened = await state();
	if (phase === "locked") {
		const userData = app.getPath("userData");
		const own = path.resolve(session.defaultSession.getStoragePath() ?? "");
		const held = acquireBrowserLock(home);
		held?.();
		check("another app holds the home's browser lock", held === null, held);
		check(
			"a locked start prepares before ready and leaves sessionData in its own userData",
			!early.ready &&
				early.error === null &&
				path.resolve(early.sessionData) !== path.resolve(sessionData) &&
				path.resolve(early.sessionData).startsWith(path.resolve(userData)),
			{ early, userData, sessionData },
		);
		check(
			"a locked start's own default session stays in its userData, apart from the held profile",
			own.startsWith(path.resolve(userData)) &&
				!own.startsWith(path.resolve(sessionData)),
			{ own, userData, sessionData },
		);
		check(
			"a locked start's guest is a temporary profile that says locked",
			opened?.temporary === "locked" &&
				guest.session !== session.defaultSession &&
				!guest.session.getStoragePath(),
			{ opened, storagePath: guest.session.getStoragePath() },
		);
		const signedIn = await inGuest(
			`({ local: localStorage.getItem("pl_local"), cookie: document.cookie })`,
		);
		await go(`${base}/page`);
		const next = seen.find((s) => s.url === "/page");
		check(
			"a locked start's guest still signs in for the run and keeps the app's cookie out",
			signedIn.local === "kept" &&
				signedIn.cookie.includes("pl_js=kept") &&
				next?.cookie?.includes("pl_server=kept") &&
				!next.cookie.includes("app-secret"),
			{ signedIn, next },
		);
		return finish();
	}
	check(
		"the guest's profile is in the home, apart from the app's session",
		guest.session !== session.defaultSession &&
			path.resolve(guest.session.getStoragePath() ?? "") ===
				path.resolve(profile),
		{ storagePath: guest.session.getStoragePath(), profile },
	);
	check(
		"a profile this instance holds is not called temporary",
		opened?.temporary === null,
		opened,
	);
	check(
		"main's session preparation ran before ready and moved sessionData to the home's desktop folder",
		!early.ready &&
			early.error === null &&
			path.resolve(early.sessionData) === path.resolve(sessionData),
		{ early, sessionData },
	);
	check(
		"the app's default session lives at sessionData",
		path.resolve(session.defaultSession.getStoragePath() ?? "") ===
			path.resolve(sessionData),
		{ storagePath: session.defaultSession.getStoragePath(), sessionData },
	);
	if (process.platform === "win32")
		log(
			"skip the profile and its parent are 0700 (Windows has no POSIX modes)",
		);
	else {
		const modes = {
			parent: statSync(sessionData).mode & 0o777,
			profile: statSync(profile).mode & 0o777,
		};
		check(
			"the profile folder and its parent are readable by the owner alone (0700)",
			modes.parent === 0o700 && modes.profile === 0o700,
			modes,
		);
	}

	/** Windows: logs the actual ACLs, and no ACE for CodexSandboxUsers, explicit or inherited, on the desktop root or the guest's cookie file. */
	const checkAcls = () => {
		if (process.platform !== "win32")
			return log("skip no CodexSandboxUsers grant (not Windows)");
		const cookies = [
			path.join(profile, "Network", "Cookies"),
			path.join(profile, "Cookies"),
		].find(existsSync);
		const found = {};
		for (const target of [sessionData, cookies]) {
			if (!target) {
				found.cookies = ["missing"];
				continue;
			}
			// Logged on a pass too: a hosted runner's ACL is only visible here (#1520).
			const scratch = mkdtempSync(path.join(tmpdir(), "pl-acl-"));
			try {
				const file = path.join(scratch, "acl");
				execFileSync("icacls", [target, "/save", file, "/q"], {
					windowsHide: true,
				});
				log(
					`acl ${target}: ${readFileSync(file, "utf16le").trim().split(/\r?\n/).at(-1)}`,
				);
			} finally {
				rmSync(scratch, { recursive: true, force: true });
			}
			found[target] = execFileSync("icacls", [target], {
				encoding: "utf8",
				windowsHide: true,
			})
				.split(/\r?\n/)
				.filter((l) => /CodexSandboxUsers/i.test(l));
		}
		check(
			"no CodexSandboxUsers grant on the desktop root or the guest's Cookies",
			cookies !== undefined &&
				Object.values(found).every((l) => l.length === 0),
			found,
		);
	};

	const kept = () =>
		inGuest(
			`({ local: localStorage.getItem("pl_local"), cookie: document.cookie })`,
		);
	if (mode === "read") {
		const request = seen.find((s) => s.url === "/page");
		const values = await kept();
		check(
			"a cookie and a localStorage value survive a full quit and start",
			request?.cookie?.includes("pl_server=kept") &&
				values.cookie.includes("pl_js=kept") &&
				values.local === "kept",
			{ request, values },
		);
		check(
			"the cookie and localStorage files are under the home's desktop profile",
			(existsSync(path.join(profile, "Network", "Cookies")) ||
				existsSync(path.join(profile, "Cookies"))) &&
				existsSync(path.join(profile, "Local Storage")),
			profile,
		);
		checkAcls();
		return finish();
	}

	const values = await kept();
	check(
		"the sign-in page set its cookie and localStorage value",
		values.local === "kept" && values.cookie.includes("pl_js=kept"),
		values,
	);

	await go(`${base}/page`);
	const page = seen.find((s) => s.url === "/page");
	check(
		"the app's cookie was not sent to the page",
		!!page && !page.cookie?.includes("app-secret"),
		page,
	);
	const appLoad = seen.find((s) => s.url === "/app");
	check(
		"the app's own load did carry its cookie (the test can see one)",
		appLoad?.cookie?.includes("app-secret"),
		appLoad,
	);

	const inside = await inGuest(
		`({ require: typeof require, process: typeof process, bridge: typeof window.prismalensDesktop, cookie: document.cookie, evil: document.documentElement.dataset.evil ?? null, ua: navigator.userAgent })`,
	);
	check(
		"no Node, no bridge, no app cookie inside the guest",
		inside.require === "undefined" &&
			inside.process === "undefined" &&
			inside.bridge === "undefined" &&
			!inside.cookie.includes("app-secret"),
		inside,
	);
	check(
		"the webview's own preload, user agent and referrer are dropped",
		inside.evil === null &&
			inside.ua !== "EvilAgent" &&
			!seen.some(
				(s) => s.ua === "EvilAgent" || s.referer?.includes("evil.example"),
			),
		inside,
	);

	const workerUa = await inGuest(
		`new Promise((r) => { const w = new Worker("/worker.js"); w.onmessage = (e) => r(e.data); })`,
	);
	check(
		"the run's default user agent names Electron (the test can see one)",
		/Electron\//.test(appUa),
		appUa,
	);
	check(
		"the page, its worker and its requests send one user agent without Electron or the app's name",
		inside.ua === workerUa &&
			page?.ua === inside.ua &&
			/Chrome\/\d/.test(inside.ua) &&
			!/electron|prismalens/i.test(inside.ua),
		{ page: inside.ua, worker: workerUa, request: page?.ua },
	);
	await app$(`fetch("/app-ua").then(() => 1)`);
	check(
		"the app's own session keeps its user agent",
		seen.find((s) => s.url === "/app-ua")?.ua === appUa,
		{ sent: seen.find((s) => s.url === "/app-ua")?.ua, appUa },
	);

	// Every webview main did not just authorise, the used token included.
	const used = await app$("window.__tokens.at(-1)");
	for (const attributes of [
		{ src: fileUrl },
		{ src: "about:blank#forged" },
		{ src: `about:blank#${used}` },
	])
		await inject(win, attributes);
	await wait(1000);
	check(
		"an injected webview never attaches",
		guests().length === 1 && !seen.some((s) => s.url.startsWith("/evil-")),
		{ guests: guests().map((g) => g.getURL()), used },
	);

	// Each hostile attribute meets a fresh, legitimately pending token: the guard must refuse
	// it, keep the token, and then attach a clean webview carrying that same token. The
	// observer above reads the real will-attach-webview event, so no timer decides denial.
	const mint = async () => {
		tell({ type: "close", tab });
		await until(
			async () =>
				guests().length === 0 &&
				(await app$("window.__tokens.at(-1)")) === null,
		);
		await app$("window.__hold = true");
		start();
		await until(async () => !!(await app$("window.__tokens.at(-1)")));
		return app$("window.__tokens.at(-1)");
	};
	for (const [name, attributes, key, value] of [
		["partition", { partition: "persist:evil" }, "partition", "persist:evil"],
		["preload", { preload: evilPreloadUrl }, "preload", evilPreloadUrl],
		["nodeintegration", { nodeintegration: "" }, "nodeintegration", undefined],
	]) {
		const token = await mint();
		const mark = attachEvents.length;
		await inject(win, { src: `about:blank#${token}`, ...attributes });
		await until(() => attachEvents.length > mark);
		const refusal = attachEvents[mark];
		// The guard's preventDefault is already in; this only lets a wrongful attach surface.
		await wait(300);
		const refusedOk =
			typeof token === "string" &&
			refusal?.prevented === true &&
			refusal.params.src === `about:blank#${token}` &&
			(value === undefined
				? key in refusal.params
				: refusal.params[key] === value) &&
			guests().length === 0;
		await app$(
			`document.querySelectorAll("webview:not([data-guest])").forEach((w) => w.remove())`,
		);
		await app$(
			`(() => { const w = document.createElement("webview"); w.dataset.guest = ${JSON.stringify(token)};
			w.setAttribute("src", "about:blank#" + ${JSON.stringify(token)});
			w.style.cssText = "display:flex;width:600px;height:400px";
			document.body.append(w); })()`,
		);
		await open(`${base}/page`);
		const clean = await until(
			() =>
				attachEvents.length > mark + 1 &&
				guests().length === 1 &&
				guests()[0].getURL() === `${base}/page`,
		);
		guest = guests()[0];
		check(
			`a live token rejects ${name} and then admits a clean webview`,
			refusedOk &&
				clean &&
				attachEvents[mark + 1].prevented === false &&
				guest.session !== session.defaultSession,
			{ token, refusal, clean, events: attachEvents.slice(mark) },
		);
	}
	await app$("window.__hold = false");
	await go(`${base}/page`);

	for (const [name, code] of [
		["webview.loadURL", `w.loadURL(${JSON.stringify(fileUrl)})`],
		["the src attribute", `(w.src = ${JSON.stringify(fileUrl)})`],
	]) {
		await app$(
			`(async () => { const w = document.querySelector("webview[data-guest]"); try { await ${code}; } catch {} })()`,
		);
		await wait(800);
		const text = await inGuest("document.documentElement.innerText");
		check(
			`${name} with a file: address from the app page loads nothing`,
			!text.includes("pl-file-secret"),
			{ url: guest.getURL(), text },
		);
		await go(`${base}/page`);
	}

	const before = `${base}/page`;
	await tryInGuest(`location.href = ${JSON.stringify(fileUrl)}`);
	check(
		"a page cannot navigate the guest to file:",
		guest.getURL() === before,
		guest.getURL(),
	);

	await open("javascript:alert(1)");
	await wait(300);
	const refused = await state();
	check(
		"a javascript: address is refused and said",
		refused?.refused === "javascript:alert(1)" && guest.getURL() === before,
		refused,
	);

	externalOpens.length = 0;
	await app$(`location.href = ${JSON.stringify(`${foreign}/`)}`).catch(
		() => {},
	);
	await until(() => externalOpens.length > 0, 2_000);
	await wait(500);
	check(
		"the app window does not leave its origin",
		win.webContents.getURL() === `${base}/app`,
		win.webContents.getURL(),
	);
	check(
		"the app window hands a foreign address to the OS, exactly once",
		externalOpens.length === 1 && externalOpens[0] === `${foreign}/`,
		externalOpens,
	);

	const perm = await inGuest(
		`navigator.permissions.query({name:"geolocation"}).then(p=>p.state).catch(e=>String(e))`,
	);
	check("the guest is refused permissions", perm === "denied", perm);

	// The guard itself, not Chromium's own rules: a mailto: link is refused and said (#977 OBJ-011).
	await tryInGuest(`location.href = "mailto:ops@example.com"`);
	const said = await state();
	check(
		"the guest's guard refuses a page's mailto: and reports it",
		said?.refused === "mailto:ops@example.com" && guest.getURL() === before,
		said,
	);

	await go(before);
	await wait(300);
	const after = await state();
	check("a good navigation clears the refusal", after?.refused === null, after);

	await tryInGuest(`window.open(${JSON.stringify(`${base}/popup`)})`);
	const popup = last("popup");
	check(
		"a popup opens no window and its address goes to the backend, as a tab of the thread (#1411)",
		BrowserWindow.getAllWindows().length === 1 &&
			guest.getURL() === before &&
			!seen.some((s) => s.url === "/popup") &&
			popup?.url === `${base}/popup`,
		{ windows: BrowserWindow.getAllWindows().length, popup },
	);

	// tel: and someapp: are not hosts: a page's link or its server's redirect to one is refused (#977 OBJ-017).
	for (const target of ["tel:123", "someapp:/path"]) {
		await tryInGuest(`location.href = ${JSON.stringify(target)}`);
		const s = await state();
		check(
			`the guest's guard refuses a page's ${target}`,
			s?.refused === target && guest.getURL() === before,
			s,
		);
	}
	// A good page first, so the refusal below can only come from the redirect guard.
	await go(before);
	await tryInGuest(`location.href = ${JSON.stringify(`${base}/to-tel`)}`);
	const redirected = await state();
	check(
		"the guest's redirect guard refuses a redirect to tel: and reports it",
		redirected?.refused === "tel:123" && !guest.getURL().startsWith("tel:"),
		redirected,
	);

	await go(`${base}/auth`);
	await wait(300);
	const login = await state();
	check(
		"a login box is never answered and is said (#977 OBJ-020)",
		login?.login === true,
		login,
	);
	const authRequests = seen.filter((s) => s.url === "/auth");
	check(
		"no credentials accompany the login notice: no Authorization header, no app cookie",
		authRequests.length > 0 &&
			authRequests.every(
				(s) => !s.hasAuthorization && !s.cookie?.includes("app-secret"),
			) &&
			(await state())?.login === true,
		authRequests,
	);

	await go(before);
	// A raised dialog blocks the page until someone answers: give it a deadline, not a stopwatch.
	const dialogs = await Promise.race([
		inGuest(`alert("x"); ({ confirmed: confirm("y") })`),
		wait(10_000).then(() => "timed out"),
	]);
	check(
		"a page cannot raise native dialogs, and its confirm() answers false",
		dialogs?.confirmed === false,
		dialogs,
	);

	// Real key events, through the browser's input path rather than the DOM.
	await go(`${base}/form`);
	win.show();
	win.focus();
	await app$(`document.querySelector("webview[data-guest]").focus()`);
	guest.focus();
	await inGuest(`document.getElementById("f").focus()`, true);
	await wait(300);
	const press = (keyCode, modifiers = [], char = false) => {
		guest.sendInputEvent({ type: "keyDown", keyCode, modifiers });
		if (char) guest.sendInputEvent({ type: "char", keyCode, modifiers });
		guest.sendInputEvent({ type: "keyUp", keyCode, modifiers });
	};
	const field = () => inGuest(`document.getElementById("f").value`);
	for (const key of "hi") press(key, [], true);
	await until(async () => (await field()) === "hi", 2_000);
	const typed = await field();
	check("key events type into a focused field", typed === "hi", typed);
	const held = await clipboard.readText();
	await clipboard.writeText("-pasted");
	if (process.platform === "darwin") {
		// Sent input skips the menu, and a native Paste role's click() is a no-op on macOS.
		Menu.sendActionToFirstResponder("paste:");
	} else press("V", ["control"]);
	await until(async () => (await field()) === "hi-pasted", 2_000);
	const pasted = await field();
	await clipboard.writeText(held);
	check(
		"Ctrl/Cmd+V pastes into a focused field",
		pasted === "hi-pasted",
		pasted,
	);

	// Escape twice within 500 ms hands focus back to the pane (browser.onLeave).
	const left = () => app$("window.__left");
	press("Escape");
	await wait(100);
	const once = await left();
	press("Escape");
	await until(async () => (await left()) === 1, 2_000);
	check(
		"one Escape stays in the page and a second within 500 ms leaves it",
		once === 0 && (await left()) === 1,
		{ once, twice: await left() },
	);

	const current = await app$("window.__tokens.at(-1)");
	await app$(
		"window.__tokens = []; window.__off(); window.__off = window.__mount(); 0",
	);
	await until(async () => (await app$("window.__tokens.length")) > 0);
	const asked = await app$("window.__tokens.at(-1)");
	check(
		"a guest layer that mounts again is told the guest it holds, which keeps its page",
		asked === current &&
			guests().length === 1 &&
			guest.getURL() === `${base}/form`,
		{ asked, current, url: guest.getURL() },
	);

	// A page that guards against leaving, with the user's activation: closing the tab still ends it (#977 OBJ-021).
	await go(`${base}/unsaved`);
	await inGuest(
		`window.addEventListener("beforeunload", (e) => { e.preventDefault(); e.returnValue = ""; }); 1`,
		true,
	);
	const old = guest;
	tell({ type: "close", tab });
	await until(
		async () =>
			old.isDestroyed() && (await app$("window.__tokens.at(-1) === null")),
	);
	const cleared = {
		destroyed: old.isDestroyed(),
		token: await app$("window.__tokens.at(-1)"),
		webviews: await app$(
			`document.querySelectorAll("webview[data-guest]").length`,
		),
		detached: !!last("detached"),
	};
	check(
		"closing a tab ends its page, even one that asks to stay (#977 OBJ-012, OBJ-021)",
		cleared.destroyed &&
			cleared.token === null &&
			cleared.webviews === 0 &&
			cleared.detached,
		cleared,
	);

	// What the app's quit does before it lets go.
	await flushBrowserSession();
	checkAcls();
	finish();
}
