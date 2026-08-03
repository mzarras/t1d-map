# -----------------------------------------------------------------------------
# The daily trigger.
#
# EventBridge Scheduler rather than a classic rule: one resource instead of
# rule + target + lambda permission, a real time zone (so the run stays put
# across DST rather than drifting an hour twice a year), and a per-schedule
# retry policy.
#
# Timing: mid-morning UTC is early morning US Eastern, which is after the
# overnight CGM readings have landed and after a morning run has synced from the
# watch, but before anyone is likely to look at the map.
# -----------------------------------------------------------------------------

resource "aws_scheduler_schedule" "refresh" {
  name                         = "${local.name}-refresh"
  description                  = "Daily rebuild of the ${var.domain} map data"
  schedule_expression          = var.refresh_schedule
  schedule_expression_timezone = var.refresh_timezone
  state                        = var.refresh_enabled ? "ENABLED" : "DISABLED"

  # The job is a daily batch, not a deadline. A wide window lets AWS spread the
  # load, and nothing downstream cares whether it lands at 10:00 or 10:14.
  flexible_time_window {
    mode                      = "FLEXIBLE"
    maximum_window_in_minutes = 15
  }

  target {
    arn      = aws_lambda_function.refresh.arn
    role_arn = aws_iam_role.scheduler.arn

    # Matches the Lambda's own maximum_retry_attempts = 0 (see lambda.tf): a
    # failed run waits for tomorrow rather than immediately re-entering the
    # COROS download loop.
    retry_policy {
      maximum_retry_attempts = 0
    }
  }
}
