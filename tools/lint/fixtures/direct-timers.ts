// Each line below must be flagged by no-direct-timers.grit; lint-rules.int.spec.ts counts them.
export const a = setTimeout(() => {}, 1);
export const b = clearTimeout(undefined);
export const c = setInterval(() => {}, 1);
export const d = clearInterval(undefined);
export const e = globalThis.setTimeout(() => {}, 1);
export const f = globalThis.clearTimeout(undefined);
export const g = globalThis.setInterval(() => {}, 1);
export const h = globalThis.clearInterval(undefined);

// Allowed: the clock's own door.
export const ok1 = clock.setTimeout(() => {}, 1);
export const ok2 = clock.clearTimeout(undefined);
export const ok3 = clock.setInterval(() => {}, 1);
export const ok4 = clock.clearInterval(undefined);
export const ok5 = clock.sleep(1);
