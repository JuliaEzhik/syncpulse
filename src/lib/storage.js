/**
 * Forge Key-Value Store (@forge/kvs) persistence helpers for SyncPulse.
 *
 * Key layout:
 * - Proposed updates: `pending:<YYYY-MM-DD>:<id>`
 * - Reminder settings: `settings:reminder:<projectKey>`
 * - Indexed project keys with reminder configs: `settings:reminder-projects`
 * - Daily reminder due banner state: `reminder:due:<projectKey>:<YYYY-MM-DD>`
 */
import { randomBytes } from 'crypto';
import { kvs, WhereConditions } from '@forge/kvs';
import { isValidNtfyTopic } from './reminderPush';

export const ALLOWED_SOURCES = ['copilot', 'cursor', 'claude', 'manual', 'other'];
export const ALLOWED_ACTIONS = [
  'transition_done',
  'keep_in_progress',
  'comment_only',
  'create_ticket',
];
export const ALLOWED_CONFIDENCE = ['high', 'medium', 'low'];

const REMINDER_PROJECTS_INDEX_KEY = 'settings:reminder-projects';
const TIME_HHMM_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const ALL_REMINDER_DAYS = [0, 1, 2, 3, 4, 5, 6];
const WEEKDAY_SHORT_TO_INDEX = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

/**
 * Returns today's date in `YYYY-MM-DD` format, respecting an optional IANA
 * timezone (or UTC offset minutes) so daily buckets align with the developer's day.
 */
export function getDateKey(dateInput = null, { timezone = null, timezoneOffsetMinutes = null } = {}) {
  if (typeof dateInput === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateInput.trim())) {
    return dateInput.trim();
  }

  const now = new Date();
  if (timezone) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).formatToParts(now);
      const year = parts.find((p) => p.type === 'year')?.value;
      const month = parts.find((p) => p.type === 'month')?.value;
      const day = parts.find((p) => p.type === 'day')?.value;
      if (year && month && day) {
        return `${year}-${month}-${day}`;
      }
    } catch (_err) {
      // Invalid timezone string — fall through to offset/UTC.
    }
  }

  if (typeof timezoneOffsetMinutes === 'number' && Number.isFinite(timezoneOffsetMinutes)) {
    const localMs = now.getTime() - timezoneOffsetMinutes * 60 * 1000;
    return new Date(localMs).toISOString().slice(0, 10);
  }

  return now.toISOString().slice(0, 10);
}

/**
 * Returns the current hour (0..23) in a given timezone or UTC offset.
 */
export function getCurrentHour({ timezone = null, timezoneOffsetMinutes = null } = {}) {
  const now = new Date();
  if (timezone) {
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: timezone,
        hour: '2-digit',
        hour12: false,
      }).formatToParts(now);
      const hourStr = parts.find((p) => p.type === 'hour')?.value;
      const parsed = Number.parseInt(hourStr, 10);
      if (!Number.isNaN(parsed)) {
        return parsed === 24 ? 0 : parsed;
      }
    } catch (_err) {
      // Fall through to offset/UTC.
    }
  }

  if (typeof timezoneOffsetMinutes === 'number' && Number.isFinite(timezoneOffsetMinutes)) {
    const localMs = now.getTime() - timezoneOffsetMinutes * 60 * 1000;
    return new Date(localMs).getUTCHours();
  }

  return now.getUTCHours();
}

/**
 * Returns the current weekday (0 = Sunday .. 6 = Saturday) in a timezone or UTC offset.
 */
export function getCurrentWeekday({ timezone = null, timezoneOffsetMinutes = null } = {}) {
  const now = new Date();
  if (timezone) {
    try {
      const weekday = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        weekday: 'short',
      }).format(now);
      if (Object.prototype.hasOwnProperty.call(WEEKDAY_SHORT_TO_INDEX, weekday)) {
        return WEEKDAY_SHORT_TO_INDEX[weekday];
      }
    } catch (_err) {
      // Fall through to offset/UTC.
    }
  }

  if (typeof timezoneOffsetMinutes === 'number' && Number.isFinite(timezoneOffsetMinutes)) {
    const localMs = now.getTime() - timezoneOffsetMinutes * 60 * 1000;
    return new Date(localMs).getUTCDay();
  }

  return now.getUTCDay();
}

/**
 * Normalizes reminder days to unique integers 0..6. Missing/invalid values
 * default to every day so existing saved settings keep firing on weekends.
 */
export function normalizeReminderDays(rawDays) {
  if (!Array.isArray(rawDays) || rawDays.length === 0) {
    return [...ALL_REMINDER_DAYS];
  }

  const unique = [];
  for (const value of rawDays) {
    const day = Number.parseInt(value, 10);
    if (!Number.isInteger(day) || day < 0 || day > 6) continue;
    if (!unique.includes(day)) unique.push(day);
  }

  return unique.length > 0 ? unique.sort((a, b) => a - b) : [...ALL_REMINDER_DAYS];
}

/**
 * Generates a short, collision-resistant ID suitable for KVS keys.
 */
export function generateUpdateId() {
  const timePart = Date.now().toString(36);
  const randPart = Math.random().toString(36).slice(2, 8);
  return `${timePart}-${randPart}`;
}

/**
 * Builds the canonical KVS key: `pending:<YYYY-MM-DD>:<id>`.
 */
export function buildPendingStorageKey(date, id) {
  return `pending:${date}:${id}`;
}

/**
 * Normalizes `candidateTickets` from either an array or a comma-separated/JSON string,
 * deduplicates, excludes the primary matched ticket, and caps at 2 candidates.
 */
export function normalizeCandidateTickets(rawCandidates, matchedTicketKey) {
  let list = [];
  if (Array.isArray(rawCandidates)) {
    list = rawCandidates;
  } else if (typeof rawCandidates === 'string' && rawCandidates.trim()) {
    const trimmed = rawCandidates.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) list = parsed;
      } catch (_err) {
        list = trimmed.split(',');
      }
    } else {
      list = trimmed.split(',');
    }
  }

  const seen = new Set();
  const normalized = [];
  for (const item of list) {
    const key = String(item || '').trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_]{0,20}-\d+$/.test(key)) continue;
    if (matchedTicketKey && key === matchedTicketKey) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push(key);
    if (normalized.length >= 2) break;
  }
  return normalized;
}

/**
 * Validates and normalizes an incoming proposal payload before saving it to KVS.
 */
export function validateProposalPayload(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Proposal payload must be an object.');
  }

  const projectKey = String(payload.projectKey || '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{0,20}$/.test(projectKey)) {
    throw new Error('Valid projectKey is required (e.g., CORE).');
  }

  const sourceTool = String(payload.sourceTool || 'manual').trim().toLowerCase();
  if (!ALLOWED_SOURCES.includes(sourceTool)) {
    throw new Error(
      `Invalid sourceTool "${payload.sourceTool}". Must be one of: ${ALLOWED_SOURCES.join(', ')}.`
    );
  }

  let matchedTicketKey = payload.matchedTicketKey;
  if (
    matchedTicketKey === null ||
    matchedTicketKey === undefined ||
    String(matchedTicketKey).trim() === '' ||
    /^(null|none|untracked)$/i.test(String(matchedTicketKey).trim())
  ) {
    matchedTicketKey = null;
  } else {
    matchedTicketKey = String(matchedTicketKey).trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_]{0,20}-\d+$/.test(matchedTicketKey)) {
      throw new Error(
        `Invalid matchedTicketKey "${payload.matchedTicketKey}". Expected a Jira key like CORE-12 or null.`
      );
    }
  }

  let proposedAction = String(payload.proposedAction || '').trim().toLowerCase();
  if (!ALLOWED_ACTIONS.includes(proposedAction)) {
    throw new Error(
      `Invalid proposedAction "${payload.proposedAction}". Must be one of: ${ALLOWED_ACTIONS.join(', ')}.`
    );
  }

  // Enforce consistency between matchedTicketKey and create_ticket
  if (matchedTicketKey === null) {
    proposedAction = 'create_ticket';
  } else if (proposedAction === 'create_ticket') {
    matchedTicketKey = null;
  }

  const confidence = String(payload.confidence || 'medium').trim().toLowerCase();
  if (!ALLOWED_CONFIDENCE.includes(confidence)) {
    throw new Error(
      `Invalid confidence "${payload.confidence}". Must be one of: ${ALLOWED_CONFIDENCE.join(', ')}.`
    );
  }

  const proposedComment = String(payload.proposedComment || '').trim();
  if (!proposedComment) {
    throw new Error('proposedComment is required (1-2 line summary of the work).');
  }

  const evidenceQuote = String(payload.evidenceQuote || proposedComment)
    .trim()
    .slice(0, 400);

  const rawCommitUrl = String(payload.commitUrl || '').trim();
  const commitUrl =
    rawCommitUrl && /^https:\/\/[^\s]+$/i.test(rawCommitUrl)
      ? rawCommitUrl.slice(0, 500)
      : null;

  let proposedTitle = String(payload.proposedTitle || '').trim();
  if (proposedAction === 'create_ticket' && !proposedTitle) {
    // Derive a clean title from the first sentence of the comment if none was supplied
    const firstSentence = proposedComment.split(/[.!?\n]/)[0].trim();
    proposedTitle = firstSentence.slice(0, 100) || 'Untracked AI work item';
  }

  const candidateTickets = normalizeCandidateTickets(
    payload.candidateTickets,
    matchedTicketKey
  );

  const date = getDateKey(payload.date);

  return {
    projectKey,
    date,
    sourceTool,
    matchedTicketKey,
    candidateTickets,
    proposedAction,
    proposedTitle: proposedAction === 'create_ticket' ? proposedTitle.slice(0, 160) : null,
    proposedComment: proposedComment.slice(0, 1200),
    confidence,
    evidenceQuote,
    commitUrl,
    isDemo: Boolean(payload.isDemo),
  };
}

/**
 * Paginates through all KVS entries matching a key prefix using `WhereConditions.beginsWith`.
 * Forge KVS caps `.limit()` at 20 per page, so we loop over `nextCursor` safely.
 */
export async function queryAllByPrefix(prefix, maxPages = 25) {
  const items = [];
  let cursor = undefined;
  let pages = 0;

  while (pages < maxPages) {
    let builder = kvs
      .query()
      .where('key', WhereConditions.beginsWith(prefix))
      .limit(20);

    if (cursor) {
      builder = builder.cursor(cursor);
    }

    const page = await builder.getMany();
    if (Array.isArray(page?.results)) {
      items.push(...page.results);
    }

    if (!page?.nextCursor) {
      break;
    }
    cursor = page.nextCursor;
    pages += 1;
  }

  return items;
}

/**
 * Stores a validated proposed update under `pending:<YYYY-MM-DD>:<id>`.
 */
export async function saveProposedUpdateRecord(payload) {
  const clean = validateProposalPayload(payload);
  const id = generateUpdateId();
  const storageKey = buildPendingStorageKey(clean.date, id);
  const nowIso = new Date().toISOString();

  const record = {
    id,
    storageKey,
    ...clean,
    status: 'pending',
    createdAt: nowIso,
    updatedAt: nowIso,
    appliedAt: null,
    appliedResult: null,
  };

  await kvs.set(storageKey, record);
  return record;
}

/**
 * Lists all update records for a date (and optional projectKey filter).
 */
export async function listUpdatesForDate(date, projectKey = null) {
  const dateKey = getDateKey(date);
  const rows = await queryAllByPrefix(`pending:${dateKey}:`);
  const targetProject = projectKey ? String(projectKey).trim().toUpperCase() : null;

  return rows
    .map((row) => row.value)
    .filter((item) => item && (!targetProject || item.projectKey === targetProject))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

/**
 * Finds a stored proposal by either its full storage key (`pending:YYYY-MM-DD:id`)
 * or its bare `id` (searching the provided date or recent days).
 */
export async function findUpdateById(updateId, dateHint = null) {
  const rawId = String(updateId || '').trim();
  if (!rawId) return null;

  // Direct lookup if the caller passed the full KVS key
  if (rawId.startsWith('pending:')) {
    const record = await kvs.get(rawId);
    if (record) return record;
  }

  // Try direct lookup using the dateHint (or today UTC)
  const primaryDate = getDateKey(dateHint);
  const directKey = buildPendingStorageKey(primaryDate, rawId);
  const directRecord = await kvs.get(directKey);
  if (directRecord) return directRecord;

  // Fallback: scan today and yesterday in case of timezone boundary crossings
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const fallbackKey = buildPendingStorageKey(yesterday, rawId);
  const fallbackRecord = await kvs.get(fallbackKey);
  if (fallbackRecord) return fallbackRecord;

  const allPending = await queryAllByPrefix('pending:');
  const match = allPending.find(
    (row) => row?.value?.id === rawId || row?.key === rawId
  );
  return match?.value || null;
}

/**
 * Persists an updated proposal record back to its exact KVS key.
 */
export async function updateProposalRecord(record) {
  const key = record.storageKey || buildPendingStorageKey(record.date, record.id);
  const next = {
    ...record,
    storageKey: key,
    updatedAt: new Date().toISOString(),
  };
  await kvs.set(key, next);
  return next;
}

/**
 * Deletes a single proposal record from KVS (used when consolidating duplicate/fragmented
 * pending cards into a single clean suggestion).
 */
export async function deleteProposalRecord(record) {
  const key = record?.storageKey || (record?.date && record?.id ? buildPendingStorageKey(record.date, record.id) : null);
  if (!key) return false;
  await kvs.delete(key);
  return true;
}

/**
 * Deletes previously seeded demo records for today & projectKey so judges can
 * re-run "Load Data Engineer Demo" cleanly without cluttering the inbox.
 */
export async function clearDemoUpdatesForDate(date, projectKey) {
  const existing = await listUpdatesForDate(date, projectKey);
  const demoItems = existing.filter((item) => item.isDemo);
  for (const item of demoItems) {
    const key = item.storageKey || buildPendingStorageKey(item.date, item.id);
    await kvs.delete(key);
  }
  return demoItems.length;
}

/**
 * Loads per-project daily reminder settings from KVS.
 */
export async function getReminderSettingsRecord(projectKey) {
  const key = `settings:reminder:${String(projectKey).trim().toUpperCase()}`;
  const stored = await kvs.get(key);
  if (!stored) {
    return {
      projectKey: String(projectKey).trim().toUpperCase(),
      enabled: false,
      reviewTime: '17:30',
      timezone: 'UTC',
      timezoneOffsetMinutes: 0,
      webhookUrl: '',
      days: [...ALL_REMINDER_DAYS],
      pushEnabled: true,
      ntfyTopic: '',
      dailySyncUrl: '',
      siteUrl: '',
      updatedAt: null,
    };
  }

  return {
    ...stored,
    days: normalizeReminderDays(stored.days),
    pushEnabled: stored.pushEnabled !== false,
    ntfyTopic: isValidNtfyTopic(stored.ntfyTopic) ? stored.ntfyTopic : '',
    dailySyncUrl: String(stored.dailySyncUrl || ''),
    siteUrl: String(stored.siteUrl || ''),
  };
}

function createNtfyTopic() {
  return `syncpulse-${randomBytes(12).toString('hex')}`;
}

function sanitizeDailySyncUrl(value) {
  const url = String(value || '').trim();
  if (!url) return '';
  if (!/^https:\/\/[a-z0-9.-]+\.atlassian\.net\/.+/i.test(url)) {
    return '';
  }
  return url.slice(0, 500);
}

/**
 * Validates and saves daily reminder settings in KVS, and registers the projectKey
 * in the reminder projects index so the hourly scheduledTrigger can inspect it.
 */
export async function saveReminderSettingsRecord(projectKey, input) {
  const safeProject = String(projectKey || '').trim().toUpperCase();
  const reviewTime = String(input?.reviewTime || '17:30').trim();
  if (!TIME_HHMM_PATTERN.test(reviewTime)) {
    throw new Error('Review time must be in 24-hour HH:MM format (for example, 17:30).');
  }

  const webhookUrl = String(input?.webhookUrl || '').trim();
  if (webhookUrl && !/^https:\/\/[^\s]+$/i.test(webhookUrl)) {
    throw new Error('Webhook URL must start with https:// (for example, Slack or Teams webhook).');
  }

  const days = normalizeReminderDays(input?.days);
  if (Boolean(input?.enabled) && Array.isArray(input?.days) && input.days.length === 0) {
    throw new Error('Select at least one reminder day.');
  }

  const existing = (await kvs.get(`settings:reminder:${safeProject}`)) || {};
  const pushEnabled = input?.pushEnabled === undefined ? existing.pushEnabled !== false : Boolean(input.pushEnabled);
  const existingTopic = isValidNtfyTopic(existing.ntfyTopic) ? existing.ntfyTopic : '';
  const ntfyTopic = existingTopic || createNtfyTopic();
  const dailySyncUrl =
    sanitizeDailySyncUrl(input?.dailySyncUrl) ||
    sanitizeDailySyncUrl(existing.dailySyncUrl);
  const siteUrl = String(input?.siteUrl || existing.siteUrl || '')
    .trim()
    .replace(/\/$/, '')
    .slice(0, 200);

  const record = {
    projectKey: safeProject,
    enabled: Boolean(input?.enabled),
    reviewTime,
    timezone: String(input?.timezone || 'UTC').trim() || 'UTC',
    timezoneOffsetMinutes:
      typeof input?.timezoneOffsetMinutes === 'number' &&
      Number.isFinite(input.timezoneOffsetMinutes)
        ? input.timezoneOffsetMinutes
        : 0,
    webhookUrl,
    days,
    pushEnabled,
    ntfyTopic,
    dailySyncUrl,
    siteUrl,
    updatedAt: new Date().toISOString(),
  };

  await kvs.set(`settings:reminder:${safeProject}`, record);

  // Maintain lightweight project index for the hourly scheduled trigger
  const indexed = (await kvs.get(REMINDER_PROJECTS_INDEX_KEY)) || [];
  const nextIndex = Array.from(new Set([...indexed, safeProject]));
  await kvs.set(REMINDER_PROJECTS_INDEX_KEY, nextIndex);

  return record;
}

/**
 * Ensures an existing reminder record has a desktop-push topic so scheduled
 * reminders can notify the reviewer even if they saved settings before push existed.
 */
export async function ensureReminderPushSettings(projectKey) {
  const current = await getReminderSettingsRecord(projectKey);
  if (isValidNtfyTopic(current.ntfyTopic)) {
    return current;
  }
  return await saveReminderSettingsRecord(projectKey, {
    ...current,
    pushEnabled: current.pushEnabled !== false,
  });
}

/**
 * Returns all project keys that have saved reminder settings.
 */
export async function listReminderProjects() {
  const indexed = await kvs.get(REMINDER_PROJECTS_INDEX_KEY);
  return Array.isArray(indexed) ? indexed : [];
}

/**
 * Gets the daily reminder due banner record for a project & date.
 */
export async function getReminderBannerRecord(projectKey, date) {
  const safeProject = String(projectKey || '').trim().toUpperCase();
  const dateKey = getDateKey(date);
  return (await kvs.get(`reminder:due:${safeProject}:${dateKey}`)) || null;
}

/**
 * Sets or clears the daily reminder due banner record in KVS.
 */
export async function setReminderBannerRecord(projectKey, date, bannerState) {
  const safeProject = String(projectKey || '').trim().toUpperCase();
  const dateKey = getDateKey(date);
  const key = `reminder:due:${safeProject}:${dateKey}`;
  if (!bannerState) {
    await kvs.delete(key);
    return null;
  }
  await kvs.set(key, bannerState);
  return bannerState;
}
