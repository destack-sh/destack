output "instance_id" {
  description = "The EC2 instance identifier for SSM deployment."
  value       = aws_instance.server.id
}

output "role_arn" {
  description = "The IAM role ARN of the server, used as the KMS decrypting principal."
  value       = aws_iam_role.server.arn
}

output "public_ip" {
  description = "The server's fixed public IPv4 address for Cloudflare DNS."
  value       = aws_eip.server.public_ip
}

output "private_ip" {
  description = "The server's private IPv4 address within the VPC."
  value       = aws_instance.server.private_ip
}

output "data_volume_id" {
  description = "The persistent gp3 EBS volume storing the server's databases."
  value       = local.data_volume_id
}

output "secret_arn" {
  description = "The ARN of the per-role Secrets Manager secret readable only by this server."
  value       = aws_secretsmanager_secret.server.arn
}

output "secret_name" {
  description = "The name of the per-role Secrets Manager secret populated outside OpenTofu."
  value       = aws_secretsmanager_secret.server.name
}
