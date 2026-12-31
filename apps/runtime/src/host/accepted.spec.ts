// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, it, vi } from "vitest";
import { Accepted } from "./accepted.js";
import { Running } from "./lifetime.js";

const gate = () => {
	let open = () => {};
	const opened = new Promise<void>((done) => {
		open = done;
	});
	return { open, opened };
};

async function started() {
	const waiting = vi.fn();
	const accepted = new Accepted(waiting);
	const running = new Running(accepted.lifetime);
	await running.start();
	return { accepted, running, waiting };
}

it("while a stop waits, takes what open work asks for and refuses what ended work left running", async () => {
	const { accepted, running, waiting } = await started();
	const held = gate();
	const left = gate();
	const ran: string[] = [];
	const note = (what: string) => accepted.run(async () => ran.push(what));

	let leftover: Promise<unknown> | undefined;
	await accepted.run(async () => {
		leftover = left.opened.then(() => note("left running"));
	});
	const open = accepted.run(async () => {
		await held.opened;
		await note("nested");
	});
	let stopped = false;
	const stopping = running.stop().then(() => {
		stopped = true;
	});
	await vi.waitFor(() => expect(waiting.mock.calls).toEqual([[1]]));

	left.open();
	await expect(leftover).rejects.toThrow("PrismaLens is stopping");
	await expect(note("unrelated")).rejects.toThrow("PrismaLens is stopping");
	expect(stopped).toBe(false);

	held.open();
	await Promise.all([open, stopping]);
	expect(ran).toEqual(["nested"]);
});

it("a stop goes on after work that failed, and says nothing when none is open", async () => {
	const failing = await started();
	const held = gate();
	const work = failing.accepted.run(async () => {
		await held.opened;
		throw new Error("disk full");
	});
	const stopping = failing.running.stop();
	held.open();
	await expect(work).rejects.toThrow("disk full");
	await expect(stopping).resolves.toBeUndefined();

	const idle = await started();
	await idle.running.stop();
	expect(idle.waiting).not.toHaveBeenCalled();
});
