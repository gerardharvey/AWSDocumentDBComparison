output "vpc_id" {
  value = aws_vpc.this.id
}

output "vpc_cidr" {
  value = aws_vpc.this.cidr_block
}

output "azs" {
  value = local.azs
}

output "public_subnet_id" {
  value = aws_subnet.public.id
}

output "private_subnet_ids" {
  value = aws_subnet.private[*].id
}

output "runner_security_group_id" {
  value = aws_security_group.runner.id
}

output "docdb_security_group_id" {
  value = aws_security_group.docdb.id
}
