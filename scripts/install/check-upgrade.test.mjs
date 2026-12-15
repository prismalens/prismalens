import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkUpgrade } from "./check-upgrade.mjs";

const NO_ANSWER =
	"The release server didn't answer, so the newest stable release is unknown.";
const DOWNLOADS =
	"Couldn't check the downloads: the archive host returned 503.";
const noAnswer = () =>
	Object.assign(new Error(NO_ANSWER), { code: "NO_ANSWER" });

// Plays each step in order: an Error is thrown, anything else is returned.
async function run(steps) {
	let runs = 0;
	let pauses = 0;
	const runCheck = async () => {
		const step = steps[runs++];
		if (step instanceof Error) throw step;
		return step;
	};
	const result = await checkUpgrade(runCheck, async () => void pauses++).then(
		(value) => ({ value }),
		(error) => ({ error }),
	);
	return { ...result, runs, pauses };
}

describe("checkUpgrade", () => {
	it("recovers from mixed failures and returns the later output", async () => {
		const out = await run([noAnswer(), DOWNLOADS, "Update available: 1.3.0"]);
		assert.deepEqual(out, {
			value: "Update available: 1.3.0",
			runs: 3,
			pauses: 2,
		});
	});

	it("after three mixed failures rejects with the last output, pausing twice", async () => {
		const last = `${DOWNLOADS} last`;
		const out = await run([noAnswer(), DOWNLOADS, last]);
		assert.ok(out.error.message.includes(last), out.error.message);
		assert.deepEqual([out.runs, out.pauses], [3, 2]);
	});

	it("returns other output and throws other errors immediately, without pausing", async () => {
		assert.deepEqual(await run(["Update available: 1.3.0"]), {
			value: "Update available: 1.3.0",
			runs: 1,
			pauses: 0,
		});
		const boom = new Error("spawn pl ENOENT");
		assert.deepEqual(await run([boom, "never reached"]), {
			error: boom,
			runs: 1,
			pauses: 0,
		});
	});
});
