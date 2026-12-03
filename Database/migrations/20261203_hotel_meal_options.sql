ALTER TABLE reservations
  ADD COLUMN pdj_article_nom VARCHAR(150) DEFAULT NULL AFTER formule_repas,
  ADD COLUMN pdj_tarif BIGINT UNSIGNED NOT NULL DEFAULT 0 AFTER pdj_article_nom;
