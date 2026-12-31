// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The public issue that tracks a preview: `#1234`. */
export type PreviewTrack = `#${number}`;

/** An add-on that ships switched off until it is finished; a person turns it on in Settings, Previews. */
export interface PreviewSpec {
	/** Never reused for another feature: a person's choice is stored under it. */
	id: string;
	label: string;
	/** What a person gets, in one sentence. */
	sentence: string;
	turnedOff: {
		/** What happens to its data and to work already running, in a person's words. */
		says: string;
		/** Turning it off ends work that is running, so the page asks first. */
		stopsWork?: boolean;
	};
	/** How it leaves the page: what must be true, and the public issue where a person can say what is wrong. */
	leaves: { when: string; tracks?: PreviewTrack };
}

export type PreviewDef = PreviewSpec & { readonly kind: "preview" };

export const definePreview = (spec: PreviewSpec): PreviewDef => ({
	...spec,
	kind: "preview",
});

const isPreview = (v: unknown): v is PreviewDef =>
	typeof v === "object" &&
	v !== null &&
	(v as PreviewDef).kind === "preview" &&
	typeof (v as PreviewDef).id === "string";

/** The previews this build lists, plus what a module or a test adds at run time. */
export class PreviewRegistry {
	readonly #byId = new Map<string, PreviewDef>();

	constructor(
		builtIn: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
	) {
		for (const [file, mod] of Object.entries(builtIn))
			this.contribute(file, Object.values(mod).filter(isPreview));
	}

	contribute(from: string, members: readonly PreviewDef[]): void {
		for (const p of members) {
			if (this.#byId.has(p.id))
				throw new Error(`duplicate preview ${p.id} from ${from}`);
			this.#byId.set(p.id, p);
		}
	}

	get(id: string): PreviewDef | undefined {
		return this.#byId.get(id);
	}

	list(): PreviewDef[] {
		return Array.from(this.#byId.values()).sort((a, b) =>
			a.label.localeCompare(b.label, "en"),
		);
	}
}
