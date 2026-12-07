import { readFileSync, writeFileSync } from "node:fs";

function replace(source, from, to) {
	if (source.split(from).length !== 2)
		throw new Error(`Expected one occurrence of ${from}`);
	return source.replace(from, to);
}

const mainPath = "packages/api/src/main.ts";
let main = readFileSync(mainPath, "utf8").replaceAll("\r\n", "\n");
main = replace(
	main,
	'import * as fs from "node:fs";',
	`import * as fs from "node:fs";
import { Session } from "node:inspector";
import { join as diagnosticJoin } from "node:path";
`,
);
main = replace(
	main,
	"\tapp.use(createHelmetMiddleware",
	`
	const diagnosticDir = diagnosticJoin(process.env.RUNNER_TEMP ?? process.cwd(), "approval-diagnostics");
	fs.mkdirSync(diagnosticDir, { recursive: true });
	const diagnosticLog = diagnosticJoin(diagnosticDir, \`api-\${process.pid}.jsonl\`);
	const record = (event: object) => fs.appendFileSync(diagnosticLog, JSON.stringify({ at: Date.now(), ...event }) + "\\n");
	Reflect.set(globalThis, "approvalDiagnostic", record);
	app.use((req: Request, res: Response, next: NextFunction) => {
		const start = performance.now();
		res.once("finish", () => {
			const ms = performance.now() - start;
			if (ms > 500 || (req.method === "POST" && req.path.includes("/asks/")))
				record({ kind: "http", method: req.method, path: req.path, status: res.statusCode, ms });
		});
		next();
	});

	const inspector = new Session();
	inspector.connect();
	inspector.post("Profiler.enable");
	inspector.post("Profiler.setSamplingInterval", { interval: 10000 });
	inspector.post("Profiler.start");
	let previous = performance.now();
	let clock = process.cpuUsage();
	let profiles = 0;
	setInterval(() => {
		const now = performance.now();
		const elapsed = now - previous;
		const cpu = process.cpuUsage(clock);
		clock = process.cpuUsage();
		previous = now;
		if (elapsed < 1000) return;
		record({ kind: "event-loop", elapsed, cpu });
		if (elapsed < 2000 || profiles >= 4) return;
		const id = ++profiles;
		inspector.post("Profiler.stop", (error, result) => {
			if (error || !result) return;
			fs.writeFileSync(diagnosticJoin(diagnosticDir, \`api-\${process.pid}-\${id}.cpuprofile\`), JSON.stringify(result.profile));
			inspector.post("Profiler.start");
		});
	}, 250).unref();

	app.use(createHelmetMiddleware`,
);
writeFileSync(mainPath, main);

const asksPath = "packages/api/src/modules/asks/asks.service.ts";
let asks = readFileSync(asksPath, "utf8").replaceAll("\r\n", "\n");
asks = replace(
	asks,
	"): Promise<ClosedAsk> {\n\t\tconst row = await this.prisma.toolAsk.findUnique({ where: { askId } });",
	`): Promise<ClosedAsk> {
		const diagnose = Reflect.get(globalThis, "approvalDiagnostic") as ((event: object) => void) | undefined;
		let marked = performance.now();
		const mark = (phase: string) => {
			const now = performance.now();
			diagnose?.({ kind: "approval", threadId, askId, phase, ms: now - marked });
			marked = now;
		};
		const row = await this.prisma.toolAsk.findUnique({ where: { askId } });
		mark("toolAsk.findUnique");`,
);
asks = replace(
	asks,
	"const result = this.dispatch.answerAsk(threadId, askId, answer);",
	'const result = this.dispatch.answerAsk(threadId, askId, answer);\n\t\tmark("dispatch.answerAsk");',
);
asks = replace(
	asks,
	"?? agentAsk(threadId, askId, answer);",
	'?? agentAsk(threadId, askId, answer);\n\t\tmark("pending");',
);
asks = replace(
	asks,
	"this.notify(closed);\n\t\treturn closed;\n\t}\n\n\tasync close(",
	'this.notify(closed);\n\t\tmark("notify");\n\t\treturn closed;\n\t}\n\n\tasync close(',
);
writeFileSync(asksPath, asks);

const workerPath = "packages/@prismalens/database/src/sqlite-worker.ts";
let worker = readFileSync(workerPath, "utf8").replaceAll("\r\n", "\n");
worker = replace(
	worker,
	'import { parentPort, workerData } from "node:worker_threads";',
	`import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { parentPort, threadId, workerData } from "node:worker_threads";

const diagnostics = join(process.env.RUNNER_TEMP ?? process.cwd(), "approval-diagnostics");
mkdirSync(diagnostics, { recursive: true });
const trace = join(diagnostics, \`sqlite-\${process.pid}-\${threadId}.jsonl\`);`,
);
worker = replace(
	worker,
	'port.on("message", async (request: Request) => {',
	'port.on("message", async (request: Request) => {\n\tconst began = Date.now();',
);
worker = replace(
	worker,
	"\tport.postMessage(reply);",
	`	port.postMessage(reply);
	const at = Date.now();
	const ms = at - began;
	if (ms >= 200 || "error" in reply) {
		const statement = "query" in request ? request.query.sql.trimStart().split(/\\s+/, 1)[0] : undefined;
		appendFileSync(trace, JSON.stringify({ at, ms, kind: request.kind, statement, error: "error" in reply ? reply.error.driver?.kind ?? reply.error.message : undefined }) + "\\n");
	}`,
);
writeFileSync(workerPath, worker);
