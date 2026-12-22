# -----------------------------------------------------------------------------
# IAM for the refresh Lambda — one role, scoped to exactly what the handler
# does and nothing else.
#
# The two things worth protecting here are the Nightscout token (read access to
# a person's entire CGM history) and the site bucket (a public web page). So:
# GetSecretValue names the two secret ARNs individually rather than a wildcard,
# and the site-bucket grant is PutObject on data/* and the link preview folders
# (run/*, race/*, year/*) only — the handler has no way
# to touch index.html, the hashed assets, or anything else the site serves, and
# no way to delete objects at all.
# -----------------------------------------------------------------------------

data "aws_iam_policy_document" "assume_lambda" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "refresh" {
  name               = "${local.name}-refresh-role"
  assume_role_policy = data.aws_iam_policy_document.assume_lambda.json

  tags = {
    Name = "${local.name}-refresh-role"
  }
}

data "aws_iam_policy_document" "refresh" {
  # Logs. Deliberately not the AWSLambdaBasicExecutionRole managed policy: that
  # grants logs:CreateLogGroup on "*", and Terraform already creates the one
  # group this function needs (lambda.tf).
  statement {
    sid       = "WriteOwnLogs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.refresh.arn}:*"]
  }

  # Discovering which runs are already archived is a ListObjectsV2 on fit/.
  statement {
    sid       = "ListDataArchive"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.data.arn]

    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["", "fit/", "fit/*", "glucose/*", "fuel/*", "cache/*"]
    }
  }

  # Read + write the archive itself. No DeleteObject: the FIT files are
  # write-once and the CSV is only ever appended to, so nothing in this handler
  # has a reason to remove an object — and the archive is the one copy of
  # history that Nightscout no longer has.
  statement {
    sid     = "ReadWriteDataArchive"
    actions = ["s3:GetObject", "s3:PutObject"]
    resources = [
      "${aws_s3_bucket.data.arn}/fit/*",
      "${aws_s3_bucket.data.arn}/glucose/*",
      "${aws_s3_bucket.data.arn}/fuel/*",
      "${aws_s3_bucket.data.arn}/cache/*",
    ]
  }

  # Publish the baked feeds and the link previews — see the file header.
  statement {
    sid       = "PublishSiteData"
    actions   = ["s3:PutObject"]
    resources = [for p in ["data", "run", "race", "year"] : "${aws_s3_bucket.site.arn}/${p}/*"]
  }

  # The filenames under data/ never change, so the edges need to be told the
  # bytes did.
  statement {
    sid       = "InvalidateDataPaths"
    actions   = ["cloudfront:CreateInvalidation"]
    resources = [aws_cloudfront_distribution.site.arn]
  }

  # Exactly these two secrets, by ARN. Both are shared with zen-predict-infra;
  # this role must not be able to enumerate or read anything else in the
  # account's Secrets Manager.
  statement {
    sid     = "ReadSourceCredentials"
    actions = ["secretsmanager:GetSecretValue"]
    resources = [
      data.aws_secretsmanager_secret.coros.arn,
      data.aws_secretsmanager_secret.nightscout.arn,
    ]
  }
}

resource "aws_iam_role_policy" "refresh" {
  name   = "${local.name}-refresh"
  role   = aws_iam_role.refresh.id
  policy = data.aws_iam_policy_document.refresh.json
}

# ---------------------------------------------------------------------------
# EventBridge Scheduler needs its own role to invoke the function (unlike a
# classic EventBridge rule, which uses a resource policy on the Lambda).
# ---------------------------------------------------------------------------

data "aws_iam_policy_document" "assume_scheduler" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["scheduler.amazonaws.com"]
    }

    # Without this, any account could name this role as a scheduler target.
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
}

resource "aws_iam_role" "scheduler" {
  name               = "${local.name}-scheduler-role"
  assume_role_policy = data.aws_iam_policy_document.assume_scheduler.json

  tags = {
    Name = "${local.name}-scheduler-role"
  }
}

data "aws_iam_policy_document" "scheduler_invoke" {
  statement {
    sid       = "InvokeRefresh"
    actions   = ["lambda:InvokeFunction"]
    resources = [aws_lambda_function.refresh.arn]
  }
}

resource "aws_iam_role_policy" "scheduler_invoke" {
  name   = "${local.name}-scheduler-invoke"
  role   = aws_iam_role.scheduler.id
  policy = data.aws_iam_policy_document.scheduler_invoke.json
}
