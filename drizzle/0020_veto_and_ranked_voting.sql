ALTER TABLE "nitrate"."selection_rounds"
  ADD COLUMN "vote_method" text DEFAULT 'single' NOT NULL,
  ADD COLUMN "vetoes_allowed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "nitrate"."votes" ADD COLUMN "ranking" uuid[];--> statement-breakpoint
CREATE TABLE "nitrate"."vetoes" (
  "round_id" uuid NOT NULL,
  "user_id" uuid NOT NULL,
  "nomination_id" uuid NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "vetoes_round_id_user_id_pk" PRIMARY KEY("round_id","user_id"),
  CONSTRAINT "vetoes_round_id_selection_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "nitrate"."selection_rounds"("id") ON DELETE cascade,
  CONSTRAINT "vetoes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "nitrate"."users"("id") ON DELETE cascade,
  CONSTRAINT "vetoes_nomination_id_nominations_id_fk" FOREIGN KEY ("nomination_id") REFERENCES "nitrate"."nominations"("id") ON DELETE cascade
);--> statement-breakpoint
CREATE INDEX "vetoes_nomination_idx" ON "nitrate"."vetoes" USING btree ("nomination_id");--> statement-breakpoint
CREATE INDEX "vetoes_user_idx" ON "nitrate"."vetoes" USING btree ("user_id");
