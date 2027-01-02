// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A small git repo holding the one bug the packed-intake brief describes, so
 * the run has a bounded tree to read. The checkout is ~2000 files and
 * a free model reading it ran 3 to 15+ minutes before it answered (#876).
 */
const FILES = {
	"package.json": JSON.stringify(
		{
			name: "build-sink",
			private: true,
			type: "module",
			scripts: { start: "node src/server.js" },
		},
		null,
		2,
	),
	"README.md":
		"# build-sink\n\nReceives a build server's results on POST /hooks/build.\nThe bearer token is read from the file named by TOKEN_FILE.\n",
	"src/server.js": `import { createServer } from "node:http";
import { handleBuild } from "./webhook.js";

createServer(async (req, res) => {
	if (req.method === "POST" && req.url === "/hooks/build") {
		return handleBuild(req, res);
	}
	res.writeHead(404).end();
}).listen(Number(process.env.PORT ?? 3000));
`,
	"src/webhook.js": `import { loadToken } from "./token.js";

export async function handleBuild(req, res) {
	try {
		const expected = loadToken();
		if (req.headers.authorization !== \`Bearer \${expected}\`) {
			return res.writeHead(401).end();
		}
		res.writeHead(202).end();
	} catch (err) {
		res.writeHead(500).end(String(err));
	}
}
`,
	"src/token.js": `import { readFileSync } from "node:fs";

export function loadToken() {
	const file = process.env.TOKEN_FILE;
	if (!file) throw new Error("TOKEN_FILE is not set");
	const token = readFileSync(file, "utf8").trim();
	if (token === "") throw new Error("token file is empty");
	return token;
}
`,
};

/** @param {string} dir */
export function makeIntakeFixtureRepo(dir) {
	for (const [rel, body] of Object.entries(FILES)) {
		const abs = join(dir, rel);
		mkdirSync(join(abs, ".."), { recursive: true });
		writeFileSync(abs, body);
	}
	const git = (/** @type {string[]} */ ...args) =>
		execFileSync("git", args, { cwd: dir, stdio: "pipe" });
	git("init", "-q", "-b", "main");
	git("add", "-A");
	git(
		"-c",
		"user.name=fixture",
		"-c",
		"user.email=fixture@example.invalid",
		"commit",
		"-q",
		"-m",
		"build-sink: webhook receiver",
	);
	return dir;
}
