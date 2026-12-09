CREATE TABLE `rateLimitCounters` (
	`bucketKey` varchar(191) NOT NULL,
	`hits` int NOT NULL DEFAULT 0,
	`expiresAt` timestamp NOT NULL,
	CONSTRAINT `rateLimitCounters_bucketKey` PRIMARY KEY(`bucketKey`)
);
--> statement-breakpoint
CREATE INDEX `rate_limit_expires_idx` ON `rateLimitCounters` (`expiresAt`);