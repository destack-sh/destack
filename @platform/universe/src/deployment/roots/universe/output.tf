output "database" {
  description = "The universe's PostgreSQL server connection details."
  value = {
    host     = module.database.role.host
    user     = module.database.role.user
    password = module.database.role.password
  }
  sensitive = true
}

output "server_instance_id" {
  description = "The EC2 instance identifier of the universe server."
  value       = module.server.instance_id
}

output "server_public_ip" {
  description = "The public IPv4 address of the universe server."
  value       = module.server.public_ip
}

output "server_role_arn" {
  description = "The IAM role ARN of the universe server."
  value       = module.server.role_arn
}

output "files" {
  description = "The bucket keeping the universe's files: its call events' segments and its blobs."
  value       = aws_s3_bucket.files.bucket
}

output "files_region" {
  description = "The region of the universe's files bucket."
  value       = aws_s3_bucket.files.region
}

output "kms_key_arn" {
  description = "The KMS key sealing the universe's root keys."
  value       = module.kms.key_arn
}

output "kms_region" {
  description = "The region of the universe's KMS key."
  value       = module.kms.region
}
