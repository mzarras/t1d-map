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

# -----------------------------------------------------------------------------
# Data bucket — the source of truth for everything the map is derived from.
#
# Private, never fronted by CloudFront, and read/written only by the refresh
# Lambda:
#
#   fit/<labelId>.fit            one raw COROS FIT file per run
#   glucose/glucose-history.csv  append-only CGM history
#
# This exists because the upstreams forget. A Nightscout site retains roughly a
# month of entries and COROS throttles bulk downloads hard, so a pipeline that
# re-derived the map from the APIs each day would lose history as it went. The
# archive accumulates; the daily job only ever appends to it.
# -----------------------------------------------------------------------------

resource "aws_s3_bucket" "data" {
  bucket = local.data_bucket_name

  tags = {
    Name = local.data_bucket_name
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "data" {
  bucket = aws_s3_bucket.data.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_public_access_block" "data" {
  bucket = aws_s3_bucket.data.id

  # Nothing here is ever public, and unlike the site bucket there is no bucket
  # policy at all — the Lambda role is the only principal with access.
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "data" {
  bucket = aws_s3_bucket.data.id

  rule {
    object_ownership = "BucketOwnerEnforced" # ACLs disabled entirely
  }
}

# Versioning is the undo button for glucose-history.csv. The FIT files are
# write-once, but the CSV is rewritten in full on every append, so a bug in the
# merge could truncate months of history in a single PutObject. S3 versioning is
# bucket-wide (there is no per-prefix switch), which costs a few cents for the
# FIT objects that will never have a second version.
resource "aws_s3_bucket_versioning" "data" {
  bucket = aws_s3_bucket.data.id

  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "data" {
  bucket = aws_s3_bucket.data.id

  rule {
    id     = "expire-old-versions"
    status = "Enabled"

    filter {} # whole bucket

    # A month is long enough to notice the map went wrong and roll back, and
    # short enough that superseded copies of a growing CSV don't accumulate.
    noncurrent_version_expiration {
      noncurrent_days = 30
    }

    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }

  depends_on = [aws_s3_bucket_versioning.data]
}
