CREATE TABLE products (
    id TEXT PRIMARY KEY NOT NULL,
    sku TEXT NOT NULL,
    payload TEXT NOT NULL
);
CREATE INDEX products_sku ON products(sku);
CREATE TABLE workflow_runs (
    id TEXT PRIMARY KEY NOT NULL,
    product_id TEXT NOT NULL REFERENCES products(id),
    status TEXT NOT NULL,
    lease_owner TEXT,
    lease_until INTEGER,
    created_at INTEGER NOT NULL,
    payload TEXT NOT NULL
);
CREATE INDEX workflow_runs_status ON workflow_runs(status);
