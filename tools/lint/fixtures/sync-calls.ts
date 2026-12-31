// Each of lines 2-9 must be flagged by no-sync-calls.grit; lint-rules.int.spec.ts lists them.
spawnSync("taskkill", []);
execFileSync("git", ["status"]);
fs.readFileSync("a");
existsSync("a");
statSync("a");
writeFileSync("a", "b");
realpathSync.native("a");
import { readFileSync as read } from "node:fs";

// Allowed: the async forms, and killProcessTree's sync branch for exit listeners.
await readFile("a");
await fs.promises.stat("a");
spawn("taskkill", []);
execFile("git", ["status"]);
read("a");
export function killProcessTree(): boolean {
	spawnSync("taskkill", []);
}
