// The database worker under load, with async-mutex (before #1876) and with Effect's semaphore (now).
// Only sqlite-worker.ts differs: both sides use today's adapter and dependencies. Rounds alternate.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import os from "node:os";

const out = resolve("node_modules/.probe");
const [mode, side] = process.argv.slice(2);
const q = (sql, args = []) => ({ sql, args, argTypes: args.map((a) => ({ scalarType: typeof a === "number" ? "int" : "string", arity: "scalar" })) });
const pct = (xs, p) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))];

async function measure() {
	const { SqliteWorkerAdapter } = await import(pathToFileURL(join(out, side, "sqlite-worker-adapter.js")).href);
	const dir = mkdtempSync(join(os.tmpdir(), "pl-load-"));
	const t0 = performance.now();
	const db = await new SqliteWorkerAdapter({ url: join(dir, "l.db"), readonly: false, fileMustExist: false, timeout: 5000 }).connect();
	const result = { connectMs: performance.now() - t0 };
	await db.executeRaw(q("CREATE TABLE t (id INTEGER PRIMARY KEY, a INTEGER, b TEXT)"));
	const read = (i) => db.queryRaw(q("SELECT id, b FROM t WHERE id = ?", [i % 1000 + 1]));
	const write = (i) => db.executeRaw(q("INSERT INTO t (a, b) VALUES (?, ?)", [i, "x".repeat(200)]));
	const tx = async (i) => {
		const t = await db.startTransaction();
		await t.executeRaw(q("INSERT INTO t (a, b) VALUES (?, ?)", [i, "y"]));
		await t.queryRaw(q("SELECT count(*) FROM t WHERE id < 100"));
		await t.executeRaw(q("COMMIT"));
		await t.commit();
	};
	for (let i = 0; i < 2000; i++) await write(i);
	const load = async (name, n, clients, op) => {
		const took = [];
		let next = 0;
		const start = performance.now();
		await Promise.all(Array.from({ length: clients }, async () => {
			while (next < n) {
				const i = next++;
				const s = performance.now();
				await op(i);
				took.push(performance.now() - s);
			}
		}));
		result[`${name}/s`] = n / ((performance.now() - start) / 1000);
		result[`${name} p99 ms`] = pct(took, 0.99);
	};
	await load("one reader", 10000, 1, read);
	await load("50 readers", 20000, 50, read);
	await load("50 mixed", 10000, 50, (i) => (i % 10 === 0 ? tx(i) : i % 3 === 0 ? write(i) : read(i)));
	const rows = (await db.queryRaw(q("SELECT count(*) FROM t"))).rows[0][0];
	const expected = 2000 + Array.from({ length: 10000 }, (_, i) => i).filter((i) => i % 10 === 0 || i % 3 === 0).length;
	if (Number(rows) !== expected) throw new Error(`lost writes: ${rows} rows, not ${expected}`);
	result["rss MB"] = process.memoryUsage().rss / 1e6;
	await db.dispose();
	rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	console.log(JSON.stringify(result));
}

async function main() {
	const { build } = createRequire(createRequire(import.meta.url).resolve("tsx"))("esbuild");
	for (const [name, worker] of [["before", "scripts/probe/sqlite-worker-before.ts"], ["after", "src/store/sqlite-worker.ts"]]) {
		mkdirSync(join(out, name), { recursive: true });
		await build({
			entryPoints: { "sqlite-worker": worker, "sqlite-worker-adapter": "src/store/sqlite-worker-adapter.ts" },
			outdir: join(out, name), bundle: true, platform: "node", format: "esm", external: ["better-sqlite3"],
			nodePaths: process.env.MUTEX_DIR ? [process.env.MUTEX_DIR] : [],
			banner: { js: "import { createRequire as __r } from 'node:module'; const require = __r(import.meta.url);" },
		});
	}
	const rounds = Number(process.env.ROUNDS ?? 7);
	const got = { before: [], after: [] };
	for (let r = 0; r < rounds; r++)
		for (const s of r % 2 ? ["after", "before"] : ["before", "after"])
			got[s].push(JSON.parse(execFileSync(process.execPath, [fileURLToPath(import.meta.url), "measure", s], { encoding: "utf8" })));
	const lines = [`${os.platform()} ${os.cpus()[0].model}, Node ${process.version}, ${rounds} rounds each, median [min, max]`, "", "| | async-mutex | Effect semaphore | change |", "|---|---|---|---|"];
	for (const key of Object.keys(got.before[0])) {
		const c = (s) => { const xs = got[s].map((g) => g[key]); return [pct(xs, 0.5), Math.min(...xs), Math.max(...xs)]; };
		const [b, a] = [c("before"), c("after")];
		const f = (x) => (x >= 100 ? x.toFixed(0) : x.toFixed(2));
		lines.push(`| ${key} | ${f(b[0])} [${f(b[1])}, ${f(b[2])}] | ${f(a[0])} [${f(a[1])}, ${f(a[2])}] | ${((a[0] / b[0] - 1) * 100).toFixed(1)}% |`);
	}
	console.log(lines.join("\n"));
	if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n"), { flag: "a" });
}
await (mode === "measure" ? measure() : main());
