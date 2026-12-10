-- Invariants Prisma cannot express; the database is the last line of defence.
ALTER TABLE "products"
  ADD CONSTRAINT "products_no_oversell" CHECK ("in_stock" >= 0 OR "allow_selling_when_out_of_stock"),
  ADD CONSTRAINT "products_price_gbp_positive" CHECK ("price_gbp_minor" IS NULL OR "price_gbp_minor" > 0),
  ADD CONSTRAINT "products_price_eur_positive" CHECK ("price_eur_minor" IS NULL OR "price_eur_minor" > 0);

ALTER TABLE "discount_coupons"
  ADD CONSTRAINT "discount_coupons_bps_range" CHECK ("discount_bps" BETWEEN 1 AND 10000),
  ADD CONSTRAINT "discount_coupons_state_order" CHECK (("state" = 'available') = ("order_id" IS NULL));

ALTER TABLE "order_lines"
  ADD CONSTRAINT "order_lines_quantity_range" CHECK ("quantity" BETWEEN 1 AND 100),
  ADD CONSTRAINT "order_lines_amounts_non_negative" CHECK (
    "unit_price_minor" >= 0 AND "subtotal_minor" >= 0 AND "discount_minor" >= 0
    AND "net_minor" >= 0 AND "vat_minor" >= 0 AND "total_minor" >= 0);

ALTER TABLE "orders"
  ADD CONSTRAINT "orders_amounts_non_negative" CHECK (
    "subtotal_minor" >= 0 AND "discount_minor" >= 0 AND "net_minor" >= 0
    AND "vat_minor" >= 0 AND "total_minor" >= 0);
