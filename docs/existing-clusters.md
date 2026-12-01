# Using existing MongoDB Atlas and Amazon DocumentDB clusters

This guide is the alternative to the Terraform stack in `infra/`. Use it when the MongoDB Atlas and Amazon DocumentDB clusters already exist and you do not want Terraform to create them: you provide the connection details in `.env` yourself. If you want Terraform to build them, follow `infra/README.md` instead.

## What must already exist

| Asset             | Requirement                                                                                                                                                                                                                                                                                              |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MongoDB Atlas     | A cluster that supports Atlas Search and Atlas Vector Search (M10 or larger; the benchmark plan uses M30, MongoDB 8.0, 3 nodes). A database user with `readWrite` and `dbAdmin` on the PoC database.                                                                                                     |
| Amazon DocumentDB | An instance-based **5.0** cluster (needed for `$text` indexes and the HNSW vector index), with TLS enabled. A user with `readWrite` and `dbAdmin` on the PoC database, which can be the cluster master user for a synthetic-data PoC.                                                                    |
| Network           | The hosts that run the loader, embedder, API and load harness must reach both clusters. DocumentDB is only reachable from inside its VPC, so run from a host in that VPC (or an SSM tunnel for ad-hoc checks). For Atlas, add each host's public IP to the Atlas IP access list (no peering is assumed). |
| Client hosts      | Same region as both clusters where possible. Use the same Node.js version (24 LTS) on every host.                                                                                                                                                                                                        |
| CA bundle         | The AWS global bundle for DocumentDB: `https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem`, saved to the path in `DOCUMENTDB_TLS_CA_FILE`.                                                                                                                                                |

## Settings to fill in `.env`

Copy `.env.example` to `.env`, then set:

| Key                                                   | Value                                                                                                       |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `MONGODB_URI`                                         | The Atlas connection string with credentials (the public SRV string, with the host's IP on the access list) |
| `MONGODB_DB`, `DOCUMENTDB_DB`                         | The database name used on each cluster (`ecommerce_poc` by default)                                         |
| `DOCUMENTDB_URI`                                      | `mongodb://<user>:<pass>@<cluster-endpoint>:27017/?tls=true&replicaSet=rs0&retryWrites=false`               |
| `DOCUMENTDB_TLS_CA_FILE`                              | Path to `global-bundle.pem` on the host running the app                                                     |
| `JWT_SECRET`, `ADMIN_PASSWORD`, `BENCH_USER_PASSWORD` | Generate your own, for example `openssl rand -hex 32`                                                       |
| `REPORT_MONGODB_SPEC`, `REPORT_DOCUMENTDB_SPEC`       | The **actual** tier and instance class of your clusters, because every report prints them                   |

URL-encode any special characters in passwords placed inside a connection string. Never commit `.env`.

## Fairness and disclosure

Because the clusters were not built by this project, record their real configuration in the reports and in `docs/parity.md`: Atlas tier, node count, disk and MongoDB version; DocumentDB instance class, instance count, storage type and engine version; and the region and availability zone of each cluster and of the client hosts. An Atlas M30 node has 2 vCPUs and 8 GB RAM, and a `db.r6g.large` has 2 vCPUs and 16 GB RAM. If your clusters differ, say so.

## Safety

- The loader's `--drop` option drops `products` and `categories` in the database named by `MONGODB_DB` or `DOCUMENTDB_DB`. Point those at a dedicated PoC database, never one that holds other data.
- Contract tests create and drop a throwaway database named `<db>_test_<random>`.
- Check the clusters are not auto-scaling or running other workloads during measured runs.
