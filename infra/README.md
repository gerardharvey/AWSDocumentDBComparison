# Infrastructure runbook

Terraform for the PoC: one VPC, an Atlas M30 replica set (reached over the internet and protected by an IP access list), a 3-node DocumentDB 5.0 cluster, and two EC2 runner hosts. Everything is in one region, `eu-west-1` by default.

Layout: `terraform/modules/{network,atlas,documentdb,runner}` and `terraform/envs/poc` (the root module you run).

## What gets created

| Module | Resources |
|---|---|
| `network` | VPC, 1 public subnet, 3 private subnets (one per AZ), IGW, runner and DocumentDB security groups (27017 allowed from the runner SG only) |
| `atlas` | In an existing project you name (the project itself is never created or deleted): IP access list entries for the runner Elastic IPs and any laptop IPs (no VPC peering), SCRAM user (`readWrite` + `dbAdmin` on the PoC database only), M30 `REPLICASET` with 3 electable nodes, MongoDB 8.0, auto-scaling off, backups off, no search nodes |
| `documentdb` | Subnet group, `docdb5.0` parameter group (`tls=enabled`), encrypted cluster (`5.0.0`), 3 x `db.r6g.large`, 1-day backups, no final snapshot |
| `runner` | `api` (`c7i.2xlarge`) and `harness` (`c7i.4xlarge`) on Amazon Linux 2023, SSM access only, one Elastic IP each (these are what Atlas sees), Node 24 and git installed at boot, AWS `global-bundle.pem` at `/opt/poc/certs/` |

Every AWS resource is tagged `Project=atlas-vs-docdb-poc`, `Owner` and `ExpiresOn` through provider default tags. The Atlas cluster carries the same tags. The existing Atlas project is not tagged, because Terraform does not manage it.

## Sizing parity (state this in every report)

An Atlas M30 node has 2 vCPUs and 8 GB RAM. A `db.r6g.large` has 2 vCPUs and 16 GB RAM. The pair is matched on vCPUs, and DocumentDB has twice the RAM. Change `docdb_instance_class` (for example `db.r5.large`) to test other pairings.

## Before you start

1. AWS credentials, for example `export AWS_PROFILE=<profile>` or `aws sso login`.
2. Atlas programmatic API keys that have Project Owner access to the target project (organization-level rights are not needed): `export MONGODB_ATLAS_PUBLIC_KEY=...` and `export MONGODB_ATLAS_PRIVATE_KEY=...`. If the project has an API access list, add the machine running Terraform to it.
3. `cp terraform/envs/poc/terraform.tfvars.example terraform/envs/poc/terraform.tfvars` and set `atlas_project_id` (Project Settings in the Atlas UI, 24 hex characters), `owner` and `expires_on`.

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

Add `VOYAGE_API_KEY` to `.env` by hand afterwards.

Reach a host with SSM (no SSH keys): `aws ssm start-session --target <id>`. The IDs are in `terraform output runner_instance_ids`.

## Running the loader on the `api` runner host

Run the loader and every benchmark from the runner host, not from your laptop. The host is in the same VPC as DocumentDB, so the timings are meaningful and a 2.2M-document load is not squeezed through a tunnel.

1. **Get the code.** Push the repo to a git remote the host can reach, then on the host (open a session with `aws ssm start-session --target <api-id>`):

   ```bash
   git clone <your-repo-url> ~/ecommerce-poc && cd ~/ecommerce-poc
   npm ci
   ```

   For a private repository use a deploy key or an HTTPS token. Node 24 and git are already installed by the host's boot script.

2. **Get the CSV.** `data/product_data.csv` is 651 MB and git-ignored. Upload it somewhere the host can fetch it, for example an S3 bucket you own, and use a time-limited link so the host needs no extra permissions:

   ```bash
   # on your laptop
   aws s3 cp data/product_data.csv s3://<your-bucket>/product_data.csv
   aws s3 presign s3://<your-bucket>/product_data.csv --expires-in 3600
   # on the host, with the printed URL in quotes
   mkdir -p data && curl -fsSL -o data/product_data.csv '<presigned-url>'
   ```

3. **Create `.env` on the host.** Run `./scripts/write-env-from-terraform.sh` on your laptop (without `--laptop`), then create `.env` on the host by pasting its contents through the SSM session (`cat > .env`, paste, Ctrl+D, then `chmod 600 .env`). Set `DOCUMENTDB_TLS_CA_FILE=/opt/poc/certs/global-bundle.pem` and add `VOYAGE_API_KEY`. Never commit `.env`.

4. **Load.**

   ```bash
   npm run load -- --target both --drop --yes
   ```

   The report is written to `reports/loader-both-<timestamp>.md` (and `.json`). See `apps/loader/README.md` for the options.

## Laptop access (development only)

DocumentDB has no public endpoint: it is a VPC-only service, and [AWS documents](https://docs.aws.amazon.com/documentdb/latest/devguide/connect-from-outside-a-vpc.html) an SSH tunnel or a VPN as the ways in from outside. This stack uses an SSM port-forward through the `api` runner host, so no inbound ports are opened and no SSH keys are needed. Atlas is reached over its public URI from the IPs you list.

Network pieces involved, all created by this stack: the VPC with its private subnets and internet gateway, the DocumentDB security group (27017 from the runner security group only), the `api` host with an SSM role and a public IP, and the Atlas IP access list entries for your laptop. No NAT gateway, load balancer or VPN is needed.

1. In `terraform.tfvars` set `laptop_cidrs = ["<your public IP>/32"]`. For a laptop-only setup also set `create_harness = false` and a small `api_instance_type` such as `t3.small`.
2. On the laptop install AWS CLI v2 and the [Session Manager plugin](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html), and sign in with `aws login`.
3. After an approved `apply`, write a laptop `.env` and start the tunnel in a separate terminal (leave it open):

   ```bash
   ./scripts/write-env-from-terraform.sh --laptop     # add --force to replace an existing .env
   terraform -chdir=infra/terraform/envs/poc output -raw documentdb_tunnel_command   # run the printed command
   ```

4. Download the AWS CA bundle (`https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem`) to the path in `DOCUMENTDB_TLS_CA_FILE`, then run the app.

What the app must do over the tunnel: connect to `localhost:27017` with `directConnection=true`, `tls=true`, `tlsAllowInvalidHostnames=true` (the certificate names the cluster, not `localhost`), `retryWrites=false`, and no `replicaSet`. The generated `DOCUMENTDB_URI` already has these. All traffic goes to one instance, so there is no read scaling.

Limits:

- The session drops after about 20 minutes idle by default, so restart the tunnel command if connections start failing. The script sets `DB_MAX_POOL_SIZE=10`, since a large pool is a poor fit for a tunnel.
- Loading millions of documents through the tunnel is slow. Run the loader and embedder on a runner host instead.
- **Never benchmark from a laptop.** The paths to the two databases differ (tunnel versus public internet) and add latency, so results would not be comparable. Benchmarks run only from the in-VPC runner hosts.
- Remove your IP from `laptop_cidrs` (or destroy the stack) when you are done.

## Notes and deviations to record

- **Atlas path differs from DocumentDB.** There is no VPC peering. The runner hosts reach Atlas over the public internet through the internet gateway, and Atlas accepts only the IPs on its project access list: each runner Elastic IP and any `laptop_cidrs`, all as /32 entries (`0.0.0.0/0` is never used). DocumentDB stays private inside the VPC. The two databases are therefore reached over different network paths, so state this deviation in every report.
- **Existing Atlas project.** Terraform adds its access-list entries, database user and cluster to the project you name, and leaves everything else in it alone. `terraform destroy` removes only what this stack created. If an entry for the same IP already exists in the project, adding it can conflict, so remove the old one or import it.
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
