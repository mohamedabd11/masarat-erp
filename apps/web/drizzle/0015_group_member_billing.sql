ALTER TABLE "group_trip_members" ADD COLUMN "booking_id" text;--> statement-breakpoint
ALTER TABLE "group_trip_members" ADD COLUMN "entered_price_halalas" bigint;--> statement-breakpoint
ALTER TABLE "group_trip_members" ADD COLUMN "price_includes_vat_snapshot" boolean;--> statement-breakpoint
ALTER TABLE "group_trips" ADD COLUMN "price_includes_vat" boolean;--> statement-breakpoint
ALTER TABLE "group_trip_members" ADD CONSTRAINT "group_trip_members_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "group_trip_members_billing_booking_uq" ON "group_trip_members" USING btree ("booking_id");