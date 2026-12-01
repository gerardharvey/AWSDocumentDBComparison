variable "name_prefix" {
  type = string
}

variable "subnet_id" {
  description = "Public subnet in the same AZ as the databases where possible"
  type        = string
}

variable "security_group_id" {
  type = string
}

variable "api_instance_type" {
  type    = string
  default = "c7i.2xlarge"
}

variable "harness_instance_type" {
  type    = string
  default = "c7i.4xlarge"
}

variable "create_harness" {
  description = "Create the load-harness host. Set false for laptop-only use, when the api host only forwards traffic."
  type        = bool
  default     = true
}

variable "node_major" {
  description = "Node.js major version installed on both hosts"
  type        = number
  default     = 24
}
