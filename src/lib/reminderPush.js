/**
 * Out-of-Jira reminder delivery for SyncPulse.
 *
 * The Daily Sync banner only appears when the reviewer is already on the Jira
 * project page. Desktop/phone push (ntfy) and Slack/Teams webhooks reach them
 * while they are still in the IDE, and both include an Open Daily Sync action.
 */
import { fetch as forgeFetch } from '@forge/api';

const NTFY_TOPIC_PATTERN = /^[a-zA-Z0-9_-]{8,64}$/;

export function isValidNtfyTopic(topic) {
  return NTFY_TOPIC_PATTERN.test(String(topic || ''));
}

export function getNtfySubscribeUrl(topic) {
  return isValidNtfyTopic(topic) ? `https://ntfy.sh/${topic}` : '';
}

export function buildReminderMessage({ projectKey, pendingItems, reviewTime }) {
  const previewList = (pendingItems || [])
    .slice(0, 3)
    .map((item) =>
      item.matchedTicketKey
        ? `• ${item.matchedTicketKey} (${item.proposedAction})`
        : `• New ticket: ${item.proposedTitle || 'Untracked work'}`
    )
    .join('\n');
  const count = (pendingItems || []).length;
  const timeLabel = reviewTime ? ` (${reviewTime})` : '';
  return {
    title: `SyncPulse Daily Sync${timeLabel} — ${projectKey}`,
    text: `You have ${count} pending AI work proposal(s) waiting for review in ${projectKey}. Approve or dismiss them so your sprint board stays accurate.${
      previewList ? `\n${previewList}` : ''
    }`,
  };
}

function webhookKind(webhookUrl) {
  try {
    const host = new URL(webhookUrl).hostname.toLowerCase();
    if (host === 'hooks.slack.com') return 'slack';
    if (
      host.endsWith('.webhook.office.com') ||
      host.endsWith('.logic.azure.com') ||
      host.endsWith('.api.powerplatform.com')
    ) {
      return 'teams';
    }
  } catch (_err) {
    return 'generic';
  }
  return 'generic';
}

export function buildWebhookPayload({ title, text, dailySyncUrl, webhookUrl }) {
  const kind = webhookKind(webhookUrl);
  if (kind === 'slack') {
    const blocks = [
      {
        type: 'section',
        text: { type: 'mrkdwn', text: `*${title}*\n${text}` },
      },
    ];
    if (dailySyncUrl) {
      blocks.push({
        type: 'actions',
        elements: [
          {
            type: 'button',
            text: { type: 'plain_text', text: 'Open Daily Sync' },
            url: dailySyncUrl,
          },
        ],
      });
    }
    return { text: `${title}\n${text}`, blocks };
  }

  if (kind === 'teams') {
    const card = {
      '@type': 'MessageCard',
      '@context': 'https://schema.org/extensions',
      summary: title,
      themeColor: '0052CC',
      title,
      text: text.replace(/\n/g, '<br>'),
    };
    if (dailySyncUrl) {
      card.potentialAction = [
        {
          '@type': 'OpenUri',
          name: 'Open Daily Sync',
          targets: [{ os: 'default', uri: dailySyncUrl }],
        },
      ];
    }
    return card;
  }

  return {
    title,
    text,
    dailySyncUrl: dailySyncUrl || null,
    actionLabel: dailySyncUrl ? 'Open Daily Sync' : null,
  };
}

export async function sendNtfyPush({ topic, title, text, dailySyncUrl }) {
  if (!isValidNtfyTopic(topic)) {
    throw new Error('Desktop push topic is missing or invalid.');
  }

  const payload = {
    topic,
    title,
    message: text,
    priority: 4,
    tags: ['bell'],
  };
  if (dailySyncUrl) {
    payload.click = dailySyncUrl;
    payload.actions = [
      {
        action: 'view',
        label: 'Open Daily Sync',
        url: dailySyncUrl,
        clear: true,
      },
    ];
  }

  const response = await forgeFetch('https://ntfy.sh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    throw new Error(`Desktop push returned HTTP ${response.status}`);
  }
}

export async function sendWebhookReminder({ webhookUrl, title, text, dailySyncUrl }) {
  const response = await forgeFetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(
      buildWebhookPayload({ title, text, dailySyncUrl, webhookUrl })
    ),
  });
  if (!response.ok) {
    throw new Error(`Webhook returned HTTP ${response.status}`);
  }
}
