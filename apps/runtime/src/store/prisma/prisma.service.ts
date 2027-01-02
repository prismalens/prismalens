// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { StoppingError } from "../../host/accepted.js";
import { between } from "../../host/lifetime.js";
import { Logger } from "../../host/logger/index.js";
import { liveChanges } from "../../transport/live/live-changes.js";
import { type Prisma, prisma, refuseConnections } from "../index.js";

/** Every write is noted for the live change stream after it succeeds, a transaction's after it commits (walk f27). */
/** Query hooks add no members, so both extended clients keep the plain client's type: a transaction's `tx` is `Prisma.TransactionClient`. */
const all = prisma.$extends({
	query: {
		$allModels: {
			async $allOperations({ model, operation, args, query }) {
				const result = await query(args);
				liveChanges.noteWrite(model, operation, args, result);
				return result;
			},
		},
	},
}) as unknown as typeof prisma;

const READS = new Set([
	"findMany",
	"findFirst",
	"findFirstOrThrow",
	"count",
	"aggregate",
	"groupBy",
]);
const SHOWN_THREAD = {
	NOT: { repository: { is: { removedAt: { not: null } } } },
};
const BY_THREAD = { thread: { is: SHOWN_THREAD } };
/** What a removed project hides: the project, its threads and schedules, and what would start their turns. */
const SHOWN: Record<string, object> = {
	Repository: { removedAt: null },
	Thread: SHOWN_THREAD,
	Schedule: SHOWN_THREAD,
	ThreadWake: BY_THREAD,
	CronJob: BY_THREAD,
	PrSubscription: BY_THREAD,
	AttentionEvent: BY_THREAD,
};

/**
 * Lists and lookups by filter never see a removed project's rows; a lookup by id still does.
 * `PrismaService.withRemoved` reads them, for removing and adding a project back.
 */
const db = all.$extends({
	query: {
		$allModels: {
			async $allOperations({ model, operation, args, query }) {
				const shown = SHOWN[model];
				if (!shown || !READS.has(operation)) return query(args);
				const where = (args as { where?: object }).where;
				return query({
					...args,
					where: where ? { AND: [where, shown] } : shown,
				});
			},
		},
	},
}) as unknown as typeof prisma; // a second extension's type is too deep for tsc

const afterCommit = <T extends (...args: never[]) => unknown>(bound: T): T => {
	const run = bound as unknown as (...args: unknown[]) => Promise<unknown>;
	return ((...args: unknown[]) =>
		liveChanges.afterCommit(() => run(...args))) as unknown as T;
};

/**
 * One statement that writes many rows of `model`, `updatedAt` left alone. Raw SQL skips the hook that notes
 * a write, so it is noted here: inside a transaction it is sent on commit, and never on a rollback.
 */
export async function writeMany(
	tx: Prisma.TransactionClient,
	model: "Thread" | "ThreadGroup",
	statement: Prisma.Sql,
): Promise<number> {
	const written = await tx.$executeRaw(statement);
	if (written) liveChanges.noteWrite(model, "updateMany");
	return written;
}

export class PrismaService {
	private readonly logger = new Logger(PrismaService.name);

	// Expose the prisma instance methods
	get $connect() {
		return prisma.$connect.bind(prisma);
	}

	get $disconnect() {
		return prisma.$disconnect.bind(prisma);
	}

	get $transaction() {
		return afterCommit(db.$transaction.bind(db));
	}

	/** The rows a removed project hides, too: only removing and adding a project back read them. */
	get withRemoved() {
		return {
			$transaction: afterCommit(all.$transaction.bind(all)),
			repository: all.repository,
			thread: all.thread,
			schedule: all.schedule,
		};
	}

	/** Read-only raw SQL, for what Prisma's filters cannot say (a LIKE with ESCAPE, #1020). */
	get $queryRaw() {
		return db.$queryRaw.bind(db);
	}

	// Forward all Prisma model access
	get user() {
		return db.user;
	}

	get composerDraft() {
		return db.composerDraft;
	}

	get referenceUse() {
		return db.referenceUse;
	}

	get messageCitation() {
		return db.messageCitation;
	}

	get toolAsk() {
		return db.toolAsk;
	}

	get subagentSession() {
		return db.subagentSession;
	}

	get prWatch() {
		return db.prWatch;
	}

	get prFeed() {
		return db.prFeed;
	}

	get prPoll() {
		return db.prPoll;
	}

	get prSubscription() {
		return db.prSubscription;
	}

	get prDelivery() {
		return db.prDelivery;
	}

	get prDeliveryMember() {
		return db.prDeliveryMember;
	}

	get prOwnWrite() {
		return db.prOwnWrite;
	}

	get queueItem() {
		return db.queueItem;
	}

	get queueAttempt() {
		return db.queueAttempt;
	}

	get toolClient() {
		return db.toolClient;
	}

	get toolClientEvent() {
		return db.toolClientEvent;
	}

	get toolClientRequest() {
		return db.toolClientRequest;
	}

	get toolClientRecord() {
		return db.toolClientRecord;
	}

	get cronFire() {
		return db.cronFire;
	}

	get cronJob() {
		return db.cronJob;
	}

	get secretRequested() {
		return db.secretRequested;
	}

	get thread() {
		return db.thread;
	}

	get threadGroup() {
		return db.threadGroup;
	}

	get threadEvent() {
		return db.threadEvent;
	}

	get turnInput() {
		return db.turnInput;
	}

	get pullRequest() {
		return db.pullRequest;
	}

	get issueLink() {
		return db.issueLink;
	}

	/** The dispatch JobStore's table (claim / heartbeat / reclaim). */
	get job() {
		return db.job;
	}

	get schedule() {
		return db.schedule;
	}

	get scheduleTick() {
		return db.scheduleTick;
	}

	get scheduleEvent() {
		return db.scheduleEvent;
	}

	get threadWake() {
		return db.threadWake;
	}

	get threadRead() {
		return db.threadRead;
	}

	get threadAttention() {
		return db.threadAttention;
	}

	get attentionEvent() {
		return db.attentionEvent;
	}

	get threadMessage() {
		return db.threadMessage;
	}

	get threadWait() {
		return db.threadWait;
	}

	get proposal() {
		return db.proposal;
	}

	get pendingAction() {
		return db.pendingAction;
	}

	get treeAllowance() {
		return db.treeAllowance;
	}

	get integration() {
		return db.integration;
	}

	get connection() {
		return db.connection;
	}

	get attachment() {
		return db.attachment;
	}

	get setting() {
		return db.setting;
	}

	get agentInstance() {
		return db.agentInstance;
	}

	get repository() {
		return db.repository;
	}

	get threadRoot() {
		return db.threadRoot;
	}

	get scheduleRoot() {
		return db.scheduleRoot;
	}

	get checkoutLease() {
		return db.checkoutLease;
	}

	get pairingLink() {
		return db.pairingLink;
	}

	get deviceSession() {
		return db.deviceSession;
	}
	get pairedHost() {
		return db.pairedHost;
	}

	get verification() {
		return db.verification;
	}

	// Phone push (#859)
	get pushSubscription() {
		return db.pushSubscription;
	}

	get pushOutbox() {
		return db.pushOutbox;
	}

	/** Open before every service starts, closed once all have ended: a query after it would reopen SQLite. */
	readonly lifetime = between(
		() => this.connect(),
		() => this.disconnect(),
	);

	private async connect(): Promise<void> {
		refuseConnections(undefined);
		try {
			await prisma.$connect();
			this.logger.debug("Database connection established");
		} catch (error) {
			this.logger.error("Database connection failed!");
			this.logger.error('Run "pnpm db:init" to initialize the database');
			await prisma.$disconnect().catch(() => {});
			throw error;
		}
	}

	async disconnect(): Promise<void> {
		refuseConnections(new StoppingError());
		await prisma.$disconnect();
		this.logger.debug("Database connection closed");
	}
}
