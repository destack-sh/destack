output "bucket" {
  description = "The region's S3 bucket storing spaces' blobs and SQLite copies."
  value       = module.region.bucket
}

output "bucket_region" {
  description = "The AWS region of the region's S3 bucket."
  value       = module.region.bucket_region
}

output "host" {
  description = "The managed machine's name, pointing at the region's server."
  value       = local.host
}

output "server_instance_id" {
  description = "The EC2 instance identifier of the region's machine server."
  value       = module.region.server_instance_id
}

output "server_public_ip" {
  description = "The fixed public IPv4 address of the region's machine server."
  value       = module.region.server_public_ip
}

output "server_role_arn" {
  description = "The IAM role ARN of the region's machine server."
  value       = module.region.server_role_arn
}

output "kms_key_arn" {
  description = "The KMS key sealing the region's shared keyring."
  value       = module.region.kms_key_arn
}

output "kms_region" {
  description = "The region of the region's KMS key."
  value       = module.region.kms_region
}
