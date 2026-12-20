// api/_cronSync.js — the cron-job.org schedule sync, split out of api/cron.js.
// ============================================================================
// Pure HTTP: no Firestore, no Firebase Admin. Imported by api/cron.js for its
// 'sync-cron-schedule' action. The leading underscore keeps Vercel from routing
// it, so it does not count against the Hobby-plan function cap.
// ============================================================================

// ── Cron-job.org schedule sync ─────────────────────────────────────────
// Pushes a schedule change from the commish panel (SeasonSettingsPanel) to the
// matching cron-job.org job, so the actual ping time tracks the in-app gate.
// Browser-initiated with no CRON_SECRET, so 'sync-cron-schedule' is exempted in
// NO_AUTH_ACTIONS (same posture as notify-results / pgat-stats).
//
// Payload shapes (from the panel):
//   weekly:   { jobType: 'waivers' | 'results' | 'lineup-reminder', day, hour, minute }
//   interval: { jobType: 'lead-watch', minuteInterval }
// The 'results' job expands to a same-day RETRY WINDOW (every 30 min from
// the set time to 10pm ET) so a weather-delayed finish still auto-processes.
//
// `day` uses JS getDay() convention (0=Sunday .. 6=Saturday) — identical to the
// cron handler's gate (et.getDay()) AND to cron-job.org's wdays convention, so
// it maps straight through with no remapping.
import { fetchT } from './_fetch.js';

const CRONJOB_API_BASE = 'https://api.cron-job.org';
const CRON_SYNC_TZ     = 'America/New_York';
const CRON_JOB_ID_ENV  = {
  'waivers':         'CRONJOB_WAIVERS_JOB_ID',
  'results':         'CRONJOB_RESULTS_JOB_ID',
  'lineup-reminder': 'CRONJOB_LINEUP_REMINDER_JOB_ID',
  'lead-watch':      'CRONJOB_LEAD_WATCH_JOB_ID',
  'owgr-rankings':   'CRONJOB_OWGR_JOB_ID',
  'field-check':     'CRONJOB_FIELD_CHECK_JOB_ID',
};

export async function handleSyncCronSchedule(req, res) {
  const body    = req.body || {};
  const jobType = body.jobType;
  const apiKey  = process.env.CRONJOB_API_KEY;

  if (!apiKey) {
    return res.status(500).json({
      error: 'Sync not configured',
      hint:  'Set CRONJOB_API_KEY in Vercel → Settings → Environment Variables',
    });
  }

  const envName = CRON_JOB_ID_ENV[jobType];
  if (!envName) {
    return res.status(400).json({
      error: `Unknown jobType "${jobType}"`,
      hint:  'Expected waivers, results, lineup-reminder, lead-watch, owgr-rankings, or field-check',
    });
  }

  const jobId = process.env[envName];
  if (!jobId) {
    return res.status(500).json({
      error: `Missing job ID for "${jobType}"`,
      hint:  `Set ${envName} in Vercel env vars`,
    });
  }

  // Build the cron-job.org schedule object.
  let schedule;
  if (jobType === 'lead-watch') {
    const n = Number(body.minuteInterval);
    if (!Number.isInteger(n) || n < 1 || n > 60) {
      return res.status(400).json({ error: 'Invalid minuteInterval (expected 1-60)' });
    }
    const minutes = [];
    for (let m = 0; m < 60; m += n) minutes.push(m);
    schedule = {
      timezone: CRON_SYNC_TZ, expiresAt: 0,
      hours: [-1], mdays: [-1], minutes, months: [-1], wdays: [-1],
    };
  } else {
    const day    = Number(body.day);
    const hour   = Number(body.hour);
    const minute = Number(body.minute);
    const valid =
      Number.isInteger(day)    && day    >= 0 && day    <= 6 &&
      Number.isInteger(hour)   && hour   >= 0 && hour   <= 23 &&
      Number.isInteger(minute) && minute >= 0 && minute <= 59;
    if (!valid) {
      return res.status(400).json({ error: 'Invalid day/hour/minute' });
    }
    if (jobType === 'results') {
      // Results may not be final at the scheduled time (e.g. a weather-delayed
      // Monday finish), so fire on a RETRY WINDOW: every 30 min from the
      // configured time through 10pm ET on the same weekday. The handler's
      // idempotency guard (last_auto_results) still ensures it processes
      // exactly once — on the first ping where results have actually posted.
      const endHour = 22;
      const hours = [];
      for (let h = hour; h <= Math.max(hour, endHour); h++) hours.push(h);
      const minutes = [...new Set([minute, (minute + 30) % 60])].sort((a, b) => a - b);
      schedule = {
        timezone: CRON_SYNC_TZ, expiresAt: 0,
        hours, mdays: [-1], minutes, months: [-1], wdays: [day],
      };
    } else {
      schedule = {
        timezone: CRON_SYNC_TZ, expiresAt: 0,
        hours: [hour], mdays: [-1], minutes: [minute], months: [-1], wdays: [day],
      };
    }
  }

  // PATCH the job on cron-job.org. Body is a delta — only the schedule changes.
  let resp;
  try {
    resp = await fetchT(`${CRONJOB_API_BASE}/jobs/${jobId}`, {
      method: 'PATCH',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type':  'application/json',
      },
      body: JSON.stringify({ job: { schedule } }),
    }, 10000);
  } catch (err) {
    return res.status(502).json({ error: `Could not reach cron-job.org: ${err.message}` });
  }

  if (!resp.ok) {
    const detail = await resp.text().catch(() => '');
    let hint = '';
    if      (resp.status === 401) hint = 'cron-job.org rejected the API key — regenerate it in cron-job.org → Settings and update CRONJOB_API_KEY';
    else if (resp.status === 403) hint = 'API key is IP-restricted in cron-job.org — remove the restriction or allowlist Vercel egress';
    else if (resp.status === 404) hint = `cron-job.org has no job #${jobId} — check ${envName}`;
    else if (resp.status === 429) hint = 'cron-job.org daily/rate limit hit — try again shortly';
    return res.status(502).json({ error: `cron-job.org returned ${resp.status}`, detail: detail.slice(0, 200), hint });
  }

  return res.json({ status: 'synced', jobType, jobId: String(jobId) });
}
