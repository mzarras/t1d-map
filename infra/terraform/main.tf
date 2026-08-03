# -----------------------------------------------------------------------------
# t1dmap.com — shared locals and lookups of things this stack does NOT own.
#
# Two concerns: static hosting (S3 origin + CloudFront + ACM + DNS) and the
# daily refresh (data bucket + Lambda + schedule) that rebakes data/*.geojson
# from new COROS and Nightscout data. No VPC resources anywhere — see lambda.tf.
#
# File layout mirrors zen-predict-infra: versions / variables / outputs plus one
# file per concern (s3, cloudfront, lambda, iam, eventbridge).
# -----------------------------------------------------------------------------

data "aws_caller_identity" "current" {}

locals {
  name = "t1dmap"

  # Deterministic bucket suffix: the account ID. Unlike bucket_prefix (which
  # generates a fresh random suffix) this survives a state rebuild, so a
  # re-apply keeps pointing at the bucket that already holds the site.
  bucket_suffix = var.bucket_suffix != "" ? var.bucket_suffix : data.aws_caller_identity.current.account_id

  site_bucket_name = "${local.name}-site-${local.bucket_suffix}"
  data_bucket_name = "${local.name}-data-${local.bucket_suffix}"

  # Both names ride one distribution and one certificate.
  site_aliases = [var.domain, var.www_domain]
}

data "aws_partition" "current" {}

# ---------------------------------------------------------------------------
# Route 53: existing public hosted zone (created by the registrar, not here).
# ---------------------------------------------------------------------------

data "aws_route53_zone" "main" {
  name         = var.domain
  private_zone = false
}

# ---------------------------------------------------------------------------
# Secrets Manager: both secrets are created and populated MANUALLY (their values
# must never enter Terraform state or the repo) and are shared with
# zen-predict-infra, which is why they keep the zen/ prefix. Terraform only
# resolves their ARNs, so the refresh Lambda's IAM policy can name exactly these
# two and nothing else.
#
#   aws secretsmanager create-secret --name zen/coros \
#     --secret-string '{"email":"...","password":"..."}'
#   aws secretsmanager create-secret --name zen/nightscout \
#     --secret-string '{"url":"https://...","token":"..."}'
#
# Apply fails with a clear "couldn't find resource" if they don't exist yet.
# ---------------------------------------------------------------------------

data "aws_secretsmanager_secret" "coros" {
  name = "zen/coros"
}

data "aws_secretsmanager_secret" "nightscout" {
  name = "zen/nightscout"
}
