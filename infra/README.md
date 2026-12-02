# Infrastructure runbook

Terraform for the PoC: one VPC, an Atlas M30 replica set (peered into the VPC), a 3-node DocumentDB 8.0 cluster, and two EC2 runner hosts. Everything is in one region, `eu-west-2` by default.

Layout: `terraform/modules/{network,atlas,documentdb,runner}` and `terraform/envs/poc` (the root module you run).

## What gets created

| Module | Resources |
|---|---|
| `network` | VPC, 1 public subnet, 3 private subnets (one per AZ), IGW, runner and DocumentDB security groups (27017 allowed from the runner SG only) |
| `atlas` | In an existing project you name (the project itself is never created or deleted): network container and peering (accepted on the AWS side, with routes), IP access list for the VPC CIDR, SCRAM user (`readWrite` + `dbAdmin` on the PoC database only), M30 `REPLICASET` with 3 electable nodes, MongoDB 8.0, auto-scaling off, backups off, no search nodes |
| `documentdb` | Subnet group, `docdb8.0` parameter group (`tls=enabled`), encrypted cluster (`8.0.3`, variable `docdb_engine_version`; an existing 5.0 cluster upgrades in place), 3 x `db.r6g.large`, 1-day backups, no final snapshot |
| `runner` | `api` (`c7i.2xlarge`) and `harness` (`c7i.4xlarge`) on Amazon Linux 2023, SSM access only, Node 24 and git installed at boot, AWS `global-bundle.pem` at `/opt/poc/certs/` |

mongosh --tls --host docdbcomparison.cluster-cymtbjk7fwn8.us-east-1.docdb.amazonaws.com:27017 --tlsCAFile  global-bundle.pem --username dbUser --password dbPassword --retryWrites false

aws docdb describe-db-clusters \
   --db-cluster-identifier docdbcomparison.cluster-cymtbjk7fwn8.us-east-1.docdb.amazonaws.com \
   --query 'DBClusters[*].[DBClusterIdentifier,Port]'

Every AWS resource is tagged `Project=atlas-vs-docdb-poc`, `Owner` and `ExpiresOn` through provider default tags. The Atlas cluster carries the same tags. The existing Atlas project is not tagged, because Terraform does not manage it.

## Sizing parity (state this in every report)

An Atlas M30 node has 2 vCPUs and 8 GB RAM. A `db.r6g.large` has 2 vCPUs and 16 GB RAM. The pair is matched on vCPUs, and DocumentDB has twice the RAM. Change `docdb_instance_class` (for example `db.r5.large`) to test other pairings.

## Before you start

1. AWS credentials, for example `export AWS_PROFILE=<profile>` or `aws sso login`.
2. Atlas programmatic API keys that have Project Owner access to the target project (organization-level rights are not needed): `export MONGODB_ATLAS_PUBLIC_KEY=...` and `export MONGODB_ATLAS_PRIVATE_KEY=...`. If the project has an API access list, add the machine running Terraform to it.
3. `cp terraform.tfvars.example terraform.tfvars` and set `atlas_project_id` (Project Settings in the Atlas UI, 24 hex characters), `owner` and `expires_on`.

Credentials stay in your environment. `terraform.tfvars`, state files and `.env` are git-ignored.

## Run order

```bash
cd infra/terraform/envs/poc
terraform init
terraform fmt -check -recursive ../..
terraform validate
terraform plan -out=tfplan          # review it
terraform apply tfplan              # only with the owner's explicit approval
cd ../../../..
./scripts/write-env-from-terraform.sh
```

Add `VOYAGE_API_KEY` to `.env` by hand afterwards. Copy the repo and `.env` to the runner hosts, and set `DOCUMENTDB_TLS_CA_FILE=/opt/poc/certs/global-bundle.pem` there.

Reach a host with SSM (no SSH keys): `aws ssm start-session --target <id>`. The IDs are in `terraform output runner_instance_ids`.

## Notes and deviations to record

- **Peering.** Atlas is reached over VPC peering. If peering fails, add the runner public IPs to the Atlas access list, use the public connection string, and record that deviation in the reports.
- **Existing Atlas project.** An Atlas project allows one network container per cloud provider and region. If the project already has an AWS `EU_WEST_2` container (for example from another peering), creating the container fails. Import it with `terraform import module.atlas.mongodbatlas_network_container.this <project-id>-<container-id>`, or use a clean project. The project's other IP access list entries, users and clusters are left alone, and `terraform destroy` removes only what this stack created.
- **Same AZ.** Runner hosts sit in the first AZ. DocumentDB places the writer itself, so check the writer's AZ after apply (`aws docdb describe-db-instances`) and note it in reports. Atlas does not expose primary AZ placement.
- **Atlas disk.** Auto-scaling is off, so `atlas_disk_size_gb` (default 40) is fixed. Products, the embedding subset and indexes need to fit.
- **Node 24.** Installed with the NodeSource RPM repository at boot, which pipes a setup script into bash. Replace it with a pinned tarball if that is not acceptable.
- **DocumentDB credentials.** The PoC uses the cluster master user, which is fine for synthetic data only.

## Tear down

```bash
cd infra/terraform/envs/poc
terraform destroy                   # only with the owner's explicit approval
```

The databases and hosts bill by the hour. Destroy the stack as soon as testing is finished, and no later than the `expires_on` date.
