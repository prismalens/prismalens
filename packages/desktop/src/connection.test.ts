// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it, vi } from "vitest";
import { parseConnectLink, checkServer, copyLinkDialog, confirmConnectDialog, unreachableDialog, olderServerDialog, newerServerDialog, noOperatorScopeDialog, ownServerDialog, cantConnectDialog, connectFailedDialog } from "./connection.js";

const origin = "http://127.0.0.1:6611";
const host = "127.0.0.1:6611";

describe("parseConnectLink", () => {
 it("accepts trimmed HTTP and HTTPS links", () => {
  expect(parseConnectLink("  http://127.0.0.1:6611/pair#abc_DEF-9  ")).toEqual({ origin, token: "abc_DEF-9", link: "http://127.0.0.1:6611/pair#abc_DEF-9" });
  expect(parseConnectLink("https://example.com/pair#token")).toEqual({ origin: "https://example.com", token: "token", link: "https://example.com/pair#token" });
 });
 it.each(["http://example.com/pair", "http://example.com/pair#bad!", "http://example.com/other#token", "ftp://example.com/pair#token", "plain text"])("rejects %s", (link) => {
  expect(parseConnectLink(link)).toBeNull();
 });
});

describe("checkServer", () => {
 it.each([null, "x"])("reports JSON %s as unreachable", async (body) => {
  await expect(checkServer(origin, { fetch: vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })), ownInstanceId: "own" })).resolves.toEqual({ kind: "unreachable" });
 });
 const check = (status: number, body: object) => checkServer(origin, { fetch: vi.fn(async () => new Response(JSON.stringify(body), { status })), ownInstanceId: "own" });
 it("reports a network error", async () => {
  await expect(checkServer(origin, { fetch: vi.fn(async () => { throw new Error("offline"); }), ownInstanceId: "own" })).resolves.toEqual({ kind: "unreachable" });
 });
 it("reports a 404 as an older server without a version", async () => { await expect(check(404, {})).resolves.toEqual({ kind: "older", version: null }); });
 it("reports API version 1 as older", async () => { await expect(check(200, { instanceId: "remote", apiVersion: 1, version: "0.5.11" })).resolves.toEqual({ kind: "older", version: "0.5.11" }); });
 it("reports API version 3 as newer", async () => { await expect(check(200, { instanceId: "remote", apiVersion: 3, version: "0.7.0" })).resolves.toEqual({ kind: "newer", version: "0.7.0" }); });
 it("reports the desktop's own instance", async () => { await expect(check(200, { instanceId: "own", apiVersion: 2, version: "0.6.0" })).resolves.toEqual({ kind: "self" }); });
 it("returns the compatible server's identity and version", async () => { await expect(check(200, { instanceId: "remote", apiVersion: 2, version: "0.6.0" })).resolves.toEqual({ kind: "ok", instanceId: "remote", version: "0.6.0" }); });
});

describe("connection dialogs", () => {
 it("explains that the link may be used up and how to remove a new device", () => expect(connectFailedDialog(host, "reason")).toEqual({ title: "PrismaLens", message: "Can't connect to 127.0.0.1:6611", detail: "reason This app saved nothing, but the link may be used up: there, run `pl pair --operator` for a new one, and if that server now lists a new device, remove it in its Settings → Devices.", buttons: ["OK"] }));
 it("shows D1", () => expect(copyLinkDialog()).toEqual({ title: "PrismaLens", message: "Copy a pairing link first", detail: "Where PrismaLens runs (a WSL distro, a VM or another computer), run `pl pair --operator` and copy the link it prints. Then choose Connect to a server… again. For another computer, add --tailscale or --address so the link carries an address this computer can reach.", buttons: ["OK"] }));
 it("shows D2", () => expect(confirmConnectDialog(host)).toEqual({ title: "PrismaLens", message: "Connect to 127.0.0.1:6611?", detail: "PrismaLens restarts and uses the server there. This computer's own server stays off until you choose Disconnect.", buttons: ["Connect", "Cancel"] }));
 it("shows D3", () => expect(unreachableDialog(host)).toEqual({ title: "PrismaLens", message: "Nothing answered at 127.0.0.1:6611", detail: "Check that `pl up` is running there. Another computer also needs `pl up --tailscale-serve` or `--lan` so it can be reached.", buttons: ["OK"] }));
 it.each([["0.5.11", "0.5.11"], [null, "older than 0.6"]])("shows D4 for version %s", (version, display) => expect(olderServerDialog(host, version)).toEqual({ title: "PrismaLens", message: `${host} runs PrismaLens ${display}, which this app doesn't connect to`, detail: "Nothing was changed. There, install PrismaLens 0.6, run `pl reset --set-aside`, start `pl up`, then copy a new link.", buttons: ["OK"] }));
 it("shows D5", () => expect(newerServerDialog(host, "0.7.0")).toEqual({ title: "PrismaLens", message: `${host} runs PrismaLens 0.7.0, which is newer than this app`, detail: "Update this app with Check for Updates…, then connect again.", buttons: ["OK"] }));
 it("shows D6", () => expect(noOperatorScopeDialog()).toEqual({ title: "PrismaLens", message: "That link can't manage this server", detail: "Copy a link from `pl pair --operator` instead. A plain `pl pair` link is for phones and browsers; remove the device it just added in that server's Settings.", buttons: ["OK"] }));
 it("shows D6b", () => expect(ownServerDialog()).toEqual({ title: "PrismaLens", message: "That link is for this computer's own server", detail: "The app already uses it. To use another server, copy a link printed there.", buttons: ["OK"] }));
 it("shows D7 with its supplied reason", () => expect(cantConnectDialog(host, "reason")).toEqual({ title: "PrismaLens", message: "Can't connect to 127.0.0.1:6611", detail: "reason", buttons: ["Retry", "Disconnect", "Quit"] }));
});
