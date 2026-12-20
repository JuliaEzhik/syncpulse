/**
 * SyncPulse — Jira Project Page ("Daily Sync") built with Forge UI Kit (@forge/react).
 *
 * Follows Atlassian Design System (ADS) best practices:
 * - Centered max-width layout with at-a-glance KPI summary strip
 * - Progressive disclosure via native Tabs: Review Inbox, Quiet Tickets, Setup & Settings
 * - Elevated scannable proposal cards with Ticket + Status Transition hierarchy,
 *   inline status override, clickable Commit/PR links, and collapsible AI evidence
 * - Strict ADS design tokens only (no raw hex values, xcss on Box only)
 */
import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  ButtonGroup,
  Checkbox,
  Code,
  EmptyState,
  Heading,
  HelperMessage,
  Inline,
  Label,
  Link,
  LoadingButton,
  Lozenge,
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
// Atlassian Design System styles (verified @atlaskit/forge-react-types tokens)
// ============================================================================

const pageContainerStyles = xcss({
  maxWidth: '960px',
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
  minWidth: '160px',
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

const tabContentStyles = xcss({
  paddingBlockStart: 'space.250',
});

const actionSelectWrapperStyles = xcss({
  minWidth: '240px',
  maxWidth: '340px',
});

// ============================================================================
// Display metadata & constants
// ============================================================================

const MCP_SERVER_URL =
  'https://mcp.atlassian.com/forge/037419aa-50b7-45e1-8c2f-db4d515d01ae';

const SOURCE_META = {
  copilot: { label: 'Copilot', appearance: 'information' },
  cursor: { label: 'Cursor', appearance: 'discovery' },
  claude: { label: 'Claude', appearance: 'warning' },
  manual: { label: 'Manual', appearance: 'neutral' },
  other: { label: 'Other AI', appearance: 'neutral' },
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
    appearance: 'information',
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

function normalizeReminderDays(rawDays) {
  if (!Array.isArray(rawDays) || rawDays.length === 0) {
    return [...ALL_REMINDER_DAYS];
  }
  return rawDays
    .map((value) => Number.parseInt(value, 10))
    .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6);
}

const SOURCE_OPTIONS = [
  { label: 'Cursor', value: 'cursor' },
  { label: 'Microsoft Copilot', value: 'copilot' },
  { label: 'Claude', value: 'claude' },
  { label: 'Other AI', value: 'other' },
  { label: 'Manual', value: 'manual' },
];

function getBrowserTimezone(productContext) {
  if (productContext?.timezone) return productContext.timezone;
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch (_err) {
    return 'UTC';
  }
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

  // Quiet ticket quick-note state
  const [quietBusyKeys, setQuietBusyKeys] = useState({});
  const [openNoteKey, setOpenNoteKey] = useState(null);
  const [quietNoteText, setQuietNoteText] = useState('');

  // Daily reminder settings state
  const [reminderEnabled, setReminderEnabled] = useState(false);
  const [reviewTime, setReviewTime] = useState('17:30');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [reminderDays, setReminderDays] = useState([...ALL_REMINDER_DAYS]);
  const [savingSettings, setSavingSettings] = useState(false);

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
        });
        setInbox(data);

        // Initialize editable drafts for newly arrived pending items
        const nextComments = {};
        const nextTitles = {};
        const nextEvidence = {};
        for (const item of data.pending || []) {
          nextComments[item.id] = item.proposedComment || '';
          if (item.proposedTitle) {
            nextTitles[item.id] = item.proposedTitle;
          }
          // Auto-expand evidence for medium/low confidence so ambiguity is immediately visible
          if (item.confidence !== 'high') {
            nextEvidence[item.id] = true;
          }
        }
        setCommentDrafts(nextComments);
        setTitleDrafts(nextTitles);
        setExpandedEvidenceIds(nextEvidence);
        setTicketOverrides({});
        setActionOverrides({});

        if (data.reminderSettings) {
          setReminderEnabled(Boolean(data.reminderSettings.enabled));
          setReviewTime(data.reminderSettings.reviewTime || '17:30');
          setWebhookUrl(data.reminderSettings.webhookUrl || '');
          setReminderDays(normalizeReminderDays(data.reminderSettings.days));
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

  // Approve a single card with any inline edits (comment, title, candidate ticket, status)
  const handleApproveCard = async (item) => {
    setCardBusy(item.id, true);
    setFeedback(null);
    try {
      const selectedTicket =
        ticketOverrides[item.id] !== undefined
          ? ticketOverrides[item.id]
          : item.matchedTicketKey;

      const edits = {
        projectKey,
        matchedTicketKey: selectedTicket,
        proposedAction: actionOverrides[item.id] ?? item.proposedAction,
        proposedComment: commentDrafts[item.id] ?? item.proposedComment,
        proposedTitle: titleDrafts[item.id] ?? item.proposedTitle,
        commitUrl: item.commitUrl || null,
      };

      const res = await invoke('applyUpdate', {
        updateId: item.storageKey || item.id,
        date: inbox?.date,
        edits,
      });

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

  // Approve all pending updates in sequence, forwarding every inline edit
  const handleApproveAll = async () => {
    if (!inbox?.pending?.length) return;
    setApprovingAll(true);
    setFeedback(null);
    try {
      const editsById = {};
      for (const item of inbox.pending) {
        editsById[item.id] = {
          projectKey,
          matchedTicketKey:
            ticketOverrides[item.id] !== undefined
              ? ticketOverrides[item.id]
              : item.matchedTicketKey,
          proposedAction: actionOverrides[item.id] ?? item.proposedAction,
          proposedComment: commentDrafts[item.id] ?? item.proposedComment,
          proposedTitle: titleDrafts[item.id] ?? item.proposedTitle,
          commitUrl: item.commitUrl || null,
        };
      }

      const res = await invoke('approveAll', {
        projectKey,
        date: inbox.date,
        editsById,
      });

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
      });
      setFeedback({
        appearance: 'success',
        title: 'Daily reminder settings saved',
        message: res?.settings?.enabled
          ? `Hourly check enabled for ${res.settings.reviewTime} (${res.settings.timezone}) on the selected days.`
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

  // Judge Demo: Seed the 3 realistic Data Engineer proposals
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
        message: `Queued ${res.seededCount} proposals (fct_orders Done, dim_customer brainstorming comment, and untracked Airflow alert). Nothing changes in Jira until you click Approve.`,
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

  // Judge Demo: Parse pasted AI chat summary against real open Jira issues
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
          'Review the matched tickets, status transitions, and comments before approving.',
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
  const activeTicketMap = new Map((inbox?.activeTickets || []).map((t) => [t.key, t]));
  const reminderBanner = inbox?.reminderBanner || null;
  const approvedToday = inbox?.counts?.approvedToday || 0;
  const dismissedToday = inbox?.counts?.dismissedToday || 0;
  const activeTotal = inbox?.counts?.activeTotal || 0;

  return (
    <Box xcss={pageContainerStyles}>
      <Stack space="space.250">
        {/* ================================================================
            PAGE HEADER
           ================================================================ */}
        <Inline spread="space-between" alignBlock="center" shouldWrap>
          <Stack space="space.050">
            <Inline space="space.100" alignBlock="center">
              <Heading as="h1" size="large">
                Daily Sync
              </Heading>
              <Lozenge appearance="information">{projectKey}</Lozenge>
            </Inline>
            <Text color="color.text.subtle">
              AI-to-Jira reconciliation for {inbox?.date || 'today'} — Jira stays untouched until you approve.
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
            AT-A-GLANCE DAILY METRICS STRIP
           ================================================================ */}
        <Inline space="space.150" shouldWrap>
          <Box xcss={metricTileStyles}>
            <Stack space="space.050">
              <Text size="small" color="color.text.subtle" weight="semibold">
                Pending review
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
                  {`Dismissed: ${dismissedToday}`}
                </Text>
              </Inline>
            </Stack>
          </Box>

          <Box xcss={metricTileStyles}>
            <Stack space="space.050">
              <Text size="small" color="color.text.subtle" weight="semibold">
                Quiet tickets
              </Text>
              <Inline space="space.100" alignBlock="center">
                <Heading as="h2" size="medium">
                  {String(quietTickets.length)}
                </Heading>
                <Text size="small" color="color.text.subtle">
                  no AI activity today
                </Text>
              </Inline>
            </Stack>
          </Box>

          <Box xcss={metricTileStyles}>
            <Stack space="space.050">
              <Text size="small" color="color.text.subtle" weight="semibold">
                Open tracked
              </Text>
              <Inline space="space.100" alignBlock="center">
                <Heading as="h2" size="medium">
                  {String(activeTotal)}
                </Heading>
                <Text size="small" color="color.text.subtle">
                  {inbox?.ticketScope === 'open_sprint' ? 'in sprint' : 'in project'}
                </Text>
              </Inline>
            </Stack>
          </Box>
        </Inline>

        {/* ================================================================
            CONTEXTUAL BANNERS (REMINDER DUE & ACTION FEEDBACK)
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
            <Tab>{`Quiet Tickets (${quietTickets.length})`}</Tab>
            <Tab>Setup & Settings</Tab>
          </TabList>

          {/* --------------------------------------------------------------
              TAB 0: REVIEW INBOX
             -------------------------------------------------------------- */}
          <TabPanel>
            <Box xcss={tabContentStyles}>
              <Stack space="space.200">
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
                        <Button
                          appearance="primary"
                          onClick={() => setActiveTab(2)}
                        >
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
                  <Stack space="space.200">
                    {pendingItems.map((item) => {
                      const sourceInfo = SOURCE_META[item.sourceTool] || SOURCE_META.manual;
                      const confidenceInfo =
                        CONFIDENCE_META[item.confidence] || CONFIDENCE_META.medium;
                      const effectiveAction = actionOverrides[item.id] ?? item.proposedAction;
                      const actionInfo =
                        ACTION_META[effectiveAction] || ACTION_META.comment_only;
                      const selectedActionOption =
                        MATCHED_ACTION_OPTIONS.find((opt) => opt.value === effectiveAction) ||
                        MATCHED_ACTION_OPTIONS[2];

                      const selectedTicketKey =
                        ticketOverrides[item.id] !== undefined
                          ? ticketOverrides[item.id]
                          : item.matchedTicketKey;

                      const isCreateTicket =
                        item.proposedAction === 'create_ticket' || !selectedTicketKey;

                      const liveTicket = selectedTicketKey
                        ? activeTicketMap.get(selectedTicketKey)
                        : null;

                      const allSwitchKeys = Array.from(
                        new Set(
                          [item.matchedTicketKey, ...(item.candidateTickets || [])].filter(Boolean)
                        )
                      );
                      const showCandidateSwitcher =
                        !isCreateTicket &&
                        Array.isArray(item.candidateTickets) &&
                        item.candidateTickets.length > 0;

                      const isEvidenceOpen = Boolean(expandedEvidenceIds[item.id]);
                      const isBusy = Boolean(busyCardIds[item.id]) || approvingAll || dismissingAll;

                      return (
                        <Box key={item.id} xcss={proposalCardStyles}>
                          <Stack space="space.200">
                            {/* Row 1: Ticket / Task Title + Primary Approve/Dismiss Actions */}
                            <Inline spread="space-between" alignBlock="start" shouldWrap>
                              <Stack space="space.100">
                                {isCreateTicket ? (
                                  <Inline space="space.100" alignBlock="center" shouldWrap>
                                    <Lozenge appearance="discovery">New Task</Lozenge>
                                    <Heading as="h3" size="small">
                                      Untracked work suggestion
                                    </Heading>
                                  </Inline>
                                ) : (
                                  <Inline space="space.100" alignBlock="center" shouldWrap>
                                    <Code>{selectedTicketKey}</Code>
                                    <Heading as="h3" size="small">
                                      {liveTicket?.summary ||
                                        item.matchedTicketSummary ||
                                        'Matched Jira issue'}
                                    </Heading>
                                  </Inline>
                                )}

                                {/* Compact status transition + source/confidence metadata */}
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

                              <ButtonGroup label="Proposal actions">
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

                            {/* Row 2: New task title input OR status override + candidate switcher */}
                            {isCreateTicket ? (
                              <Stack space="space.050">
                                <Label labelFor={`title-${item.id}`}>New Jira Task title</Label>
                                <Textfield
                                  id={`title-${item.id}`}
                                  value={titleDrafts[item.id] ?? item.proposedTitle ?? ''}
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
                              <Inline space="space.200" alignBlock="end" shouldWrap>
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

                                {showCandidateSwitcher && (
                                  <Stack space="space.050">
                                    <Label>Switch target ticket</Label>
                                    <Inline space="space.075" shouldWrap>
                                      {allSwitchKeys.map((candidateKey) => {
                                        const isSelected = candidateKey === selectedTicketKey;
                                        const candidateInfo = activeTicketMap.get(candidateKey);
                                        const shortLabel = candidateInfo?.summary
                                          ? `${candidateKey} — ${candidateInfo.summary.slice(0, 28)}${candidateInfo.summary.length > 28 ? '...' : ''}`
                                          : candidateKey;
                                        return (
                                          <Button
                                            key={candidateKey}
                                            appearance={isSelected ? 'primary' : 'default'}
                                            spacing="compact"
                                            isDisabled={isBusy}
                                            onClick={() =>
                                              setTicketOverrides((prev) => ({
                                                ...prev,
                                                [item.id]: candidateKey,
                                              }))
                                            }
                                          >
                                            {shortLabel}
                                          </Button>
                                        );
                                      })}
                                    </Inline>
                                  </Stack>
                                )}
                              </Inline>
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
                                value={commentDrafts[item.id] ?? item.proposedComment ?? ''}
                                onChange={(e) =>
                                  setCommentDrafts((prev) => ({
                                    ...prev,
                                    [item.id]: e.target.value,
                                  }))
                                }
                              />
                            </Stack>

                            {/* Row 4: Commit link + Progressive disclosure for AI Evidence */}
                            <Inline spread="space-between" alignBlock="center" shouldWrap>
                              <Inline space="space.100" alignBlock="center" shouldWrap>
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
                              </Inline>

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
                            </Inline>

                            {isEvidenceOpen && (
                              <Box xcss={evidenceBoxStyles}>
                                <Stack space="space.050">
                                  <Text size="small" weight="semibold" color="color.text.subtle">
                                    Evidence from AI session
                                  </Text>
                                  <Text>{item.evidenceQuote}</Text>
                                </Stack>
                              </Box>
                            )}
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
              TAB 1: QUIET TICKETS
             -------------------------------------------------------------- */}
          <TabPanel>
            <Box xcss={tabContentStyles}>
              <Stack space="space.200">
                <Text color="color.text.subtle">
                  {inbox?.ticketScope === 'open_sprint'
                    ? 'Active sprint tickets with zero AI activity logged today. Update status or post a quick note in one click.'
                    : 'Open project tickets with zero AI activity logged today. Update status or post a quick note in one click.'}
                </Text>

                {quietTickets.length === 0 ? (
                  <Box xcss={sunkenContainerStyles}>
                    <EmptyState
                      header="No quiet tickets today"
                      description={`Every open ticket in ${projectKey} already has activity logged today.`}
                    />
                  </Box>
                ) : (
                  <Stack space="space.100">
                    {quietTickets.slice(0, 15).map((ticket) => {
                      const isBusy = Boolean(quietBusyKeys[ticket.key]);
                      const isNoteOpen = openNoteKey === ticket.key;

                      return (
                        <Box key={ticket.key} xcss={quietRowStyles}>
                          <Stack space="space.100">
                            <Inline spread="space-between" alignBlock="center" shouldWrap>
                              <Inline space="space.100" alignBlock="center" shouldWrap>
                                <Code>{ticket.key}</Code>
                                <Text weight="semibold">{ticket.summary}</Text>
                                <Lozenge appearance="neutral">{ticket.status}</Lozenge>
                                <Text size="small" color="color.text.subtle">
                                  {ticket.assignee}
                                </Text>
                              </Inline>

                              <ButtonGroup label={`Quick actions for ${ticket.key}`}>
                                <LoadingButton
                                  appearance="subtle"
                                  spacing="compact"
                                  isLoading={isBusy}
                                  onClick={() => handleQuietQuickAction(ticket.key, 'in_progress')}
                                >
                                  In Progress
                                </LoadingButton>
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
                                  onClick={() => {
                                    if (isNoteOpen) {
                                      setOpenNoteKey(null);
                                      setQuietNoteText('');
                                    } else {
                                      setOpenNoteKey(ticket.key);
                                      setQuietNoteText('');
                                    }
                                  }}
                                >
                                  {isNoteOpen ? 'Cancel' : 'Add note'}
                                </Button>
                              </ButtonGroup>
                            </Inline>

                            {isNoteOpen && (
                              <Inline space="space.100" alignBlock="center">
                                <Textfield
                                  id={`quiet-note-${ticket.key}`}
                                  placeholder={`Quick update note for ${ticket.key}...`}
                                  value={quietNoteText}
                                  onChange={(e) => setQuietNoteText(e.target.value)}
                                />
                                <LoadingButton
                                  appearance="primary"
                                  spacing="compact"
                                  isDisabled={!quietNoteText.trim()}
                                  isLoading={isBusy}
                                  onClick={() =>
                                    handleQuietQuickAction(ticket.key, 'note', quietNoteText)
                                  }
                                >
                                  Post note
                                </LoadingButton>
                              </Inline>
                            )}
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
                    <Stack space="space.050">
                      <Heading as="h2" size="small">
                        Daily Reminder Settings
                      </Heading>
                      <Text color="color.text.subtle">
                        Get a gentle end-of-day reminder only when unreviewed proposals are still waiting.
                      </Text>
                    </Stack>

                    <Inline space="space.200" alignBlock="end" shouldWrap>
                      <Stack space="space.050">
                        <Label labelFor="reminder-enabled-toggle">Enable reminder</Label>
                        <Toggle
                          id="reminder-enabled-toggle"
                          isChecked={reminderEnabled}
                          onChange={() => setReminderEnabled((prev) => !prev)}
                        />
                      </Stack>

                      <Stack space="space.050">
                        <Label labelFor="reminder-time-input">Review time (HH:MM)</Label>
                        <Textfield
                          id="reminder-time-input"
                          width="small"
                          value={reviewTime}
                          placeholder="17:30"
                          onChange={(e) => setReviewTime(e.target.value)}
                        />
                      </Stack>

                      <Stack space="space.050" grow="fill">
                        <Label labelFor="reminder-webhook-input">
                          Optional Teams / Slack Webhook URL
                        </Label>
                        <Textfield
                          id="reminder-webhook-input"
                          value={webhookUrl}
                          placeholder="https://hooks.slack.com/services/..."
                          onChange={(e) => setWebhookUrl(e.target.value)}
                        />
                      </Stack>

                      <LoadingButton
                        appearance="primary"
                        isLoading={savingSettings}
                        onClick={handleSaveReminderSettings}
                      >
                        Save
                      </LoadingButton>
                    </Inline>

                    <Stack space="space.075">
                      <Inline spread="space-between" alignBlock="center" shouldWrap>
                        <Label>Reminder days</Label>
                        <ButtonGroup label="Reminder day presets">
                          <Button
                            appearance="subtle"
                            spacing="compact"
                            onClick={() => setReminderDays([...WEEKDAY_REMINDER_DAYS])}
                          >
                            Weekdays
                          </Button>
                          <Button
                            appearance="subtle"
                            spacing="compact"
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

                      <HelperMessage>
                        Runs hourly in your local timezone on the selected days. Uncheck Sat & Sun to skip weekends.
                      </HelperMessage>
                    </Stack>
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
      </Stack>
    </Box>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
