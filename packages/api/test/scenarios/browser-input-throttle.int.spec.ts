// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 120_000 });
const pl = new ScenarioApp();
let site: Server;
let base = "";

beforeAll(async () => {
 site = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>Input</title>"));
 await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
 base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
 await pl.boot();
}, 120_000);

afterAll(async () => {
 await pl.dispose();
 await new Promise<void>((resolve, reject) => site.close((error) => error ? reject(error) : resolve()));
}, 120_000);

it("accepts 61 consecutive browser input requests from the paired owner", async () => {
 const { investigationId } = await pl.api<{ investigationId: string }>("/threads", {
  method: "POST", body: { subject: { kind: "none" }, text: "Check browser input" },
 });
 const tab = await pl.api<{ id: string }>(`/threads/${investigationId}/browser`, {
  method: "POST", body: { url: base },
 });
 const statuses: number[] = [];
 for (let i = 0; i < 61; i++) {
  const response = await pl.fetchAs("POST", `/threads/${investigationId}/browser/${tab.id}/input`, {
   input: { kind: "wheel", x: 10, y: 10, dx: 0, dy: 1 },
  });
  statuses.push(response.status);
  await response.text();
 }
 expect(statuses).toEqual(Array(61).fill(200));
});
