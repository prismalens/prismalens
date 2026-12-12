// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { ScenarioApp, eventually } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 30_000 });
const pl = new ScenarioApp();
beforeAll(() => pl.boot(), 90_000);
afterAll(() => pl.dispose());

it("checks the owner's running and idle state and refuses a paired non-owner", async () => {
 const link = await pl.api<{ url: string }>("/pairing/links", { method: "POST", body: { label: "non-owner" } });
 const token = new URL(link.url).hash.slice(1);
 const paired = await fetch(`${pl.url}/api/pairing/redeem`, { method: "POST", headers: { "content-type": "application/json", origin: pl.url }, body: JSON.stringify({ token, name: "non-owner" }) });
 expect(paired.status).toBe(200);
 const cookie = paired.headers.getSetCookie().find((value) => value.startsWith("prismalens.device."));
 if (!cookie) throw new Error("pairing did not set a device cookie");
 const denied = await fetch(`${pl.url}/api/settings/update/quit-check`, { method: "POST", headers: { "content-type": "application/json", origin: pl.url, cookie: cookie.split(";")[0] }, body: "{}" });
 expect(denied.status).toBe(403);
 expect(await denied.json()).toMatchObject({ code: "FORBIDDEN", message: "Only the owner's app can ask before quitting." });

 const hold = `hold-${randomUUID().slice(0, 8)}`;
 const started = await pl.api<{ investigationId: string }>("/threads", { method: "POST", body: { subject: { kind: "none" }, text: `fake-session:live ${hold}` } });
 try {
  await eventually(
   () => pl.api<{ events: { kind: string; result?: { toolCallId?: string } }[] }>(`${threadPath(started.investigationId)}/events?limit=200`),
   (page) => page.events.some((event) => event.kind === "tool_result" && event.result?.toolCallId === "toolu_live"),
   "the fake agent to hold in its turn",
  );
  const busy = await pl.fetchAs("POST", "/settings/update/quit-check", {});
  expect(busy.status).toBe(200);
  expect(await busy.json()).toEqual({ decision: "busy" });
 } finally {
  releaseRun(hold, pl.fakeState);
 }
 await eventually(() => pl.investigation(started.investigationId), (run) => run.status === "completed", "the turn to finish");
 const idle = await pl.fetchAs("POST", "/settings/update/quit-check", {});
 expect(idle.status).toBe(200);
 expect(await idle.json()).toEqual({ decision: "idle" });
});
