/**
 * COROS Training Hub client — the minimum needed to discover new runs and pull
 * their FIT files. Ported from the Python client in zen-predict-infra
 * (lambdas/shared/coros.py), which is itself vendored from TypeOneZen.
 *
 * No HTTP dependency: Node 22's global fetch and node:crypto cover everything,
 * which keeps the Lambda bundle to one file.
 *
 * Hard-won details this port must not lose:
 *
 *  - The password is sent as a lowercase hex MD5 digest. Not a hash we chose —
 *    it is the API contract.
 *  - The token goes in an `accesstoken` header (lowercase; the API is
 *    case-sensitive here in practice).
 *  - The FIT download endpoint MUST be called with GET. It used to accept POST;
 *    POST now returns result 1001 every time, even from a completely idle
 *    client, so a POST-based port looks exactly like permanent rate limiting.
 *  - result "1001" is COROS throttling. There is no Retry-After and no way to
 *    ask how long: the only correct response is to stop asking.
 */

import { createHash } from 'node:crypto';

const BASE_URL = 'https://teamapi.coros.com';
const OK = '0000';
/** COROS's generic "Service exceptions" code — in practice, rate limiting. */
export const RATE_LIMITED = '1001';
const PAGE_SIZE = 50;

/** sportType codes this site cares about. Everything else is not a run. */
export const RUN_SPORT_TYPES = new Set([100, 102]); // 100 = running, 102 = trail running

export interface CorosActivity {
  labelId: string;
  sportType: number;
  /** YYYYMMDD as an integer, as COROS returns it. */
  date?: number;
  name?: string;
}

interface CorosEnvelope<T> {
  result?: string;
  message?: string;
  data?: T;
}

/** Thrown when COROS answers 1001, so callers can back off instead of retrying. */
export class CorosRateLimited extends Error {
  constructor(what: string) {
    super(`COROS rate-limited (result ${RATE_LIMITED}) on ${what}`);
    this.name = 'CorosRateLimited';
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function corosJson<T>(url: string, init: RequestInit, what: string): Promise<CorosEnvelope<T>> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`COROS ${what}: HTTP ${res.status} ${res.statusText}`);
  const body = (await res.json()) as CorosEnvelope<T>;
  if (body.result === RATE_LIMITED) throw new CorosRateLimited(what);
  return body;
}

/** Authenticate and return an access token. */
export async function login(email: string, password: string): Promise<string> {
  const pwd = createHash('md5').update(password, 'utf8').digest('hex');
  const body = await corosJson<{ accessToken?: string }>(
    `${BASE_URL}/account/login`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account: email, accountType: 2, pwd }),
    },
    'login',
  );
  // Never echo body.message: a failed login can quote the account back at us,
  // and this string ends up in CloudWatch.
  if (body.result !== OK || !body.data?.accessToken) {
    throw new Error(`COROS login failed (result ${body.result ?? 'none'})`);
  }
  return body.data.accessToken;
}

/** One page of activities. `startDay`/`endDay` are YYYYMMDD strings. */
async function getActivities(
  token: string,
  startDay: string,
  endDay: string,
  page: number,
): Promise<CorosActivity[]> {
  const params = new URLSearchParams({
    startDay,
    endDay,
    pageNumber: String(page),
    size: String(PAGE_SIZE),
    modeList: '',
  });
  const body = await corosJson<{ dataList?: CorosActivity[] }>(
    `${BASE_URL}/activity/query?${params}`,
    { headers: { accesstoken: token } },
    `activity/query page ${page}`,
  );
  if (body.result !== OK || !body.data) return [];
  return body.data.dataList ?? [];
}

/** Every activity in the date range, paginated. */
export async function getAllActivities(
  token: string,
  startDay: string,
  endDay: string,
): Promise<CorosActivity[]> {
  const all: CorosActivity[] = [];
  for (let page = 1; ; page++) {
    const batch = await getActivities(token, startDay, endDay, page);
    if (batch.length === 0) break;
    all.push(...batch);
    if (batch.length < PAGE_SIZE) break;
  }
  return all;
}

/**
 * Download one activity's FIT bytes. Two hops: ask COROS for a (signed,
 * short-lived) file URL, then fetch it.
 *
 * Returns null when COROS declines for a reason that isn't throttling — a
 * missing fileUrl usually means the activity has no recorded file, which costs
 * us that run and nothing else. Throttling throws, because continuing would
 * just burn the rest of the budget.
 */
export async function downloadFit(
  token: string,
  labelId: string,
  sportType: number,
): Promise<Uint8Array | null> {
  const params = new URLSearchParams({ labelId, sportType: String(sportType), fileType: '4' });
  const body = await corosJson<{ fileUrl?: string }>(
    // GET, not POST. See the header comment — this is the whole ballgame.
    `${BASE_URL}/activity/detail/download?${params}`,
    { headers: { accesstoken: token } },
    `FIT download ${labelId}`,
  );
  if (body.result !== OK || !body.data?.fileUrl) {
    console.warn(`  ! FIT download refused for ${labelId}: result=${body.result ?? 'none'}`);
    return null;
  }
  const fileRes = await fetch(body.data.fileUrl, { signal: AbortSignal.timeout(60_000) });
  // Deliberately not interpolating the URL into this message: it is pre-signed,
  // and the message is logged.
  if (!fileRes.ok) throw new Error(`FIT download for ${labelId} failed: HTTP ${fileRes.status}`);
  return new Uint8Array(await fileRes.arrayBuffer());
}

/** A Date as the YYYYMMDD string the activity query wants (UTC). */
export const yyyymmdd = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, '');
