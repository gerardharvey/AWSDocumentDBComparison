output "project_id" {
  value = var.project_id
}

output "cluster_name" {
  value = mongodbatlas_advanced_cluster.this.name
}

output "mongo_db_version" {
  value = mongodbatlas_advanced_cluster.this.mongo_db_version
}

output "instance_size" {
  value = var.instance_size
}

output "username" {
  value = var.db_username
}

// Public SRV connection string with credentials. Only IPs on the project access list can connect.
output "uri" {
  value = replace(
    mongodbatlas_advanced_cluster.this.connection_strings.standard_srv,
    "mongodb+srv://",
    "mongodb+srv://${var.db_username}:${random_password.db_user.result}@",
  )
  sensitive = true
}
