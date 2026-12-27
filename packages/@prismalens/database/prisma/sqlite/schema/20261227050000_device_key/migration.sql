-- A device paired before keys has none, so it pairs again. Subscriptions point at devices and go first.
DELETE FROM "push_subscription";
DELETE FROM "device_session";
