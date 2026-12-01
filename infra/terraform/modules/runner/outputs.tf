output "instance_ids" {
  description = "Use with: aws ssm start-session --target <id>"
  value       = { for k, v in aws_instance.this : k => v.id }
}

output "public_ips" {
  description = "Elastic IPs; these are what Atlas sees, so they go on its IP access list"
  value       = { for k, v in aws_eip.this : k => v.public_ip }
}

output "private_ips" {
  description = "Private IPs; the harness reaches the API host at one of these"
  value       = { for k, v in aws_instance.this : k => v.private_ip }
}
