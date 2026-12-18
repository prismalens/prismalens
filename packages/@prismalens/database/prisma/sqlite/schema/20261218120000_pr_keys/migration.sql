-- Keep the most recently read link and move its siblings' watches before collapsing case aliases.
CREATE TEMP TABLE pr_alias AS
SELECT id, first_value(id) OVER (
  PARTITION BY "threadId", lower(url) ORDER BY fetchedAt DESC, updatedAt DESC, id
) AS keeper FROM pull_requests;
UPDATE pr_subscriptions SET url = lower(url),
  prId = (SELECT keeper FROM pr_alias WHERE id = pr_subscriptions.prId);
UPDATE OR IGNORE pr_feed SET prId = (SELECT keeper FROM pr_alias WHERE id = pr_feed.prId);
UPDATE OR IGNORE pr_watches SET prId = (SELECT keeper FROM pr_alias WHERE id = pr_watches.prId)
WHERE prId IN (SELECT id FROM pr_alias);
DELETE FROM pr_watches WHERE prId IN (SELECT id FROM pr_alias WHERE id <> keeper);
DELETE FROM pull_requests WHERE id IN (SELECT id FROM pr_alias WHERE id <> keeper);
DROP TABLE pr_alias;
UPDATE pull_requests SET url = lower(url), repo = lower(repo);
UPDATE pr_own_writes SET url = lower(url);
DELETE FROM pr_polls WHERE rowid NOT IN (
  SELECT first_value(rowid) OVER (PARTITION BY lower(url) ORDER BY updatedAt DESC, rowid) FROM pr_polls
);
UPDATE pr_polls SET url = lower(url);

CREATE TEMP TABLE delivery_alias AS
SELECT id, first_value(id) OVER (
  PARTITION BY "threadId", lower(url), dedupeKey ORDER BY deliveredAt IS NOT NULL DESC, id
) AS keeper FROM pr_deliveries;
UPDATE OR IGNORE pr_delivery_members SET deliveryId =
  (SELECT keeper FROM delivery_alias WHERE id = pr_delivery_members.deliveryId);
DELETE FROM pr_deliveries WHERE id IN (SELECT id FROM delivery_alias WHERE id <> keeper);
DROP TABLE delivery_alias;
UPDATE pr_deliveries SET url = lower(url);
