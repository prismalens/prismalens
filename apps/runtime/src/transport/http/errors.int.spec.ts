// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { Logger } from "../../host/logger/index.js";
import { DatabaseError } from "../../store/errors.js";
import { answerError } from "./errors.js";

vi.setConfig({ testTimeout: 5_000 }); // serves one small app; 3x its slowest test is under the 5 s floor (#1154)

/** What a handler threw, by the path asked for. */
const thrown: Record<string, unknown> = {
	"/closed": new Error("The SQLite connection was closed because its worker stopped: exit code 1"),
	"/locked": new Error("SqliteError: database is locked"),
	"/busy": new DatabaseError({ reason: "busy", cause: new Error("the write lock was held") }),
	"/broken": new Error("Transaction already closed: a query was sent after the commit"),
};

let server: Server;
let url: string;
beforeAll(async () => {
	vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
	const app = express();
	app.get("/*path", (req) => {
		throw thrown[req.path];
	});
	app.use(answerError);
	server = createServer(app);
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
	server.closeAllConnections();
	await new Promise((done) => server.close(done));
});

const answer = async (path: string) => {
	const response = await fetch(`${url}${path}`);
	return [response.status, await response.json()];
};
const again = {
	statusCode: 503,
	message: "PrismaLens cannot reach its database just now. Try again in a moment.",
};

it("answers 503 and says to try again when the database is closed or another writer held it too long", async () => {
	expect([await answer("/closed"), await answer("/locked"), await answer("/busy")]).toEqual([
		[503, again],
		[503, again],
		[503, again],
	]);
});

it("answers 500 for a database error that sending the request again would not cure", async () => {
	expect(await answer("/broken")).toEqual([500, { statusCode: 500, message: "Internal server error" }]);
});
