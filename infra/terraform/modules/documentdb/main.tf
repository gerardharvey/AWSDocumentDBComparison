// Amazon DocumentDB instance-based cluster (engine version from var.engine_version): one writer plus two replicas.

terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }
}

locals {
  // "8.0.3" -> "docdb8.0". The family must match the engine's major version.
  parameter_group_family = "docdb${join(".", slice(split(".", var.engine_version), 0, 2))}"
}

// No special characters: the password is embedded in a connection string.
resource "random_password" "master" {
  length  = 32
  special = false
}

resource "aws_docdb_subnet_group" "this" {
  name       = "${var.name_prefix}-docdb"
  subnet_ids = var.subnet_ids
}

resource "aws_docdb_cluster_parameter_group" "this" {
  name        = "${var.name_prefix}-${replace(local.parameter_group_family, ".", "")}"
  family      = local.parameter_group_family
  description = "PoC parameter group, TLS enabled"

  // A new family means a new group (the name changes with it). It must exist before the cluster switches to it,
  // and the old one can only be deleted after the cluster has stopped using it.
  lifecycle {
    create_before_destroy = true
  }

  parameter {
    name  = "tls"
    value = "enabled"
  }
}

resource "aws_docdb_cluster" "this" {
  cluster_identifier              = "${var.name_prefix}-docdb"
  engine                          = "docdb"
  engine_version                  = var.engine_version
  allow_major_version_upgrade     = true // lets an existing 5.0 cluster upgrade in place to 8.0
  master_username                 = var.master_username
  master_password                 = random_password.master.result
  db_subnet_group_name            = aws_docdb_subnet_group.this.name
  vpc_security_group_ids          = [var.security_group_id]
  db_cluster_parameter_group_name = aws_docdb_cluster_parameter_group.this.name
  storage_encrypted               = true
  storage_type                    = var.storage_type
  backup_retention_period         = 1
  skip_final_snapshot             = true
  apply_immediately               = true
}

resource "aws_docdb_cluster_instance" "this" {
  count              = var.instance_count
  identifier         = "${var.name_prefix}-docdb-${count.index}"
  cluster_identifier = aws_docdb_cluster.this.id
  instance_class     = var.instance_class
  engine             = "docdb"
  promotion_tier     = count.index
}
