ALTER TABLE "nitrate"."users" ADD COLUMN "streaming_services" text[] DEFAULT ARRAY[]::text[] NOT NULL;
