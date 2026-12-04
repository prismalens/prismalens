describe("SessionLifecycleService autonomous turns and holds (#1334 L10)", () => {
	it("admits 13 pr_status and cron wakes in a day, and writes no autoPause and no auto_paused event", async () => {
		const h = harness();
		const threadId = "thread-no-ceiling";
		h.seedThread(threadId, { status: "completed" });
		const states: string[] = [];
		for (let i = 1; i <= 13; i++) {
			const kind = i % 2 === 0 ? "cron" : "pr_status";
			const wake = await h.seedWake(threadId, kind, {
				at: h.now,
				state: "pending",
				payload: { units: 1 },
			});
			await h.svc.process(h.now);
			states.push(h.wakes.get(wake.id)?.state ?? "missing");
		}
		expect(states).toEqual([
			"done",
			"done",
			"done",
			"done",
			"done",
			"done",
			"done",
			"done",
			"done",
			"done",
			"done",
			"done",
			"done",
		]);
		expect(h.investigations.get(threadId)?.autoPause).toBeNull();
		expect(
			h.events.filter(
				(e) => e.investigationId === threadId && e.body.kind === "auto_paused",
			),
		).toEqual([]);
	});

	it("two process() calls started together both admit their wakes", async () => {
		const h = harness();
		const threadId = "thread-concurrent";
		h.seedThread(threadId, { status: "completed" });
		const wakeA = await h.seedWake(threadId, "pr_status", {
			at: h.now,
			state: "pending",
			payload: { units: 1 },
		});
		const wakeB = await h.seedWake(threadId, "cron", {
			at: h.now,
			state: "pending",
			payload: { units: 1 },
		});
		await Promise.all([h.svc.process(h.now), h.svc.process(h.now)]);
		expect([
			h.wakes.get(wakeA.id)?.state,
			h.wakes.get(wakeB.id)?.state,
		]).toEqual(["done", "done"]);
		expect(h.investigations.get(threadId)?.autoPause).toBeNull();
		expect(h.events.filter((e) => e.body.kind === "auto_paused")).toEqual([]);
	});

	it("a stored ceiling pause does not hold a due wake, and a loop_guard pause does not either", async () => {
		const h = harness();
		const pausedAt = new Date(h.now.getTime() - 30 * 60_000);
		const ceilingPause = JSON.stringify({
			reason: "ceiling",
			since: pausedAt.toISOString(),
		});
		const ceilingId = "thread-ceiling-stored";
		h.seedThread(ceilingId, { status: "completed", autoPause: ceilingPause });
		const ceilingWake = await h.seedWake(ceilingId, "pr_status", {
			at: h.now,
			state: "pending",
			payload: { units: 1 },
		});
		await h.svc.process(h.now);
		expect(h.wakes.get(ceilingWake.id)?.state).toBe("done");
		expect(h.investigations.get(ceilingId)?.autoPause).toBe(ceilingPause);
		expect(h.events.filter((e) => e.body.kind === "auto_paused")).toEqual([]);

		const loopPause = JSON.stringify({
			reason: "loop_guard",
			prId: "pr-1",
			since: pausedAt.toISOString(),
		});
		const loopId = "thread-loop-guard";
		h.seedThread(loopId, { status: "completed", autoPause: loopPause });
		const loopWake = await h.seedWake(loopId, "pr_status", {
			at: h.now,
			state: "pending",
			payload: { units: 1 },
		});
		await h.svc.process(h.now);
		expect(h.wakes.get(loopWake.id)?.state).toBe("done");
		expect(h.investigations.get(loopId)?.autoPause).toBe(loopPause);
	});
