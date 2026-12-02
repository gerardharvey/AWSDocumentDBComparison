// Connection strings contain credentials, so they are sensitive and must never be committed or pasted into reports.

output "mongodb_uri" {
  description = "Atlas SRV URI over the public internet. Only runner hosts and laptop_cidrs on the IP access list can connect."
  value       = module.atlas.uri
  sensitive   = true
}

output "documentdb_uri" {
  value     = "mongodb://${module.documentdb.username}:${module.documentdb.password}@${module.documentdb.endpoint}:${module.documentdb.port}/?tls=true&replicaSet=rs0&retryWrites=false"
  sensitive = true
}

// DocumentDB has no public endpoint. A laptop connects through an SSM port-forward on the api runner host,
// so the driver must use directConnection and skip hostname checking (the certificate names the cluster, not localhost).
output "documentdb_uri_laptop" {
  description = "DocumentDB URI for an app on a laptop, valid only while documentdb_tunnel_command is running"
  value       = "mongodb://${module.documentdb.username}:${module.documentdb.password}@localhost:27017/?tls=true&directConnection=true&tlsAllowInvalidHostnames=true&retryWrites=false"
  sensitive   = true
}

output "documentdb_tunnel_command" {
  description = "Run in a separate terminal and leave open while the laptop app runs. Needs AWS CLI v2 and the Session Manager plugin."
  value       = "aws ssm start-session --region ${var.aws_region} --target ${module.runner.instance_ids["api"]} --document-name AWS-StartPortForwardingSessionToRemoteHost --parameters '{\"host\":[\"${module.documentdb.endpoint}\"],\"portNumber\":[\"27017\"],\"localPortNumber\":[\"27017\"]}'"
}

output "mongodb_db" {
  value = var.database_name
}

output "documentdb_db" {
  value = var.database_name
}

output "report_mongodb_spec" {
  value = "MongoDB Atlas ${module.atlas.instance_size}, 3-node replica set, AWS ${var.aws_region}"
}

output "report_documentdb_spec" {
  value = "Amazon DocumentDB ${join(".", slice(split(".", module.documentdb.engine_version), 0, 2))}, 3 x ${module.documentdb.instance_class}, ${var.aws_region}"
}

output "atlas_project_id" {
  value = module.atlas.project_id
}

output "documentdb_endpoint" {
  value = module.documentdb.endpoint
}

output "runner_instance_ids" {
  value = module.runner.instance_ids
}

output "runner_public_ips" {
  description = "Elastic IPs allowed on the Atlas IP access list"
  value       = module.runner.public_ips
}

output "runner_private_ips" {
  value = module.runner.private_ips
}

output "expires_on" {
  value = var.expires_on
}
