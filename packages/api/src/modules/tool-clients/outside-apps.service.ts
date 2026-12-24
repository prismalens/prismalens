// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createMcpHandler, Server } from "@modelcontextprotocol/server";
import {
	Injectable,
	type OnApplicationBootstrap,
	type OnApplicationShutdown,
	type OnModuleInit,
} from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";
import { Logger } from "@prismalens/logger";
import { z } from "zod";
import * as clock from "../../core/clock.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { liveReceipts } from "../../infrastructure/dispatch/investigation-run.js";
import { resolveServiceVersion } from "../../shared/utils/service-version.js";
import { type CallerHost, isInsideAgent } from "./caller.js";
import { callerHost } from "./caller-host.js";
import {
	type LoopbackListener,
	listenOnLoopback,
} from "./loopback-listener.js";
import { type AppCall, OutsideDoor } from "./outside-door.js";
import {
	localOrigin,
	type OutsidePorts,
	setOutsidePorts,
} from "./outside-ports.js";
import { outsideApps } from "./outside-switch.js";
import {
	dropExpired,
	type SignInAddress,
	SignInRecords,
} from "./sign-in-records.js";
import { SignInServer } from "./sign-in-server.js";
import { ToolClientsService } from "./tool-clients.service.js";

const logger = new Logger({ context: "OutsideApps" });

const PORTS_KEY = "toolClients.ports";
const PortsSchema = z.object({
	local: z.number().int().min(1).max(65_535),
	https: z.number().int().min(1).max(65_535),
});
const FIRST_PORT = 6474;
/** Pairs tried at the first start of a home. */
const PAIRS = 50;
const TIDY_MS = 60 * 60 * 1000;

export type OutsideState = "off" | "open" | "port_taken";

/**
 * Opens PrismaLens to the apps a person connects: a loopback port of its own for each address, with
 * a sign-in server of its own. Nothing opens while `outsideApps` is off.
 */
@Injectable()
export class OutsideAppsService
	implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown
{
	private readonly servers = new Map<SignInAddress, SignInServer>();
	private listeners: LoopbackListener[] = [];
	private timer: ReturnType<typeof clock.setInterval> | null = null;
	private now: OutsideState = "off";
	private endedApplied = false;
	private readonly caller: CallerHost = callerHost();
	private readonly handler = createMcpHandler(
		() => {
			const server = new Server(
				{ name: "prismalens", version: resolveServiceVersion() },
				{ capabilities: { tools: {} } },
			);
			server.setRequestHandler("tools/list", () => ({ tools: [] }));
			return server;
		},
		{
			responseMode: "json",
			onerror: (e) => logger.warn(`outside app: ${e.message}`),
		},
	);

	constructor(
		private readonly prisma: PrismaService,
		private readonly clients: ToolClientsService,
		private readonly http: HttpAdapterHost,
	) {}

	get state(): OutsideState {
		return this.now;
	}

	/** Before any work kept from the last run goes on, so none goes on for an app that is off. */
	async onModuleInit(): Promise<void> {
		if (outsideApps.on)
			await this.applyEnded().catch((e) =>
				logger.error("Could not read which sign-ins ended", e),
			);
	}

	/** PrismaLens itself starts whether or not outside apps can reach it. */
	async onApplicationBootstrap(): Promise<void> {
		await this.open(null).catch((e) =>
			logger.error("Outside apps can't reach PrismaLens", e),
		);
	}

	async onApplicationShutdown(): Promise<void> {
		await this.close();
	}

	/**
	 * Opens the ports, or tries again after `port_taken`. `httpsOrigin` is the address other devices
	 * use; without one its port stays shut.
	 */
	async open(httpsOrigin: string | null): Promise<OutsideState> {
		if (!outsideApps.on) return "off";
		await this.shut();
		await this.applyEnded();
		const kept = await this.storedPorts();
		const got = kept
			? await this.listen(kept, httpsOrigin)
			: await this.firstPorts(httpsOrigin);
		this.now = got ? "open" : "port_taken";
		if (!got) {
			logger.warn("Another program holds the port outside apps use");
			return this.now;
		}
		await this.tidy();
		this.timer = clock.setInterval(() => void this.tidy(), TIDY_MS);
		this.timer.unref?.();
		return this.now;
	}

	async close(): Promise<void> {
		await this.shut();
		setOutsidePorts(null);
	}

	/** Keeps the ports named, so an agent started while they reopen still leaves them out. */
	private async shut(): Promise<void> {
		if (this.timer) clock.clearInterval(this.timer);
		this.timer = null;
		const open = this.listeners;
		this.listeners = [];
		this.servers.clear();
		this.now = "off";
		await Promise.all(open.map((l) => l.close()));
	}

	/** The sign-in server of an address, for the pages the app itself serves. */
	signIn(address: SignInAddress): SignInServer | null {
		return this.servers.get(address) ?? null;
	}

	/** A pair is part of every app's settings, so a home keeps the one it got first. */
	private async storedPorts(): Promise<OutsidePorts | null> {
		const row = await this.prisma.setting.findUnique({
			where: { key: PORTS_KEY },
		});
		return row ? PortsSchema.parse(JSON.parse(row.value)) : null;
	}

	private async firstPorts(httpsOrigin: string | null): Promise<boolean> {
		for (let i = 0; i < PAIRS; i++) {
			const ports = {
				local: FIRST_PORT + 2 * i,
				https: FIRST_PORT + 2 * i + 1,
			};
			// Its second port is tried too, though nothing may listen on it yet.
			const spare = await listenOnLoopback(ports.https, (_req, res) =>
				res.destroy(),
			);
			if (!spare) continue;
			await spare.close();
			if (!(await this.listen(ports, httpsOrigin))) continue;
			await this.prisma.setting.create({
				data: { key: PORTS_KEY, value: JSON.stringify(ports) },
			});
			return true;
		}
		setOutsidePorts(null);
		return false;
	}

	private async listen(
		ports: OutsidePorts,
		httpsOrigin: string | null,
	): Promise<boolean> {
		setOutsidePorts(ports);
		const doors: [SignInAddress, string, number][] = [
			["local", localOrigin(ports), ports.local],
		];
		if (httpsOrigin) doors.push(["https", httpsOrigin, ports.https]);
		for (const [address, origin, port] of doors) {
			const signIn = new SignInServer(
				address,
				origin,
				() => (address === "https" ? httpsOrigin : this.appOrigin()),
				new SignInRecords(address, this.prisma, this.clients),
			);
			const door = new OutsideDoor({
				signIn,
				inside: (connection) =>
					isInsideAgent(this.caller, connection, {
						self: process.pid,
						agents: liveReceipts(),
					}),
				app: (signInId) => this.app(signInId),
				call: (_app, request) => this.handler.fetch(request),
			});
			const listener = await listenOnLoopback(port, door.handle);
			if (!listener) {
				await Promise.all(this.listeners.map((l) => l.close()));
				this.listeners = [];
				this.servers.clear();
				return false;
			}
			this.listeners.push(listener);
			this.servers.set(address, signIn);
		}
		return true;
	}

	/** The app's own address, once it listens. */
	private appOrigin(): string | null {
		const server = this.http.httpAdapter?.getHttpServer?.();
		const address = server?.address?.();
		if (!address || typeof address === "string") return null;
		const protocol = "setSecureContext" in server ? "https" : "http";
		return `${protocol}://localhost:${address.port}`;
	}

	private async app(signInId: string): Promise<AppCall | null> {
		const client = await this.prisma.toolClient.findUnique({
			where: { signInId },
			select: { id: true },
		});
		if (!client) return null;
		const { ok } = await this.clients.check(client.id, signInId, "read", null);
		if (!ok) return null;
		await this.clients.used(signInId);
		return { clientId: client.id, signInId };
	}

	/** Once a start; no port opens until it has worked. */
	private async applyEnded(): Promise<void> {
		if (this.endedApplied) return;
		await this.clients.applyEnded();
		this.endedApplied = true;
	}

	private async tidy(): Promise<void> {
		try {
			await this.clients.turnOffUnused();
			await dropExpired(this.prisma);
			await this.clients.pruneEvents();
		} catch (e) {
			logger.warn("Could not tidy connected apps", e);
		}
	}
}
