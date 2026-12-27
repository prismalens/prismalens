// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { createQuitGuard, settledDecision, askBackend, quitAfterBackend } from "./quit-guard.js";

it("reuses the first answer even if the backend changes its answer", async () => {
 const check = vi.fn().mockResolvedValueOnce("idle").mockResolvedValueOnce("busy");
 const guard = createQuitGuard(check);
 expect(guard.decision).toBe(null);
 expect(settledDecision(guard, true)).toBe("busy");
 expect(settledDecision(guard, false)).toBe("idle");
 expect(await guard.ask()).toBe("idle");
 expect(await guard.ask()).toBe("idle");
 expect(guard.decision).toBe("idle");
 expect(check).toHaveBeenCalledTimes(1);
});

it("stores busy after either a timeout or a rejection", async () => {
 vi.useFakeTimers();
 try {
  const timed = createQuitGuard(() => new Promise(() => {}), 10);
  const pending = timed.ask();
  await vi.advanceTimersByTimeAsync(10);
  expect(await pending).toBe("busy");
  expect(timed.decision).toBe("busy");
  const failed = createQuitGuard(async () => { throw new Error("offline"); });
  expect(await failed.ask()).toBe("busy");
  expect(failed.decision).toBe("busy");
 } finally { vi.useRealTimers(); }
});

it("sends the owner's headers and accepts only idle responses", async () => {
 const owner = { authorization: "Bearer secret", "x-prismalens-device-key": "key" };
 const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(JSON.stringify({ decision: "idle" }))).mockResolvedValueOnce(new Response(JSON.stringify({ decision: "other" }))).mockResolvedValueOnce(new Response(null, { status: 503 }));
 expect(await askBackend("http://localhost:1234", owner, fetchImpl)).toBe("idle");
 expect(fetchImpl.mock.calls[0]).toEqual(["http://localhost:1234/api/settings/update/quit-check", { method: "POST", headers: owner }]);
 expect(await askBackend("http://localhost:1234", owner, fetchImpl)).toBe("busy");
 await expect(askBackend("http://localhost:1234", owner, fetchImpl)).rejects.toThrow("quit-check answered 503");
});


it("quits once without stopping when the backend exits during the check", async () => {
 const child = Object.assign(new EventEmitter(), { exitCode: null as number | null, signalCode: null as NodeJS.Signals | null });
 let answer: (value: "idle") => void = () => {};
 const guard = createQuitGuard(() => new Promise((resolve) => { answer = resolve; }));
 const act = { install: vi.fn(), quit: vi.fn(), stop: vi.fn() };
 const pending = quitAfterBackend(child, guard, act);
 child.exitCode = 0;
 child.emit("exit");
 answer("idle");
 await pending;
 expect(act.install).toHaveBeenCalledExactlyOnceWith("idle");
 expect(act.quit).toHaveBeenCalledTimes(1);
 expect(act.stop).not.toHaveBeenCalled();
});

it("stops a live backend and quits when it exits", async () => {
 const child = Object.assign(new EventEmitter(), { exitCode: null as number | null, signalCode: null as NodeJS.Signals | null });
 const act = { install: vi.fn(), quit: vi.fn(), stop: vi.fn() };
 await quitAfterBackend(child, createQuitGuard(async () => "busy"), act);
 expect(act.install).toHaveBeenCalledExactlyOnceWith("busy");
 expect(act.stop).toHaveBeenCalledExactlyOnceWith(child);
 expect(act.quit).not.toHaveBeenCalled();
 child.emit("exit");
 expect(act.quit).toHaveBeenCalledTimes(1);
});
