ALTER TABLE reservations
  ADD COLUMN lit_supplementaire TINYINT(1) NOT NULL DEFAULT 0 AFTER lit_bebe;
