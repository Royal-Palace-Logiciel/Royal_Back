SET NAMES utf8mb4;

-- Les bases initialisées avant les profils client ne possèdent pas forcément
-- cette colonne. La migration est réexécutable sans écraser les données.
SET @client_type_column_sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'clients' AND COLUMN_NAME = 'type_client') = 0,
  "ALTER TABLE clients ADD COLUMN type_client ENUM('INDIVIDUEL','SOCIETE','TOUR_OPERATEUR','ONG','PNUD','OMS','OIT') NOT NULL DEFAULT 'INDIVIDUEL' AFTER code_client",
  'SELECT 1'
);
PREPARE client_type_column_stmt FROM @client_type_column_sql;
EXECUTE client_type_column_stmt;
DEALLOCATE PREPARE client_type_column_stmt;

ALTER TABLE clients
  MODIFY COLUMN type_client ENUM('INDIVIDUEL','SOCIETE','TOUR_OPERATEUR','ONG','PNUD','OMS','OIT') NOT NULL DEFAULT 'INDIVIDUEL';

CREATE TABLE IF NOT EXISTS hotel_societes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  client_id BIGINT UNSIGNED NOT NULL,
  nom_societe VARCHAR(150) NOT NULL,
  adresse TEXT NOT NULL,
  nif VARCHAR(80) DEFAULT NULL,
  stat VARCHAR(80) DEFAULT NULL,
  rcs VARCHAR(80) DEFAULT NULL,
  cif VARCHAR(80) DEFAULT NULL,
  telephone VARCHAR(50) NOT NULL,
  email VARCHAR(150) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_hotel_societes_client (client_id),
  CONSTRAINT fk_hotel_societes_client FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS hotel_tour_operators (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  client_id BIGINT UNSIGNED NOT NULL,
  nom_societe VARCHAR(150) NOT NULL,
  adresse TEXT NOT NULL,
  nif VARCHAR(80) DEFAULT NULL,
  stat VARCHAR(80) DEFAULT NULL,
  rcs VARCHAR(80) DEFAULT NULL,
  cif VARCHAR(80) DEFAULT NULL,
  telephone VARCHAR(50) NOT NULL,
  email VARCHAR(150) NOT NULL,
  reference_client VARCHAR(100) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_hotel_tour_operators_client (client_id),
  UNIQUE KEY uq_hotel_tour_operators_reference (reference_client),
  CONSTRAINT fk_hotel_tour_operators_client FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
