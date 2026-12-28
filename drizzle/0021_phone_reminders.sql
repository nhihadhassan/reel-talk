ALTER TABLE "nitrate"."users"
  ADD COLUMN "push_movie_nights" boolean DEFAULT true NOT NULL,
  ADD COLUMN "push_picks_and_voting" boolean DEFAULT true NOT NULL,
  ADD COLUMN "push_winner_selected" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "nitrate"."notifications" ADD COLUMN "push_queued_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "notifications_push_queue_idx" ON "nitrate"."notifications" USING btree ("push_queued_at") WHERE "push_queued_at" is not null;--> statement-breakpoint
CREATE TABLE "nitrate"."push_subscriptions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "session_id" uuid,
  "endpoint" text NOT NULL,
  "p256dh" text NOT NULL,
  "auth" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "push_subscriptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "nitrate"."users"("id") ON DELETE cascade,
  CONSTRAINT "push_subscriptions_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "nitrate"."sessions"("id") ON DELETE cascade
);--> statement-breakpoint
CREATE UNIQUE INDEX "push_subscriptions_endpoint_key" ON "nitrate"."push_subscriptions" USING btree ("endpoint");--> statement-breakpoint
CREATE INDEX "push_subscriptions_user_idx" ON "nitrate"."push_subscriptions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "push_subscriptions_session_idx" ON "nitrate"."push_subscriptions" USING btree ("session_id");
