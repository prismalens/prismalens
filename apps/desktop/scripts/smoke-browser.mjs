#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The packed app's browser tab (#1411) on an empty workspace and a local site: typing and paste
 * reach the page, a key takes control from the agent, Hand back returns it, and the site is
 * still signed in after a full quit and start.
 *
 *   node scripts/smoke-browser.mjs [executable [electron args]]   (default: the unpacked app)
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOME_FILE, openHome } from "prismalens/host/config";
import {
	alive,
	controller,
	requireDisposableWindowsRunner,
	until,
} from "../../../scripts/lib/desktop-control.mjs";
import { baseEnv, homeDirs } from "../../../scripts/lib/gate-portable.mjs";
import { unpackedApp } from "./unpacked-app.mjs";

const [executable = unpackedApp(), ...args] = process.argv.slice(2);
// An unpackaged Electron registers no Start menu entry, so only the packed app needs the runner.
if (!args.includes(".")) requireDisposableWindowsRunner();
if (process.platform === "linux") args.unshift("--no-sandbox");

const NAME = "ada@example.com";
const SECRET = "fixture pass 1";
const posts = [];
const site = createServer((req, res) => {
	const html = (body, headers = {}) =>
		res
			.writeHead(200, { "content-type": "text/html", ...headers })
			.end(`<!doctype html><title>Site</title>${body}`);
	if (req.method === "POST") {
		let body = "";
		req.on("data", (chunk) => {
			body += chunk;
		});
		req.on("end", () => {
			posts.push(Object.fromEntries(new URLSearchParams(body)));
			res
				.writeHead(303, {
					location: "/",
					"set-cookie": "session=ada; Max-Age=86400; Path=/; HttpOnly",
				})
				.end();
		});
	} else if (/session=ada/.test(req.headers.cookie ?? ""))
		html("<h1>Signed in</h1><input id=note autofocus>");
	else
		html(
			"<h1>Sign in</h1><form method=post><input id=name name=name autofocus><input id=secret name=secret type=password><button>Sign in</button></form>",
		);
});
await new Promise((resolve) => site.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${site.address().port}/`;

const scratch = mkdtempSync(join(tmpdir(), "pl-desktop-browser-"));
const workspace = join(scratch, "workspace");
const home = baseEnv({
	home: join(scratch, "home"),
	tmp: join(scratch, "tmp"),
});
for (const dir of [...homeDirs(home), workspace])
	mkdirSync(dir, { recursive: true });
// Its own free port: the default one may be in use on a machine that also runs PrismaLens.
const spare = createServer();
await new Promise((resolve) => spare.listen(0, "127.0.0.1", resolve));
const { port } = spare.address();
await new Promise((resolve) => spare.close(resolve));
writeFileSync(
	join(workspace, HOME_FILE),
	JSON.stringify({ ...openHome(workspace), port }),
);
const control = controller(join(scratch, "control"));
const lock = join(workspace, "run", "prismalens.lock");
const thread = randomUUID();

let app;
async function start() {
	const from = control.events().length;
	const child = spawn(executable, args, {
		env: {
			...process.env,
			...home,
			PRISMALENS_HOME: workspace,
			PRISMALENS_TELEMETRY: "off",
			PRISMALENS_UPDATE_CHECK: "off",
			ELECTRON_RUN_AS_NODE: undefined,
			PRISMALENS_DESKTOP_SMOKE_CONTROL: join(scratch, "control"),
		},
		stdio: "inherit",
	});
	app = { child };
	const since = () => control.events().slice(from);
	let answered = 0;
	await until(
		() => {
			// macOS offers to move an app that runs outside Applications; this one stays.
			for (const ask of since()
				.filter((e) => e.kind === "dialog")
				.slice(answered)) {
				answered++;
				console.log(`dialog: ${ask.message}`);
				control.send({
					op: "answer",
					dialog: ask.id,
					index: ask.buttons.length - 1,
				});
			}
			return since().some((e) => e.kind === "ready");
		},
		"desktop ready",
		120_000,
	);
	// Settings mounts the signed-in shell, which holds the browser's tabs. The first page can
	// still move to the welcome screen after it, so ask again until Settings is what shows.
	await until(
		async () => {
			const url = (await control.call({ op: "url" })) ?? "";
			if (/\/settings/.test(url))
				return /Appearance/.test((await control.call({ op: "text" })) ?? "");
			await control.call({ op: "open-settings" });
			return false;
		},
		"the app to render",
		60_000,
	).catch(async (error) => {
		console.error(await control.call({ op: "url" }));
		console.error(await control.call({ op: "text" }));
		throw error;
	});
	app.backend = (await control.call({ op: "window-state" })).backend;
}

async function quit({ child, backend }) {
	control.send({ op: "quit" });
	await until(
		() => child.exitCode !== null && !alive(backend) && !existsSync(lock),
		"Quit to stop the app and its backend",
		45_000,
	);
	assert.equal(child.exitCode, 0);
}

async function api(method, path, body) {
	const answer = await control.call({
		op: "api",
		method,
		path: `/api/threads/${thread}/browser${path}`,
		body,
	});
	assert.equal(answer.status, 200, JSON.stringify(answer));
	return answer.body;
}
const read = (script) => control.call({ op: "browser-read", script });
const tabs = async () => (await api("GET", "")).tabs;
const owner = async () => (await tabs())[0]?.owner;
const field = (id) =>
	read(
		`document.activeElement.id + "=" + document.getElementById("${id}").value`,
	);
const shows = (heading) =>
	until(
		async () =>
			(await read("document.querySelector('h1')?.textContent")) === heading,
		heading,
		20_000,
	);
async function open() {
	const tab = await api("POST", "", { url });
	assert.equal(typeof tab.guest?.slot, "string", "the desktop holds the tab");
	return tab.id;
}

try {
	await start();
	let tab = await open();
	await shows("Sign in");
	assert.equal(
		(await api("POST", `/${tab}/control`, { to: "agent" })).owner,
		"agent",
	);
	await read("document.getElementById('name').focus()");
	await control.call({ op: "browser-type", text: NAME });
	await until(
		async () => (await field("name")) === `name=${NAME}`,
		"typing",
		10_000,
	);
	console.log("ok: typed keys reach the page");
	await until(
		async () => (await owner()) === "human",
		"typing alone to take control",
		10_000,
	);
	console.log("ok: typing alone took control");

	assert.equal(
		(await api("POST", `/${tab}/control`, { to: "agent" })).owner,
		"agent",
	);
	await read("document.getElementById('secret').focus()");
	await control.call({ op: "browser-paste", text: SECRET });
	await until(
		async () => (await field("secret")) === `secret=${SECRET}`,
		"paste",
		10_000,
	);
	console.log("ok: paste reaches the page");
	await until(
		async () => (await owner()) === "human",
		"the input to take control",
		10_000,
	);
	console.log("ok: the person's input took control");

	assert.equal(
		(await api("POST", `/${tab}/control`, { to: "agent" })).owner,
		"agent",
	);
	assert.equal(await owner(), "agent");
	assert.equal(
		(await api("POST", `/${tab}/control`, { to: "human" })).owner,
		"human",
	);
	console.log("ok: Hand back and Take control");

	await read("document.forms[0].submit()");
	await shows("Signed in");
	assert.deepEqual(posts, [{ name: NAME, secret: SECRET }]);
	await quit(app);

	await start();
	tab = await open();
	await shows("Signed in");
	console.log("ok: still signed in after a full quit and start");
	await api("DELETE", `/${tab}`);
	assert.deepEqual(await tabs(), []);
	await quit(app);
	console.log("ok: browser smoke passed");
} catch (error) {
	control.send({ op: "quit" });
	await until(() => app.child.exitCode !== null, "quit", 45_000).catch(() =>
		app.child.kill("SIGKILL"),
	);
	throw error;
} finally {
	site.close();
}
