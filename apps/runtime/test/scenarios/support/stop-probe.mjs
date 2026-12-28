// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Preload: watches the built API stop. Each time its database closes, a line in PROBE_NOTES says
 * whether the home's lock was still held and whether the port still answered.
 * PROBE=order           a line too for each service's start and stop, and for the port's
 * PROBE=stop-in-start   the last service to start waits for the launcher's stop
 * PROBE=failing-release the server and the database both fail to close
 * PROBE=no-reraise      the stop's own signal never comes, so only an empty event loop ends the process
 */
import { appendFileSync, existsSync, globSync, readFileSync } from "node:fs";
import http from "node:http";
import { connect } from "node:net";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const { PROBE, PROBE_NOTES, PRISMALENS_HOME, PRISMALENS_PORT } = process.env;
const DIST = fileURLToPath(new URL("../../../dist/src/", import.meta.url));
const built = (file) => import(pathToFileURL(join(DIST, file)).href);
const { SqliteWorkerAdapter } = await built("store/sqlite-worker-adapter.js");

const note = (what) => appendFileSync(PROBE_NOTES, `${JSON.stringify(what)}\n`);
const locked = () =>
	existsSync(join(PRISMALENS_HOME, "run", "prismalens.lock"));
const answers = () =>
	new Promise((done) => {
		const socket = connect(Number(PRISMALENS_PORT), "127.0.0.1");
		socket.once("connect", () => done(true)).once("error", () => done(false));
		socket.once("connect", () => socket.destroy());
	});

/** What a service was asked and has not finished. */
const running = new Set();
const unfinished = () =>
	PROBE === "order" ? { running: [...running] } : undefined;

const open = SqliteWorkerAdapter.prototype.connect;
SqliteWorkerAdapter.prototype.connect = async function () {
	const database = await open.call(this);
	const { dispose } = database;
	database.dispose = async () => {
		note({
			database: "closing",
			locked: locked(),
			answers: await answers(),
			...unfinished(),
		});
		await dispose();
		note({ database: "closed", locked: locked() });
		if (PROBE === "failing-release")
			throw new Error("the database could not be closed");
	};
	return database;
};

if (PROBE === "failing-release")
	http.Server.prototype.close = () => {
		throw new Error("the server could not be closed");
	};

if (PROBE === "stop-in-start") {
	const { AttentionService } = await built(
		"threads/attention/attention.service.js",
	);
	const start = AttentionService.prototype.onApplicationBootstrap;
	AttentionService.prototype.onApplicationBootstrap = async function () {
		await start.call(this);
		process.send("built");
		await new Promise((done) =>
			process.once("message", () => setImmediate(done)),
		);
	};
}

if (PROBE === "order") {
	const HOOKS = [
		"onModuleInit",
		"onApplicationBootstrap",
		"onModuleDestroy",
		"beforeApplicationShutdown",
		"onApplicationShutdown",
	];
	const declares = new RegExp(`^\\s+(async )?(${HOOKS.join("|")})\\(`, "m");
	for (const file of globSync("**/*.js", { cwd: DIST })) {
		if (!declares.test(readFileSync(join(DIST, file), "utf8"))) continue;
		for (const service of Object.values(await built(file)))
			for (const hook of HOOKS) {
				const run = service?.prototype?.[hook];
				if (!run) continue;
				const name = `${service.name}.${hook}`;
				service.prototype[hook] = async function (...args) {
					note(name);
					running.add(name);
					await run.apply(this, args);
					running.delete(name);
				};
			}
	}
	const { listen } = http.Server.prototype;
	http.Server.prototype.listen = function (...args) {
		if (args[0] === Number(PRISMALENS_PORT)) {
			this.once("listening", () => note({ port: "open", ...unfinished() }));
			this.once("close", () => note({ port: "closed" }));
		}
		return listen.apply(this, args);
	};
}

if (PROBE === "no-reraise") {
	const { kill } = process;
	process.kill = (pid, signal) => {
		if (pid !== process.pid || !signal) return kill.call(process, pid, signal);
		process.channel?.unref();
		setTimeout(
			() => note({ left: process.getActiveResourcesInfo() }),
			5_000,
		).unref();
		return true;
	};
}
