variable "aws_region" {
  description = "AWS region to deploy into. CloudFront's ACM certificate must be issued in us-east-1, so this is effectively pinned."
  type        = string
  default     = "us-east-1"
}

variable "domain" {
  description = "Apex domain the site is served from. Must match the EXISTING Route 53 hosted zone."
  type        = string
  default     = "t1dmap.com"
}

variable "www_domain" {
  description = "www alias for the site. Served by the same distribution and covered by the same certificate."
  type        = string
  default     = "www.t1dmap.com"
}

variable "bucket_suffix" {
  description = "Suffix that makes the S3 bucket name globally unique. Empty = use the AWS account ID (deterministic, and stable across a state rebuild)."
  type        = string
  default     = ""
}

variable "data_ttl_seconds" {
  description = "Default CloudFront TTL for data/* (the GeoJSON + stats feeds). Short, because the data is refreshed on its own cadence under unchanging filenames."
  type        = number
  default     = 300
}

variable "static_ttl_seconds" {
  description = "Default CloudFront TTL for index.html and everything else. assets/* is content-hashed by Vite and effectively immutable regardless."
  type        = number
  default     = 3600
}

variable "tags" {
  description = "Extra tags merged into the provider's default_tags (Project/ManagedBy are always applied)."
  type        = map(string)
  default     = {}
}
