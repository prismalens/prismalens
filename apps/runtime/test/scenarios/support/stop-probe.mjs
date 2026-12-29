// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Preload: watches the built API stop. Each time its database closes, a line in PROBE_NOTES says
 * whether the home's lock was still held and whether the port still answered.
 * PROBE=stop-in-start   the inbox, once dispatch has started, waits for the launcher's stop
 * PROBE=failing-release the server and the database both fail to close
 * PROBE=stop-in-start,failing-release does both
 * PROBE=no-reraise      the stop's own signal never comes, so only an empty event loop ends the process
 */
import { appendFileSync, existsSync } from "node:fs";
import http from "node:http";
import { connect } from "node:net";
import { join } from "node:path";

const { PROBE, PROBE_NOTES, PRISMALENS_HOME, PRISMALENS_PORT } = process.env;
const probes = (PROBE ?? "").split(",");
const { SqliteWorkerAdapter } = await import(
	new URL("../../../dist/src/store/sqlite-worker-adapter.js", import.meta.url)
		.href
);

const note = (what) => appendFileSync(PROBE_NOTES, `${JSON.stringify(what)}\n`);
const locked = () =>
	existsSync(join(PRISMALENS_HOME, "run", "prismalens.lock"));
const answers = () =>
	new Promise((done) => {
		const socket = connect(Number(PRISMALENS_PORT), "127.0.0.1");
		socket.once("connect", () => done(true)).once("error", () => done(false));
		socket.once("connect", () => socket.destroy());
	});

const open = SqliteWorkerAdapter.prototype.connect;
SqliteWorkerAdapter.prototype.connect = async function () {
	const database = await open.call(this);
	const { dispose } = database;
	database.dispose = async () => {
		note({ database: "closing", locked: locked(), answers: await answers() });
		await dispose();
		note({ database: "closed", locked: locked() });
		if (probes.includes("failing-release"))
			throw new Error("the database could not be closed");
	};
	return database;
};

if (probes.includes("failing-release"))
	http.Server.prototype.close = () => {
		throw new Error("the server could not be closed");
	};

if (probes.includes("stop-in-start")) {
	const { InboxService } = await import(
		new URL(
			"../../../dist/src/automation/wakes/inbox.service.js",
			import.meta.url,
		).href
	);
	const start = InboxService.prototype.onModuleInit;
	InboxService.prototype.onModuleInit = async function () {
		await start.call(this);
		process.send("starting");
		await new Promise((done) =>
			process.once("message", () => setImmediate(done)),
		);
	};
}

if (probes.includes("no-reraise")) {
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
