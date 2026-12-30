variable "name" {
  description = "The name of the server, its IAM role and its EBS data volume."
  type        = string
}

variable "role" {
  description = "The Destack process role this server runs: server or universe."
  type        = string

  validation {
    condition     = contains(["server", "universe"], var.role)
    error_message = "Choose server or universe."
  }
}

variable "instance_type" {
  description = "The Graviton ARM64 EC2 instance type, such as t4g.small or m8g.large."
  type        = string
}

variable "subnet_id" {
  description = "The subnet the server and its EBS data volume live in."
  type        = string
}

variable "security_group_id" {
  description = "The security group attached to the server."
  type        = string
}

variable "data_volume_gb" {
  description = "The size of the persistent gp3 EBS volume storing SQLite databases, in GiB."
  type        = number
  default     = 50
}

variable "policy" {
  description = "The IAM policy JSON granting this server access to its region's S3 bucket and SES."
  type        = string
}

variable "is_protected" {
  description = "Protect the persistent EBS data volume from accidental destruction."
  type        = bool
  default     = true
}

variable "shutdown_after_hours" {
  description = "Optional dead-man switch terminating the instance after N hours (0 disables)."
  type        = number
  default     = 0
}

variable "origin_pull_ca_pem" {
  description = "Public PEM certificate of the origin pull CA installed at /etc/destack/cloudflare-origin-pull-ca.pem."
  type        = string
}
