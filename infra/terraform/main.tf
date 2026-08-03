# -----------------------------------------------------------------------------
# t1dmap.com — shared locals and lookups of things this stack does NOT own.
#
# Scope of this phase: static hosting only (S3 origin + CloudFront + ACM + DNS).
# No Lambda, EventBridge, DynamoDB or VPC resources — the data pipeline that
# refreshes dist/data/*.geojson is a later phase and deliberately absent here.
#
# File layout mirrors zen-predict-infra: versions / variables / outputs plus one
# file per concern (s3, cloudfront).
# -----------------------------------------------------------------------------

data "aws_caller_identity" "current" {}

locals {
  name = "t1dmap"

  # Deterministic bucket suffix: the account ID. Unlike bucket_prefix (which
  # generates a fresh random suffix) this survives a state rebuild, so a
  # re-apply keeps pointing at the bucket that already holds the site.
  bucket_suffix = var.bucket_suffix != "" ? var.bucket_suffix : data.aws_caller_identity.current.account_id

  site_bucket_name = "${local.name}-site-${local.bucket_suffix}"

  # Both names ride one distribution and one certificate.
  site_aliases = [var.domain, var.www_domain]
}

# ---------------------------------------------------------------------------
# Route 53: existing public hosted zone (created by the registrar, not here).
# ---------------------------------------------------------------------------

data "aws_route53_zone" "main" {
  name         = var.domain
  private_zone = false
}
