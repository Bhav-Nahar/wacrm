import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { handOffConversationToHuman } from '@/lib/flows/engine'
import { resolveFallbackPolicy } from '@/lib/flows/fallback'
import { engineSendText } from '@/lib/flows/meta-send'
import {
  checkRunTimeout,
  markRunTimedOut,
  type RunTimeoutCheck,
} from '@/lib/flows/timeout'

const TIMEOUT_SWEEP_PAGE_SIZE = 500
const TIMEOUT_SWEEP_MAX_PAGES = 20
const NUDGE_SCAN_PAGE_SIZE = 500

type AdminClient = ReturnType<typeof supabaseAdmin>
type Joined<T> = T | T[] | null

interface ConversationOwner {
  status: string
  assigned_agent_id: string | null
}

interface ActiveRunRow {
  id: string
  user_id: string
  account_id: string
  contact_id: string | null
  conversation_id: string | null
  current_node_key: string | null
  last_advanced_at: string
  flows: Joined<{ fallback_policy: unknown }>
  conversations: Joined<ConversationOwner>
}

function one<T>(joined: Joined<T> | undefined): T | null {
  return (Array.isArray(joined) ? joined[0] : joined) ?? null
}

interface TimedOutRunRow {
  id: string
  last_advanced_at: string
  fallback_policy: unknown
}

/**
 * Once a human owns the thread the bot must stay out of it. The run is
 * still `active` — the engine only advances on CUSTOMER messages, so an
 * agent hitting "Take over" and holding a full conversation leaves the run
 * exactly where it was. Without this the nudge fires 23h later and
 * interrupts the agent's own conversation, and the sweep then "hands off" a
 * thread that was handed off long ago.
 */
function humanOwns(conv: ConversationOwner | null): boolean {
  return Boolean(conv?.assigned_agent_id) || conv?.status === 'closed'
}

/**
 * One message after `nudge_hours` of silence, aimed at WhatsApp's 24-hour
 * customer service window: past 24h from the customer's last message a
 * free-form reply is refused and only a paid template gets through, so this
 * is the last free chance to recover the conversation.
 *
 * `last_advanced_at` is deliberately NOT touched — bumping it would push the
 * timeout out by a full cycle every nudge, and a customer who never answers
 * would never be swept.
 */
async function sendNudges(admin: AdminClient, now: Date): Promise<number> {
  let nudged = 0
  let afterId: string | null = null

  for (;;) {
    let query = admin
      .from('flow_runs')
      .select(
        'id, user_id, account_id, contact_id, conversation_id, current_node_key, last_advanced_at, flows ( fallback_policy ), conversations ( status, assigned_agent_id )',
      )
      .eq('status', 'active')
    if (afterId) query = query.gt('id', afterId)
    const { data, error } = await query
      .order('id')
      .limit(NUDGE_SCAN_PAGE_SIZE)
    if (error) {
      // The sweep must still run: an unswept run blocks new triggers.
      console.error('[flows-cron] nudge scan failed:', error.message)
      return nudged
    }

    const rows = (data ?? []) as unknown as ActiveRunRow[]
    for (const r of rows) {
      const rawPolicy = one(r.flows)?.fallback_policy ?? null
      const policy = resolveFallbackPolicy(rawPolicy)
      const { timedOut, ageHours } = checkRunTimeout(
        r.last_advanced_at,
        rawPolicy,
        now,
      )
      if (
        timedOut ||
        policy.nudge_hours <= 0 ||
        ageHours < policy.nudge_hours ||
        !r.conversation_id ||
        !r.contact_id ||
        humanOwns(one(r.conversations))
      ) {
        continue
      }

      // Idempotent by construction: the cron runs every few minutes, and a
      // customer sitting past 23h would otherwise be nudged on every pass.
      // `flow_run_events` has no 'nudge' value in its CHECK constraint, so
      // this rides on 'message_sent' with a payload marker rather than
      // needing a migration — it is, after all, a message sent.
      const { count: already } = await admin
        .from('flow_run_events')
        .select('id', { count: 'exact', head: true })
        .eq('flow_run_id', r.id)
        .eq('event_type', 'message_sent')
        .filter('payload->>kind', 'eq', 'nudge')
      if (already) continue

      try {
        await engineSendText({
          accountId: r.account_id,
          userId: r.user_id,
          conversationId: r.conversation_id,
          contactId: r.contact_id,
          text: policy.nudge_text,
        })
        await admin.from('flow_run_events').insert({
          flow_run_id: r.id,
          event_type: 'message_sent',
          node_key: r.current_node_key,
          payload: { kind: 'nudge', age_hours: Math.round(ageHours * 10) / 10 },
        })
        nudged += 1
      } catch (err) {
        // A failed nudge must not stop the sweep — the run still needs to
        // time out on schedule.
        console.error(
          '[flows-cron] nudge failed for run %s: %s',
          r.id,
          err instanceof Error ? err.message : err,
        )
      }
    }

    if (rows.length < NUDGE_SCAN_PAGE_SIZE) return nudged
    afterId = rows[rows.length - 1].id
  }
}

/**
 * Close one timed-out run. A customer who goes quiet mid-flow is a warm
 * lead, not litter: with `on_timeout: 'handoff'` the conversation is also
 * assigned and opened for a human, the same path a handoff node takes.
 * Returns false when a late inbound got to the run first.
 */
async function closeTimedOutRun(
  admin: AdminClient,
  row: TimedOutRunRow,
  check: RunTimeoutCheck,
  now: Date,
): Promise<boolean> {
  if (resolveFallbackPolicy(row.fallback_policy).on_timeout !== 'handoff') {
    return markRunTimedOut(admin, row.id, check, 'stale_sweep', now)
  }

  const { data } = await admin
    .from('flow_runs')
    .select('account_id, conversation_id, conversations ( status, assigned_agent_id )')
    .eq('id', row.id)
    .maybeSingle()
  const run = data as unknown as Pick<
    ActiveRunRow,
    'account_id' | 'conversation_id' | 'conversations'
  > | null
  if (!run?.conversation_id || humanOwns(one(run.conversations))) {
    return markRunTimedOut(admin, row.id, check, 'stale_sweep', now)
  }

  const { data: updated } = await admin
    .from('flow_runs')
    .update({
      status: 'handed_off',
      ended_at: now.toISOString(),
      end_reason: 'stale_sweep_handoff',
    })
    .eq('id', row.id)
    .eq('status', 'active')
    .select('id')
  if (!Array.isArray(updated) || updated.length === 0) return false

  // Only after the guarded update claimed the run — otherwise a late inbound
  // that legitimately advanced it would still get its conversation yanked
  // away underneath the running flow.
  await handOffConversationToHuman({
    db: admin,
    accountId: run.account_id,
    conversationId: run.conversation_id,
    note: 'The customer stopped replying part-way through the bot flow.',
  })
  await admin.from('flow_run_events').insert({
    flow_run_id: row.id,
    event_type: 'handoff',
    payload: {
      age_hours: Math.round(check.ageHours * 10) / 10,
      policy_hours: check.policyHours,
      reason: 'no_reply_handoff',
    },
  })
  return true
}

/**
 * Nudge, then sweep, abandoned active flow runs.
 *
 * Reads each active run's parent-flow `fallback_policy.on_timeout_hours`
 * to compute the staleness cutoff (default 24h), then marks any run
 * past its cutoff as `timed_out`. Writes a matching `flow_run_events`
 * row for the audit trail.
 *
 * Without this sweep, a customer who abandons a flow mid-conversation
 * keeps a row in `idx_one_active_run_per_contact` (the partial unique
 * index on `flow_runs WHERE status='active'`) forever — blocking any
 * new triggers for them. The cron is therefore not optional.
 *
 * Auth: re-uses `AUTOMATION_CRON_SECRET` so operators only have one
 * secret to provision. The two endpoints (`/api/automations/cron`
 * and this one) are independent operations; we keep them on separate
 * URLs so one failing doesn't block the other.
 *
 * Hosting: hit on a schedule (Vercel Cron / GitHub Actions / external
 * pinger). A 5-minute interval is more than enough for a 24h timeout
 * default; once per hour would also be acceptable for low-volume
 * tenants.
 */
export async function GET(request: Request) {
  const expected = process.env.AUTOMATION_CRON_SECRET
  if (!expected) {
    return NextResponse.json({ error: 'cron not configured' }, { status: 503 })
  }
  // Constant-time compare so an attacker who can hit the endpoint
  // can't recover the secret byte-by-byte from response-time deltas.
  // Length pre-check is required by timingSafeEqual (throws otherwise)
  // and leaks only the length itself, which isn't sensitive.
  const supplied = request.headers.get('x-cron-secret') ?? ''
  const suppliedBuf = Buffer.from(supplied)
  const expectedBuf = Buffer.from(expected)
  if (
    suppliedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(suppliedBuf, expectedBuf)
  ) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const admin = supabaseAdmin()
  const now = new Date()

  const nudged = await sendNudges(admin, now)

  let swept = 0
  for (let page = 0; page < TIMEOUT_SWEEP_MAX_PAGES; page += 1) {
    const { data: runs, error } = await admin.rpc('list_timed_out_flow_runs', {
      p_now: now.toISOString(),
      p_limit: TIMEOUT_SWEEP_PAGE_SIZE,
    })
    if (error) {
      console.error('[flows-cron] timed-out run scan failed:', error.message)
      return NextResponse.json({ error: error.message, swept, nudged }, { status: 500 })
    }

    const rows = (runs ?? []) as TimedOutRunRow[]
    let sweptThisPage = 0
    for (const r of rows) {
      const check = checkRunTimeout(r.last_advanced_at, r.fallback_policy, now)
      if (!check.timedOut) continue
      if (await closeTimedOutRun(admin, r, check, now)) {
        sweptThisPage += 1
      }
    }
    swept += sweptThisPage

    if (rows.length < TIMEOUT_SWEEP_PAGE_SIZE || sweptThisPage === 0) break
  }

  return NextResponse.json({ swept, nudged })
}
