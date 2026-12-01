variable "name_prefix" {
  type = string
}

variable "subnet_ids" {
  description = "Private subnet IDs, one per AZ"
  type        = list(string)
}

variable "security_group_id" {
  description = "Security group allowing 27017 from the runner SG only"
  type        = string
}

variable "instance_class" {
  description = "Change to test other pairings, for example db.r5.large"
  type        = string
  default     = "db.r6g.large"
}

variable "instance_count" {
  type    = number
  default = 3
}

variable "storage_type" {
  description = "standard or iopt1"
  type        = string
  default     = "standard"

  validation {
    condition     = contains(["standard", "iopt1"], var.storage_type)
    error_message = "storage_type must be standard or iopt1."
  }
}

variable "master_username" {
  type    = string
  default = "pocadmin"
}
