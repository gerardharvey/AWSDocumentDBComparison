variable "name_prefix" {
  type = string
}

variable "project_id" {
  description = "ID of an existing Atlas project. The module creates resources in it but never creates or deletes the project."
  type        = string
}

variable "atlas_region_name" {
  description = "Atlas region name for the same region, for example EU_WEST_1"
  type        = string
  default     = "EU_WEST_1"
}

variable "instance_size" {
  type    = string
  default = "M30"
}

variable "disk_size_gb" {
  description = "Fixed disk size. Auto-scaling is off, so size this for products, embeddings and indexes."
  type        = number
  default     = 40
}

variable "mongo_db_major_version" {
  type    = string
  default = "8.0"
}

variable "database_name" {
  description = "Database the PoC user may read, write and administer"
  type        = string
}

variable "db_username" {
  type    = string
  default = "pocuser"
}

variable "runner_public_ips" {
  description = "Elastic IPs of the runner hosts, keyed by host name. Each is added to the Atlas IP access list as a /32."
  type        = map(string)
  default     = {}
}

variable "laptop_cidrs" {
  description = "Public IPs (as /32 CIDRs) of developer laptops allowed to reach Atlas directly"
  type        = list(string)
  default     = []
}

variable "tags" {
  description = "Project, Owner and ExpiresOn tags"
  type        = map(string)
}
