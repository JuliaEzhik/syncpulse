/**
 * SyncPulse — Jira Project Page ("Daily Sync") built with Forge UI Kit (@forge/react).
 *
 * Follows Atlassian Design System (ADS) best practices:
 * - Uniform-height, scannable review cards with calm metadata hierarchy
 * - Full Ticket / Update Preview Modal showing 100% of description/comment, commit link,
 *   and AI evidence; the preview itself is editable, with Save (pending only) and
 *   Close confirmation for unsaved edits. Jira summary limit is 255 characters.
 * - Native Tabs (Review Inbox, Quiet Tickets, Setup & Settings) and verified ADS tokens only
 */
import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  AdfRenderer,
  Badge,
  Box,
  Button,
  ButtonGroup,
  Checkbox,
  Code,
  EmptyState,
  ErrorMessage,
  Heading,
  HelperMessage,
  Icon,
  Inline,
  Label,
  Link,
  LinkButton,
  LoadingButton,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  Pressable,
  SectionMessage,
  SectionMessageAction,
  Select,
  Spinner,
  Stack,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  TextArea,
  Textfield,
  Toggle,
  useProductContext,
  xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';

// ============================================================================
// Atlassian Design System styles (strictly verified @atlaskit/forge-react-types tokens)
// ============================================================================

const pageContainerStyles = xcss({
  width: '100%',
  paddingBlock: 'space.250',
  paddingInline: 'space.150',
});

const metricTileStyles = xcss({
  backgroundColor: 'elevation.surface',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.medium',
  paddingBlock: 'space.150',
  paddingInline: 'space.200',
  minWidth: 'size.1000',
  flexGrow: 1,
});

const proposalCardStyles = xcss({
  backgroundColor: 'elevation.surface.raised',
  boxShadow: 'elevation.shadow.raised',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.medium',
  padding: 'space.250',
  width: '100%',
});

const modalPreviewSectionStyles = xcss({
  backgroundColor: 'elevation.surface.sunken',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.medium',
  padding: 'space.200',
});

const modalMetaBarStyles = xcss({
  backgroundColor: 'elevation.surface',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.small',
  paddingBlock: 'space.150',
  paddingInline: 'space.200',
});

const settingsCardStyles = xcss({
  backgroundColor: 'elevation.surface',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.medium',
  padding: 'space.250',
});

const sunkenContainerStyles = xcss({
  backgroundColor: 'elevation.surface.sunken',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.medium',
  padding: 'space.200',
});

const evidenceBoxStyles = xcss({
  backgroundColor: 'elevation.surface.sunken',
  borderColor: 'color.border.information',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.small',
  padding: 'space.150',
});

const quietRowStyles = xcss({
  backgroundColor: 'elevation.surface',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.medium',
  paddingBlock: 'space.150',
  paddingInline: 'space.200',
});

const accordionHeaderStyles = xcss({
  backgroundColor: 'elevation.surface',
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.medium',
  paddingBlock: 'space.150',
  paddingInline: 'space.200',
  width: '100%',
});

const ticketTitlePressableStyles = xcss({
  padding: 'space.0',
});

const tabContentStyles = xcss({
  paddingBlockStart: 'space.250',
  width: '100%',
});

const actionSelectWrapperStyles = xcss({
  minWidth: 'size.1000',
});

const modalFooterStartStyles = xcss({
  width: '100%',
});

const modalCloseButtonStyles = xcss({
  padding: 'space.050',
  borderRadius: 'radius.small',
});

// ============================================================================
// Constants & formatting helpers
// ============================================================================

const JIRA_SUMMARY_MAX_LENGTH = 255;
const JIRA_SUMMARY_RECOMMENDED_LENGTH = 120;
const CREATE_NEW_TICKET_VALUE = '__CREATE_NEW__';

const SOURCE_META = {
  copilot: { label: 'Copilot', appearance: 'information' },
  cursor: { label: 'Cursor', appearance: 'discovery' },
  claude: { label: 'Claude', appearance: 'warning' },
  manual: { label: 'Manual', appearance: 'neutral' },
  other: { label: 'Other AI', appearance: 'neutral' },
};

const MCP_SERVER_URL =
  'https://mcp.atlassian.com/forge/037419aa-50b7-45e1-8c2f-db4d515d01ae';

const SOURCE_LABELS = {
  copilot: 'Copilot',
  cursor: 'Cursor',
  claude: 'Claude',
  manual: 'Manual',
  other: 'Other AI',
};

const CONFIDENCE_META = {
  high: { label: 'High confidence', appearance: 'success' },
  medium: { label: 'Medium confidence', appearance: 'warning' },
  low: { label: 'Low confidence', appearance: 'danger' },
};

const ACTION_META = {
  transition_done: { label: 'Move to Done', targetLabel: 'Done', appearance: 'success' },
  keep_in_progress: {
    label: 'Move to In Progress',
    targetLabel: 'In Progress',
    appearance: 'inprogress',
  },
  comment_only: { label: 'Comment only', targetLabel: null, appearance: 'neutral' },
  create_ticket: { label: 'New Task', targetLabel: null, appearance: 'discovery' },
};

const MATCHED_ACTION_OPTIONS = [
  { label: 'Move to Done', value: 'transition_done' },
  { label: 'Move to In Progress', value: 'keep_in_progress' },
  { label: 'Comment only (keep current status)', value: 'comment_only' },
];

const ALL_REMINDER_DAYS = [0, 1, 2, 3, 4, 5, 6];
const WEEKDAY_REMINDER_DAYS = [1, 2, 3, 4, 5];
const REMINDER_DAY_OPTIONS = [
  { value: 1, label: 'Mon' },
  { value: 2, label: 'Tue' },
  { value: 3, label: 'Wed' },
  { value: 4, label: 'Thu' },
  { value: 5, label: 'Fri' },
  { value: 6, label: 'Sat' },
  { value: 0, label: 'Sun' },
];

const SOURCE_OPTIONS = [
  { label: 'Cursor', value: 'cursor' },
  { label: 'Microsoft Copilot', value: 'copilot' },
  { label: 'Claude', value: 'claude' },
  { label: 'Other AI', value: 'other' },
  { label: 'Manual', value: 'manual' },
];

function normalizeReminderDays(rawDays) {
  if (!Array.isArray(rawDays) || rawDays.length === 0) {
    return [...ALL_REMINDER_DAYS];
  }
  return rawDays
    .map((value) => Number.parseInt(value, 10))
    .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6);
}

function formatReminderDaysSummary(days) {
  const unique = Array.from(new Set(days || []));
  if (unique.length === 0) return 'No days selected';
  if (unique.length === 7) return 'Every day';
  const isWeekdays =
    unique.length === 5 && WEEKDAY_REMINDER_DAYS.every((d) => unique.includes(d));
  if (isWeekdays) return 'Weekdays (Mon–Fri)';
  return REMINDER_DAY_OPTIONS.filter((opt) => unique.includes(opt.value))
    .map((opt) => opt.label)
    .join(', ');
}

function getBrowserTimezone(productContext) {
  if (productContext?.timezone) return productContext.timezone;
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch (_err) {
    return 'UTC';
  }
}

function getIssueBrowseUrl(productContext, issueKey) {
  if (!issueKey) return null;
  const siteUrl = String(productContext?.siteUrl || '').replace(/\/$/, '');
  return siteUrl ? `${siteUrl}/browse/${issueKey}` : `/browse/${issueKey}`;
}

function getDailySyncPageUrl(productContext, projectKey) {
  const location = String(productContext?.extension?.location || '').trim();
  if (/^https:\/\/.+/i.test(location)) return location;
  const siteUrl = String(productContext?.siteUrl || '').replace(/\/$/, '');
  const projectType = String(productContext?.extension?.project?.type || 'software');
  const appId = '037419aa-50b7-45e1-8c2f-db4d515d01ae';
  const moduleKey = productContext?.moduleKey || 'syncpulse-daily-sync';
  if (!siteUrl || !projectKey) return '';
  return `${siteUrl}/jira/${projectType}/projects/${projectKey}/apps/${appId}/${moduleKey}`;
}

function trimOnWordBoundary(text, maxChars) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return { text: clean, truncated: false };
  const slice = clean.slice(0, maxChars - 1);
  const lastSpace = slice.lastIndexOf(' ');
  const trimmed = (lastSpace > Math.floor(maxChars * 0.55) ? slice.slice(0, lastSpace) : slice).trim();
  return { text: `${trimmed}…`, truncated: true };
}

/**
 * Splits a multi-line / bulleted Jira comment or description into clean lines
 * for full-content rendering inside the Ticket Preview modal.
 */
function splitReadableLines(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

// ============================================================================
// Main Daily Sync Project Page
// ============================================================================

const App = () => {
  const context = useProductContext();
  const projectKey = context?.extension?.project?.key || '';

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [inbox, setInbox] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [activeTab, setActiveTab] = useState(0);

  // Per-card local editable state keyed by update.id
  const [commentDrafts, setCommentDrafts] = useState({});
  const [titleDrafts, setTitleDrafts] = useState({});
  const [ticketOverrides, setTicketOverrides] = useState({});
  const [actionOverrides, setActionOverrides] = useState({});
  const [expandedEvidenceIds, setExpandedEvidenceIds] = useState({});
  const [busyCardIds, setBusyCardIds] = useState({});
  const [approvingAll, setApprovingAll] = useState(false);
  const [dismissingAll, setDismissingAll] = useState(false);

  // Ticket Preview Modal state
  const [previewItemId, setPreviewItemId] = useState(null);
  const [savingPreview, setSavingPreview] = useState(false);
  const [unsavedClosePrompt, setUnsavedClosePrompt] = useState(false);
  const [previewSaveNotice, setPreviewSaveNotice] = useState(null);
  const [previewFormError, setPreviewFormError] = useState(null);
  const [previewDescriptionExpanded, setPreviewDescriptionExpanded] = useState(false);
  const [previewEvidenceExpanded, setPreviewEvidenceExpanded] = useState(false);

  // Quiet ticket quick-note state
  const [quietBusyKeys, setQuietBusyKeys] = useState({});
  const [openNoteKey, setOpenNoteKey] = useState(null);
  const [quietNoteText, setQuietNoteText] = useState('');
  const [quietSectionExpanded, setQuietSectionExpanded] = useState(true);
  const [updatedSectionExpanded, setUpdatedSectionExpanded] = useState(true);
  const [ticketDetailsKey, setTicketDetailsKey] = useState(null);
  const [ticketDetails, setTicketDetails] = useState(null);
  const [loadingTicketDetails, setLoadingTicketDetails] = useState(false);
  const [ticketDetailsError, setTicketDetailsError] = useState(null);

  // Daily reminder settings state
  const [reminderEnabled, setReminderEnabled] = useState(false);
  const [reviewTime, setReviewTime] = useState('17:30');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [reminderDays, setReminderDays] = useState([...ALL_REMINDER_DAYS]);
  const [pushEnabled, setPushEnabled] = useState(true);
  const [ntfyTopic, setNtfyTopic] = useState('');
  const [ntfySubscribeUrl, setNtfySubscribeUrl] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);
  const [sendingTestPush, setSendingTestPush] = useState(false);

  // Judge / Demo tools state
  const [seedingDemo, setSeedingDemo] = useState(false);
  const [chatSource, setChatSource] = useState(SOURCE_OPTIONS[0]);
  const [chatSummaryText, setChatSummaryText] = useState('');
  const [parsingChat, setParsingChat] = useState(false);

  const loadInbox = useCallback(
    async ({ silent = false } = {}) => {
      if (!projectKey) return;
      if (silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      try {
        const tz = getBrowserTimezone(context);
        const offset = new Date().getTimezoneOffset();
        const data = await invoke('getInboxState', {
          projectKey,
          timezone: tz,
          timezoneOffsetMinutes: offset,
          dailySyncUrl: getDailySyncPageUrl(context, projectKey),
          siteUrl: context?.siteUrl || '',
        });
        setInbox(data);

        const nextComments = {};
        const nextTitles = {};
        for (const item of data.pending || []) {
          nextComments[item.id] = item.proposedComment || '';
          if (item.proposedTitle) {
            nextTitles[item.id] = item.proposedTitle;
          }
        }
        setCommentDrafts(nextComments);
        setTitleDrafts(nextTitles);
        setTicketOverrides({});
        setActionOverrides({});

        if (data.reminderSettings) {
          setReminderEnabled(Boolean(data.reminderSettings.enabled));
          setReviewTime(data.reminderSettings.reviewTime || '17:30');
          setWebhookUrl(data.reminderSettings.webhookUrl || '');
          setReminderDays(normalizeReminderDays(data.reminderSettings.days));
          setPushEnabled(data.reminderSettings.pushEnabled !== false);
          setNtfyTopic(data.reminderSettings.ntfyTopic || '');
          setNtfySubscribeUrl(data.reminderSettings.ntfySubscribeUrl || '');
        }
      } catch (err) {
        setFeedback({
          appearance: 'error',
          title: 'Could not load Daily Sync inbox',
          message: err?.message || 'Unexpected error communicating with Jira.',
        });
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [projectKey, context]
  );

  useEffect(() => {
    if (projectKey) {
      loadInbox();
    }
  }, [projectKey, loadInbox]);

  const setCardBusy = (id, isBusy) => {
    setBusyCardIds((prev) => ({ ...prev, [id]: isBusy }));
  };

  const openTicketPreview = (itemId) => {
    setPreviewItemId(itemId);
    setUnsavedClosePrompt(false);
    setPreviewSaveNotice(null);
    setPreviewFormError(null);
    setPreviewDescriptionExpanded(false);
    setPreviewEvidenceExpanded(false);
  };

  const closeTicketPreview = () => {
    setPreviewItemId(null);
    setUnsavedClosePrompt(false);
    setPreviewSaveNotice(null);
    setPreviewFormError(null);
    setPreviewDescriptionExpanded(false);
    setPreviewEvidenceExpanded(false);
  };

  const collectPreviewEdits = (item) => {
    const { selectedTicketKey, isCreateTicket, effectiveAction } =
      resolveProposalTarget(item);
    const liveTicket = selectedTicketKey
      ? (inbox?.activeTickets || []).find((ticket) => ticket.key === selectedTicketKey)
      : null;
    return {
      projectKey,
      matchedTicketKey: selectedTicketKey,
      matchedTicketSummary: isCreateTicket
        ? null
        : liveTicket?.summary || item.matchedTicketSummary || null,
      proposedAction: effectiveAction,
      proposedComment: commentDrafts[item.id] ?? item.proposedComment ?? '',
      proposedTitle: (titleDrafts[item.id] ?? item.proposedTitle ?? '').trim(),
      commitUrl: item.commitUrl || null,
    };
  };

  const hasUnsavedPreviewChanges = (item) => {
    if (!item) return false;
    const edits = collectPreviewEdits(item);
    const originalTicket = item.matchedTicketKey || null;
    const originalAction = item.proposedAction || 'comment_only';
    const originalComment = String(item.proposedComment || '');
    const originalTitle = String(item.proposedTitle || '').trim();
    return (
      (edits.matchedTicketKey || null) !== originalTicket ||
      edits.proposedAction !== originalAction ||
      String(edits.proposedComment) !== originalComment ||
      String(edits.proposedTitle || '') !== originalTitle
    );
  };

  const revertPreviewDrafts = (item) => {
    if (!item) return;
    setCommentDrafts((prev) => ({ ...prev, [item.id]: item.proposedComment || '' }));
    setTitleDrafts((prev) => ({ ...prev, [item.id]: item.proposedTitle || '' }));
    setTicketOverrides((prev) => {
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
    setActionOverrides((prev) => {
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
  };

  const requestCloseTicketPreview = () => {
    const item = previewItemId
      ? (inbox?.pending || []).find((entry) => entry.id === previewItemId)
      : null;
    if (item && hasUnsavedPreviewChanges(item)) {
      setUnsavedClosePrompt(true);
      return;
    }
    closeTicketPreview();
  };

  const handleSavePreviewEdits = async (item, { closeAfter = false } = {}) => {
    if (!item) return false;
    const edits = collectPreviewEdits(item);
    if (!String(edits.proposedComment || '').trim()) {
      setUnsavedClosePrompt(false);
      setPreviewFormError('Comment or description text cannot be empty.');
      return false;
    }
    if (
      edits.proposedAction === 'create_ticket' &&
      (!edits.proposedTitle || edits.proposedTitle.length > JIRA_SUMMARY_MAX_LENGTH)
    ) {
      setUnsavedClosePrompt(false);
      setPreviewFormError(
        edits.proposedTitle
          ? `Jira limits ticket summaries to ${JIRA_SUMMARY_MAX_LENGTH} characters.`
          : 'A ticket summary is required to create a Jira Task.'
      );
      return false;
    }

    setSavingPreview(true);
    setFeedback(null);
    setPreviewFormError(null);
    try {
      await invoke('savePendingEdits', {
        updateId: item.storageKey || item.id,
        date: inbox?.date,
        edits,
      });
      setUnsavedClosePrompt(false);
      if (closeAfter) {
        closeTicketPreview();
        setFeedback({
          appearance: 'success',
          title: 'Changes saved',
          message: 'Your edits were saved to this pending proposal. Jira was not changed.',
        });
      } else {
        setPreviewSaveNotice('Changes saved to this pending proposal. Jira was not changed.');
      }
      await loadInbox({ silent: true });
      return true;
    } catch (err) {
      setUnsavedClosePrompt(false);
      setPreviewFormError(err?.message || 'Unexpected error saving changes.');
      return false;
    } finally {
      setSavingPreview(false);
    }
  };

  const resolveProposalTarget = (item) => {
    const selectedTicketKey =
      ticketOverrides[item.id] !== undefined
        ? ticketOverrides[item.id]
        : item.matchedTicketKey || null;
    const rawAction = actionOverrides[item.id] ?? item.proposedAction;
    const isCreateTicket = !selectedTicketKey || rawAction === 'create_ticket';
    const effectiveAction = isCreateTicket
      ? 'create_ticket'
      : rawAction === 'create_ticket'
        ? 'comment_only'
        : rawAction;
    return {
      selectedTicketKey: isCreateTicket ? null : selectedTicketKey,
      isCreateTicket,
      effectiveAction,
    };
  };

  const handleTargetTicketChange = (item, nextValue) => {
    if (!nextValue || nextValue === CREATE_NEW_TICKET_VALUE) {
      setTicketOverrides((prev) => ({ ...prev, [item.id]: null }));
      setActionOverrides((prev) => ({ ...prev, [item.id]: 'create_ticket' }));
      if (!(titleDrafts[item.id] ?? item.proposedTitle)) {
        const firstLine =
          splitReadableLines(commentDrafts[item.id] ?? item.proposedComment ?? '')[0] || '';
        const suggested = firstLine.replace(/^[-*•–—]\s+/, '').slice(0, 100).trim();
        if (suggested) {
          setTitleDrafts((prev) => ({ ...prev, [item.id]: suggested }));
        }
      }
      return;
    }

    setTicketOverrides((prev) => ({ ...prev, [item.id]: nextValue }));
    setActionOverrides((prev) => {
      const current = prev[item.id] ?? item.proposedAction;
      if (current && current !== 'create_ticket') return prev;
      return { ...prev, [item.id]: 'comment_only' };
    });
  };

  // Approve a single card with any edits from the preview modal
  const handleApproveCard = async (item) => {
    const { selectedTicketKey, isCreateTicket, effectiveAction } =
      resolveProposalTarget(item);
    const effectiveTitle = (titleDrafts[item.id] ?? item.proposedTitle ?? '').trim();

    if (isCreateTicket && (!effectiveTitle || effectiveTitle.length > JIRA_SUMMARY_MAX_LENGTH)) {
      openTicketPreview(item.id);
      return;
    }

    setCardBusy(item.id, true);
    setFeedback(null);
    try {
      const edits = {
        projectKey,
        matchedTicketKey: selectedTicketKey,
        proposedAction: effectiveAction,
        proposedComment: commentDrafts[item.id] ?? item.proposedComment,
        proposedTitle: effectiveTitle || item.proposedTitle,
        commitUrl: item.commitUrl || null,
      };

      const res = await invoke('applyUpdate', {
        updateId: item.storageKey || item.id,
        date: inbox?.date,
        edits,
      });

      if (previewItemId === item.id) {
        closeTicketPreview();
      }
      setFeedback({
        appearance: 'success',
        title: 'Update applied to Jira',
        message: res?.appliedResult?.summary || 'Approved and synced to Jira.',
      });
      await loadInbox({ silent: true });
    } catch (err) {
      setFeedback({
        appearance: 'error',
        title: 'Could not apply update',
        message: err?.message || 'Jira API request failed.',
      });
    } finally {
      setCardBusy(item.id, false);
    }
  };

  // Dismiss a single card without mutating Jira
  const handleDismissCard = async (item) => {
    setCardBusy(item.id, true);
    setFeedback(null);
    try {
      await invoke('dismissUpdate', {
        updateId: item.storageKey || item.id,
        date: inbox?.date,
      });
      if (previewItemId === item.id) {
        closeTicketPreview();
      }
      setFeedback({
        appearance: 'information',
        title: 'Proposal dismissed',
        message: 'Removed from today’s inbox. No changes were made in Jira.',
      });
      await loadInbox({ silent: true });
    } catch (err) {
      setFeedback({
        appearance: 'error',
        title: 'Could not dismiss proposal',
        message: err?.message || 'Unexpected error.',
      });
    } finally {
      setCardBusy(item.id, false);
    }
  };

  // Approve all pending updates in sequence
  const handleApproveAll = async () => {
    if (!inbox?.pending?.length) return;
    setApprovingAll(true);
    setFeedback(null);
    try {
      const editsById = {};
      for (const item of inbox.pending) {
        const { selectedTicketKey, effectiveAction } = resolveProposalTarget(item);
        editsById[item.id] = {
          projectKey,
          matchedTicketKey: selectedTicketKey,
          proposedAction: effectiveAction,
          proposedComment: commentDrafts[item.id] ?? item.proposedComment,
          proposedTitle: (titleDrafts[item.id] ?? item.proposedTitle ?? '').slice(
            0,
            JIRA_SUMMARY_MAX_LENGTH
          ),
          commitUrl: item.commitUrl || null,
        };
      }

      const res = await invoke('approveAll', {
        projectKey,
        date: inbox.date,
        editsById,
      });

      closeTicketPreview();
      setFeedback({
        appearance: res.failed > 0 ? 'warning' : 'success',
        title:
          res.failed > 0
            ? `Applied ${res.succeeded} of ${res.total} updates`
            : `All ${res.succeeded} updates applied to Jira`,
        message:
          res.failed > 0
            ? `${res.failed} update(s) failed and remain in your inbox for review.`
            : 'Your sprint board is up to date.',
      });
      await loadInbox({ silent: true });
    } catch (err) {
      setFeedback({
        appearance: 'error',
        title: 'Approve all failed',
        message: err?.message || 'Unexpected error.',
      });
    } finally {
      setApprovingAll(false);
    }
  };

  // Dismiss all pending proposals without touching Jira
  const handleDismissAll = async () => {
    if (!inbox?.pending?.length) return;
    setDismissingAll(true);
    setFeedback(null);
    try {
      const res = await invoke('dismissAll', {
        projectKey,
        date: inbox.date,
      });
      closeTicketPreview();
      setFeedback({
        appearance: 'information',
        title: `Dismissed ${res?.dismissedCount || 0} proposal(s)`,
        message: 'Pending inbox cleared. No changes were made in Jira.',
      });
      await loadInbox({ silent: true });
    } catch (err) {
      setFeedback({
        appearance: 'error',
        title: 'Dismiss all failed',
        message: err?.message || 'Unexpected error.',
      });
    } finally {
      setDismissingAll(false);
    }
  };

  // 1-click quick action on a Quiet Sprint Ticket
  const handleQuietQuickAction = async (ticketKey, action, note = '') => {
    setQuietBusyKeys((prev) => ({ ...prev, [ticketKey]: true }));
    setFeedback(null);
    try {
      const res = await invoke('quickUpdateQuietTicket', {
        projectKey,
        ticketKey,
        action,
        note,
        date: inbox?.date,
      });
      setOpenNoteKey(null);
      setQuietNoteText('');
      setFeedback({
        appearance: 'success',
        title: 'Quiet ticket updated',
        message: res?.summary || `Updated ${ticketKey}.`,
      });
      await loadInbox({ silent: true });
    } catch (err) {
      setFeedback({
        appearance: 'error',
        title: `Could not update ${ticketKey}`,
        message: err?.message || 'Jira API request failed.',
      });
    } finally {
      setQuietBusyKeys((prev) => ({ ...prev, [ticketKey]: false }));
    }
  };

  // Save Daily Reminder settings
  const handleSaveReminderSettings = async () => {
    if (reminderEnabled && reminderDays.length === 0) {
      setFeedback({
        appearance: 'error',
        title: 'Invalid reminder settings',
        message: 'Select at least one reminder day.',
      });
      return;
    }
    setSavingSettings(true);
    setFeedback(null);
    try {
      const res = await invoke('saveReminderSettings', {
        projectKey,
        enabled: reminderEnabled,
        reviewTime: reviewTime.trim(),
        timezone: getBrowserTimezone(context),
        timezoneOffsetMinutes: new Date().getTimezoneOffset(),
        webhookUrl: webhookUrl.trim(),
        days: reminderDays,
        pushEnabled,
        dailySyncUrl: getDailySyncPageUrl(context, projectKey),
        siteUrl: context?.siteUrl || '',
      });
      if (res?.settings) {
        setNtfyTopic(res.settings.ntfyTopic || '');
        setNtfySubscribeUrl(res.settings.ntfySubscribeUrl || '');
        setPushEnabled(res.settings.pushEnabled !== false);
      }
      setFeedback({
        appearance: 'success',
        title: 'Daily reminder settings saved',
        message: res?.settings?.enabled
          ? `Hourly check enabled for ${res.settings.reviewTime} (${res.settings.timezone}) on the selected days.${
              res.settings.pushEnabled !== false
                ? ' Desktop push will fire with an Open Daily Sync button.'
                : ''
            }`
          : 'Daily review reminders are paused.',
      });
    } catch (err) {
      setFeedback({
        appearance: 'error',
        title: 'Invalid reminder settings',
        message: err?.message || 'Could not save reminder settings.',
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSendTestPush = async () => {
    setSendingTestPush(true);
    setFeedback(null);
    try {
      const res = await invoke('sendTestReminderPush', {
        projectKey,
        date: inbox?.date,
        dailySyncUrl: getDailySyncPageUrl(context, projectKey),
      });
      if (res?.ntfySubscribeUrl) {
        setNtfySubscribeUrl(res.ntfySubscribeUrl);
      }
      setFeedback({
        appearance: 'success',
        title: 'Test push sent',
        message:
          'Check your desktop or phone notification. Use Open Daily Sync on the push to return to this page.',
      });
    } catch (err) {
      setFeedback({
        appearance: 'error',
        title: 'Could not send test push',
        message: err?.message || 'Desktop push delivery failed.',
      });
    } finally {
      setSendingTestPush(false);
    }
  };

  // Dismiss today's reminder due banner
  const handleDismissBanner = async () => {
    try {
      await invoke('dismissReminderBanner', {
        projectKey,
        date: inbox?.date,
      });
      setInbox((prev) => (prev ? { ...prev, reminderBanner: null } : prev));
    } catch (_err) {
      // Ignore dismiss error silently
    }
  };

  // Seed Data Engineer demo proposals
  const handleLoadDemoData = async () => {
    setSeedingDemo(true);
    setFeedback(null);
    try {
      const res = await invoke('loadDemoData', {
        projectKey,
        date: inbox?.date,
      });
      setFeedback({
        appearance: 'success',
        title: 'Data Engineer demo loaded',
        message: `Queued ${res.seededCount} proposals. Click Preview & Edit on any card to inspect full details before approving.`,
      });
      setActiveTab(0);
      await loadInbox({ silent: true });
    } catch (err) {
      setFeedback({
        appearance: 'error',
        title: 'Could not load demo data',
        message: err?.message || 'Unexpected error.',
      });
    } finally {
      setSeedingDemo(false);
    }
  };

  // Parse pasted AI chat summary against open Jira issues
  const handleParseChatSummary = async () => {
    if (!chatSummaryText.trim()) return;
    setParsingChat(true);
    setFeedback(null);
    try {
      const res = await invoke('parseChatSummary', {
        projectKey,
        sourceTool: chatSource?.value || 'cursor',
        workSummary: chatSummaryText,
        chatText: chatSummaryText,
        date: inbox?.date,
      });
      setChatSummaryText('');
      setFeedback({
        appearance: 'success',
        title: `Queued ${res.queuedCount} proposal(s) for review`,
        message:
          res.message ||
          'Open Preview & Edit on any card to inspect the full ticket description before approving.',
      });
      setActiveTab(0);
      await loadInbox({ silent: true });
    } catch (err) {
      setFeedback({
        appearance: 'error',
        title: 'Could not analyze AI chat summary',
        message: err?.message || 'Unexpected error.',
      });
    } finally {
      setParsingChat(false);
    }
  };

  if (!context || loading) {
    return (
      <Box xcss={pageContainerStyles}>
        <Inline space="space.150" alignBlock="center">
          <Spinner size="medium" />
          <Text color="color.text.subtle">Loading SyncPulse Daily Sync...</Text>
        </Inline>
      </Box>
    );
  }

  const pendingItems = inbox?.pending || [];
  const quietTickets = inbox?.quietTickets || [];
  const openActiveToday = inbox?.openActiveToday || [];
  const totalOpenTickets = quietTickets.length + openActiveToday.length;
  const activeTicketMap = new Map((inbox?.activeTickets || []).map((t) => [t.key, t]));
  const reminderBanner = inbox?.reminderBanner || null;
  const approvedToday = inbox?.counts?.approvedToday || 0;
  const dismissedToday = inbox?.counts?.dismissedToday || 0;

  // Resolve active Ticket Preview Modal item (if open)
  const previewItem = previewItemId
    ? pendingItems.find((item) => item.id === previewItemId) || null
    : null;

  const toggleOpenTicketNote = (ticketKey) => {
    if (openNoteKey === ticketKey) {
      setOpenNoteKey(null);
      setQuietNoteText('');
    } else {
      setOpenNoteKey(ticketKey);
      setQuietNoteText('');
    }
  };

  const closeTicketDetails = () => {
    setTicketDetailsKey(null);
    setTicketDetails(null);
    setTicketDetailsError(null);
    setLoadingTicketDetails(false);
  };

  const openTicketDetails = async (ticket) => {
    if (!ticket?.key) return;
    setTicketDetailsKey(ticket.key);
    setTicketDetails(ticket);
    setTicketDetailsError(null);
    setLoadingTicketDetails(true);
    try {
      const details = await invoke('getTicketDetails', { ticketKey: ticket.key });
      setTicketDetails((prev) => ({ ...(prev || {}), ...details }));
    } catch (err) {
      setTicketDetailsError(err?.message || `Could not load ${ticket.key} from Jira.`);
    } finally {
      setLoadingTicketDetails(false);
    }
  };

  const renderOpenTicketRow = (
    ticket,
    { notePlaceholder, noteIdPrefix, showTodayActivity = false }
  ) => {
    const isBusy = Boolean(quietBusyKeys[ticket.key]);
    const isNoteOpen = openNoteKey === ticket.key;
    const isInProgress = ticket.statusCategory === 'indeterminate';

    return (
      <Box key={ticket.key} xcss={quietRowStyles}>
        <Stack space="space.100">
          <Inline spread="space-between" alignBlock="center" shouldWrap>
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Pressable
                xcss={ticketTitlePressableStyles}
                onClick={() => openTicketDetails(ticket)}
              >
                <Inline space="space.100" alignBlock="center" shouldWrap>
                  <Code>{ticket.key}</Code>
                  <Text weight="semibold">{ticket.summary}</Text>
                </Inline>
              </Pressable>
              <Lozenge appearance={isInProgress ? 'inprogress' : 'neutral'}>
                {ticket.status}
              </Lozenge>
              {showTodayActivity && (
                <Lozenge
                  appearance={ticket.todayActivity === 'pending' ? 'warning' : 'success'}
                >
                  {ticket.todayActivity === 'pending' ? 'Pending in inbox' : 'Logged today'}
                </Lozenge>
              )}
              <Text size="small" color="color.text.subtle">
                {ticket.assignee}
              </Text>
            </Inline>

            <ButtonGroup label={`Quick actions for ${ticket.key}`}>
              {!isInProgress && (
                <LoadingButton
                  appearance="subtle"
                  spacing="compact"
                  isLoading={isBusy}
                  onClick={() => handleQuietQuickAction(ticket.key, 'in_progress')}
                >
                  In Progress
                </LoadingButton>
              )}
              <LoadingButton
                appearance="subtle"
                spacing="compact"
                isLoading={isBusy}
                onClick={() => handleQuietQuickAction(ticket.key, 'done')}
              >
                Mark Done
              </LoadingButton>
              <Button
                appearance="default"
                spacing="compact"
                isDisabled={isBusy}
                onClick={() => toggleOpenTicketNote(ticket.key)}
              >
                {isNoteOpen ? 'Cancel' : 'Add note'}
              </Button>
            </ButtonGroup>
          </Inline>

          {isNoteOpen && (
            <Inline space="space.100" alignBlock="center">
              <Textfield
                id={`${noteIdPrefix}-${ticket.key}`}
                placeholder={notePlaceholder}
                value={quietNoteText}
                onChange={(e) => setQuietNoteText(e.target.value)}
              />
              <LoadingButton
                appearance="primary"
                spacing="compact"
                isDisabled={!quietNoteText.trim()}
                isLoading={isBusy}
                onClick={() => handleQuietQuickAction(ticket.key, 'note', quietNoteText)}
              >
                Post note
              </LoadingButton>
            </Inline>
          )}
        </Stack>
      </Box>
    );
  };

  const renderTicketAccordion = ({
    title,
    subtitle,
    count,
    isExpanded,
    onToggle,
    children,
  }) => (
    <Stack space="space.100">
      <Pressable xcss={accordionHeaderStyles} onClick={onToggle}>
        <Inline spread="space-between" alignBlock="center" shouldWrap>
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Icon
              glyph={isExpanded ? 'chevron-down' : 'chevron-right'}
              label={isExpanded ? `Hide ${title}` : `Show ${title}`}
              size="small"
            />
            <Heading as="h2" size="small">
              {title}
            </Heading>
            <Badge appearance="neutral">{count}</Badge>
            <Text size="small" color="color.text.subtle">
              {subtitle}
            </Text>
          </Inline>
          <Text size="small" color="color.text.subtle">
            {isExpanded ? 'Hide' : 'Show'}
          </Text>
        </Inline>
      </Pressable>
      {isExpanded ? children : null}
    </Stack>
  );

  const renderPreviewAccordion = ({ title, isExpanded, onToggle, children, panelStyles }) => (
    <Stack space="space.100">
      <Pressable xcss={accordionHeaderStyles} onClick={onToggle}>
        <Inline spread="space-between" alignBlock="center" shouldWrap>
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Icon
              glyph={isExpanded ? 'chevron-down' : 'chevron-right'}
              label={isExpanded ? `Hide ${title}` : `Show ${title}`}
              size="small"
            />
            <Text size="small" weight="semibold" color="color.text.subtle">
              {title}
            </Text>
          </Inline>
          <Text size="small" color="color.text.subtle">
            {isExpanded ? 'Hide' : 'Show'}
          </Text>
        </Inline>
      </Pressable>
      {isExpanded ? <Box xcss={panelStyles}>{children}</Box> : null}
    </Stack>
  );

  const renderTicketPreviewModal = () => {
    if (!previewItem) return null;

    const { selectedTicketKey, isCreateTicket, effectiveAction } =
      resolveProposalTarget(previewItem);
    const liveTicket = selectedTicketKey ? activeTicketMap.get(selectedTicketKey) : null;

    const actionInfo = ACTION_META[effectiveAction] || ACTION_META.comment_only;
    const selectedActionOption =
      MATCHED_ACTION_OPTIONS.find((opt) => opt.value === effectiveAction) ||
      MATCHED_ACTION_OPTIONS[2];

    const sourceLabel = SOURCE_LABELS[previewItem.sourceTool] || SOURCE_LABELS.manual;
    const confidenceInfo = CONFIDENCE_META[previewItem.confidence] || CONFIDENCE_META.medium;

    const effectiveTitle = isCreateTicket
      ? titleDrafts[previewItem.id] ?? previewItem.proposedTitle ?? ''
      : liveTicket?.summary || previewItem.matchedTicketSummary || 'Matched Jira issue';
    const trimmedTitleLength = effectiveTitle.trim().length;
    const titleIsEmpty = isCreateTicket && trimmedTitleLength === 0;
    const titleTooLong = isCreateTicket && effectiveTitle.length > JIRA_SUMMARY_MAX_LENGTH;

    const effectiveBody = commentDrafts[previewItem.id] ?? previewItem.proposedComment ?? '';

    // Build full target ticket picker options: ALL open project tickets + Create New Task
    const openTicketOptions = (inbox?.activeTickets || []).map((t) => ({
      value: t.key,
      label: `${t.key} — ${trimOnWordBoundary(t.summary, 68).text}`,
    }));
    if (selectedTicketKey && !openTicketOptions.some((opt) => opt.value === selectedTicketKey)) {
      openTicketOptions.unshift({
        value: selectedTicketKey,
        label: `${selectedTicketKey} — ${trimOnWordBoundary(previewItem.matchedTicketSummary || 'Matched Jira issue', 68).text}`,
      });
    }
    const targetTicketOptions = [
      ...openTicketOptions,
      {
        value: CREATE_NEW_TICKET_VALUE,
        label: `+ Create new Jira Task in ${projectKey}`,
      },
    ];
    const selectedTargetOption =
      targetTicketOptions.find(
        (opt) => opt.value === (isCreateTicket ? CREATE_NEW_TICKET_VALUE : selectedTicketKey)
      ) || targetTicketOptions[targetTicketOptions.length - 1];

    const isBusy =
      Boolean(busyCardIds[previewItem.id]) ||
      approvingAll ||
      dismissingAll ||
      savingPreview;

    return (
      <Modal onClose={requestCloseTicketPreview} width="large">
        <ModalHeader>
          <ModalTitle>
            {isCreateTicket
              ? `New Jira Task Preview (${projectKey})`
              : `Jira Update Preview — ${selectedTicketKey}`}
          </ModalTitle>
          <Pressable
            xcss={modalCloseButtonStyles}
            padding="space.050"
            isDisabled={isBusy}
            onClick={requestCloseTicketPreview}
          >
            <Icon glyph="cross" label="Close preview" size="small" color="color.icon" />
          </Pressable>
        </ModalHeader>

        <ModalBody>
          <Stack space="space.200">
            {previewFormError ? (
              <SectionMessage appearance="error" title="Could not save changes">
                <Text>{previewFormError}</Text>
              </SectionMessage>
            ) : null}
            {previewSaveNotice ? (
              <SectionMessage appearance="success" title="Saved">
                <Text>{previewSaveNotice}</Text>
              </SectionMessage>
            ) : null}
            <Inline spread="space-between" alignBlock="center" shouldWrap>
              <Text size="small" color="color.text.subtle">
                Read the full proposal here and edit it in place. Save keeps the card pending. Approve writes to Jira.
              </Text>
              <Inline space="space.100" alignBlock="center" shouldWrap>
                <Text size="small" color="color.text.subtle">
                  {`Source: ${sourceLabel}`}
                </Text>
                <Lozenge appearance={confidenceInfo.appearance}>{confidenceInfo.label}</Lozenge>
              </Inline>
            </Inline>

            {/* Target Ticket Picker + Status Control (always editable in Preview & Edit) */}
            <Box xcss={modalMetaBarStyles}>
              <Stack space="space.150">
                <Stack space="space.050">
                  <Label labelFor="modal-target-ticket-select">Assign to Jira Ticket</Label>
                  <Select
                    inputId="modal-target-ticket-select"
                    isDisabled={isBusy}
                    options={targetTicketOptions}
                    value={selectedTargetOption}
                    onChange={(opt) => {
                      if (!opt?.value) return;
                      setPreviewSaveNotice(null);
                      handleTargetTicketChange(previewItem, opt.value);
                    }}
                  />
                  <HelperMessage>
                    Pick any open ticket in {projectKey} to reassign this update, or choose Create new Jira Task.
                  </HelperMessage>
                </Stack>

                <Inline space="space.250" alignBlock="end" shouldWrap>
                  {!isCreateTicket ? (
                    <Box xcss={actionSelectWrapperStyles}>
                      <Stack space="space.050">
                        <Label labelFor="modal-action-select-bar">Status update on Approve</Label>
                        <Select
                          inputId="modal-action-select-bar"
                          spacing="compact"
                          isDisabled={isBusy}
                          options={MATCHED_ACTION_OPTIONS}
                          value={selectedActionOption}
                          onChange={(opt) => {
                            if (!opt?.value) return;
                            setPreviewSaveNotice(null);
                            setActionOverrides((prev) => ({
                              ...prev,
                              [previewItem.id]: opt.value,
                            }));
                          }}
                        />
                      </Stack>
                    </Box>
                  ) : (
                    <Stack space="space.025">
                      <Text size="small" color="color.text.subtle">
                        Status on Approve
                      </Text>
                      <Lozenge appearance="discovery">New Task (To Do)</Lozenge>
                    </Stack>
                  )}

                  {!isCreateTicket && liveTicket?.status && (
                    <Stack space="space.025">
                      <Text size="small" color="color.text.subtle">
                        Transition
                      </Text>
                      <Inline space="space.075" alignBlock="center">
                        <Lozenge appearance="neutral">{liveTicket.status}</Lozenge>
                        {actionInfo.targetLabel ? (
                          <Inline space="space.075" alignBlock="center">
                            <Text color="color.text.subtle">→</Text>
                            <Lozenge appearance={actionInfo.appearance}>
                              {actionInfo.targetLabel}
                            </Lozenge>
                          </Inline>
                        ) : (
                          <Text size="small" color="color.text.subtle">
                            (unchanged)
                          </Text>
                        )}
                      </Inline>
                    </Stack>
                  )}

                  {previewItem.commitUrl && (
                    <Stack space="space.025">
                      <Text size="small" color="color.text.subtle">
                        Commit / PR
                      </Text>
                      <Link href={previewItem.commitUrl} openNewTab>
                        {previewItem.commitUrl}
                      </Link>
                    </Stack>
                  )}
                </Inline>
              </Stack>
            </Box>

            <Stack space="space.200">
              {isCreateTicket ? (
                <Stack space="space.050">
                  <Inline spread="space-between" alignBlock="center">
                    <Label labelFor="modal-task-title">Ticket Summary (Title)</Label>
                    <Text size="small" color="color.text.subtle">
                      {`${effectiveTitle.length} / ${JIRA_SUMMARY_MAX_LENGTH} characters (Jira summary limit)`}
                    </Text>
                  </Inline>
                  <Textfield
                    id="modal-task-title"
                    maxLength={JIRA_SUMMARY_MAX_LENGTH}
                    isInvalid={titleIsEmpty || titleTooLong}
                    isDisabled={isBusy}
                    value={effectiveTitle}
                    placeholder="Concise Jira ticket title (max 255 chars)"
                    onChange={(e) => {
                      setPreviewSaveNotice(null);
                      setPreviewFormError(null);
                      setTitleDrafts((prev) => ({
                        ...prev,
                        [previewItem.id]: e.target.value,
                      }));
                    }}
                  />
                  {titleIsEmpty ? (
                    <ErrorMessage>A ticket summary is required to create a Jira Task.</ErrorMessage>
                  ) : titleTooLong ? (
                    <ErrorMessage>
                      {`Jira limits ticket summaries to ${JIRA_SUMMARY_MAX_LENGTH} characters.`}
                    </ErrorMessage>
                  ) : effectiveTitle.length > JIRA_SUMMARY_RECOMMENDED_LENGTH ? (
                    <HelperMessage>
                      {`Valid for Jira (limit ${JIRA_SUMMARY_MAX_LENGTH} chars), though titles under ${JIRA_SUMMARY_RECOMMENDED_LENGTH} chars scan best on sprint boards.`}
                    </HelperMessage>
                  ) : (
                    <HelperMessage>
                      {`Jira enforces a ${JIRA_SUMMARY_MAX_LENGTH}-character limit on ticket summaries.`}
                    </HelperMessage>
                  )}
                </Stack>
              ) : (
                <Stack space="space.050">
                  <Text size="small" weight="semibold" color="color.text.subtle">
                    Matched Jira Issue
                  </Text>
                  <Heading as="h2" size="medium">
                    {effectiveTitle || 'Matched Jira issue'}
                  </Heading>
                </Stack>
              )}

              <Box xcss={modalPreviewSectionStyles}>
                <Stack space="space.100">
                  <Label labelFor="modal-body-textarea">
                    {isCreateTicket
                      ? 'Full Ticket Description'
                      : 'Full Comment to Post in Jira'}
                  </Label>
                  <TextArea
                    id="modal-body-textarea"
                    minimumRows={8}
                    isDisabled={isBusy}
                    value={effectiveBody}
                    onChange={(e) => {
                      setPreviewSaveNotice(null);
                      setPreviewFormError(null);
                      setCommentDrafts((prev) => ({
                        ...prev,
                        [previewItem.id]: e.target.value,
                      }));
                    }}
                  />
                </Stack>
              </Box>

              {!isCreateTicket && liveTicket?.description
                ? renderPreviewAccordion({
                    title: `Current ${selectedTicketKey} Description in Jira`,
                    isExpanded: previewDescriptionExpanded,
                    onToggle: () => setPreviewDescriptionExpanded((prev) => !prev),
                    panelStyles: modalMetaBarStyles,
                    children: (
                      <Text color="color.text.subtle">{liveTicket.description}</Text>
                    ),
                  })
                : null}

              {previewItem.evidenceQuote
                ? renderPreviewAccordion({
                    title: 'AI Session Evidence',
                    isExpanded: previewEvidenceExpanded,
                    onToggle: () => setPreviewEvidenceExpanded((prev) => !prev),
                    panelStyles: evidenceBoxStyles,
                    children: <Text>{previewItem.evidenceQuote}</Text>,
                  })
                : null}
            </Stack>
          </Stack>
        </ModalBody>

        <ModalFooter>
          <Box xcss={modalFooterStartStyles}>
            <Inline space="space.100" alignBlock="center">
              <Button
                appearance="subtle"
                isDisabled={isBusy}
                onClick={requestCloseTicketPreview}
              >
                Close
              </Button>
              <Button
                appearance="subtle"
                isDisabled={isBusy}
                onClick={() => handleDismissCard(previewItem)}
              >
                Dismiss
              </Button>
            </Inline>
          </Box>
          <LoadingButton
            appearance="default"
            isLoading={savingPreview}
            isDisabled={isBusy || !hasUnsavedPreviewChanges(previewItem)}
            onClick={() => handleSavePreviewEdits(previewItem)}
          >
            Save
          </LoadingButton>
          <LoadingButton
            appearance="primary"
            isLoading={Boolean(busyCardIds[previewItem.id])}
            isDisabled={isBusy || titleIsEmpty || titleTooLong}
            onClick={() => handleApproveCard(previewItem)}
          >
            Approve & Sync to Jira
          </LoadingButton>
        </ModalFooter>
      </Modal>
    );
  };

  const renderUnsavedClosePrompt = () => {
    if (!unsavedClosePrompt || !previewItem) return null;
    const isBusy =
      Boolean(busyCardIds[previewItem.id]) || savingPreview || approvingAll || dismissingAll;

    return (
      <Modal onClose={() => setUnsavedClosePrompt(false)} width="small">
        <ModalHeader>
          <ModalTitle>Save changes?</ModalTitle>
          <Pressable
            xcss={modalCloseButtonStyles}
            padding="space.050"
            isDisabled={isBusy}
            onClick={() => setUnsavedClosePrompt(false)}
          >
            <Icon glyph="cross" label="Keep editing" size="small" color="color.icon" />
          </Pressable>
        </ModalHeader>
        <ModalBody>
          <Stack space="space.100">
            <Text>
              You have unsaved edits on this proposal. Save them and keep the card pending, or dismiss the edits and close.
            </Text>
            {previewFormError ? <ErrorMessage>{previewFormError}</ErrorMessage> : null}
          </Stack>
        </ModalBody>
        <ModalFooter>
          <Box xcss={modalFooterStartStyles}>
            <Inline space="space.100" alignBlock="center">
              <Button
                appearance="subtle"
                isDisabled={isBusy}
                onClick={() => setUnsavedClosePrompt(false)}
              >
                Keep editing
              </Button>
              <Button
                appearance="subtle"
                isDisabled={isBusy}
                onClick={() => {
                  revertPreviewDrafts(previewItem);
                  closeTicketPreview();
                }}
              >
                Dismiss
              </Button>
            </Inline>
          </Box>
          <LoadingButton
            appearance="primary"
            isLoading={savingPreview}
            isDisabled={isBusy}
            onClick={() => handleSavePreviewEdits(previewItem, { closeAfter: true })}
          >
            Save changes
          </LoadingButton>
        </ModalFooter>
      </Modal>
    );
  };

  const renderOpenTicketDetailsModal = () => {
    if (!ticketDetailsKey) return null;

    const ticket = ticketDetails || { key: ticketDetailsKey };
    const browseUrl = getIssueBrowseUrl(context, ticket.key);
    const isInProgress = ticket.statusCategory === 'indeterminate';
    const descriptionLines = splitReadableLines(ticket.description);

    return (
      <Modal onClose={closeTicketDetails} width="large">
        <ModalHeader>
          <ModalTitle>
            {ticket.key}
            {ticket.summary ? ` · ${ticket.summary}` : ''}
          </ModalTitle>
        </ModalHeader>

        <ModalBody>
          <Stack space="space.200">
            <Box xcss={modalMetaBarStyles}>
              <Inline space="space.250" alignBlock="center" shouldWrap>
                <Stack space="space.025">
                  <Text size="small" color="color.text.subtle">
                    Status
                  </Text>
                  <Lozenge appearance={isInProgress ? 'inprogress' : 'neutral'}>
                    {ticket.status || 'Unknown'}
                  </Lozenge>
                </Stack>

                <Stack space="space.025">
                  <Text size="small" color="color.text.subtle">
                    Type
                  </Text>
                  <Text>{ticket.issueType || 'Task'}</Text>
                </Stack>

                <Stack space="space.025">
                  <Text size="small" color="color.text.subtle">
                    Assignee
                  </Text>
                  <Text>{ticket.assignee || 'Unassigned'}</Text>
                </Stack>

                {ticket.priority && (
                  <Stack space="space.025">
                    <Text size="small" color="color.text.subtle">
                      Priority
                    </Text>
                    <Text>{ticket.priority}</Text>
                  </Stack>
                )}
              </Inline>
            </Box>

            {Array.isArray(ticket.labels) && ticket.labels.length > 0 && (
              <Inline space="space.075" shouldWrap>
                {ticket.labels.map((label) => (
                  <Lozenge key={label} appearance="neutral">
                    {label}
                  </Lozenge>
                ))}
              </Inline>
            )}

            {ticketDetailsError && (
              <SectionMessage appearance="error" title={`Could not load ${ticket.key}`}>
                <Text>{ticketDetailsError}</Text>
              </SectionMessage>
            )}

            <Box xcss={modalPreviewSectionStyles}>
              <Stack space="space.100">
                <Text size="small" weight="semibold" color="color.text.subtle">
                  Description
                </Text>
                {loadingTicketDetails ? (
                  <Inline space="space.100" alignBlock="center">
                    <Spinner size="small" />
                    <Text color="color.text.subtle">Loading full ticket details...</Text>
                  </Inline>
                ) : ticket.descriptionAdf ? (
                  <AdfRenderer document={ticket.descriptionAdf} />
                ) : descriptionLines.length > 0 ? (
                  <Stack space="space.075">
                    {descriptionLines.map((line, index) => (
                      <Text key={`ticket-desc-${index}`}>{line}</Text>
                    ))}
                  </Stack>
                ) : (
                  <Text color="color.text.subtle">
                    This ticket has no description in Jira yet.
                  </Text>
                )}
              </Stack>
            </Box>
          </Stack>
        </ModalBody>

        <ModalFooter>
          <Button appearance="subtle" onClick={closeTicketDetails}>
            Close
          </Button>
          {browseUrl && (
            <LinkButton appearance="primary" href={browseUrl} target="_blank">
              Open in Jira
            </LinkButton>
          )}
        </ModalFooter>
      </Modal>
    );
  };

  return (
    <Box xcss={pageContainerStyles}>
      <Stack space="space.250" grow="fill" alignInline="stretch">
        {/* ================================================================
            PAGE HEADER
           ================================================================ */}
        <Inline spread="space-between" alignBlock="center" shouldWrap>
          <Stack space="space.050">
            <Inline space="space.100" alignBlock="center">
              <Heading as="h1" size="large">
                SyncPulse
              </Heading>
              <Lozenge appearance="information">{projectKey}</Lozenge>
            </Inline>
            <Text color="color.text.subtle">
              Review and approve AI-proposed Jira updates before any changes are applied.
            </Text>
          </Stack>

          <ButtonGroup label="Inbox actions">
            <LoadingButton
              appearance="subtle"
              isLoading={refreshing}
              onClick={() => loadInbox({ silent: true })}
            >
              Refresh
            </LoadingButton>
            <Button
              appearance="default"
              isSelected={activeTab === 2}
              onClick={() => setActiveTab(2)}
            >
              Connect AI
            </Button>
            <LoadingButton
              appearance="primary"
              isDisabled={pendingItems.length === 0}
              isLoading={approvingAll}
              onClick={handleApproveAll}
            >
              {`Approve all (${pendingItems.length})`}
            </LoadingButton>
          </ButtonGroup>
        </Inline>

        {/* ================================================================
            TODAY-ONLY STATISTICS STRIP
           ================================================================ */}
        <Stack space="space.100">
          <Inline spread="space-between" alignBlock="center" shouldWrap>
            <Inline space="space.100" alignBlock="center">
              <Text size="small" weight="semibold" color="color.text.subtle">
                Today’s statistics
              </Text>
              <Code>{inbox?.date || 'today'}</Code>
            </Inline>
            <Text size="small" color="color.text.subtle">
              Shows activity for today only (resets daily)
            </Text>
          </Inline>

          <Inline space="space.150" shouldWrap>
            <Box xcss={metricTileStyles}>
              <Stack space="space.050">
                <Text size="small" color="color.text.subtle" weight="semibold">
                  Pending today
                </Text>
                <Inline space="space.100" alignBlock="center">
                  <Heading as="h2" size="medium">
                    {String(pendingItems.length)}
                  </Heading>
                  <Lozenge appearance={pendingItems.length > 0 ? 'inprogress' : 'success'}>
                    {pendingItems.length > 0 ? 'Needs review' : 'Clear'}
                  </Lozenge>
                </Inline>
              </Stack>
            </Box>

            <Box xcss={metricTileStyles}>
              <Stack space="space.050">
                <Text size="small" color="color.text.subtle" weight="semibold">
                  Approved today
                </Text>
                <Inline space="space.100" alignBlock="center">
                  <Heading as="h2" size="medium">
                    {String(approvedToday)}
                  </Heading>
                  <Text size="small" color="color.text.subtle">
                    synced to Jira
                  </Text>
                </Inline>
              </Stack>
            </Box>

            <Box xcss={metricTileStyles}>
              <Stack space="space.050">
                <Text size="small" color="color.text.subtle" weight="semibold">
                  Dismissed today
                </Text>
                <Inline space="space.100" alignBlock="center">
                  <Heading as="h2" size="medium">
                    {String(dismissedToday)}
                  </Heading>
                  <Text size="small" color="color.text.subtle">
                    skipped
                  </Text>
                </Inline>
              </Stack>
            </Box>
          </Inline>
        </Stack>

        {/* ================================================================
            CONTEXTUAL BANNERS
           ================================================================ */}
        {reminderBanner && (
          <SectionMessage
            appearance="warning"
            title={`Daily Sync reminder (${reminderBanner.reviewTime})`}
            actions={[
              <SectionMessageAction key="dismiss-reminder" onClick={handleDismissBanner}>
                Dismiss reminder
              </SectionMessageAction>,
            ]}
          >
            <Text>
              You have {pendingItems.length} pending AI work proposal(s) waiting for review in{' '}
              {projectKey}. Approve or dismiss them so your sprint board stays accurate.
            </Text>
          </SectionMessage>
        )}

        {feedback && (
          <SectionMessage
            appearance={feedback.appearance}
            title={feedback.title}
            actions={[
              <SectionMessageAction key="close-feedback" onClick={() => setFeedback(null)}>
                Dismiss
              </SectionMessageAction>,
            ]}
          >
            <Text>{feedback.message}</Text>
          </SectionMessage>
        )}

        {/* ================================================================
            PRIMARY NAVIGATION TABS
           ================================================================ */}
        <Tabs
          id="syncpulse-daily-sync-tabs"
          selected={activeTab}
          onChange={(index) => setActiveTab(index)}
        >
          <TabList>
            <Tab>{`Review Inbox (${pendingItems.length})`}</Tab>
            <Tab>{`Open Tickets (${totalOpenTickets})`}</Tab>
            <Tab>Setup & Settings</Tab>
          </TabList>

          {/* --------------------------------------------------------------
              TAB 0: REVIEW INBOX (UNIFORM SCANNABLE CARDS)
             -------------------------------------------------------------- */}
          <TabPanel>
            <Box xcss={tabContentStyles}>
              <Stack space="space.200" grow="fill" alignInline="stretch">
                {pendingItems.length > 0 && (
                  <Inline spread="space-between" alignBlock="center" shouldWrap>
                    <Text color="color.text.subtle">
                      Review each proposal, edit comments or target status if needed, then click Approve.
                    </Text>
                    {pendingItems.length > 1 && (
                      <LoadingButton
                        appearance="subtle"
                        spacing="compact"
                        isLoading={dismissingAll}
                        onClick={handleDismissAll}
                      >
                        Dismiss all
                      </LoadingButton>
                    )}
                  </Inline>
                )}

                {pendingItems.length === 0 ? (
                  <Box xcss={sunkenContainerStyles}>
                    <EmptyState
                      header={
                        approvedToday > 0
                          ? 'All caught up for today'
                          : 'No pending AI updates yet'
                      }
                      description={
                        approvedToday > 0
                          ? `${approvedToday} update(s) synced to ${projectKey} today. New summaries from Copilot, Cursor, Claude, or Rovo will appear here for review.`
                          : 'Connect Copilot, Claude, or Cursor in Setup & Settings, or load sample Data Engineer proposals to test the review workflow.'
                      }
                      primaryAction={
                        <Button appearance="primary" onClick={() => setActiveTab(2)}>
                          Connect AI or Demo
                        </Button>
                      }
                      secondaryAction={
                        <LoadingButton
                          appearance="default"
                          isLoading={seedingDemo}
                          onClick={handleLoadDemoData}
                        >
                          Load Demo Proposals
                        </LoadingButton>
                      }
                    />
                  </Box>
                ) : (
                  <Stack space="space.200" grow="fill" alignInline="stretch">
                    {pendingItems.map((item) => {
                      const sourceInfo = SOURCE_META[item.sourceTool] || SOURCE_META.manual;
                      const confidenceInfo =
                        CONFIDENCE_META[item.confidence] || CONFIDENCE_META.medium;
                      const { selectedTicketKey, isCreateTicket, effectiveAction } =
                        resolveProposalTarget(item);
                      const actionInfo =
                        ACTION_META[effectiveAction] || ACTION_META.comment_only;

                      const liveTicket = selectedTicketKey
                        ? activeTicketMap.get(selectedTicketKey)
                        : null;

                      const fullTitle = isCreateTicket
                        ? titleDrafts[item.id] ?? item.proposedTitle ?? 'Untitled new task'
                        : liveTicket?.summary ||
                          item.matchedTicketSummary ||
                          'Matched Jira issue';

                      const rawBody = commentDrafts[item.id] ?? item.proposedComment ?? '';
                      const selectedActionOption =
                        MATCHED_ACTION_OPTIONS.find((opt) => opt.value === effectiveAction) ||
                        MATCHED_ACTION_OPTIONS[2];
                      const isEvidenceOpen = Boolean(expandedEvidenceIds[item.id]);
                      const cardTitle = isCreateTicket
                        ? titleDrafts[item.id] ?? item.proposedTitle ?? ''
                        : fullTitle;
                      const titleTooLong =
                        isCreateTicket && cardTitle.length > JIRA_SUMMARY_MAX_LENGTH;

                      const isBusy = Boolean(busyCardIds[item.id]) || approvingAll || dismissingAll;

                      return (
                        <Box key={item.id} xcss={proposalCardStyles}>
                          <Stack space="space.200" grow="fill" alignInline="stretch">
                            {/* Row 1: Ticket / Task Title + Primary Approve/Dismiss Actions */}
                            <Inline spread="space-between" alignBlock="start" shouldWrap>
                              <Stack space="space.100">
                                {isCreateTicket ? (
                                  <Inline space="space.100" alignBlock="center" shouldWrap>
                                    <Lozenge appearance="discovery">New Task</Lozenge>
                                    <Heading as="h3" size="small">
                                      {fullTitle}
                                    </Heading>
                                  </Inline>
                                ) : (
                                  <Inline space="space.100" alignBlock="center" shouldWrap>
                                    <Code>{selectedTicketKey}</Code>
                                    <Heading as="h3" size="small">
                                      {fullTitle}
                                    </Heading>
                                  </Inline>
                                )}

                                <Inline space="space.100" alignBlock="center" shouldWrap>
                                  {!isCreateTicket && liveTicket?.status && (
                                    <Inline space="space.075" alignBlock="center">
                                      <Lozenge appearance="neutral">{liveTicket.status}</Lozenge>
                                      {actionInfo.targetLabel ? (
                                        <Inline space="space.075" alignBlock="center">
                                          <Text color="color.text.subtle">→</Text>
                                          <Lozenge appearance={actionInfo.appearance}>
                                            {actionInfo.targetLabel}
                                          </Lozenge>
                                        </Inline>
                                      ) : (
                                        <Text size="small" color="color.text.subtle">
                                          (status unchanged)
                                        </Text>
                                      )}
                                    </Inline>
                                  )}
                                  <Lozenge appearance={sourceInfo.appearance}>
                                    {sourceInfo.label}
                                  </Lozenge>
                                  <Lozenge appearance={confidenceInfo.appearance}>
                                    {confidenceInfo.label}
                                  </Lozenge>
                                </Inline>
                              </Stack>

                              <ButtonGroup label={`Actions for ${fullTitle}`}>
                                <Button
                                  appearance="default"
                                  isDisabled={isBusy}
                                  onClick={() => openTicketPreview(item.id)}
                                >
                                  Preview & Edit
                                </Button>
                                <Button
                                  appearance="subtle"
                                  isDisabled={isBusy}
                                  onClick={() => handleDismissCard(item)}
                                >
                                  Dismiss
                                </Button>
                                <LoadingButton
                                  appearance="primary"
                                  isLoading={isBusy}
                                  onClick={() => handleApproveCard(item)}
                                >
                                  Approve
                                </LoadingButton>
                              </ButtonGroup>
                            </Inline>

                            {/* Row 2: New task title input OR status override */}
                            {isCreateTicket ? (
                              <Stack space="space.050">
                                <Inline spread="space-between" alignBlock="center">
                                  <Label labelFor={`title-${item.id}`}>New Jira Task title</Label>
                                  <Text size="small" color="color.text.subtle">
                                    {`${cardTitle.length} / ${JIRA_SUMMARY_MAX_LENGTH}`}
                                  </Text>
                                </Inline>
                                <Textfield
                                  id={`title-${item.id}`}
                                  maxLength={JIRA_SUMMARY_MAX_LENGTH}
                                  isInvalid={titleTooLong}
                                  value={cardTitle}
                                  onChange={(e) =>
                                    setTitleDrafts((prev) => ({
                                      ...prev,
                                      [item.id]: e.target.value,
                                    }))
                                  }
                                  placeholder="Short title for the new Jira Task"
                                />
                              </Stack>
                            ) : (
                              <Box xcss={actionSelectWrapperStyles}>
                                <Stack space="space.050">
                                  <Label labelFor={`action-${item.id}`}>
                                    Status update on Approve
                                  </Label>
                                  <Select
                                    inputId={`action-${item.id}`}
                                    spacing="compact"
                                    isDisabled={isBusy}
                                    options={MATCHED_ACTION_OPTIONS}
                                    value={selectedActionOption}
                                    onChange={(opt) => {
                                      if (!opt?.value) return;
                                      setActionOverrides((prev) => ({
                                        ...prev,
                                        [item.id]: opt.value,
                                      }));
                                    }}
                                  />
                                </Stack>
                              </Box>
                            )}

                            {/* Row 3: Editable Jira comment / description */}
                            <Stack space="space.050">
                              <Label labelFor={`comment-${item.id}`}>
                                {isCreateTicket
                                  ? 'New ticket description'
                                  : 'Comment to post in Jira'}
                              </Label>
                              <TextArea
                                id={`comment-${item.id}`}
                                minimumRows={3}
                                value={rawBody}
                                onChange={(e) =>
                                  setCommentDrafts((prev) => ({
                                    ...prev,
                                    [item.id]: e.target.value,
                                  }))
                                }
                              />
                            </Stack>

                            {/* Row 4: Commit link + AI evidence */}
                            <Inline spread="space-between" alignBlock="center" shouldWrap>
                              {item.commitUrl ? (
                                <Inline space="space.075" alignBlock="center">
                                  <Text size="small" weight="semibold" color="color.text.subtle">
                                    Commit / PR:
                                  </Text>
                                  <Link href={item.commitUrl} openNewTab>
                                    {item.commitUrl}
                                  </Link>
                                </Inline>
                              ) : (
                                <Text size="small" color="color.text.subtle">
                                  No commit link attached
                                </Text>
                              )}

                              {item.evidenceQuote ? (
                                <Button
                                  appearance="subtle"
                                  spacing="compact"
                                  onClick={() =>
                                    setExpandedEvidenceIds((prev) => ({
                                      ...prev,
                                      [item.id]: !prev[item.id],
                                    }))
                                  }
                                >
                                  {isEvidenceOpen ? 'Hide AI evidence' : 'Show AI evidence'}
                                </Button>
                              ) : null}
                            </Inline>

                            {isEvidenceOpen && item.evidenceQuote ? (
                              <Box xcss={evidenceBoxStyles}>
                                <Stack space="space.050">
                                  <Text size="small" weight="semibold" color="color.text.subtle">
                                    Evidence from AI session
                                  </Text>
                                  <Text>{item.evidenceQuote}</Text>
                                </Stack>
                              </Box>
                            ) : null}
                          </Stack>
                        </Box>
                      );
                    })}
                  </Stack>
                )}
              </Stack>
            </Box>
          </TabPanel>

          {/* --------------------------------------------------------------
              TAB 1: OPEN TICKETS (QUIET TODAY + STILL IN PROGRESS TODAY)
             -------------------------------------------------------------- */}
          <TabPanel>
            <Box xcss={tabContentStyles}>
              <Stack space="space.250">
                <Text color="color.text.subtle">
                  {inbox?.ticketScope === 'open_sprint'
                    ? 'All active sprint tickets not yet Done. Click a ticket key or title to read what it is about. Tickets still in progress stay here and continue matching new AI work until marked Done.'
                    : 'All open project tickets not yet Done. Click a ticket key or title to read what it is about. Tickets still in progress stay here and continue matching new AI work until marked Done.'}
                </Text>

                {totalOpenTickets === 0 ? (
                  <Box xcss={sunkenContainerStyles}>
                    <EmptyState
                      header="No open tickets right now"
                      description={`There are no open tickets left in ${projectKey}.`}
                    />
                  </Box>
                ) : (
                  <Stack space="space.150">
                    {renderTicketAccordion({
                      title: 'No AI activity today',
                      subtitle: 'Not mentioned in any AI session today',
                      count: quietTickets.length,
                      isExpanded: quietSectionExpanded,
                      onToggle: () => setQuietSectionExpanded((prev) => !prev),
                      children:
                        quietTickets.length === 0 ? (
                          <Box xcss={modalMetaBarStyles}>
                            <Text size="small" color="color.text.subtle">
                              Every open ticket already has activity logged today.
                            </Text>
                          </Box>
                        ) : (
                          <Stack space="space.100">
                            {quietTickets.slice(0, 15).map((ticket) =>
                              renderOpenTicketRow(ticket, {
                                noteIdPrefix: 'quiet-note',
                                notePlaceholder: `Quick update note for ${ticket.key}...`,
                              })
                            )}
                          </Stack>
                        ),
                    })}

                    {renderTicketAccordion({
                      title: 'Still open — updated today',
                      subtitle: 'Still active for follow-up AI syncs until marked Done',
                      count: openActiveToday.length,
                      isExpanded: updatedSectionExpanded,
                      onToggle: () => setUpdatedSectionExpanded((prev) => !prev),
                      children:
                        openActiveToday.length === 0 ? (
                          <Box xcss={modalMetaBarStyles}>
                            <Text size="small" color="color.text.subtle">
                              No open tickets have been updated in AI sessions today.
                            </Text>
                          </Box>
                        ) : (
                          <Stack space="space.100">
                            {openActiveToday.slice(0, 15).map((ticket) =>
                              renderOpenTicketRow(ticket, {
                                noteIdPrefix: 'active-note',
                                notePlaceholder: `Follow-up note for ${ticket.key}...`,
                                showTodayActivity: true,
                              })
                            )}
                          </Stack>
                        ),
                    })}
                  </Stack>
                )}
              </Stack>
            </Box>
          </TabPanel>

          {/* --------------------------------------------------------------
              TAB 2: SETUP & SETTINGS
             -------------------------------------------------------------- */}
          <TabPanel>
            <Box xcss={tabContentStyles}>
              <Stack space="space.250">
                {/* Card 1: Connect AI Assistants (MCP) */}
                <Box xcss={settingsCardStyles}>
                  <Stack space="space.150">
                    <Stack space="space.050">
                      <Heading as="h2" size="small">
                        Connect AI Assistants (MCP)
                      </Heading>
                      <Text color="color.text.subtle">
                        One shared MCP URL works with Microsoft Copilot, Claude, Cursor, and any MCP client.
                      </Text>
                    </Stack>

                    <Stack space="space.050">
                      <Label labelFor="syncpulse-mcp-url">SyncPulse MCP URL</Label>
                      <Textfield
                        id="syncpulse-mcp-url"
                        isReadOnly
                        isMonospaced
                        value={MCP_SERVER_URL}
                      />
                      <HelperMessage>
                        1. Copy and add this URL as an MCP server in your AI client. 2. Sign in with Atlassian once. 3. After finishing or deploying work, say &apos;Sync my work to Jira&apos; — then review and approve it in Review Inbox.
                      </HelperMessage>
                    </Stack>
                  </Stack>
                </Box>

                {/* Card 2: Daily Reminder Settings */}
                <Box xcss={settingsCardStyles}>
                  <Stack space="space.200">
                    {/* Header: Title + Master Active/Paused Toggle */}
                    <Inline spread="space-between" alignBlock="start" shouldWrap>
                      <Stack space="space.050">
                        <Heading as="h2" size="small">
                          Daily Reminder Settings
                        </Heading>
                        <Text color="color.text.subtle">
                          Get a gentle reminder only when unreviewed proposals are still waiting.
                        </Text>
                      </Stack>

                      <Inline space="space.100" alignBlock="center">
                        <Lozenge appearance={reminderEnabled ? 'success' : 'neutral'}>
                          {reminderEnabled ? 'Active' : 'Paused'}
                        </Lozenge>
                        <Toggle
                          id="reminder-enabled-toggle"
                          label="Enable daily reminder"
                          isChecked={reminderEnabled}
                          onChange={() => setReminderEnabled((prev) => !prev)}
                        />
                      </Inline>
                    </Inline>

                    {/* Section 1: Schedule (Time + Timezone + Days) */}
                    <Box xcss={modalPreviewSectionStyles}>
                      <Stack space="space.200">
                        <Text size="small" weight="semibold" color="color.text.subtle">
                          Schedule
                        </Text>

                        <Inline space="space.250" alignBlock="end" shouldWrap>
                          <Stack space="space.050">
                            <Label labelFor="reminder-time-input">Review time (24h HH:MM)</Label>
                            <Textfield
                              id="reminder-time-input"
                              width="small"
                              value={reviewTime}
                              placeholder="17:30"
                              onChange={(e) => setReviewTime(e.target.value)}
                            />
                          </Stack>

                          <Stack space="space.050">
                            <Label>Local timezone</Label>
                            <Code>{getBrowserTimezone(context)}</Code>
                          </Stack>
                        </Inline>

                        <Stack space="space.075">
                          <Inline spread="space-between" alignBlock="center" shouldWrap>
                            <Label>Active days</Label>
                            <ButtonGroup label="Reminder day presets">
                              <Button
                                appearance="subtle"
                                spacing="compact"
                                isSelected={
                                  reminderDays.length === 5 &&
                                  WEEKDAY_REMINDER_DAYS.every((d) => reminderDays.includes(d))
                                }
                                onClick={() => setReminderDays([...WEEKDAY_REMINDER_DAYS])}
                              >
                                Weekdays
                              </Button>
                              <Button
                                appearance="subtle"
                                spacing="compact"
                                isSelected={reminderDays.length === 7}
                                onClick={() => setReminderDays([...ALL_REMINDER_DAYS])}
                              >
                                Every day
                              </Button>
                            </ButtonGroup>
                          </Inline>

                          <Inline space="space.150" shouldWrap>
                            {REMINDER_DAY_OPTIONS.map((day) => (
                              <Checkbox
                                key={day.value}
                                id={`reminder-day-${day.value}`}
                                label={day.label}
                                isChecked={reminderDays.includes(day.value)}
                                onChange={() => {
                                  setReminderDays((prev) =>
                                    prev.includes(day.value)
                                      ? prev.filter((value) => value !== day.value)
                                      : [...prev, day.value]
                                  );
                                }}
                              />
                            ))}
                          </Inline>

                          {reminderEnabled && reminderDays.length === 0 ? (
                            <ErrorMessage>Select at least one day to enable reminders.</ErrorMessage>
                          ) : (
                            <HelperMessage>
                              Checked hourly on the selected days. Uncheck Sat & Sun to skip weekends.
                            </HelperMessage>
                          )}
                        </Stack>
                      </Stack>
                    </Box>

                    {/* Section 2: Desktop push so the reminder reaches the IDE */}
                    <Box xcss={modalPreviewSectionStyles}>
                      <Stack space="space.150">
                        <Inline spread="space-between" alignBlock="center" shouldWrap>
                          <Stack space="space.050">
                            <Text size="small" weight="semibold" color="color.text.subtle">
                              Desktop push
                            </Text>
                            <Text color="color.text.subtle">
                              Get a notification even while you are coding. The push includes an Open Daily Sync button.
                            </Text>
                          </Stack>
                          <Toggle
                            id="reminder-push-toggle"
                            label="Enable desktop push"
                            isChecked={pushEnabled}
                            onChange={() => setPushEnabled((prev) => !prev)}
                          />
                        </Inline>

                        {pushEnabled ? (
                          <Stack space="space.100">
                            <HelperMessage>
                              1. Open the subscribe page and allow notifications, or install the ntfy app. 2. Keep that subscription on this computer. 3. Send a test push to confirm the Open Daily Sync button.
                            </HelperMessage>
                            {ntfyTopic ? (
                              <Text size="small">
                                Push topic: <Code>{ntfyTopic}</Code>
                              </Text>
                            ) : (
                              <HelperMessage>
                                Save reminder settings once to create your private push topic.
                              </HelperMessage>
                            )}
                            <Inline space="space.100" shouldWrap>
                              {ntfySubscribeUrl ? (
                                <LinkButton
                                  appearance="default"
                                  href={ntfySubscribeUrl}
                                  target="_blank"
                                >
                                  Subscribe to push
                                </LinkButton>
                              ) : null}
                              <LoadingButton
                                appearance="primary"
                                isLoading={sendingTestPush}
                                isDisabled={!reminderEnabled}
                                onClick={handleSendTestPush}
                              >
                                Send test push
                              </LoadingButton>
                            </Inline>
                          </Stack>
                        ) : (
                          <HelperMessage>
                            Desktop push is off. The in-Jira banner still appears when Daily Sync is open.
                          </HelperMessage>
                        )}
                      </Stack>
                    </Box>

                    {/* Section 3: Delivery Channel (Optional Webhook) */}
                    <Stack space="space.050">
                      <Label labelFor="reminder-webhook-input">
                        Teams / Slack Webhook URL (optional)
                      </Label>
                      <Textfield
                        id="reminder-webhook-input"
                        value={webhookUrl}
                        placeholder="https://hooks.slack.com/services/..."
                        onChange={(e) => setWebhookUrl(e.target.value)}
                      />
                      <HelperMessage>
                        Optional extra channel. Slack and Teams messages also include an Open Daily Sync button.
                      </HelperMessage>
                    </Stack>

                    {/* Footer: Live Schedule Summary + Save CTA */}
                    <Inline spread="space-between" alignBlock="center" shouldWrap>
                      <Text size="small" color="color.text.subtle">
                        {reminderEnabled
                          ? `Scheduled: ${reviewTime.trim() || '17:30'} · ${formatReminderDaysSummary(reminderDays)}`
                          : 'Reminders are currently paused.'}
                      </Text>

                      <LoadingButton
                        appearance="primary"
                        isDisabled={reminderEnabled && reminderDays.length === 0}
                        isLoading={savingSettings}
                        onClick={handleSaveReminderSettings}
                      >
                        Save reminder settings
                      </LoadingButton>
                    </Inline>
                  </Stack>
                </Box>

                {/* Card 3: Test & Demo Tools */}
                <Box xcss={sunkenContainerStyles}>
                  <Stack space="space.200">
                    <Stack space="space.050">
                      <Heading as="h2" size="small">
                        Test & Demo Tools
                      </Heading>
                      <Text color="color.text.subtle">
                        Seed sample proposals or paste any AI work summary to test live ticket matching and status guardrails.
                      </Text>
                    </Stack>

                    <Box xcss={settingsCardStyles}>
                      <Inline spread="space-between" alignBlock="center" shouldWrap>
                        <Stack space="space.050">
                          <Text weight="bold">1-Click Data Engineer Demo</Text>
                          <Text color="color.text.subtle">
                            Queues 3 realistic proposals in {projectKey}: a high-confidence Done fix, a brainstorming-only comment with candidate switcher, and an untracked Airflow alert.
                          </Text>
                        </Stack>
                        <LoadingButton
                          appearance="primary"
                          isLoading={seedingDemo}
                          onClick={handleLoadDemoData}
                        >
                          Load Demo
                        </LoadingButton>
                      </Inline>
                    </Box>

                    <Box xcss={settingsCardStyles}>
                      <Stack space="space.150">
                        <Stack space="space.050">
                          <Text weight="bold">Paste AI Work Summary</Text>
                          <Text color="color.text.subtle">
                            Runs the same server-side matcher and status guardrails as the live MCP tool.
                          </Text>
                        </Stack>

                        <Box xcss={actionSelectWrapperStyles}>
                          <Stack space="space.050">
                            <Label labelFor="chat-source-select">Source AI tool</Label>
                            <Select
                              inputId="chat-source-select"
                              spacing="compact"
                              options={SOURCE_OPTIONS}
                              value={chatSource}
                              onChange={(option) => option && setChatSource(option)}
                            />
                          </Stack>
                        </Box>

                        <Stack space="space.050">
                          <Label labelFor="chat-summary-textarea">Work summary</Label>
                          <TextArea
                            id="chat-summary-textarea"
                            minimumRows={4}
                            placeholder={
                              '- Fixed duplicate rows in fct_orders, all dbt tests pass and PR merged.\n- Brainstorming incremental strategy for dim_customer — haven\'t implemented changes yet.\n- Triaged nightly Airflow SLA alert on revenue_mart DAG.'
                            }
                            value={chatSummaryText}
                            onChange={(e) => setChatSummaryText(e.target.value)}
                          />
                        </Stack>

                        <Inline alignInline="end">
                          <LoadingButton
                            appearance="primary"
                            isDisabled={!chatSummaryText.trim()}
                            isLoading={parsingChat}
                            onClick={handleParseChatSummary}
                          >
                            Analyze & Queue
                          </LoadingButton>
                        </Inline>
                      </Stack>
                    </Box>
                  </Stack>
                </Box>
              </Stack>
            </Box>
          </TabPanel>
        </Tabs>

        {/* Full Ticket / Update Preview Modal, or unsaved-changes confirmation */}
        <ModalTransition>
          {unsavedClosePrompt && previewItem
            ? renderUnsavedClosePrompt()
            : previewItem
              ? renderTicketPreviewModal()
              : ticketDetailsKey
                ? renderOpenTicketDetailsModal()
                : null}
        </ModalTransition>
      </Stack>
    </Box>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
