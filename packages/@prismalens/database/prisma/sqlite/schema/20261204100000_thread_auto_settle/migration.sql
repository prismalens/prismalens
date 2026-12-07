-- Per-thread "Auto-settle: never" (#1334 L2); additive.
ALTER TABLE "investigations" ADD COLUMN "autoSettle" TEXT NOT NULL DEFAULT 'default';
