output "endpoint" {
  value = aws_docdb_cluster.this.endpoint
}

output "reader_endpoint" {
  value = aws_docdb_cluster.this.reader_endpoint
}

output "port" {
  value = aws_docdb_cluster.this.port
}

output "engine_version" {
  value = aws_docdb_cluster.this.engine_version
}

output "instance_class" {
  value = var.instance_class
}

output "username" {
  value = var.master_username
}

output "password" {
  value     = random_password.master.result
  sensitive = true
}
