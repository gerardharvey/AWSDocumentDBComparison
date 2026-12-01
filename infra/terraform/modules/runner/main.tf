// Two EC2 hosts: "api" runs the API, "harness" runs the load generator. Access is by SSM Session Manager only.

terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

data "aws_ssm_parameter" "al2023_ami" {
  name = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64"
}

data "aws_iam_policy_document" "assume_ec2" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "runner" {
  name_prefix        = "${var.name_prefix}-runner-"
  assume_role_policy = data.aws_iam_policy_document.assume_ec2.json
}

resource "aws_iam_role_policy_attachment" "ssm" {
  role       = aws_iam_role.runner.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_instance_profile" "runner" {
  name_prefix = "${var.name_prefix}-runner-"
  role        = aws_iam_role.runner.name
}

locals {
  // The api host doubles as the SSM tunnel target for laptop access to DocumentDB.
  instance_types = merge(
    { api = var.api_instance_type },
    var.create_harness ? { harness = var.harness_instance_type } : {},
  )

  // NodeSource provides Node 24 for Amazon Linux 2023. The CA bundle is the AWS global bundle DocumentDB requires.
  user_data = <<-EOT
    #!/bin/bash
    set -euxo pipefail
    dnf install -y git tar
    curl -fsSL https://rpm.nodesource.com/setup_${var.node_major}.x | bash -
    dnf install -y nodejs
    mkdir -p /opt/poc/certs
    curl -fsSL -o /opt/poc/certs/global-bundle.pem https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem
    chmod 644 /opt/poc/certs/global-bundle.pem
    node --version > /opt/poc/node-version.txt
  EOT
}

resource "aws_instance" "this" {
  for_each = local.instance_types

  ami                         = data.aws_ssm_parameter.al2023_ami.value
  instance_type               = each.value
  subnet_id                   = var.subnet_id
  vpc_security_group_ids      = [var.security_group_id]
  iam_instance_profile        = aws_iam_instance_profile.runner.name
  user_data                   = local.user_data
  user_data_replace_on_change = true

  metadata_options {
    http_endpoint = "enabled"
    http_tokens   = "required"
  }

  root_block_device {
    volume_type = "gp3"
    volume_size = 50
    encrypted   = true
  }

  tags = { Name = "${var.name_prefix}-${each.key}" }
}

// Fixed public IPs so the Atlas IP access list stays valid when a host is stopped and started.
resource "aws_eip" "this" {
  for_each = local.instance_types

  domain = "vpc"
  tags   = { Name = "${var.name_prefix}-${each.key}" }
}

resource "aws_eip_association" "this" {
  for_each = aws_instance.this

  instance_id   = each.value.id
  allocation_id = aws_eip.this[each.key].id
}
