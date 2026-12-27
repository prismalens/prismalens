const fs=require('fs');
function edit(p, pairs){let s=fs.readFileSync(p,'utf8');for(const [a,b,all] of pairs){if(a instanceof RegExp){if(!a.test(s))throw new Error(p+' no match '+a);s=s.replace(a,b)}else{if(!s.includes(a))throw new Error(p+' missing '+a);s=all?s.split(a).join(b):s.replace(a,()=>b)}}fs.writeFileSync(p,s)}
const p='threads/dispatch/dispatch-limits.int.spec.ts';
edit(p,[['import { DISPATCH_CONCURRENCY_DEFAULT } from "@prismalens/wire";\n',''],
[/it\("with default settings and 6 pending jobs, exactly 5[\s\S]*?await l\.dispatcher\.stop\(\);\n\t\}\);/,`it("with nothing set, a sixth run and every later one starts at once", async () => {
		await store({ harness: "claude-code" });
		const l = await loop();
		await l.queue(names("job", 12), "claude-code");
		const app = pl.resolve<DispatchService>(DispatchService)!;
		expect((await app.dispatchLimits()).total).toBe(Number.POSITIVE_INFINITY);

		await l.dispatcher.tick();

		expect(l.started).toEqual(names("job", 12));
		expect(l.dispatcher.running).toBe(12);
		expect(await l.pending()).toBe(0);
		await l.dispatcher.stop();
	});`],
['await expect(patch({ total: 101 })).rejects.toThrow(/→ 400/);\n','expect((await patch({ total: 500 })).concurrency).toEqual({ total: 500, perAgent: { codex: 3 } });\n\t\tawait patch({ total: null });\n'],
['loop(DISPATCH_CONCURRENCY_DEFAULT)','loop()',true],
['// Production\'s fallback cap, so an unreadable pass behaves as the app\'s loop does.\n\t\t',''],
[/\n\}\);\n$/,`

	it("a pass that cannot read a set total waits instead of running without it", async () => {
		await store({ concurrency: { total: 1 } });
		const l = await loop();
		await l.queue(names("kept", 3), "codex");
		const unreadable = vi
			.spyOn(pl.resolve<HarnessService>(HarnessService)!, "getSettings")
			.mockRejectedValue(new Error("settings unreadable"));

		await l.dispatcher.tick();
		unreadable.mockRestore();
		expect(l.started).toEqual([]);
		expect(await l.pending()).toBe(3);

		await l.dispatcher.tick();
		expect(l.started).toEqual(["kept-1"]);
		await l.dispatcher.stop();
	});
});
`]]);
edit('host/config/env/dispatch.test.ts',[[/it\("rejects a concurrency above 100", \(\) => \{[\s\S]*?\n\t\}\);/,`it("takes any number a person sets", () => {
		const result = dispatchSchema.safeParse({
			PRISMALENS_DISPATCH_CONCURRENCY: "5000",
		});
		expect(result).toEqual({ success: true, data: { PRISMALENS_DISPATCH_CONCURRENCY: 5000 } });
	});`]]);
