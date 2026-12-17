CREATE TABLE IF NOT EXISTS restaurant_product_accompaniments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  product_id BIGINT UNSIGNED NOT NULL,
  stock_product_id BIGINT UNSIGNED NULL,
  nom VARCHAR(120) NOT NULL,
  quantite_par_plat DECIMAL(15,2) NOT NULL DEFAULT 1,
  sort_order INT NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  KEY idx_restaurant_accompaniments_product (product_id),
  KEY idx_restaurant_accompaniments_stock_product (stock_product_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS restaurant_order_supplements (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_id BIGINT UNSIGNED NOT NULL,
  stock_product_id BIGINT UNSIGNED NULL,
  nom VARCHAR(120) NOT NULL,
  quantite DECIMAL(15,2) NOT NULL,
  prix_unitaire DECIMAL(15,2) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_restaurant_order_supplements_order (order_id),
  KEY idx_restaurant_order_supplements_stock_product (stock_product_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS restaurant_order_item_supplements (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_item_id BIGINT UNSIGNED NOT NULL,
  option_id BIGINT UNSIGNED NOT NULL,
  nom VARCHAR(120) NOT NULL,
  quantite DECIMAL(15,2) NOT NULL DEFAULT 1,
  prix_unitaire DECIMAL(15,2) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_restaurant_order_item_supplements_item (order_item_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
