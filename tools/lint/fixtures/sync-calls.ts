// Each of lines 2-7 must be flagged by no-sync-calls.grit; lint-rules.int.spec.ts lists them.
spawnSync("taskkill", []);
execFileSync("git", ["status"]);
fs.readFileSync("a");
existsSync("a");
statSync("a");
writeFileSync("a", "b");

// Allowed: the async forms, and killProcessTree's sync branch for exit listeners.
await readFile("a");
await fs.promises.stat("a");
spawn("taskkill", []);
execFile("git", ["status"]);
export function killProcessTree(): boolean {
	spawnSync("taskkill", []);
}
