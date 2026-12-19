import { supabaseAdmin } from './admin-client'
import { loadAiConfig } from './config'
import { buildConversationContext } from './context'
import { retrieveKnowledge } from './knowledge'
import { generateReply } from './generate'
import { buildSystemPrompt } from './defaults'
import { buildHandoffSummary } from './handoff'
import { logAiUsage } from './usage'
import { latestUserMessage } from './query'
import {
  engineSendText,
  loadAccountMetaCredentials,
} from '@/lib/flows/meta-send'
import { sendTypingIndicator } from '@/lib/whatsapp/meta-api'
import { PHONE_REPLY_QUIET_MS } from '@/lib/whatsapp/coexistence'
import { cleanSchedule, isWithinSchedule } from './schedule'
import { checkRateLimit, RATE_LIMITS } from '@/lib/rate-limit'
import {
  ATTENDANCE_CONFIRMED_TEXT,
  BOOKING_UNAVAILABLE_TEXT,
  FEEDBACK_THANKS_TEXT,
  recordFeedbackFromAi,
  withReviewLink,
  bookFromAi,
  confirmFromAi,
  bookingConfirmationText,
  buildAgendaPrompt,
  loadAgendaForAi,
  loadAgendaAwaitingAnswer,
  isClearYes,
  ANSWER_ONLY_PROMPT,
  parseBooking,
  type AgendaForAi,
} from '@/lib/agenda/ai-booking'
import { pickReviewMessage, renderReviewMessage } from '@/lib/agenda/slots'

/** Sent to the customer when the bot steps aside without a reply of its own. */
const HANDOFF_NOTICE_TEXT =
  'Vou passar a sua conversa para a equipe do consultório, que continua o atendimento por aqui assim que possível.'

interface DispatchArgs {
  /** Tenancy key — drives config, contact, and whatsapp_config lookups. */
  accountId: string
  conversationId: string
  contactId: string
  /** The account's WhatsApp config owner, used for the outbound send's
   *  audit columns (mirrors how the flow runner passes it through). */
  configOwnerUserId: string
  /** Meta's wamid of the customer message we're replying to. When set,
   *  a typing indicator (which also marks it read) is shown while the
   *  reply is generated. Optional so older callers keep working. */
  inboundMessageId?: string
  /** The customer's text. Lets a plain "sim" to a reminder be read
   *  without the AI. Optional so older callers keep working. */
  inboundText?: string
}

/**
 * AI auto-reply for a freshly-arrived inbound message.
 *
 * Invoked from the WhatsApp webhook's `after()` block, only when no
 * deterministic flow consumed the message (flows win). Mirrors the flow
 * runner's contract: it owns its try/catch and NEVER throws — a failing
 * or slow LLM call must not affect the webhook's 200 to Meta.
 *
 * Eligibility gates (any → silent no-op):
 *   - AI off / auto-reply disabled for the account
 *   - a human agent is assigned (they own the thread)
 *   - auto-reply was disabled for this conversation (prior handoff)
 *   - the per-conversation reply cap is reached
 *   - there's nothing to reply to
 *
 * The 24h WhatsApp session window is inherently open here — we're
 * reacting to a customer message that just landed — so no separate
 * window check is needed.
 */
export async function dispatchInboundToAiReply(
  args: DispatchArgs,
): Promise<void> {
  const {
    accountId,
    conversationId,
    contactId,
    configOwnerUserId,
    inboundMessageId,
    inboundText,
  } = args

  try {
    const db = supabaseAdmin()

    // Null when the assistant is off or not set up. The Agenda's
    // reminder can still be confirmed below, without the AI.
    const config = await loadAiConfig(db, accountId)

    // `general` = the bot may talk about anything. When it is closed —
    // auto-reply off, outside its hours, a person owns the thread, the
    // reply cap is spent — the bot still reads ONE thing: the patient's
    // answer to a message the Agenda sent (reminder, post-visit
    // question). Those are switched on and off in the Agenda.
    //
    // Optional days and hours for the bot. A missing column (migration
    // 070 not run) or any error reads as "no schedule".
    const { data: scheduleRow } = await db
      .from('ai_configs')
      .select('auto_reply_schedule')
      .eq('account_id', accountId)
      .maybeSingle()
    let general =
      !!config &&
      config.autoReplyEnabled &&
      isWithinSchedule(cleanSchedule(scheduleRow?.auto_reply_schedule))

    // With the general assistant off by configuration, a plain "sim"
    // to a reminder is settled here, before the gates below: they
    // exist to keep the LLM out of the way, not the Agenda.
    if (!general && inboundText && isClearYes(inboundText)) {
      const waiting = await loadAgendaAwaitingAnswer(db, accountId, contactId)
      if (waiting && (await confirmPlainYes(db, args, waiting))) return
    }

    // Deterministic, user-configured responders win over the LLM — the
    // caller already excludes messages a Flow consumed. Message-level
    // automations (`new_message_received` / `keyword_match`) are
    // dispatched independently for this same inbound and may send their
    // own reply, so if the account has any active one we stand down to
    // avoid double-texting the customer. (Relationship triggers like
    // `first_inbound_message` don't count — they're not per-message
    // auto-responders.)
    const { data: autoResponders } = await db
      .from('automations')
      .select('id')
      .eq('account_id', accountId)
      .eq('is_active', true)
      .in('trigger_type', ['new_message_received', 'keyword_match'])
      .limit(1)
    if (autoResponders && autoResponders.length > 0) return

    const { data: conv, error: convErr } = await db
      .from('conversations')
      .select('assigned_agent_id, ai_autoreply_disabled, ai_reply_count')
      .eq('id', conversationId)
      .maybeSingle()
    if (convErr || !conv) return
    if (conv.assigned_agent_id) general = false // a human owns this thread
    if (conv.ai_autoreply_disabled) general = false // handed off / turned off here
    // Someone is answering this chat from the phone (coexistence): two
    // voices in one conversation confuse the patient, so stay quiet
    // for a while. The column is from migration 066; without it the
    // query errors and `count` is null, i.e. nobody on the phone.
    if (await answeredFromPhoneRecently(db, conversationId)) return
    // Cheap early-out; the authoritative cap check is the atomic claim
    // below (this read can race a concurrent inbound).
    if (config && conv.ai_reply_count >= config.autoReplyMaxPerConversation) general = false

    let agenda: AgendaForAi | null = null
    if (!general) {
      agenda = await loadAgendaAwaitingAnswer(db, accountId, contactId)
      if (!agenda) return
      // A plain "sim" to a reminder needs no AI: record it and thank
      // the patient. This keeps confirmations working whatever the
      // assistant's state, model or instructions.
      if (await confirmPlainYes(db, args, agenda)) return
    }
    if (!config) return

    const messages = await buildConversationContext(db, conversationId)
    if (messages.length === 0) return

    // Account-wide throttle on the shared BYO key. The per-conversation
    // cap bounds one thread; this bounds a burst across many threads (a
    // marketing blast landing 200 replies at once) so we never run the
    // owner's key past the provider's rate limit. Over the limit → skip
    // the auto-reply; the inbound still sits in the inbox for a human.
    const acctLimit = checkRateLimit(
      `ai-autoreply:${accountId}`,
      RATE_LIMITS.aiAutoReplyAccount,
    )
    if (!acctLimit.success) {
      console.warn(
        `[ai auto-reply] account ${accountId} hit the per-account rate limit — skipping this inbound.`,
      )
      return
    }

    // Every gate has passed — we're committed to attempting a reply, so
    // show the customer "typing…" (and mark their message read) while the
    // retrieval + LLM round trips run. Meta clears the indicator after
    // 25 s or when our reply lands, whichever is first, so there's
    // nothing to undo on the handoff / no-text path. Strictly
    // best-effort: a failed indicator must never cost us the reply.
    // Not in answer-only mode: there the bot often stays silent, and
    // the indicator would also mark the message as read for the team.
    if (general && inboundMessageId) {
      await showTypingIndicator(db, accountId, inboundMessageId)
    }

    // Ground the reply in the account's knowledge base (best-effort).
    const knowledge = general
      ? await retrieveKnowledge(db, accountId, config, latestUserMessage(messages))
      : []

    // Agenda: when the account lets the bot book, show it the free
    // slots. Best-effort — a failing agenda lookup (e.g. migration 061
    // not applied yet) must not cost the customer their reply.
    if (general) {
      try {
        agenda = await loadAgendaForAi(db, accountId, contactId)
      } catch (err) {
        console.warn('[ai auto-reply] agenda lookup failed (continuing):', err)
      }
    }

    const systemPrompt = buildSystemPrompt({
      userPrompt: config.systemPrompt,
      mode: 'auto_reply',
      knowledge,
      extraSections: agenda
        ? [buildAgendaPrompt(agenda), ...(general ? [] : [ANSWER_ONLY_PROMPT])]
        : undefined,
    })

    const generated = await generateReply({
      config,
      systemPrompt,
      messages,
    })
    const { handoff, usage } = generated
    // Always strip the booking marker — even with the agenda off, a
    // model that emits one must never leak it to the customer.
    const parsed = parseBooking(generated.text)
    // Answer-only mode never books.
    const booking = general ? parsed.booking : null
    let text = parsed.text
    // A reply that was nothing but the marker still has something to
    // say once the booking is recorded below.
    const confirming = parsed.confirm && !!agenda?.pendingConfirmation
    const feedback = agenda?.pendingFeedback ? parsed.feedback : null
    const bookingOnly =
      !text && !!agenda && (!!booking || confirming || feedback === 'positive')

    // Record token spend on the account's BYO key. Fire-and-forget so it
    // never adds latency to the customer-facing send: `logAiUsage`
    // swallows its own errors, so the floating promise can't reject.
    // Logged regardless of handoff — the provider call happened either
    // way.
    void logAiUsage(db, {
      accountId,
      conversationId,
      mode: 'auto_reply',
      provider: config.provider,
      model: config.model,
      usage,
    })

    // Answer-only mode: anything that is not that answer is left for
    // the person attending — no reply, no handoff, nothing changes.
    if (!general && !confirming && !feedback) return

    // A complaint is recorded before the handoff below, so the team
    // sees it on the appointment even though the bot steps aside.
    if (feedback === 'negative' && agenda?.pendingFeedback) {
      await recordFeedbackFromAi(db, accountId, agenda.pendingFeedback.id, 'negative')
    }

    if (handoff || feedback === 'negative' || (!text && !bookingOnly)) {
      // The model can't (or shouldn't) answer — stop auto-replying on
      // this thread and hand it to a human. We (a) pause the bot here
      // (sticky until re-enabled), (b) route the conversation to the
      // configured handoff agent — null leaves it in the shared queue —
      // and (c) leave a short internal note so whoever picks it up has
      // context. Assigning fires the `on_conversation_assigned` trigger,
      // which notifies the agent.
      const summary = buildHandoffSummary({
        messages,
        replyCount: conv.ai_reply_count ?? 0,
      })
      await db
        .from('conversations')
        .update({ ai_autoreply_disabled: true, ai_handoff_summary: summary })
        .eq('id', conversationId)
      // Only set the assignee when a target is configured AND the thread
      // isn't already owned — never stomp an existing human assignment.
      if (config.handoffAgentId) {
        await db
          .from('conversations')
          .update({ assigned_agent_id: config.handoffAgentId })
          .eq('id', conversationId)
          .is('assigned_agent_id', null)
      }
      // Tell the customer a person is taking over — a silent handoff
      // reads as the clinic ignoring them. Best-effort: the handoff
      // itself is already recorded above.
      try {
        await engineSendText({
          accountId,
          userId: configOwnerUserId,
          conversationId,
          contactId,
          text: (handoff || feedback === 'negative') && text ? text : HANDOFF_NOTICE_TEXT,
          aiGenerated: true,
        })
      } catch (err) {
        console.warn('[ai auto-reply] handoff notice failed:', err)
      }
      return
    }

    if (
      inboundMessageId &&
      (await hasNewerInbound(db, conversationId, inboundMessageId))
    ) {
      return
    }

    // Atomically claim a reply slot: the cap check + increment happen in
    // one UPDATE, so concurrent inbounds can never overshoot the cap. If
    // another inbound just took the last slot, `claimed` is false and we
    // skip the send. (We consume a slot slightly before the send lands —
    // fail-safe: under-reply rather than over-reply.)
    // The cap bounds the general assistant; a thank-you for a
    // confirmation or a review is outside it.
    const { data: claimed, error: claimErr } = general
      ? await db.rpc('claim_ai_reply_slot', {
          conversation_id: conversationId,
          max_replies: config.autoReplyMaxPerConversation,
        })
      : { data: true, error: null }
    if (claimErr) {
      // A real error here (vs. losing the cap race) is almost always a
      // deploy issue — e.g. `claim_ai_reply_slot` not EXECUTE-able by the
      // service role, or the migration not applied. Log it loudly: a
      // silent return makes "auto-reply never fires" undiagnosable.
      console.error('[ai auto-reply] claim_ai_reply_slot failed:', claimErr)
      return
    }
    if (claimed !== true) return

    // Record the appointment the bot proposed, now that we know this
    // reply is the one going out. The server re-validates the slot; on
    // a miss the customer hears that instead of a false confirmation.
    let reviewInvite = ''
    if (confirming && agenda?.pendingConfirmation) {
      await confirmFromAi(db, accountId, agenda.pendingConfirmation.id)
      if (!text && !booking) text = ATTENDANCE_CONFIRMED_TEXT
    }
    if (feedback === 'positive' && agenda?.pendingFeedback) {
      await recordFeedbackFromAi(db, accountId, agenda.pendingFeedback.id, 'positive')
      const ownInvite = pickReviewMessage(agenda.settings.reviewMessages)
      if (ownInvite) {
        // The clinic wrote the invitation: it goes out as its own
        // message, word for word, after the thanks.
        reviewInvite = renderReviewMessage(
          ownInvite,
          agenda.settings.reviewLink,
          agenda.pendingFeedback.patientName ?? '',
        )
        text = text || FEEDBACK_THANKS_TEXT
      } else {
        text = withReviewLink(text || FEEDBACK_THANKS_TEXT, agenda.settings.reviewLink)
      }
    }
    if (booking && agenda) {
      const outcome = await bookFromAi(db, {
        agenda,
        request: booking,
        accountId,
        userId: configOwnerUserId,
        contactId,
        conversationId,
      })
      if (outcome.ok) {
        if (!text) text = bookingConfirmationText(outcome)
      } else {
        text = BOOKING_UNAVAILABLE_TEXT
      }
    }

    await engineSendText({
      accountId,
      userId: configOwnerUserId,
      conversationId,
      contactId,
      text,
      aiGenerated: true,
    })
    if (reviewInvite) {
      await engineSendText({
        accountId,
        userId: configOwnerUserId,
        conversationId,
        contactId,
        text: reviewInvite,
        aiGenerated: true,
      })
    }
  } catch (err) {
    console.error('[ai auto-reply] dispatch failed:', err)
  }
}

/** Record a plain "sim" to a reminder and thank the patient. False
 *  when there is no reminder waiting or the text is not a plain yes. */
async function confirmPlainYes(
  db: ReturnType<typeof supabaseAdmin>,
  args: DispatchArgs,
  agenda: AgendaForAi,
): Promise<boolean> {
  if (!agenda.pendingConfirmation || !args.inboundText || !isClearYes(args.inboundText)) {
    return false
  }
  await confirmFromAi(db, args.accountId, agenda.pendingConfirmation.id)
  await engineSendText({
    accountId: args.accountId,
    userId: args.configOwnerUserId,
    conversationId: args.conversationId,
    contactId: args.contactId,
    text: ATTENDANCE_CONFIRMED_TEXT,
    aiGenerated: true,
  })
  return true
}

/** True when someone typed a reply to this chat on the phone within
 *  the quiet window. Any failure reads as "no": this check must never
 *  be the reason a patient goes unanswered. */
async function answeredFromPhoneRecently(
  db: ReturnType<typeof supabaseAdmin>,
  conversationId: string,
): Promise<boolean> {
  try {
    const { count } = await db
      .from('messages')
      .select('id', { count: 'exact', head: true })
      .eq('conversation_id', conversationId)
      .eq('source', 'phone_app')
      .gt('created_at', new Date(Date.now() - PHONE_REPLY_QUIET_MS).toISOString())
    return typeof count === 'number' && count > 0
  } catch {
    return false
  }
}

async function hasNewerInbound(
  db: ReturnType<typeof supabaseAdmin>,
  conversationId: string,
  inboundMessageId: string,
): Promise<boolean> {
  const { data, error } = await db
    .from('messages')
    .select('message_id')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'customer')
    .order('created_at', { ascending: false })
    .limit(1)
  if (error || !data || data.length === 0) return false
  return data[0].message_id !== inboundMessageId
}

/**
 * Best-effort "typing…" for the inbound we're about to answer. Swallows
 * every failure (no WhatsApp config, bad token, Meta 4xx) with a warning
 * — the indicator is cosmetic, the reply is not.
 */
async function showTypingIndicator(
  db: ReturnType<typeof supabaseAdmin>,
  accountId: string,
  inboundMessageId: string,
): Promise<void> {
  try {
    const { phoneNumberId, accessToken } = await loadAccountMetaCredentials(
      db,
      accountId,
    )
    await sendTypingIndicator({
      phoneNumberId,
      accessToken,
      messageId: inboundMessageId,
    })
  } catch (err) {
    console.warn('[ai auto-reply] typing indicator failed (continuing):', err)
  }
}
