# -----------------------------------------------------------------------------
# Site bucket — private origin for CloudFront. Reachable ONLY through the
# distribution's OAC (the bucket policy itself lives in cloudfront.tf, next to
# the distribution whose ARN it is scoped to).
#
# Contents are the built Vite output: index.html, content-hashed assets/*,
# data/*.geojson + stats.json, and the icons. Everything is a static object;
# nothing here needs versioning or a lifecycle rule.
# -----------------------------------------------------------------------------

resource "aws_s3_bucket" "site" {
  bucket = local.site_bucket_name

  tags = {
    Name = local.site_bucket_name
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "site" {
  bucket = aws_s3_bucket.site.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_public_access_block" "site" {
  bucket = aws_s3_bucket.site.id

  # The bucket stays fully private even though the site is public: the only
  # reader is CloudFront, via the OAC-scoped bucket policy in cloudfront.tf.
  # block_public_policy stays true because that policy grants a service
  # principal, not "*", so it isn't classified as a public policy.
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "site" {
  bucket = aws_s3_bucket.site.id

  rule {
    object_ownership = "BucketOwnerEnforced" # ACLs disabled entirely
  }
}
