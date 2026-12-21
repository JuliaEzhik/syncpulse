/**
 * SyncPulse — Unified AI-to-Jira Daily Reconciliation Inbox.
 *
 * This entrypoint wires together:
 * 1. The 4 core Forge MCP & Rovo Agent actions:
 *    - `getActiveTicketsAction`    (`get-active-tickets`)
 *    - `saveProposedUpdateAction`  (`save-proposed-update`)
 *    - `listPendingUpdatesAction`  (`list-pending-updates`)
 *    - `applyUpdateAction`         (`apply-update`)
 * 2. The hourly `scheduledTrigger` (`reminderTrigger`) that sets the daily
 *    review reminder banner in KVS, sends a desktop/phone push with an
 *    Open Daily Sync button, and optionally posts to a Slack/Teams webhook.
 * 3. The Jira Project Page UI Kit Resolver (`handler`) supporting approval,
 *    dismissal, approve-all, quiet ticket quick updates, reminder settings,
 *    Data Engineer demo seeding, and live AI chat summary matching.
 */
import Resolver from '@forge/resolver';
import {
  addIssueComment,
  createProjectTask,
  fetchActiveTickets,
  fetchIssueDetails,
  normalizeOptionalProjectKey,
  sanitizeIssueKey,
  sanitizeProjectKey,
  transitionIssueStatus,
} from './lib/jira';
import {
  ALLOWED_ACTIONS,
  clearDemoUpdatesForDate,
  deleteProposalRecord,
  findUpdateById,
  getCurrentHour,
  getCurrentWeekday,
  getDateKey,
  normalizeReminderDays,
  ensureReminderPushSettings,
  getReminderBannerRecord,
  getReminderSettingsRecord,
  listReminderProjects,
  listUpdatesForDate,
  saveProposedUpdateRecord,
  saveReminderSettingsRecord,
  setReminderBannerRecord,
  updateProposalRecord,
} from './lib/storage';
import {
  buildReminderMessage,
  getNtfySubscribeUrl,
  sendNtfyPush,
  sendWebhookReminder,
} from './lib/reminderPush';
import {
  buildDataEngineerDemoProposals,
  classifyProposedAction,
  extractCommitUrl,
  extractSummaryBullets,
  formatBulletSummary,
  isSupportingDetailChunk,
  parseChatSummaryToProposals,
  pickBestUntrackedTitle,
  pickStrongerAction,
} from './lib/matcher';

const SOURCE_LABELS = {
  copilot: 'Microsoft Copilot',
  cursor: 'Cursor',
  claude: 'Claude',
  manual: 'Manual Sync',
  other: 'Other AI',
};

/**
 * Shared work-session sync pipeline used by BOTH:
 * - Primary MCP & Rovo action: `sync_work_session`
 * - Jira UI "Paste AI Chat Summary" box (`parseChatSummary` resolver)
 *
 * Fetches active sprint/backlog tickets, splits `workSummary` into individual
 * work items, runs our server-side ticket matcher + strict Done guardrail,
 * saves each proposal to Forge KVS without mutating Jira, and returns a concise
 * summary for the AI assistant or UI.
 */
async function syncWorkSession(
  { projectKey = null, workSummary, sourceTool = 'other', commitUrl = null, date = null },
  { allowAppFallback = false, autoDetectProject = false } = {}
) {
  const requestedProject = autoDetectProject
    ? normalizeOptionalProjectKey(projectKey)
    : sanitizeProjectKey(projectKey);
  const rawSummary = String(workSummary || '').trim();
  if (!rawSummary) {
    throw new Error('workSummary is required (plain text or bullet points of today\'s work).');
  }

  const normalizedSource = ['copilot', 'cursor', 'claude', 'manual', 'other'].includes(
    String(sourceTool || '').trim().toLowerCase()
  )
    ? String(sourceTool).trim().toLowerCase()
    : 'other';

  const dateKey = getDateKey(date);
  const ticketsResult = await fetchActiveTickets(requestedProject, {
    allowAppFallback,
    fallbackToAllProjects: autoDetectProject,
  });

  const proposals = parseChatSummaryToProposals(
    rawSummary,
    ticketsResult.tickets,
    normalizedSource,
    ticketsResult.projectKey || '',
    commitUrl
  );

  // Determine a safe fallback projectKey for untracked work items when projectKey was omitted/guessed
  const matchedProjectFromBatch =
    proposals.find((p) => p.projectKey)?.projectKey || null;
  const myRecentTicketProject =
    ticketsResult.tickets.find((t) => t.isAssignedToCurrentUser)?.projectKey || null;
  const fallbackProjectKey =
    ticketsResult.projectKey ||
    matchedProjectFromBatch ||
    myRecentTicketProject ||
    ticketsResult.tickets[0]?.projectKey ||
    ticketsResult.availableProjects?.[0]?.key ||
    null;

  if (!fallbackProjectKey && proposals.some((p) => !p.projectKey)) {
    throw new Error(
      'Could not determine a Jira projectKey automatically. Please pass an existing Jira projectKey.'
    );
  }

  const created = [];
  const existingByProject = new Map();

  for (const proposal of proposals) {
    const resolvedProject = proposal.projectKey || fallbackProjectKey;
    if (!existingByProject.has(resolvedProject)) {
      const updatesToday = await listUpdatesForDate(dateKey, resolvedProject);
      existingByProject.set(
        resolvedProject,
        updatesToday.filter((u) => u.status === 'pending' && !u.isDemo)
      );
    }
    const existingPending = existingByProject.get(resolvedProject);

    // Consolidate untracked work: keep AT MOST ONE pending `create_ticket` suggestion per
    // project/day with clean bullet points summarizing everything done outside existing tickets.
    if (proposal.proposedAction === 'create_ticket' || !proposal.matchedTicketKey) {
      // If a follow-up sync contains ONLY operational deploy/verification lines and there is
      // already a pending matched ticket today, fold those deploy notes into that ticket
      // instead of creating an unrelated New Task.
      const proposalBullets = extractSummaryBullets(
        proposal.proposedComment || proposal.evidenceQuote || ''
      );
      const isDeployOnlyUpdate =
        proposalBullets.length > 0 &&
        proposalBullets.every((line) => isSupportingDetailChunk(line));
      const existingMatchedPending = existingPending
        .filter((u) => u.proposedAction !== 'create_ticket' && Boolean(u.matchedTicketKey))
        .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));

      if (isDeployOnlyUpdate && existingMatchedPending.length > 0) {
        const target = existingMatchedPending[0];
        const mergedBullets = extractSummaryBullets(
          [target.proposedComment || '', proposal.proposedComment || ''].join('\n')
        );
        const mergedComment = formatBulletSummary(mergedBullets, 6) || target.proposedComment;
        const mergedAction = pickStrongerAction(
          target.proposedAction,
          classifyProposedAction(mergedBullets.join(' '), true)
        );
        const updated = await updateProposalRecord({
          ...target,
          sourceTool: proposal.sourceTool || target.sourceTool,
          proposedAction: mergedAction,
          proposedComment: mergedComment.slice(0, 1000),
          evidenceQuote: mergedBullets.join(' ').slice(0, 240) || target.evidenceQuote,
          commitUrl: proposal.commitUrl || target.commitUrl || null,
        });
        const remaining = existingPending.filter((u) => u.id !== target.id);
        remaining.push(updated);
        existingByProject.set(resolvedProject, remaining);
        created.push(updated);
        continue;
      }

      const existingUntracked = existingPending.filter(
        (u) => u.proposedAction === 'create_ticket' || !u.matchedTicketKey
      );

      if (existingUntracked.length > 0) {
        const primary = existingUntracked[0];
        const duplicates = existingUntracked.slice(1);

        const combinedSources = [
          ...existingUntracked.map((u) => u.proposedComment || u.evidenceQuote || ''),
          proposal.proposedComment || '',
        ];
        const mergedBullets = extractSummaryBullets(combinedSources.join('\n'));
        const mergedComment =
          formatBulletSummary(mergedBullets, 6) || proposal.proposedComment;
        const mergedTitle = pickBestUntrackedTitle(mergedBullets);
        const mergedCommitUrl =
          proposal.commitUrl ||
          existingUntracked.find((u) => u.commitUrl)?.commitUrl ||
          null;

        const updated = await updateProposalRecord({
          ...primary,
          projectKey: resolvedProject,
          sourceTool: proposal.sourceTool || primary.sourceTool,
          proposedTitle: mergedTitle,
          proposedComment: mergedComment.slice(0, 1000),
          evidenceQuote: mergedBullets.join(' ').slice(0, 240) || proposal.evidenceQuote,
          commitUrl: mergedCommitUrl,
        });

        for (const dup of duplicates) {
          await deleteProposalRecord(dup);
        }

        // Keep in-memory cache accurate if multiple proposals hit the same project
        const remaining = existingPending.filter(
          (u) => u.proposedAction !== 'create_ticket' && Boolean(u.matchedTicketKey)
        );
        remaining.push(updated);
        existingByProject.set(resolvedProject, remaining);

        created.push(updated);
        continue;
      }
    } else {
      // Consolidate duplicate pending cards for the SAME matched Jira ticket on the same day
      const existingSameTicket = existingPending.filter(
        (u) => u.matchedTicketKey && u.matchedTicketKey === proposal.matchedTicketKey
      );

      if (existingSameTicket.length > 0) {
        const primary = existingSameTicket[0];
        const duplicates = existingSameTicket.slice(1);
        const combinedBullets = extractSummaryBullets(
          [
            ...existingSameTicket.map((u) => u.proposedComment || ''),
            proposal.proposedComment || '',
          ].join('\n')
        );
        const mergedComment =
          formatBulletSummary(combinedBullets, 6) || proposal.proposedComment;
        const mergedAction = pickStrongerAction(
          primary.proposedAction,
          proposal.proposedAction
        );
        const mergedCommitUrl =
          proposal.commitUrl ||
          existingSameTicket.find((u) => u.commitUrl)?.commitUrl ||
          null;

        const updated = await updateProposalRecord({
          ...primary,
          projectKey: resolvedProject,
          sourceTool: proposal.sourceTool || primary.sourceTool,
          proposedAction: mergedAction,
          proposedComment: mergedComment.slice(0, 1000),
          evidenceQuote: combinedBullets.join(' ').slice(0, 240) || proposal.evidenceQuote,
          commitUrl: mergedCommitUrl,
          confidence:
            proposal.confidence === 'high' ? 'high' : primary.confidence,
        });

        for (const dup of duplicates) {
          await deleteProposalRecord(dup);
        }

        const remaining = existingPending.filter(
          (u) => u.matchedTicketKey !== proposal.matchedTicketKey
        );
        remaining.push(updated);
        existingByProject.set(resolvedProject, remaining);

        created.push(updated);
        continue;
      }
    }

    const saved = await saveProposedUpdateRecord({
      ...proposal,
      projectKey: resolvedProject,
      date: dateKey,
    });
    existingPending.push(saved);
    created.push(saved);
  }

  const projectKeys = Array.from(
    new Set(created.map((p) => p.projectKey).filter(Boolean))
  );
  const primaryProjectKey =
    projectKeys[0] || ticketsResult.projectKey || fallbackProjectKey;

  const matchedKeys = Array.from(
    new Set(created.map((p) => p.matchedTicketKey).filter(Boolean))
  );
  const untrackedCount = created.filter((p) => !p.matchedTicketKey).length;

  const matchedSummary =
    matchedKeys.length > 0
      ? `matched ${matchedKeys.join(', ')}`
      : 'no existing tickets matched';
  const untrackedSummary =
    untrackedCount > 0 ? `, ${untrackedCount} untracked (create ticket)` : '';
  const projectsLabel = projectKeys.join(', ') || primaryProjectKey;

  return {
    ok: true,
    projectKey: primaryProjectKey,
    projectKeys,
    date: dateKey,
    ticketScope: ticketsResult.scope,
    queuedCount: created.length,
    matchedKeys,
    untrackedCount,
    proposals: created,
    ...(ticketsResult.note ? { note: ticketsResult.note } : {}),
    ...(ticketsResult.availableProjects
      ? { availableProjects: ticketsResult.availableProjects }
      : {}),
    message: `Queued ${created.length} proposed update(s) in SyncPulse Daily Sync for ${projectsLabel} (${matchedSummary}${untrackedSummary}). Jira was NOT modified — open Jira project ${projectsLabel} → Daily Sync to review and approve.`,
  };
}

/**
 * Core service: returns today's pending updates enriched with live Jira issue
 * summaries PLUS `quietTickets` (active open Jira issues with zero logged activity today).
 */
async function buildPendingAndQuietState(
  projectKey,
  dateInput = null,
  {
    allowAppFallback = false,
    fallbackToAllProjects = false,
    timezone = null,
    timezoneOffsetMinutes = null,
  } = {}
) {
  const requestedProject = fallbackToAllProjects
    ? normalizeOptionalProjectKey(projectKey)
    : sanitizeProjectKey(projectKey);
  const dateKey = getDateKey(dateInput, { timezone, timezoneOffsetMinutes });

  const ticketsResult = await fetchActiveTickets(requestedProject, {
    allowAppFallback,
    fallbackToAllProjects,
  });
  const effectiveProject = ticketsResult.projectKey;
  const allUpdatesToday = await listUpdatesForDate(dateKey, effectiveProject);

  const activeTickets = ticketsResult.tickets;
  const ticketMap = new Map(activeTickets.map((t) => [t.key, t]));

  const pending = allUpdatesToday
    .filter((item) => item.status === 'pending')
    .map((item) => {
      const matched = item.matchedTicketKey
        ? ticketMap.get(item.matchedTicketKey) || null
        : null;

      const candidateDetails = (item.candidateTickets || []).map((key) => {
        const info = ticketMap.get(key);
        return {
          key,
          summary: info?.summary || null,
          status: info?.status || null,
        };
      });

      return {
        ...item,
        matchedTicketSummary: matched?.summary || item.matchedTicketSummary || null,
        matchedTicketStatus: matched?.status || null,
        candidateDetails,
      };
    });

  // Categorize open (not Done) tickets by whether they have AI activity today
  const pendingTouchedKeys = new Set();
  const approvedTouchedKeys = new Set();
  for (const item of allUpdatesToday) {
    if (item.status === 'dismissed') continue;
    const keys = [];
    if (item.matchedTicketKey) keys.push(item.matchedTicketKey.toUpperCase());
    if (item.appliedResult?.issueKey) {
      keys.push(String(item.appliedResult.issueKey).toUpperCase());
    }
    for (const k of keys) {
      if (item.status === 'pending') pendingTouchedKeys.add(k);
      if (item.status === 'approved') approvedTouchedKeys.add(k);
    }
  }

  const quietTickets = [];
  const openActiveToday = [];
  for (const ticket of activeTickets) {
    const upperKey = ticket.key.toUpperCase();
    const isPendingToday = pendingTouchedKeys.has(upperKey);
    const isApprovedToday = approvedTouchedKeys.has(upperKey);
    if (!isPendingToday && !isApprovedToday) {
      quietTickets.push({ ...ticket, todayActivity: 'none' });
    } else {
      openActiveToday.push({
        ...ticket,
        todayActivity: isPendingToday ? 'pending' : 'logged',
      });
    }
  }

  const approvedToday = allUpdatesToday.filter((u) => u.status === 'approved').length;
  const dismissedToday = allUpdatesToday.filter((u) => u.status === 'dismissed').length;

  return {
    projectKey: effectiveProject,
    date: dateKey,
    ticketScope: ticketsResult.scope,
    ...(ticketsResult.note ? { note: ticketsResult.note } : {}),
    ...(ticketsResult.availableProjects
      ? { availableProjects: ticketsResult.availableProjects }
      : {}),
    pending,
    quietTickets,
    openActiveToday,
    activeTickets,
    counts: {
      pending: pending.length,
      approvedToday,
      dismissedToday,
      quiet: quietTickets.length,
      openActiveToday: openActiveToday.length,
      activeTotal: activeTickets.length,
    },
  };
}

/**
 * Core service: applies ONE approved proposal to Jira via REST API and marks the
 * KVS record as `approved`. Never mutates Jira unless explicitly invoked.
 */
async function applyApprovedUpdate(
  updateId,
  edits = {},
  { allowAppFallback = false, dateHint = null } = {}
) {
  const record = await findUpdateById(updateId, dateHint);
  if (!record) {
    throw new Error(`Pending update "${updateId}" was not found in SyncPulse inbox.`);
  }
  if (record.status === 'approved') {
    return {
      ok: true,
      alreadyApproved: true,
      update: record,
      appliedResult: record.appliedResult,
    };
  }
  if (record.status === 'dismissed') {
    throw new Error(`Update "${record.id}" was already dismissed and cannot be applied.`);
  }

  // Merge any developer edits from the review card (comment text, switched candidate ticket, title, action)
  const effectiveProjectKey = sanitizeProjectKey(edits?.projectKey || record.projectKey);
  let effectiveAction = String(edits?.proposedAction || record.proposedAction)
    .trim()
    .toLowerCase();
  if (!ALLOWED_ACTIONS.includes(effectiveAction)) {
    effectiveAction = record.proposedAction;
  }

  let effectiveTicketKey =
    edits?.matchedTicketKey !== undefined ? edits.matchedTicketKey : record.matchedTicketKey;
  if (
    effectiveTicketKey === null ||
    effectiveTicketKey === '' ||
    /^(null|none|untracked)$/i.test(String(effectiveTicketKey).trim())
  ) {
    effectiveTicketKey = null;
  } else {
    effectiveTicketKey = sanitizeIssueKey(effectiveTicketKey);
  }

  if (!effectiveTicketKey) {
    effectiveAction = 'create_ticket';
  } else if (effectiveAction === 'create_ticket') {
    effectiveAction = 'comment_only';
  }

  const effectiveComment = String(
    edits?.proposedComment !== undefined ? edits.proposedComment : record.proposedComment
  ).trim();
  if (!effectiveComment) {
    throw new Error('Comment text cannot be empty when approving an update.');
  }

  const effectiveTitle = String(
    edits?.proposedTitle !== undefined ? edits.proposedTitle : record.proposedTitle || ''
  ).trim();

  const rawCommitUrl = String(
    edits?.commitUrl !== undefined ? edits.commitUrl : record.commitUrl || ''
  ).trim();
  const effectiveCommitUrl =
    rawCommitUrl && /^https:\/\/[^\s]+$/i.test(rawCommitUrl) ? rawCommitUrl : null;

  const sourceLabel = SOURCE_LABELS[record.sourceTool] || record.sourceTool;
  const footerNote = `Synced via SyncPulse (${sourceLabel}) — human-approved daily reconciliation.`;

  let appliedResult = null;

  if (effectiveAction === 'create_ticket') {
    const title = effectiveTitle || effectiveComment.split(/[.!?\n]/)[0].slice(0, 100);
    const created = await createProjectTask(
      effectiveProjectKey,
      {
        title,
        description: `${effectiveComment}\n\nEvidence: ${record.evidenceQuote || effectiveComment}`,
        footerNote,
        commitUrl: effectiveCommitUrl,
        labels: ['syncpulse', `source-${record.sourceTool}`],
      },
      { allowAppFallback }
    );
    appliedResult = {
      action: 'create_ticket',
      issueKey: created.issueKey,
      issueId: created.issueId,
      summary: `Created new Jira Task ${created.issueKey}`,
    };
  } else {
    let transitionOutcome = null;
    if (effectiveAction === 'transition_done') {
      transitionOutcome = await transitionIssueStatus(effectiveTicketKey, 'done', {
        allowAppFallback,
      });
    } else if (effectiveAction === 'keep_in_progress') {
      transitionOutcome = await transitionIssueStatus(effectiveTicketKey, 'in_progress', {
        allowAppFallback,
      });
    }

    const commentOutcome = await addIssueComment(
      effectiveTicketKey,
      effectiveComment,
      footerNote,
      { allowAppFallback, commitUrl: effectiveCommitUrl }
    );

    const statusFragment = transitionOutcome?.transitioned
      ? ` & transitioned to ${transitionOutcome.targetStatus}`
      : '';

    appliedResult = {
      action: effectiveAction,
      issueKey: effectiveTicketKey,
      commentId: commentOutcome.commentId,
      transition: transitionOutcome,
      summary: `Commented on ${effectiveTicketKey}${statusFragment}`,
    };
  }

  const updatedRecord = await updateProposalRecord({
    ...record,
    projectKey: effectiveProjectKey,
    matchedTicketKey:
      effectiveAction === 'create_ticket' ? appliedResult.issueKey : effectiveTicketKey,
    proposedAction: effectiveAction,
    proposedTitle: effectiveAction === 'create_ticket' ? effectiveTitle || record.proposedTitle : null,
    proposedComment: effectiveComment,
    status: 'approved',
    appliedAt: new Date().toISOString(),
    appliedResult,
  });

  // Clear reminder due banner automatically if inbox is now empty
  const remaining = (await listUpdatesForDate(record.date, effectiveProjectKey)).filter(
    (item) => item.status === 'pending'
  );
  if (remaining.length === 0) {
    await setReminderBannerRecord(effectiveProjectKey, record.date, null);
  }

  return {
    ok: true,
    update: updatedRecord,
    appliedResult,
  };
}

// ============================================================================
// 1. FORGE MCP & ROVO AGENT ACTIONS (exposed via `rovo:mcp` and `rovo:agent`)
// ============================================================================

/**
 * Primary MCP / Rovo Action: `sync_work_session`
 * Accepts a plain-text or bulleted summary of today's work, matches it server-side
 * against active Jira tickets with the strict Done guardrail, and queues proposals
 * into Forge KVS for human review in Daily Sync. Never mutates Jira directly.
 */
export async function syncWorkSessionAction(payload) {
  try {
    const result = await syncWorkSession(
      {
        projectKey: payload?.projectKey,
        workSummary: payload?.workSummary,
        sourceTool: payload?.sourceTool,
        commitUrl: payload?.commitUrl,
        date: payload?.date,
      },
      { allowAppFallback: true, autoDetectProject: true }
    );

    return {
      ok: true,
      projectKey: result.projectKey,
      projectKeys: result.projectKeys,
      date: result.date,
      ticketScope: result.ticketScope,
      queuedCount: result.queuedCount,
      matchedKeys: result.matchedKeys,
      untrackedCount: result.untrackedCount,
      ...(result.note ? { note: result.note } : {}),
      proposals: result.proposals.map((p) => ({
        updateId: p.id,
        projectKey: p.projectKey,
        matchedTicketKey: p.matchedTicketKey,
        candidateTickets: p.candidateTickets,
        proposedAction: p.proposedAction,
        proposedTitle: p.proposedTitle,
        commitUrl: p.commitUrl,
        confidence: p.confidence,
      })),
      message: result.message,
    };
  } catch (err) {
    return { ok: false, error: err?.message || 'Failed to sync work session.' };
  }
}

/**
 * MCP / Rovo Action: `get-active-tickets`
 * Fetches open sprint/backlog issues for a Jira project (or across all accessible
 * projects when `projectKey` is omitted or not found) via `/rest/api/3/search/jql`.
 */
export async function getActiveTicketsAction(payload) {
  try {
    const result = await fetchActiveTickets(payload?.projectKey, {
      allowAppFallback: true,
      fallbackToAllProjects: true,
    });
    return {
      projectKey: result.projectKey,
      ...(result.requestedProjectKey
        ? { requestedProjectKey: result.requestedProjectKey }
        : {}),
      scope: result.scope,
      ...(typeof result.myTicketCount === 'number'
        ? { myTicketCount: result.myTicketCount }
        : {}),
      ...(result.note ? { note: result.note } : {}),
      ...(result.availableProjects
        ? { availableProjects: result.availableProjects }
        : {}),
      ticketCount: result.tickets.length,
      tickets: result.tickets.map((t) => ({
        key: t.key,
        projectKey: t.projectKey,
        summary: t.summary,
        description: t.description,
        status: t.status,
        labels: t.labels,
        assignee: t.assignee,
        assignedToCurrentUser: Boolean(t.isAssignedToCurrentUser),
      })),
    };
  } catch (err) {
    return { error: err?.message || 'Failed to fetch active Jira tickets.' };
  }
}

/**
 * MCP / Rovo Action: `save-proposed-update`
 * Validates and stores a proposed update in Forge KVS (`pending:<YYYY-MM-DD>:<id>`).
 * Never mutates Jira directly — the update waits for human approval in Daily Sync.
 */
export async function saveProposedUpdateAction(payload) {
  try {
    const saved = await saveProposedUpdateRecord({
      projectKey: payload?.projectKey,
      sourceTool: payload?.sourceTool,
      matchedTicketKey: payload?.matchedTicketKey,
      candidateTickets: payload?.candidateTickets,
      proposedAction: payload?.proposedAction,
      proposedTitle: payload?.proposedTitle,
      proposedComment: payload?.proposedComment,
      confidence: payload?.confidence,
      evidenceQuote: payload?.evidenceQuote,
      commitUrl:
        payload?.commitUrl ||
        extractCommitUrl(payload?.proposedComment) ||
        extractCommitUrl(payload?.evidenceQuote),
      date: payload?.date,
    });

    return {
      ok: true,
      message:
        'Proposed update queued in SyncPulse Daily Sync inbox. Jira was NOT modified; waiting for developer approval.',
      updateId: saved.id,
      storageKey: saved.storageKey,
      proposal: saved,
    };
  } catch (err) {
    return { ok: false, error: err?.message || 'Failed to save proposed update.' };
  }
}

/**
 * MCP / Rovo Action: `list-pending-updates`
 * Returns today's pending proposals PLUS `quietTickets` (active issues with zero activity today).
 */
export async function listPendingUpdatesAction(payload) {
  try {
    const state = await buildPendingAndQuietState(payload?.projectKey, payload?.date, {
      allowAppFallback: true,
      fallbackToAllProjects: true,
    });
    return {
      projectKey: state.projectKey,
      date: state.date,
      ticketScope: state.ticketScope,
      ...(state.note ? { note: state.note } : {}),
      ...(state.availableProjects
        ? { availableProjects: state.availableProjects }
        : {}),
      counts: state.counts,
      pendingUpdates: state.pending,
      quietTickets: state.quietTickets.map((t) => ({
        key: t.key,
        projectKey: t.projectKey,
        summary: t.summary,
        status: t.status,
        assignee: t.assignee,
      })),
    };
  } catch (err) {
    return { error: err?.message || 'Failed to list pending updates.' };
  }
}

/**
 * MCP / Rovo Action: `apply-update`
 * Applies an explicitly approved proposal to Jira via REST API and marks KVS record approved.
 */
export async function applyUpdateAction(payload) {
  try {
    const result = await applyApprovedUpdate(
      payload?.updateId,
      {
        projectKey: payload?.projectKey,
        matchedTicketKey: payload?.matchedTicketKey,
        proposedAction: payload?.proposedAction,
        proposedTitle: payload?.proposedTitle,
        proposedComment: payload?.proposedComment,
      },
      { allowAppFallback: true }
    );
    return result;
  } catch (err) {
    return { ok: false, error: err?.message || 'Failed to apply update to Jira.' };
  }
}

// ============================================================================
// 2. SCHEDULED TRIGGER (HOURLY DAILY REVIEW REMINDER)
// ============================================================================

/**
 * Hourly `scheduledTrigger` handler.
 * Checks each project with daily reminders enabled: if the current hour in the
 * user's timezone matches their preferred review hour AND there are unreviewed
 * proposals today, sets the `reminderDue` banner flag in KVS, sends a desktop
 * push with an Open Daily Sync button, and optionally notifies Slack/Teams.
 */
export async function reminderTrigger() {
  const projectKeys = await listReminderProjects();
  const checkedAt = new Date().toISOString();

  for (const projectKey of projectKeys) {
    try {
      const settings = await ensureReminderPushSettings(projectKey);
      if (!settings?.enabled) continue;

      const [configuredHourStr] = String(settings.reviewTime || '17:30').split(':');
      const targetHour = Number.parseInt(configuredHourStr, 10);
      if (Number.isNaN(targetHour)) continue;

      const currentHour = getCurrentHour({
        timezone: settings.timezone,
        timezoneOffsetMinutes: settings.timezoneOffsetMinutes,
      });

      if (currentHour !== targetHour) continue;

      const allowedDays = normalizeReminderDays(settings.days);
      const currentWeekday = getCurrentWeekday({
        timezone: settings.timezone,
        timezoneOffsetMinutes: settings.timezoneOffsetMinutes,
      });
      if (!allowedDays.includes(currentWeekday)) continue;

      const dateKey = getDateKey(null, {
        timezone: settings.timezone,
        timezoneOffsetMinutes: settings.timezoneOffsetMinutes,
      });

      const updates = await listUpdatesForDate(dateKey, projectKey);
      const pendingItems = updates.filter((item) => item.status === 'pending');
      if (pendingItems.length === 0) continue;

      const existingBanner = await getReminderBannerRecord(projectKey, dateKey);
      let webhookSent = Boolean(existingBanner?.webhookSent);
      let webhookError = existingBanner?.webhookError || null;
      let pushSent = Boolean(existingBanner?.pushSent);
      let pushError = existingBanner?.pushError || null;
      const reminderMessage = buildReminderMessage({
        projectKey,
        pendingItems,
        reviewTime: settings.reviewTime,
      });
      const dailySyncUrl = settings.dailySyncUrl || '';

      // Desktop/phone push at most once per day so IDE work is interrupted even
      // when the reviewer is not looking at Jira.
      if (settings.pushEnabled !== false && settings.ntfyTopic && !pushSent) {
        try {
          await sendNtfyPush({
            topic: settings.ntfyTopic,
            title: reminderMessage.title,
            text: reminderMessage.text,
            dailySyncUrl,
          });
          pushSent = true;
          pushError = null;
        } catch (pushErr) {
          pushError = String(pushErr?.message || 'Desktop push delivery failed');
          console.warn(`SyncPulse reminder push failed for ${projectKey}:`, pushError);
        }
      }

      // Send optional Slack/Teams webhook notification at most once per day
      if (settings.webhookUrl && !webhookSent) {
        try {
          await sendWebhookReminder({
            webhookUrl: settings.webhookUrl,
            title: reminderMessage.title,
            text: reminderMessage.text,
            dailySyncUrl,
          });
          webhookSent = true;
          webhookError = null;
        } catch (hookErr) {
          webhookError = String(hookErr?.message || 'Webhook delivery failed');
          console.warn(`SyncPulse reminder webhook failed for ${projectKey}:`, webhookError);
        }
      }

      // Only re-raise banner if the user hasn't explicitly dismissed today's reminder
      await setReminderBannerRecord(projectKey, dateKey, {
        due: true,
        dismissed: Boolean(existingBanner?.dismissed),
        projectKey,
        date: dateKey,
        pendingCount: pendingItems.length,
        reviewTime: settings.reviewTime,
        triggeredAt: existingBanner?.triggeredAt || checkedAt,
        lastCheckedAt: checkedAt,
        webhookSent,
        webhookError,
        pushSent,
        pushError,
      });
    } catch (projectErr) {
      console.error(`SyncPulse reminderTrigger error for ${projectKey}:`, projectErr);
    }
  }
}

// ============================================================================
// 3. JIRA PROJECT PAGE UI RESOLVER (`@forge/resolver`)
// ============================================================================

const resolver = new Resolver();

/**
 * Resolves the Jira project key from either the frontend payload or Forge context.
 */
function resolveProjectKey(req) {
  const key =
    req?.payload?.projectKey ||
    req?.context?.extension?.project?.key ||
    '';
  return sanitizeProjectKey(key);
}

/**
 * Loads the complete Daily Sync inbox state in one round-trip for fast UI startup.
 */
resolver.define('getInboxState', async (req) => {
  const projectKey = resolveProjectKey(req);
  const timezone = req?.payload?.timezone || null;
  const timezoneOffsetMinutes =
    typeof req?.payload?.timezoneOffsetMinutes === 'number'
      ? req.payload.timezoneOffsetMinutes
      : null;

  const [inbox, reminderSettings] = await Promise.all([
    buildPendingAndQuietState(projectKey, req?.payload?.date, {
      allowAppFallback: false,
      timezone,
      timezoneOffsetMinutes,
    }),
    getReminderSettingsRecord(projectKey),
  ]);

  const reminderBanner = await getReminderBannerRecord(projectKey, inbox.date);
  let hydratedReminderSettings = reminderSettings?.enabled
    ? await ensureReminderPushSettings(projectKey)
    : reminderSettings;
  if (
    hydratedReminderSettings?.enabled &&
    req?.payload?.dailySyncUrl &&
    !hydratedReminderSettings.dailySyncUrl
  ) {
    hydratedReminderSettings = await saveReminderSettingsRecord(projectKey, {
      ...hydratedReminderSettings,
      dailySyncUrl: req.payload.dailySyncUrl,
      siteUrl: req?.payload?.siteUrl || hydratedReminderSettings.siteUrl,
    });
  }

  return {
    ...inbox,
    reminderSettings: {
      ...hydratedReminderSettings,
      ntfySubscribeUrl: getNtfySubscribeUrl(hydratedReminderSettings?.ntfyTopic),
    },
    reminderBanner:
      reminderBanner && reminderBanner.due && !reminderBanner.dismissed && inbox.pending.length > 0
        ? reminderBanner
        : null,
  };
});

/**
 * Applies a single pending proposal (with optional inline edits) to Jira.
 */
resolver.define('applyUpdate', async (req) => {
  const { updateId, edits, date } = req.payload || {};
  return await applyApprovedUpdate(updateId, edits || {}, {
    allowAppFallback: false,
    dateHint: date,
  });
});

/**
 * Saves developer edits to a pending proposal in KVS without mutating Jira.
 * Used by Preview so reviewers can reassign tickets, edit comments/titles, and
 * change the proposed action before they are ready to Approve.
 */
resolver.define('savePendingEdits', async (req) => {
  const { updateId, date, edits } = req.payload || {};
  const record = await findUpdateById(updateId, date);
  if (!record) {
    throw new Error(`Pending update "${updateId}" was not found.`);
  }
  if (record.status !== 'pending') {
    throw new Error(`Update "${record.id}" is no longer pending and cannot be edited.`);
  }

  const incoming = edits || {};
  let matchedTicketKey =
    incoming.matchedTicketKey !== undefined
      ? incoming.matchedTicketKey
      : record.matchedTicketKey;
  if (
    matchedTicketKey === null ||
    matchedTicketKey === '' ||
    /^(null|none|untracked)$/i.test(String(matchedTicketKey).trim())
  ) {
    matchedTicketKey = null;
  } else {
    matchedTicketKey = sanitizeIssueKey(matchedTicketKey);
  }

  let proposedAction = String(incoming.proposedAction || record.proposedAction)
    .trim()
    .toLowerCase();
  if (!ALLOWED_ACTIONS.includes(proposedAction)) {
    proposedAction = record.proposedAction;
  }
  if (!matchedTicketKey) {
    proposedAction = 'create_ticket';
  } else if (proposedAction === 'create_ticket') {
    proposedAction = 'comment_only';
  }

  const proposedComment = String(
    incoming.proposedComment !== undefined
      ? incoming.proposedComment
      : record.proposedComment || ''
  ).trim();
  if (!proposedComment) {
    throw new Error('Comment or description text cannot be empty.');
  }

  const proposedTitle = String(
    incoming.proposedTitle !== undefined
      ? incoming.proposedTitle
      : record.proposedTitle || ''
  )
    .replace(/\s+/g, ' ')
    .trim();
  if (proposedAction === 'create_ticket') {
    if (!proposedTitle) {
      throw new Error('A proposedTitle is required to create a new Jira ticket.');
    }
    if (proposedTitle.length > 255) {
      throw new Error('Jira limits ticket summaries to 255 characters.');
    }
  }

  const updated = await updateProposalRecord({
    ...record,
    matchedTicketKey,
    matchedTicketSummary:
      incoming.matchedTicketSummary !== undefined
        ? incoming.matchedTicketSummary
        : matchedTicketKey
          ? record.matchedTicketSummary
          : null,
    proposedAction,
    proposedComment: proposedComment.slice(0, 4000),
    proposedTitle: proposedTitle || null,
    commitUrl: incoming.commitUrl !== undefined ? incoming.commitUrl : record.commitUrl,
  });

  return { ok: true, update: updated };
});

/**
 * Dismisses a single pending proposal without touching Jira.
 */
resolver.define('dismissUpdate', async (req) => {
  const { updateId, date } = req.payload || {};
  const record = await findUpdateById(updateId, date);
  if (!record) {
    throw new Error(`Pending update "${updateId}" was not found.`);
  }

  const updated = await updateProposalRecord({
    ...record,
    status: 'dismissed',
  });

  // Clear reminder due banner if inbox is now empty
  const remaining = (await listUpdatesForDate(record.date, record.projectKey)).filter(
    (item) => item.status === 'pending'
  );
  if (remaining.length === 0) {
    await setReminderBannerRecord(record.projectKey, record.date, null);
  }

  return { ok: true, update: updated };
});

/**
 * Dismisses all pending proposals for today's project inbox without touching Jira.
 */
resolver.define('dismissAll', async (req) => {
  const projectKey = resolveProjectKey(req);
  const dateKey = getDateKey(req?.payload?.date);
  const updates = await listUpdatesForDate(dateKey, projectKey);
  const pending = updates.filter((item) => item.status === 'pending');

  for (const item of pending) {
    await updateProposalRecord({
      ...item,
      status: 'dismissed',
    });
  }

  await setReminderBannerRecord(projectKey, dateKey, null);
  return { ok: true, dismissedCount: pending.length };
});

/**
 * Approves and applies all pending updates for today in sequence, honoring any
 * inline comment/ticket edits currently typed in the UI.
 */
resolver.define('approveAll', async (req) => {
  const projectKey = resolveProjectKey(req);
  const dateKey = getDateKey(req?.payload?.date);
  const editsById = req?.payload?.editsById || {};

  const updates = await listUpdatesForDate(dateKey, projectKey);
  const pending = updates.filter((item) => item.status === 'pending');

  const results = [];
  let succeeded = 0;
  let failed = 0;

  for (const item of pending) {
    try {
      const edits = editsById[item.id] || {};
      const res = await applyApprovedUpdate(item.storageKey || item.id, edits, {
        allowAppFallback: false,
        dateHint: dateKey,
      });
      succeeded += 1;
      results.push({ id: item.id, ok: true, summary: res.appliedResult?.summary || 'Approved' });
    } catch (err) {
      failed += 1;
      results.push({ id: item.id, ok: false, error: err?.message || 'Failed to apply' });
    }
  }

  return {
    ok: failed === 0,
    total: pending.length,
    succeeded,
    failed,
    results,
  };
});

/**
 * Loads full Jira ticket details (including ADF description) for Open Tickets preview.
 */
resolver.define('getTicketDetails', async (req) => {
  const ticketKey = sanitizeIssueKey(req?.payload?.ticketKey);
  return fetchIssueDetails(ticketKey, { allowAppFallback: false });
});

/**
 * 1-click quick action on a Quiet Sprint Ticket (`in_progress`, `done`, or `note`).
 * Updates Jira immediately on explicit click AND logs an approved manual sync record
 * in KVS so the ticket leaves the Quiet list for today.
 */
resolver.define('quickUpdateQuietTicket', async (req) => {
  const projectKey = resolveProjectKey(req);
  const { ticketKey, action, note, date } = req.payload || {};
  const safeTicketKey = sanitizeIssueKey(ticketKey);
  const dateKey = getDateKey(date);

  const footerNote = 'Logged via SyncPulse (Quick Action) — human-approved daily sync.';
  let transitionResult = null;
  let commentText = String(note || '').trim();
  let proposedAction = 'comment_only';

  if (action === 'done') {
    proposedAction = 'transition_done';
    transitionResult = await transitionIssueStatus(safeTicketKey, 'done', {
      allowAppFallback: false,
    });
    commentText = commentText || 'Marked Done during Daily Sync review.';
  } else if (action === 'in_progress') {
    proposedAction = 'keep_in_progress';
    transitionResult = await transitionIssueStatus(safeTicketKey, 'in_progress', {
      allowAppFallback: false,
    });
    commentText = commentText || 'Confirmed In Progress during Daily Sync review.';
  } else if (action === 'note') {
    proposedAction = 'comment_only';
    if (!commentText) {
      throw new Error('Please enter a short note before saving.');
    }
  } else {
    throw new Error(`Unsupported quick action "${action}".`);
  }

  const commentRes = await addIssueComment(safeTicketKey, commentText, footerNote, {
    allowAppFallback: false,
  });

  // Record an already-approved manual entry so this ticket is no longer considered quiet today
  const saved = await saveProposedUpdateRecord({
    projectKey,
    date: dateKey,
    sourceTool: 'manual',
    matchedTicketKey: safeTicketKey,
    candidateTickets: [],
    proposedAction,
    proposedComment: commentText,
    confidence: 'high',
    evidenceQuote: 'Quick update from Daily Sync quiet sprint tickets list.',
  });

  await updateProposalRecord({
    ...saved,
    status: 'approved',
    appliedAt: new Date().toISOString(),
    appliedResult: {
      action: proposedAction,
      issueKey: safeTicketKey,
      commentId: commentRes.commentId,
      transition: transitionResult,
    },
  });

  const statusFragment = transitionResult?.transitioned
    ? ` and moved to ${transitionResult.targetStatus}`
    : '';

  return {
    ok: true,
    summary: `Updated ${safeTicketKey}${statusFragment}.`,
  };
});

/**
 * Reads saved Daily Reminder settings for the current project.
 */
resolver.define('getReminderSettings', async (req) => {
  const projectKey = resolveProjectKey(req);
  return await getReminderSettingsRecord(projectKey);
});

/**
 * Saves Daily Reminder settings for the current project.
 */
resolver.define('saveReminderSettings', async (req) => {
  const projectKey = resolveProjectKey(req);
  const saved = await saveReminderSettingsRecord(projectKey, req.payload || {});
  return {
    ok: true,
    settings: {
      ...saved,
      ntfySubscribeUrl: getNtfySubscribeUrl(saved.ntfyTopic),
    },
  };
});

/**
 * Sends an immediate desktop push so the reviewer can confirm the Open Daily
 * Sync button without waiting for the scheduled review hour.
 */
resolver.define('sendTestReminderPush', async (req) => {
  const projectKey = resolveProjectKey(req);
  let settings = await ensureReminderPushSettings(projectKey);
  if (req?.payload?.dailySyncUrl && !settings.dailySyncUrl) {
    settings = await saveReminderSettingsRecord(projectKey, {
      ...settings,
      dailySyncUrl: req.payload.dailySyncUrl,
    });
  }
  if (settings.pushEnabled === false) {
    throw new Error('Desktop push is turned off. Enable it and save reminder settings first.');
  }

  const dateKey = getDateKey(req?.payload?.date, {
    timezone: settings.timezone,
    timezoneOffsetMinutes: settings.timezoneOffsetMinutes,
  });
  const pendingItems = (await listUpdatesForDate(dateKey, projectKey)).filter(
    (item) => item.status === 'pending'
  );
  const reminderMessage = buildReminderMessage({
    projectKey,
    pendingItems: pendingItems.length
      ? pendingItems
      : [{ proposedTitle: 'Sample pending proposal', proposedAction: 'create_ticket' }],
    reviewTime: settings.reviewTime,
  });

  await sendNtfyPush({
    topic: settings.ntfyTopic,
    title: reminderMessage.title,
    text: pendingItems.length
      ? reminderMessage.text
      : `Test push from SyncPulse. You have no pending proposals in ${projectKey} right now. Open Daily Sync to review later.`,
    dailySyncUrl: settings.dailySyncUrl || req?.payload?.dailySyncUrl || '',
  });

  return {
    ok: true,
    ntfySubscribeUrl: getNtfySubscribeUrl(settings.ntfyTopic),
  };
});

/**
 * Dismisses today's reminder due banner in KVS.
 */
resolver.define('dismissReminderBanner', async (req) => {
  const projectKey = resolveProjectKey(req);
  const dateKey = getDateKey(req?.payload?.date);
  const existing = await getReminderBannerRecord(projectKey, dateKey);
  if (existing) {
    await setReminderBannerRecord(projectKey, dateKey, {
      ...existing,
      dismissed: true,
    });
  }
  return { ok: true };
});

/**
 * Seeds 3 realistic Data Engineer demo proposals bound to real open tickets
 * in the current project so judges can test approval, candidate switching,
 * brainstorming guardrails, and untracked ticket creation immediately.
 */
resolver.define('loadDemoData', async (req) => {
  const projectKey = resolveProjectKey(req);
  const dateKey = getDateKey(req?.payload?.date);

  await clearDemoUpdatesForDate(dateKey, projectKey);
  const { tickets } = await fetchActiveTickets(projectKey, { allowAppFallback: false });

  const demoPayloads = buildDataEngineerDemoProposals(projectKey, tickets);
  const created = [];
  for (const proposal of demoPayloads) {
    const saved = await saveProposedUpdateRecord({ ...proposal, date: dateKey });
    created.push(saved);
  }

  return {
    ok: true,
    seededCount: created.length,
    proposals: created,
  };
});

/**
 * Judge testing helper: reuses the exact same `syncWorkSession` pipeline as the
 * live `sync_work_session` MCP tool so UI testing and MCP calls share one code path.
 */
resolver.define('parseChatSummary', async (req) => {
  const projectKey = resolveProjectKey(req);
  const { chatText, workSummary, sourceTool = 'cursor', date } = req.payload || {};
  return await syncWorkSession(
    {
      projectKey,
      workSummary: workSummary ?? chatText,
      sourceTool,
      date,
    },
    { allowAppFallback: false }
  );
});

resolver.define('syncWorkSession', async (req) => {
  const projectKey = resolveProjectKey(req);
  const { workSummary, chatText, sourceTool = 'cursor', date } = req.payload || {};
  return await syncWorkSession(
    {
      projectKey,
      workSummary: workSummary ?? chatText,
      sourceTool,
      date,
    },
    { allowAppFallback: false }
  );
});

export const handler = resolver.getDefinitions();
