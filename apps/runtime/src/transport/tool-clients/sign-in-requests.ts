// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { ToolClientKind } from "@prismalens/contracts";
import * as clock from "../../core/clock.js";
import type { SignInAddress } from "./sign-in-records.js";

export const CODE_TRIES = 5;

/** What the sign-in server knows of a request as a browser opens it. */
export interface OpenedRequest {
	uid: string;
	address: SignInAddress;
	/** The app's registration. */
	registration: string;
	name: string;
	kind: ToolClientKind;
	/** The host the app's answer goes to. */
	returnsTo: string;
	seconds: number;
}

export interface SignInRequest extends Omit<OpenedRequest, "seconds"> {
	askedAt: Date;
	expiresAt: Date;
	/** Shown in a browser that isn't the owner's, and typed by the person who allows it. */
	readonly code: string;
	triesLeft: number;
	/** The browser that opened it is the owner's, as of its last look. Until it has looked: no. */
	ownersBrowser: boolean;
	/** An answer is being written, so a second one finds the request ended. */
	answering: boolean;
	answer: {
		allowed: boolean;
		continueTo: string;
		/** The sign-in an Allow made; null for a Refuse. */
		signInId: string | null;
	} | null;
	/** The browser went on with the answer. */
	left: boolean;
	/** The app has its sign-in. */
	collected: boolean;
	/** Withdrawn, because its app was disconnected. */
	ended: boolean;
}

/**
 * The sign-ins in progress. In memory only: the sign-in server's cookie keys are new at each
 * start, so none of them can finish after a restart.
 */
export class SignInRequests {
	private readonly byUid = new Map<
		string,
		SignInRequest & { secret: string }
	>();
	private readonly ends = new Map<
		string,
		ReturnType<typeof clock.setTimeout>
	>();

	constructor(private readonly changed: () => void) {}

	/** Returns the secret only the browser that opened it is given. */
	add({ seconds, ...opened }: OpenedRequest): string {
		this.drop();
		const askedAt = clock.date();
		const secret = randomBytes(32).toString("base64url");
		this.byUid.set(opened.uid, {
			...opened,
			askedAt,
			expiresAt: new Date(askedAt.getTime() + seconds * 1000),
			code: String(randomInt(1_000_000)).padStart(6, "0"),
			triesLeft: CODE_TRIES,
			ownersBrowser: false,
			answering: false,
			answer: null,
			left: false,
			collected: false,
			ended: false,
			secret,
		});
		// The screens list it until they are told, so its end is told too.
		clock.clearTimeout(this.ends.get(opened.uid));
		const end = clock.setTimeout(() => {
			this.ends.delete(opened.uid);
			this.byUid.delete(opened.uid);
			this.changed();
		}, seconds * 1000);
		end.unref?.();
		this.ends.set(opened.uid, end);
		this.changed();
		return secret;
	}

	/** Those the person can still see: asking, or allowed and not collected. */
	open(): SignInRequest[] {
		this.drop();
		return [...this.byUid.values()].filter(
			(r) =>
				!r.ended && !r.collected && (r.answer === null || r.answer.allowed),
		);
	}

	/** One that can take an answer now. */
	asking(uid: string): SignInRequest | null {
		const found = this.live(uid);
		return found && !found.ended && !found.answering && !found.answer
			? found
			: null;
	}

	/** The request as the browser that opened it may see it; null for any other browser. */
	seenBy(
		address: SignInAddress,
		uid: string,
		secret: string | undefined,
	): SignInRequest | null {
		const found = this.live(uid);
		if (!found || found.address !== address || !secret) return null;
		const a = Buffer.from(secret);
		const b = Buffer.from(found.secret);
		return a.length === b.length && timingSafeEqual(a, b) ? found : null;
	}

	/** Changes one request and tells the screens. */
	set(request: SignInRequest, change: Partial<SignInRequest>): void {
		Object.assign(request, change);
		this.changed();
	}

	left(uid: string): void {
		const found = this.live(uid);
		if (found) this.set(found, { left: true });
	}

	collected(signInId: string): void {
		for (const r of this.byUid.values())
			if (r.answer?.signInId === signInId) this.set(r, { collected: true });
	}

	clear(): void {
		for (const end of this.ends.values()) clock.clearTimeout(end);
		this.ends.clear();
		this.byUid.clear();
		this.changed();
	}

	private live(uid: string) {
		const found = this.byUid.get(uid);
		return found && found.expiresAt > clock.date() ? found : null;
	}

	private drop(): void {
		const now = clock.date();
		for (const [uid, r] of this.byUid)
			if (r.expiresAt <= now) this.byUid.delete(uid);
	}
}
