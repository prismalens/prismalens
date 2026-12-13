#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Candidate admission's connect/linux row (#1468): the candidate's AppImage connects to a server
 * run from the candidate's CLI archive and keeps working through it. Seven checks, driven over
 * packages/desktop/src/smoke-control.ts; run under xvfb-run on Linux.
 *
 *   node scripts/proofs/connect.mjs --stage <dir> --version <v> --tag <tag> --channel <c> \
 *     --sums-sha256 <hex> --out row.json
 *
 * row.json is written only when every check passes; connect-evidence.json beside it always is.
 */

import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
	appendFileSync,
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { checkStaged } from "../admission-row.mjs";
import { installFakeAgent } from "../fakes/fake-acp-agent.mjs";
import { fetchRelease } from "../install/legacy-home-from-release.mjs";
import {
	incidentsFor,
	newAlert,
	runStartedFor,
	webhookBody,
} from "../journeys/lib.mjs";
import { makeIntakeFixtureRepo } from "../lib/intake-fixture.mjs";

export const CHECKS = [
	"connect",
	"tray-poll",
	"notification-target",
	"sse-reconnect",
	"relaunch",
	"legacy-refusal",
	"disconnect",
];
const B_PORT = 6611;
const LEGACY_PORT = 6622;
const LEGACY = "0.5.11";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const squash = (text) => text.replace(/\s+/g, "");

/** The row's two artifacts for `version`: the AppImage and the Linux x64 CLI archive. */
export const connectArtifacts = (version) => [
	"PrismaLens-Linux-x64.AppImage",
	`prismalens-${version}-linux-x64.tar.gz`,
];

/** The passing row record, in the shape admission-rows.mjs's verdict checks. */
export function connectRow({
	tag,
	version,
	channel,
	sumsSha256,
	assets,
	checks,
}) {
	for (const name of CHECKS)
		if (checks[name] !== "pass")
			throw new Error(`connect/linux did not pass: ${name}=${checks[name]}`);
	return {
		schema: 1,
		row: "connect/linux",
		owner: null,
		os: "linux",
		channel,
		tag,
		version,
		mode: "fresh",
		source: null,
		target: { sums: sumsSha256, assets },
		checks,
		result: "pass",
		run: {
			id: process.env.GITHUB_RUN_ID ?? "local",
			attempt: Number(process.env.GITHUB_RUN_ATTEMPT ?? 1),
		},
	};
}

/** The window path a finished thread's notification opens (packages/desktop/src/notifications.ts runPath). */
export const notificationPath = (thread) =>
	thread.incidentId
		? `/incidents/${thread.incidentId}/conversation?thread=${thread.id}`
		: `/threads/${thread.id}`;

const alive = (pid) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

function killTree(pid) {
	if (!pid) return;
	try {
		process.kill(-pid, "SIGKILL");
	} catch {
		try {
			process.kill(pid, "SIGKILL");
		} catch {}
	}
}

async function until(read, what, ms) {
	const deadline = Date.now() + ms;
	for (;;) {
		const value = await read();
		if (value) return value;
		if (Date.now() > deadline)
			throw new Error(`timed out after ${ms} ms waiting for ${what}`);
		await wait(250);
	}
}

/** A `pl up` from an unpacked archive, its process group killable as one. */
function startServer({ pl, args, env, log }) {
	const child = spawn(pl, args, {
		env,
		stdio: ["ignore", "pipe", "pipe"],
		detached: true,
	});
	child.stdout.on("data", (d) => appendFileSync(log, d));
	child.stderr.on("data", (d) => appendFileSync(log, d));
	return child;
}

async function ready(port, ms) {
	await until(
		async () => {
			try {
				const res = await fetch(`http://127.0.0.1:${port}/health/ready`, {
					signal: AbortSignal.timeout(3_000),
				});
				return res.status === 200;
			} catch {
				return false;
			}
		},
		`port ${port} to answer /health/ready 200`,
		ms,
	);
}

/** The proof's side of smoke-control: commands out, events in. */
function controller(dir) {
	mkdirSync(dir, { recursive: true });
	const commands = join(dir, "commands.jsonl");
	const eventsFile = join(dir, "events.jsonl");
	writeFileSync(commands, "");
	let id = 0;
	const events = () =>
		existsSync(eventsFile)
			? readFileSync(eventsFile, "utf8")
					.split("\n")
					.filter(Boolean)
					.map((l) => JSON.parse(l))
			: [];
	const send = (command) => {
		id += 1;
		appendFileSync(commands, `${JSON.stringify({ id, ...command })}\n`);
		return id;
	};
	const event = (test, what, ms = 60_000, from = 0) =>
		until(() => events().slice(from).find(test), what, ms);
	const call = async (command, ms = 30_000) => {
		const at = send(command);
		const result = await event(
			(e) => e.kind === "result" && e.id === at,
			`the result of ${command.op}`,
			ms,
		);
		if (!result.ok) throw new Error(`${command.op} failed: ${result.error}`);
		return result.value;
	};
	return { send, call, event, events };
}

async function main(a) {
	const version = a.version;
	const [appImageName, cliName] = connectArtifacts(version);
	const dir = join(a.stage, `v${version}`);
	const evidence = {
		checks: Object.fromEntries(CHECKS.map((c) => [c, "not-run"])),
		notes: [],
	};
	const evidencePath = join(dirname(a.out), "connect-evidence.json");
	let assets;
	try {
		({ assets } = checkStaged({
			dir,
			sumsText: readFileSync(join(dir, "SHA256SUMS"), "utf8"),
			sumsSha256: a["sums-sha256"],
			files: [appImageName, cliName],
		}));
	} catch (error) {
		evidence.notes.push(`staging: ${error.message}`);
		writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
		throw error;
	}
	const root = mkdtempSync(join(tmpdir(), "connect-proof-"));
	const home = join(root, "home");
	mkdirSync(home);
	const servers = [];
	const desktopPids = new Set();
	const base = {
		...process.env,
		HOME: home,
		XDG_CONFIG_HOME: join(home, ".config"),
		XDG_DATA_HOME: join(home, ".local", "share"),
		XDG_STATE_HOME: join(home, ".local", "state"),
		XDG_CACHE_HOME: join(home, ".cache"),
		TMPDIR: join(root, "tmp"),
		PRISMALENS_TELEMETRY: "off",
		NO_COLOR: "1",
	};
	mkdirSync(base.TMPDIR);
	const control = controller(join(root, "control"));
	try {
		// Server B: the candidate's CLI with the scripted agent as opencode.
		execFileSync("tar", ["-xzf", join(dir, cliName), "-C", root]);
		const pl = join(root, `prismalens-${version}-linux-x64`, "bin", "pl");
		const agentBin = join(root, "agent-bin");
		mkdirSync(agentBin);
		installFakeAgent(agentBin, {
			session: "intake",
			binaries: ["opencode"],
			stateDir: join(root, "agent-state"),
		});
		const bHome = join(root, "b");
		const bEnv = {
			...base,
			PATH: `${agentBin}${delimiter}${process.env.PATH}`,
		};
		const startB = () => {
			const child = startServer({
				pl,
				args: ["up", "--home", bHome, "--port", String(B_PORT), "--no-open"],
				env: bEnv,
				log: join(root, "b.log"),
			});
			servers.push(child);
			return child;
		};
		let b = startB();
		await ready(B_PORT, 120_000);
		const origin = `http://127.0.0.1:${B_PORT}`;
		const plOut = (args) =>
			execFileSync(pl, [...args, "--home", bHome], {
				env: bEnv,
				encoding: "utf8",
			});
		const linkOf = (text) => {
			const m = /(https?:\/\/\S+\/pair#[A-Za-z0-9_-]+)/.exec(text);
			if (!m) throw new Error(`no pairing link in:\n${text}`);
			return m[1];
		};
		// The proof's own device, to set up B and read its threads.
		const proofToken = linkOf(plOut(["pair", "--operator"])).split("#")[1];
		const redeemed = await fetch(`${origin}/api/pairing/redeem`, {
			method: "POST",
			headers: { "content-type": "application/json", origin },
			body: JSON.stringify({ token: proofToken, name: "connect proof" }),
		});
		const cookie = (redeemed.headers.getSetCookie?.() ?? [])
			.find((c) => c.startsWith("prismalens.device."))
			?.split(";")[0];
		if (!cookie)
			throw new Error(
				`redeem answered ${redeemed.status} with no device cookie`,
			);
		const api = async (path, init = {}) => {
			const res = await fetch(`${origin}/api${path}`, {
				method: init.method ?? "GET",
				headers: { "content-type": "application/json", origin, cookie },
				body: init.body === undefined ? undefined : JSON.stringify(init.body),
			});
			const text = await res.text();
			if (!res.ok)
				throw new Error(
					`${init.method ?? "GET"} ${path} → ${res.status}: ${text.slice(0, 300)}`,
				);
			return JSON.parse(text || "null");
		};
		const service = await api("/services", {
			method: "POST",
			body: { name: "connect-proof" },
		});
		await api("/repositories/source", {
			method: "POST",
			body: {
				serviceId: service.id,
				source: makeIntakeFixtureRepo(join(root, "repo")),
			},
		});
		const fire = async (name) => {
			const alert = newAlert(
				{
					alertname: `${name} fake-session:intake`,
					severity: "critical",
					service: "connect-proof",
				},
				{ summary: `Synthetic alert for the connect proof (${name})` },
			);
			const res = await fetch(`${origin}/api/webhooks/prometheus`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					authorization: `Bearer ${readFileSync(join(bHome, "secrets", "webhook.secret"), "utf8").trim()}`,
				},
				body: JSON.stringify(webhookBody(alert, "firing")),
			});
			if (!res.ok) throw new Error(`the ${name} alert answered ${res.status}`);
			const incident = await until(
				async () => (await incidentsFor({ api }, alert))[0],
				`the ${name} incident`,
				60_000,
			);
			return { ...(await runStartedFor({ api }, incident)), incident };
		};

		// The desktop: the candidate's AppImage on its own home, driven by smoke control.
		const appImage = join(dir, appImageName);
		chmodSync(appImage, 0o755);
		const desktopEnv = {
			...base,
			APPIMAGE_EXTRACT_AND_RUN: "1",
			// app.relaunch re-runs the extracted binary, so the extraction must outlive each run.
			NO_CLEANUP: "1",
			PRISMALENS_HOME: join(root, "desktop"),
			PRISMALENS_DESKTOP_SMOKE_CONTROL: join(root, "control"),
		};
		const launchDesktop = () => {
			const child = spawn(appImage, [], {
				env: desktopEnv,
				stdio: ["ignore", "inherit", "inherit"],
				detached: true,
			});
			desktopPids.add(child.pid);
			return child;
		};
		// PRISMALENS_HOME makes the profile H/desktop (packages/desktop/src/home.ts).
		const connectionFile = () => {
			const file = join(
				desktopEnv.PRISMALENS_HOME,
				"desktop",
				"connection.json",
			);
			return existsSync(file) ? readFileSync(file, "utf8") : null;
		};
		const step = async (name, fn) => {
			try {
				await fn();
				evidence.checks[name] = "pass";
				console.log(`PASS ${name}`);
			} catch (error) {
				evidence.checks[name] = "fail";
				evidence.notes.push(`${name}: ${error.message}`);
				console.error(`FAIL ${name}: ${error.message}`);
				throw error;
			}
		};

		launchDesktop();
		const own = await control.event(
			(e) => e.kind === "ready",
			"the desktop on its own server",
			120_000,
		);
		let pid = 0;

		await step("connect", async () => {
			const from = control.events().length;
			control.send({
				op: "connect",
				link: linkOf(plOut(["pair", "--operator"])),
			});
			const confirm = await control.event(
				(e) =>
					e.kind === "dialog" &&
					e.message === `Connect to 127.0.0.1:${B_PORT}?`,
				"the Connect dialog",
				30_000,
				from,
			);
			control.send({ op: "answer", dialog: confirm.id, index: 0 });
			const connected = await control.event(
				(e) => e.kind === "connected" && e.url === origin && e.pid !== own.pid,
				"the relaunched app connected to B",
				120_000,
				from,
			);
			pid = connected.pid;
			desktopPids.add(pid);
			const saved = JSON.parse(connectionFile() ?? "null");
			if (saved?.url !== origin)
				throw new Error(`connection.json holds ${JSON.stringify(saved)}`);
		});

		await step("tray-poll", () =>
			control.event(
				(e) => e.kind === "tick" && e.status === 200 && e.pid === pid,
				"a tray poll of 200",
				60_000,
			),
		);

		await step("notification-target", async () => {
			const thread = await fire("ConnectProofFirst");
			await until(
				async () =>
					!["pending", "running"].includes(
						(await api(`/threads/${thread.id}`)).status,
					),
				"the first thread to finish",
				180_000,
			);
			const shown = await control.event(
				(e) =>
					e.kind === "notification" &&
					e.pid === pid &&
					e.path.includes(thread.id),
				"the finished thread's notification",
				60_000,
			);
			await control.call({ op: "click-notification", index: shown.index });
			const want = `${origin}${notificationPath(thread)}`;
			const url = await until(
				async () => {
					const at = await control.call({ op: "url" });
					return at === want ? at : null;
				},
				`the window at ${want}`,
				30_000,
			);
			evidence.notes.push(`notification opened ${url}`);
		});

		await step("sse-reconnect", async () => {
			const stream = () => control.call({ op: "stream" });
			await until(
				async () => (await stream()) === "up",
				"the live stream to be up before B stops",
				60_000,
			);
			killTree(b.pid);
			await until(() => !alive(b.pid), "B to stop", 20_000);
			const from = control.events().length;
			// Seen down, then up again: the title below then comes from the stream, not list polling.
			await until(
				async () => (await stream()) === "down",
				"the stream to drop",
				30_000,
			);
			b = startB();
			await ready(B_PORT, 120_000);
			await until(
				async () => (await stream()) === "up",
				"the stream to reconnect",
				60_000,
			);
			const second = await fire("ConnectProofSecond");
			// An alert's thread is listed under its incident's title (ThreadList.tsx).
			const title = second.incident.title;
			await until(
				// The row wraps a long title mid-word, so both sides drop whitespace.
				async () =>
					squash(String(await control.call({ op: "text" }))).includes(
						squash(title),
					),
				`"${title}" in the window`,
				// Lists poll only while the stream is down, so with it up this is a stream hint.
				30_000,
			);
			const interrupted = control
				.events()
				.slice(from)
				.filter(
					(e) => e.pid === pid && (e.kind === "load" || e.kind === "dialog"),
				);
			if (interrupted.length)
				throw new Error(
					`the window reloaded or asked while B restarted: ${JSON.stringify(interrupted)}`,
				);
		});

		await step("relaunch", async () => {
			const from = control.events().length;
			await control.call({ op: "quit" }).catch(() => {});
			await until(() => !alive(pid), "the app to quit", 30_000);
			launchDesktop();
			const connected = await control.event(
				(e) => e.kind === "connected" && e.url === origin,
				"the relaunched app connected without a link",
				120_000,
				from,
			);
			const asked = control
				.events()
				.slice(from)
				.filter((e) => e.kind === "dialog");
			if (asked.length)
				throw new Error(`the relaunch asked: ${JSON.stringify(asked)}`);
			pid = connected.pid;
			desktopPids.add(pid);
		});

		await step("legacy-refusal", async () => {
			const legacyPl = await fetchRelease({
				version: LEGACY,
				cache: join(root, "legacy-cache"),
			});
			const legacy = startServer({
				pl: legacyPl,
				args: [
					"up",
					"--workspace",
					join(root, "legacy"),
					"--port",
					String(LEGACY_PORT),
					"--no-open",
				],
				env: base,
				log: join(root, "legacy.log"),
			});
			servers.push(legacy);
			await ready(LEGACY_PORT, 120_000);
			const before = connectionFile();
			const from = control.events().length;
			// The server is checked before any credential is sent, so the token is never read.
			control.send({
				op: "connect",
				link: `http://127.0.0.1:${LEGACY_PORT}/pair#unused`,
			});
			const confirm = await control.event(
				(e) => e.kind === "dialog",
				"the Connect dialog",
				30_000,
				from,
			);
			control.send({ op: "answer", dialog: confirm.id, index: 0 });
			const want = `127.0.0.1:${LEGACY_PORT} runs PrismaLens ${LEGACY}, which this app doesn't connect to`;
			const refused = await control.event(
				(e) => e.kind === "dialog" && e.id !== confirm.id,
				"the refusal",
				30_000,
				from,
			);
			if (refused.message !== want)
				throw new Error(`the refusal said "${refused.message}", not "${want}"`);
			control.send({ op: "answer", dialog: refused.id, index: 0 });
			if (connectionFile() !== before)
				throw new Error("connection.json changed");
			await wait(3_000);
			if (!alive(pid)) throw new Error("the app relaunched after a refusal");
		});

		await step("disconnect", async () => {
			const from = control.events().length;
			control.send({ op: "disconnect" });
			const back = await control.event(
				(e) => e.kind === "ready" && e.pid !== pid,
				"the app back on its own server",
				120_000,
				from,
			);
			desktopPids.add(back.pid);
			const again = control
				.events()
				.slice(from)
				.filter((e) => e.kind === "connected");
			if (again.length)
				throw new Error(`it connected again: ${JSON.stringify(again)}`);
			if (connectionFile() !== null)
				throw new Error("connection.json is still there");
		});

		const row = connectRow({
			tag: a.tag,
			version,
			channel: a.channel,
			sumsSha256: a["sums-sha256"],
			assets,
			checks: evidence.checks,
		});
		writeFileSync(a.out, `${JSON.stringify(row, null, 2)}\n`);
		console.log("connect/linux passed every check");
	} finally {
		evidence.events = control.events();
		writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
		for (const p of desktopPids) killTree(p);
		for (const s of servers) killTree(s.pid);
		spawnSync("sync");
	}
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const { values } = parseArgs({
		options: Object.fromEntries(
			["stage", "version", "tag", "channel", "sums-sha256", "out"].map((k) => [
				k,
				{ type: "string" },
			]),
		),
	});
	for (const k of ["stage", "version", "tag", "channel", "sums-sha256", "out"])
		if (!values[k]) {
			console.error(`connect: --${k} is required`);
			process.exit(2);
		}
	main(values).catch((error) => {
		console.error(`connect: ${error.message}`);
		process.exit(1);
	});
}
