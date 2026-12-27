// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { IncomingMessage, ServerResponse } from "node:http";
import { Injectable, type OnApplicationShutdown } from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";
import {
	type HarnessTool,
	harnessMcpServer,
	runView,
	type ToolContext,
} from "@prismalens/integrations/harness";
import { Logger } from "@prismalens/logger";
import { z } from "zod";
import * as clock from "../../core/clock.js";
import { liveChanges } from "../../core/live/live-changes.js";
import { PreviewsService } from "../../core/previews/previews.service.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import { DispatchService } from "../../infrastructure/dispatch/dispatch.service.js";
import { liveReceipts } from "../../infrastructure/dispatch/thread-run.js";
import { resolveServiceVersion } from "../../shared/utils/service-version.js";
import { jsonMcpHandler } from "../gateway/json-mcp-handler.js";
import type { ThreadCaller } from "../thread-tools/caller.js";
import { ThreadTools } from "../thread-tools/thread-tools.service.js";
import { type CallerHost, isInsideAgent } from "./caller.js";
import { callerHost } from "./caller-host.js";
import {
	type LoopbackListener,
	listenOnLoopback,
} from "./loopback-listener.js";
import { OutsideAdmission } from "./outside-admission.service.js";
import { OutsideCallers } from "./outside-callers.service.js";
import { type AppCall, OutsideDoor } from "./outside-door.js";
import {
	localOrigin,
	type OutsidePorts,
	setOutsidePorts,
} from "./outside-ports.js";
import {
	dropExpired,
	type SignInAddress,
	SignInRecords,
} from "./sign-in-records.js";
import { SignInRequests } from "./sign-in-requests.js";
import { SignInServer } from "./sign-in-server.js";
import {
	type ToolClientLimits,
	ToolClientsService,
} from "./tool-clients.service.js";

const logger = new Logger({ context: "OutsideApps" });

const PORTS_KEY = "toolClients.ports";
const PortsSchema = z.object({
	local: z.number().int().min(1).max(65_535),
	https: z.number().int().min(1).max(65_535),
});
const FIRST_PORT = 6474;
/** Pairs tried at the first start of a home. */
const PAIRS = 50;
const PAGE = /^\/connect\/(local|https)\/auth(?:\/[^/]+)?$/;
const TIDY_MS = 60 * 60 * 1000;

export type OutsideState = "off" | "open" | "port_taken";

/**
 * Opens PrismaLens to the apps a person connects: a loopback port of its own for each address, with
 * a sign-in server of its own. Nothing opens while the `connected-apps` preview is off.
 */
@Injectable()
export class OutsideAppsService implements OnApplicationShutdown {
	readonly requests = new SignInRequests(() => liveChanges.noteTopic("apps"));
	private readonly servers = new Map<SignInAddress, SignInServer>();
	private doors: OutsideDoor[] = [];
	private listeners: LoopbackListener[] = [];
	private timer: ReturnType<typeof clock.setInterval> | null = null;
	private now: OutsideState = "off";
	private endedApplied = false;
	private readonly caller: CallerHost = callerHost();
	private readonly handler = jsonMcpHandler(
		({ authInfo }) =>
			harnessMcpServer({
				runId: "",
				view: runView(authInfo?.extra?.tools as HarnessTool[], {
					search: false,
				}),
				version: resolveServiceVersion(),
			}),
		(e) => logger.warn(`outside app: ${e.message}`),
	);

	constructor(
		private readonly prisma: PrismaService,
		private readonly clients: ToolClientsService,
		private readonly http: HttpAdapterHost,
		private readonly admission: OutsideAdmission,
		private readonly callers: OutsideCallers,
		private readonly threads: ThreadTools,
		private readonly previews: PreviewsService,
		dispatch: DispatchService,
	) {
		previews.follow("connected-apps", {
			start: async () => {
				const state = await this.open(null);
				if (state !== "open")
					throw new Error(`outside apps can't connect: ${state}`);
			},
			stop: async () => {
				// Nothing opened then, and the list goes on saying another program holds the port.
				if (this.now !== "port_taken") await this.close();
				await this.admission.cancelQueued();
			},
		});
		this.clients.onEnded(async (signInId) => {
			for (const door of this.doors) door.cut(signInId);
			await this.admission.cancelQueued();
		});
		dispatch.onBoot(() => this.beforeWork());
	}

	/** What an app is served, whatever its limits: each tool says what it may not do. */
	tools: (caller: ThreadCaller) => HarnessTool[] = (caller) =>
		this.threads.outside(caller);

	get state(): OutsideState {
		return this.now;
	}

	/** Before any work kept from the last run goes on, so none goes on for an app that is off. */
	private async beforeWork(): Promise<void> {
		if (await this.isOn())
			await this.applyEnded().catch((e) =>
				logger.error("Could not read which sign-ins ended", e),
			);
		await this.admission.cancelQueued();
	}

	private isOn(): Promise<boolean> {
		return this.previews.isOn("connected-apps");
	}

	async onApplicationShutdown(): Promise<void> {
		await this.close();
	}

	/**
	 * Opens the ports, or tries again after `port_taken`. `httpsOrigin` is the address other devices
	 * use; without one its port stays shut.
	 */
	async open(httpsOrigin: string | null): Promise<OutsideState> {
		if (!(await this.isOn())) return "off";
		await this.shut();
		await this.applyEnded();
		// None can finish: their cookies were signed by the sign-in servers of before.
		await this.prisma.toolClientRecord.deleteMany({
			where: { kind: "Interaction" },
		});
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
		this.doors = [];
		this.requests.clear();
		this.now = "off";
		await Promise.all(open.map((l) => l.close()));
	}

	/** The sign-in server of an address, for the pages the app itself serves. */
	signIn(address: SignInAddress): SignInServer | null {
		return this.servers.get(address) ?? null;
	}

	/** Not a route: a route's own 404 would tell a build with outside apps off from an unknown path. */
	servePage(): void {
		this.http.httpAdapter.use(this.page);
	}

	/** Where an outside app sends the person's browser, and where it comes back with the answer. */
	private readonly page = (
		req: IncomingMessage,
		res: ServerResponse,
		next: () => void,
	): void => {
		const [path] = (req.url ?? "").split("?", 1);
		const [, address] = PAGE.exec(path ?? "") ?? [];
		const server =
			req.method === "GET" && this.servers.get(address as SignInAddress);
		if (server) server.page(req, res);
		else next();
	};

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
			const pageOrigin = () =>
				address === "https" ? httpsOrigin : this.appOrigin();
			const signIn = new SignInServer(
				address,
				origin,
				pageOrigin,
				new SignInRecords(address, this.prisma, this.clients, (signInId) =>
					this.requests.collected(signInId),
				),
				this.requests,
			);
			const door = new OutsideDoor({
				signIn,
				isOn: () => this.isOn(),
				inside: (connection) =>
					isInsideAgent(this.caller, connection, {
						self: process.pid,
						agents: liveReceipts(),
					}),
				app: (signInId) => this.app(signInId),
				call: (app, request) => this.call(app, request, pageOrigin() ?? origin),
			});
			const listener = await listenOnLoopback(port, door.handle);
			if (!listener) {
				await Promise.all(this.listeners.map((l) => l.close()));
				this.listeners = [];
				this.servers.clear();
				this.doors = [];
				return false;
			}
			this.listeners.push(listener);
			this.servers.set(address, signIn);
			this.doors.push(door);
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

	/**
	 * The person allows a request. Of two answers to one request, the first counts; the other finds
	 * it ended, as does one whose app is disconnected meanwhile.
	 */
	async allow(
		uid: string,
		limits: ToolClientLimits,
		code: string | undefined,
	): Promise<
		"allowed" | "ended" | { code: "needed" | "wrong"; triesLeft: number }
	> {
		const request = this.requests.asking(uid);
		if (!request) return "ended";
		if (!request.ownersBrowser && code !== request.code) {
			if (code === undefined)
				return { code: "needed", triesLeft: request.triesLeft };
			this.requests.set(request, { triesLeft: request.triesLeft - 1 });
			if (request.triesLeft > 0)
				return { code: "wrong", triesLeft: request.triesLeft };
			await this.refuse(uid);
			return "ended";
		}
		this.requests.set(request, { answering: true });
		try {
			// Refused here, not when the app collects, where the person no longer sees it.
			await this.clients.checkLimits(limits);
			const answer = await this.servers
				.get(request.address)
				?.decide(uid, limits);
			if (answer && request.ended && answer.signInId) {
				await this.clients.endSignIn(answer.signInId, "disconnected", "person");
				return "ended";
			}
			if (!answer || request.ended) return "ended";
			this.requests.set(request, { answer: { allowed: true, ...answer } });
			return "allowed";
		} finally {
			this.requests.set(request, { answering: false });
		}
	}

	/** The app is told as soon as its browser goes on. False: the request ended, or has its answer. */
	async refuse(uid: string): Promise<boolean> {
		const request = this.requests.asking(uid);
		if (!request) return false;
		this.requests.set(request, { answering: true });
		try {
			const answer = await this.servers.get(request.address)?.decide(uid, null);
			if (!answer) return false;
			this.requests.set(request, { answer: { allowed: false, ...answer } });
			return true;
		} finally {
			this.requests.set(request, { answering: false });
		}
	}

	/** Off first, then every request of the same app that is open or allowed but not collected. */
	async disconnect(id: string): Promise<void> {
		// Listed first: one collected while the app is turned off is no longer open after it.
		const waiting = this.requests.open();
		await this.clients.turnOff(id, "disconnected", "person");
		for (const request of waiting) {
			const client = await this.servers
				.get(request.address)
				?.clientOf(request.registration);
			if (client !== id) continue;
			const signInId = request.answer?.signInId;
			if (signInId)
				await this.clients.endSignIn(signInId, "disconnected", "person");
			else await this.refuse(request.uid);
			this.requests.set(request, { ended: true });
		}
	}

	private call(
		app: AppCall,
		request: Request,
		origin: string,
	): Promise<Response> {
		const tools = this.tools(this.callers.of(app, origin)).map((tool) => ({
			...tool,
			// Also ends what a tool waits on when the app's sign-in ends.
			run: (input: never, ctx: ToolContext) =>
				tool.run(input, {
					...ctx,
					signal: AbortSignal.any([ctx.signal, request.signal]),
				}),
		}));
		return this.handler.fetch(request, {
			authInfo: {
				token: "",
				clientId: app.clientId,
				scopes: [],
				extra: { tools },
			},
		});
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
			await this.admission.prune();
		} catch (e) {
			logger.warn("Could not tidy connected apps", e);
		}
	}
}
