locals {
  tags = {
    Project   = "atlas-vs-docdb-poc"
    Owner     = var.owner
    ExpiresOn = var.expires_on
  }
}

module "network" {
  source = "../../modules/network"

  name_prefix = var.name_prefix
  vpc_cidr    = var.vpc_cidr
}

module "atlas" {
  source = "../../modules/atlas"

  name_prefix       = var.name_prefix
  project_id        = var.atlas_project_id
  atlas_region_name = var.atlas_region_name
  instance_size     = var.atlas_instance_size
  disk_size_gb      = var.atlas_disk_size_gb
  database_name     = var.database_name
  runner_public_ips = module.runner.public_ips
  laptop_cidrs      = var.laptop_cidrs
  tags              = local.tags
}

module "documentdb" {
  source = "../../modules/documentdb"

  name_prefix       = var.name_prefix
  subnet_ids        = module.network.private_subnet_ids
  security_group_id = module.network.docdb_security_group_id
  instance_class    = var.docdb_instance_class
  engine_version    = var.docdb_engine_version
  storage_type      = var.docdb_storage_type
}

module "runner" {
  source = "../../modules/runner"

  name_prefix           = var.name_prefix
  subnet_id             = module.network.public_subnet_id
  security_group_id     = module.network.runner_security_group_id
  api_instance_type     = var.api_instance_type
  harness_instance_type = var.harness_instance_type
  create_harness        = var.create_harness
}
