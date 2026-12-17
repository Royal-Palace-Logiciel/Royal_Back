ALTER TABLE reservations
  ADD COLUMN decoration_type VARCHAR(32) DEFAULT NULL AFTER pdj_tarif;
