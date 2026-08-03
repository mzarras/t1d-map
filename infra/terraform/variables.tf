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

# ---------------------------------------------------------------------------
# Daily refresh
# ---------------------------------------------------------------------------

variable "refresh_schedule" {
  description = "EventBridge Scheduler expression for the daily data refresh. Interpreted in var.refresh_timezone."
  type        = string
  default     = "cron(0 10 * * ? *)"
}

variable "refresh_timezone" {
  description = "Time zone var.refresh_schedule is read in. UTC keeps the run at a fixed instant year-round; an IANA zone would instead keep it at a fixed local hour."
  type        = string
  default     = "UTC"
}

variable "refresh_enabled" {
  description = "Master switch for the daily schedule. Set false to stop automatic refreshes without destroying anything — manual `aws lambda invoke` still works."
  type        = bool
  default     = true
}

variable "coros_start_day" {
  description = "Earliest day (YYYYMMDD) the refresh Lambda asks COROS for activities. The site is 2026-onward by decision, not by limitation."
  type        = string
  default     = "20260101"
}

variable "log_retention_days" {
  description = "CloudWatch Logs retention for the refresh Lambda. These logs are the only monitoring this system has."
  type        = number
  default     = 30
}
