output "bucket" {
  description = "The region's S3 bucket storing spaces' blobs and SQLite copies."
  value       = local.bucket_name
}

output "bucket_arn" {
  description = "The ARN of the region's S3 bucket."
  value       = local.bucket_arn
}

output "bucket_region" {
  description = "The AWS region of the region's S3 bucket."
  value       = local.bucket_region
}

output "kms_key_arn" {
  description = "The ARN of the KMS key sealing the region's shared keyring."
  value       = module.kms.key_arn
}

output "kms_policy" {
  description = "The policy document of the region's KMS key."
  value       = module.kms.policy
}

output "kms_region" {
  description = "The AWS region of the region's KMS key."
  value       = module.kms.region
}

output "server_instance_id" {
  description = "The EC2 instance identifier of the region's first server."
  value       = module.server[0].instance_id
}

output "server_instance_ids" {
  description = "The EC2 instance identifiers of all servers in the region."
  value       = [for server in module.server : server.instance_id]
}

output "server_public_ip" {
  description = "The fixed public IPv4 address of the region's first server."
  value       = module.server[0].public_ip
}

output "server_public_ips" {
  description = "The fixed public IPv4 addresses of all servers in the region."
  value       = [for server in module.server : server.public_ip]
}

output "server_private_ip" {
  description = "The private IPv4 address of the region's first server."
  value       = module.server[0].private_ip
}

output "server_role_arn" {
  description = "The IAM role ARN of the region's first server."
  value       = module.server[0].role_arn
}

output "server_secret_arn" {
  description = "The ARN of the per-role Secrets Manager secret for the region's first server."
  value       = module.server[0].secret_arn
}

output "server_secret_name" {
  description = "The name of the per-role Secrets Manager secret for the region's first server."
  value       = module.server[0].secret_name
}
