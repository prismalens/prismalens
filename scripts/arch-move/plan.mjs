// `node scripts/arch-move/plan.mjs` lists the moves and fails on a collision; `--apply` makes them.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync } from "node:fs";
import path from "node:path";
import { destination } from "./map.mjs";

const git = (...a) =>
	execFileSync("git", a, { encoding: "utf8", maxBuffer: 1 << 28 });
const files = git("ls-files", "-z", "packages").split("\0").filter(Boolean);
const moves = [];
const drops = [];
const taken = new Map();
for (const f of files) {
	const to = destination(f);
	if (to === null) {
		drops.push(f);
		continue;
	}
	const key = to.toLowerCase();
	if (taken.has(key))
		throw new Error(`collision: ${taken.get(key)} and ${f} -> ${to}`);
	taken.set(key, f);
	if (to !== f) moves.push([f, to]);
}
console.log(
	`${moves.length} moves, ${drops.length} dropped, ${files.length - moves.length - drops.length} stay`,
);
console.log(drops.join("\n"));
if (process.argv.includes("--apply")) {
	for (const [from, to] of moves) {
		if (!existsSync(from)) continue;
		mkdirSync(path.dirname(to), { recursive: true });
		renameSync(from, to);
	}
}
