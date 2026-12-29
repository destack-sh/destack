variable "name" {
  description = "The name of the key and of the server's IAM role, such as destack-production-universe."
  type        = string
}
variable "operators" {
  description = "The roles that create, repolicy, grant and replicate the key, as ARN patterns."
  type        = list(string)
}
variable "owner" {
  description = "The encryption context owner the server decrypts under, such as universe or machine <id>."
  type        = string
}

variable "principal" {
  description = "The ARN of the server's IAM role, the only principal decrypting under the key."
  type        = string
}

variable "deletion_window_in_days" {
  description = "Waiting period in days before scheduled key deletion completes (7 to 30)."
  type        = number
  default     = 30
}

variable "is_alias_enabled" {
  description = "Whether to attach `alias/<name>` to the KMS key (disabled in ephemeral trials)."
  type        = bool
  default     = true
}

variable "is_protected" {
  description = "Whether `prevent_destroy` protects the KMS key from accidental deletion."
  type        = bool
  default     = true
}
