// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 30_000 });

const pl = new ScenarioApp();
beforeAll(() => pl.boot(), 90_000);
afterAll(() => pl.dispose());

it("checks the owner's idle and running state and refuses a paired non-owner", async () => {
 const idle = await pl.fetchAs("POST", "/settings/update/quit-check", {});
 expect(idle.status).toBe(200);
 expect(await idle.json()).toEqual({ decision: "idle" });

 const prisma = await pl.prisma();
 await prisma.investigation.create({ data: { kind: "chat", status: "running", harness: "claude-code", title: "Running", workspace: JSON.stringify({ layout: "single", cwd: pl.workspace, repos: [] }) } });
 const busy = await pl.fetchAs("POST", "/settings/update/quit-check", {});
 expect(busy.status).toBe(200);
 expect(await busy.json()).toEqual({ decision: "busy" });

 const { createPairingLink, prismaPairingStore } = await import("@prismalens/auth");
 const link = await createPairingLink(prismaPairingStore(prisma));
 const paired = await fetch(`${pl.url}/api/pairing/redeem`, { method: "POST", headers: { "content-type": "application/json", origin: pl.url }, body: JSON.stringify({ token: link.token, name: "non-owner" }) });
 expect(paired.status).toBe(200);
 const cookie = paired.headers.getSetCookie().find((value) => value.startsWith("prismalens.device."));
 if (!cookie) throw new Error("pairing did not set a device cookie");
 const denied = await fetch(`${pl.url}/api/settings/update/quit-check`, { method: "POST", headers: { "content-type": "application/json", origin: pl.url, cookie: cookie.split(";")[0] }, body: "{}" });
 expect(denied.status).toBe(403);
 expect(await denied.json()).toMatchObject({ code: "FORBIDDEN", message: "Only the owner's app can ask before quitting." });
});
