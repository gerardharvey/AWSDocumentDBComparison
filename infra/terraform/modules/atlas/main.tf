// M30 3-node replica set in AWS eu-west-1 inside an existing Atlas project.
// Atlas is reached over the public internet and protected only by the project IP access list (no VPC peering).
// Auto-scaling, backups and dedicated search nodes are all off so the hardware stays fixed for the benchmark.

terraform {
  required_providers {
    mongodbatlas = {
      source  = "mongodb/mongodbatlas"
      version = "~> 2.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }
}

// The runner hosts keep fixed Elastic IPs, so these /32 entries stay valid across restarts.
resource "mongodbatlas_project_ip_access_list" "runner" {
  for_each = var.runner_public_ips

  project_id = var.project_id
  cidr_block = "${each.value}/32"
  comment    = "PoC runner host: ${each.key}"
}

// Developer laptops reach Atlas the same way, so their IPs must be allowed too.
// For development and demos only: benchmarks run from the runner hosts.
resource "mongodbatlas_project_ip_access_list" "laptop" {
  for_each = toset(var.laptop_cidrs)

  project_id = var.project_id
  cidr_block = each.value
  comment    = "Developer laptop (dev access only)"
}

// No special characters: the password is embedded in a connection string.
resource "random_password" "db_user" {
  length  = 32
  special = false
}

resource "mongodbatlas_database_user" "this" {
  project_id         = var.project_id
  username           = var.db_username
  password           = random_password.db_user.result
  auth_database_name = "admin"

  roles {
    role_name     = "readWrite"
    database_name = var.database_name
  }

  roles {
    role_name     = "dbAdmin"
    database_name = var.database_name
  }
}

resource "mongodbatlas_advanced_cluster" "this" {
  project_id                     = var.project_id
  name                           = "${var.name_prefix}-m30"
  cluster_type                   = "REPLICASET"
  mongo_db_major_version         = var.mongo_db_major_version
  backup_enabled                 = false
  termination_protection_enabled = false
  tags                           = var.tags

  replication_specs = [{
    region_configs = [{
      provider_name = "AWS"
      region_name   = var.atlas_region_name
      priority      = 7

      electable_specs = {
        instance_size = var.instance_size
        node_count    = 3
        disk_size_gb  = var.disk_size_gb
      }

      auto_scaling = {
        compute_enabled            = false
        compute_scale_down_enabled = false
        disk_gb_enabled            = false
      }
    }]
  }]
}
