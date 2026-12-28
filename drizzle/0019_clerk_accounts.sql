ALTER TABLE "nitrate"."users" ADD COLUMN "clerk_user_id" text;--> statement-breakpoint
ALTER TABLE "nitrate"."sessions" ADD COLUMN "clerk_session_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "users_clerk_user_key" ON "nitrate"."users" USING btree ("clerk_user_id");
