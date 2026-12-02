variable "aws_region" {
  description = "Region for the VPC, DocumentDB and runner hosts. Atlas uses the matching region."
  type        = string
  default     = "eu-west-1"
}

variable "atlas_region_name" {
  description = "Atlas spelling of aws_region"
  type        = string
  default     = "EU_WEST_1"
}

variable "atlas_project_id" {
  description = "ID of an existing Atlas project to build the cluster in (24-character hex string)"
  type        = string

  validation {
    condition     = can(regex("^[0-9a-f]{24}$", var.atlas_project_id))
    error_message = "atlas_project_id must be a 24-character hex Atlas project ID."
  }
}

variable "owner" {
  description = "Value of the Owner tag"
  type        = string
}

variable "expires_on" {
  description = "Value of the ExpiresOn tag, as YYYY-MM-DD. Run terraform destroy before this date."
  type        = string

  validation {
    condition     = can(regex("^\\d{4}-\\d{2}-\\d{2}$", var.expires_on))
    error_message = "expires_on must look like 2026-12-31."
  }
}

variable "name_prefix" {
  type    = string
  default = "atlas-docdb-poc"
}

variable "vpc_cidr" {
  type    = string
  default = "10.20.0.0/16"
}

variable "database_name" {
  description = "Must match MONGODB_DB and DOCUMENTDB_DB"
  type        = string
  default     = "ecommerce_poc"
}

variable "atlas_instance_size" {
  type    = string
  default = "M30"
}

variable "atlas_disk_size_gb" {
  description = "Auto-scaling is off; size for products, embeddings and indexes"
  type        = number
  default     = 40
}

variable "docdb_instance_class" {
  description = "Change to test other pairings, for example db.r5.large"
  type        = string
  default     = "db.r6g.large"
}

variable "docdb_engine_version" {
  description = "DocumentDB engine version. 8.0.3 is the latest 8.0 release in eu-west-1."
  type        = string
  default     = "8.0.3"
}

variable "docdb_storage_type" {
  description = "standard or iopt1"
  type        = string
  default     = "standard"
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
  description = "Create the load-harness host. Set false for laptop-only use."
  type        = bool
  default     = true
}

variable "laptop_cidrs" {
  description = "Public IPs of developer laptops, as /32 CIDRs, allowed to reach Atlas directly. DocumentDB is reached through an SSM tunnel instead and needs no entry here."
  type        = list(string)
  default     = []

  validation {
    condition     = alltrue([for c in var.laptop_cidrs : can(cidrhost(c, 0))]) && !contains(var.laptop_cidrs, "0.0.0.0/0")
    error_message = "Each laptop_cidrs entry must be a valid CIDR such as 203.0.113.7/32, and 0.0.0.0/0 is not allowed."
  }
}
