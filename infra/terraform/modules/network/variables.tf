variable "name_prefix" {
  description = "Prefix for resource names"
  type        = string
}

variable "vpc_cidr" {
  description = "CIDR block for the PoC VPC"
  type        = string
  default     = "10.20.0.0/16"
}
