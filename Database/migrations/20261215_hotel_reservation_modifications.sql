CREATE TABLE IF NOT EXISTS hotel_reservation_modifications (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  reservation_id BIGINT UNSIGNED NOT NULL,
  previous_data JSON NOT NULL,
  new_data JSON NOT NULL,
  changed_by BIGINT UNSIGNED DEFAULT NULL,
  changed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_hotel_reservation_modifications_reservation (reservation_id, changed_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
