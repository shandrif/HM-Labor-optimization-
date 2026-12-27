-- Store order from the Labor Working Sheet (the planner matches stores first-come, first-served in this order)
ALTER TABLE branches ADD COLUMN sort_order INTEGER;
-- App settings (e.g. sales-category limits)
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_by INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT INTO settings (key, value) VALUES ('sales_bands', '[25000,20000,15000,10000]');
