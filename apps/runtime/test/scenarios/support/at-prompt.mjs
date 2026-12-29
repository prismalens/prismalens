// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Preload: holds this process for good at its first `session/prompt`, before the bytes leave
 * (PROMPT_AT=before) or right after them (`after`), and writes the file REACHED. Nothing the agent
 * answers is read, so no event follows; the test then kills the process.
 */
import fs from "node:fs";
import net from "node:net";

const { PROMPT_AT, REACHED } = process.env;
const { write } = net.Socket.prototype;

function hold() {
	fs.writeFileSync(REACHED, "");
	const cell = new Int32Array(new SharedArrayBuffer(4));
	for (;;) Atomics.wait(cell, 0, 0, 1_000);
}

net.Socket.prototype.write = function (chunk, ...rest) {
	const prompt =
		chunk != null && Buffer.from(chunk).includes('"method":"session/prompt"');
	if (prompt && PROMPT_AT === "before") hold();
	const sent = write.call(this, chunk, ...rest);
	if (prompt) hold();
	return sent;
};
