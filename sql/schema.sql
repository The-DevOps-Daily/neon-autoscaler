-- pgbench-style accounts table: 16M rows, about 2.1 GB of heap plus a 340 MB index.
-- Big enough not to fit in a 0.25 CU compute's Local File Cache, small enough to fit in 4 CU's.
CREATE EXTENSION IF NOT EXISTS neon_utils;
CREATE EXTENSION IF NOT EXISTS neon;
DROP TABLE IF EXISTS accounts;
CREATE TABLE accounts (
  aid      int PRIMARY KEY,
  bid      int NOT NULL,
  abalance int NOT NULL,
  filler   char(84)
);
