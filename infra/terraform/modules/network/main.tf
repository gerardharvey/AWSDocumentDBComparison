// VPC with one public subnet (runner hosts) and three private subnets (one per AZ, for DocumentDB).

terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

data "aws_availability_zones" "available" {
  state = "available"
}

locals {
  azs = slice(data.aws_availability_zones.available.names, 0, 3)
}

resource "aws_vpc" "this" {
  cidr_block           = var.vpc_cidr
  enable_dns_support   = true
  enable_dns_hostnames = true

  tags = { Name = "${var.name_prefix}-vpc" }
}

resource "aws_internet_gateway" "this" {
  vpc_id = aws_vpc.this.id

  tags = { Name = "${var.name_prefix}-igw" }
}

resource "aws_subnet" "public" {
  vpc_id                  = aws_vpc.this.id
  cidr_block              = cidrsubnet(var.vpc_cidr, 8, 0)
  availability_zone       = local.azs[0]
  map_public_ip_on_launch = true

  tags = { Name = "${var.name_prefix}-public-${local.azs[0]}" }
}

resource "aws_subnet" "private" {
  count             = 3
  vpc_id            = aws_vpc.this.id
  cidr_block        = cidrsubnet(var.vpc_cidr, 8, 10 + count.index)
  availability_zone = local.azs[count.index]

  tags = { Name = "${var.name_prefix}-private-${local.azs[count.index]}" }
}

resource "aws_route_table" "public" {
  vpc_id = aws_vpc.this.id

  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.this.id
  }

  tags = { Name = "${var.name_prefix}-public" }
}

resource "aws_route_table" "private" {
  vpc_id = aws_vpc.this.id

  tags = { Name = "${var.name_prefix}-private" }
}

resource "aws_route_table_association" "public" {
  subnet_id      = aws_subnet.public.id
  route_table_id = aws_route_table.public.id
}

resource "aws_route_table_association" "private" {
  count          = 3
  subnet_id      = aws_subnet.private[count.index].id
  route_table_id = aws_route_table.private.id
}

// Runner hosts are reached through SSM Session Manager, so there are no inbound rules from the internet.
// Self-referencing ingress lets the harness host call the API host inside the VPC.
resource "aws_security_group" "runner" {
  name_prefix = "${var.name_prefix}-runner-"
  description = "PoC runner hosts (api and harness)"
  vpc_id      = aws_vpc.this.id

  tags = { Name = "${var.name_prefix}-runner" }

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_vpc_security_group_ingress_rule" "runner_self" {
  security_group_id            = aws_security_group.runner.id
  referenced_security_group_id = aws_security_group.runner.id
  ip_protocol                  = "-1"
  description                  = "Runner hosts talk to each other"
}

resource "aws_vpc_security_group_egress_rule" "runner_all" {
  security_group_id = aws_security_group.runner.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "-1"
  description       = "Outbound to databases, Voyage AI and package mirrors"
}

resource "aws_security_group" "docdb" {
  name_prefix = "${var.name_prefix}-docdb-"
  description = "DocumentDB, reachable only from the runner hosts"
  vpc_id      = aws_vpc.this.id

  tags = { Name = "${var.name_prefix}-docdb" }

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_vpc_security_group_ingress_rule" "docdb_from_runner" {
  security_group_id            = aws_security_group.docdb.id
  referenced_security_group_id = aws_security_group.runner.id
  ip_protocol                  = "tcp"
  from_port                    = 27017
  to_port                      = 27017
  description                  = "MongoDB wire protocol from runner SG only"
}
