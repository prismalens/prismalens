// Each line below must be flagged by no-direct-timers.grit; lint-rules.int.spec.ts counts them.
export const a = clearTimeout(undefined);
export const b = clearInterval(undefined);
export const c = globalThis.clearTimeout(undefined);
export const d = globalThis.clearInterval(undefined);

// Allowed: the clock's own door.
export const ok1 = clock.clearTimeout(undefined);
export const ok2 = clock.clearInterval(undefined);
