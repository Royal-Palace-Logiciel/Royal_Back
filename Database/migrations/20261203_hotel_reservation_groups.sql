ALTER TABLE reservations
  ADD COLUMN reservation_group_id VARCHAR(36) DEFAULT NULL,
  ADD INDEX idx_reservations_group_id (reservation_group_id);
