/**
 * Lightweight keyword/entity matcher & demo data generator for SyncPulse.
 *
 * Used by:
 * 1. The UI "Paste AI Chat Summary" judge testing box — matches natural-language
 *    AI work summaries against real open Jira issues in the current project.
 * 2. The "Load Data Engineer Demo" button — seeds 3 realistic proposals bound to
 *    real open tickets in the current Jira project so judges can approve them live.
 */

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'about', 'have',
  'were', 'been', 'will', 'would', 'could', 'should', 'what', 'when', 'where',
  'which', 'while', 'their', 'there', 'they', 'them', 'then', 'than', 'just',
  'more', 'some', 'only', 'also', 'very', 'much', 'still', 'need', 'needs',
  'today', 'yesterday', 'worked', 'working', 'update', 'updated', 'ticket',
  'jira', 'issue', 'task', 'sprint', 'copilot', 'cursor', 'claude', 'chat',
  'summary', 'assistant', 'project', 'team', 'code', 'file', 'files', 'changes',
]);

// Broad infra/platform words count less than specific domain/feature keywords
const GENERIC_TECH_WORDS = new Set([
  'snowflake', 'warehouse', 'database', 'table', 'data', 'model', 'pipeline',
  'service', 'server', 'cloud', 'api', 'query', 'test', 'tests', 'bug', 'fix',
  'fixed', 'issue', 'error', 'logs', 'prod', 'production', 'staging', 'dbt',
]);

// Explicit completion signals required before proposing `transition_done`
const COMPLETION_REGEX =
  /\b(fixed|merged|deployed|tested|finished|resolved|shipped|completed|closed|passed|verified|pr\s*#?\d+\s*merged|all\s+tests\s+pass(ed|ing)?|ready\s+for\s+release|rolled\s+out)\b/i;

// Signals that the snippet is ONLY brainstorming / exploration / questions
const BRAINSTORM_REGEX =
  /\b(brainstorm(ing|ed)?|explor(e|ing|ed)|research(ing|ed)?|consider(ing)?|compar(e|ing)|question(s)?|wondering|should\s+we|not\s+implemented|haven't\s+implemented|haven't\s+started|didn't\s+change|thinking\s+about|evaluating|pros\s+and\s+cons|trade-?offs?|ideas?\s+for)\b/i;

// Signals of ongoing active implementation work (not yet completed)
const IN_PROGRESS_REGEX =
  /\b(implementing|debugging|investigating|building|refactoring|writing|drafting|started|in\s+progress|wip|partially|halfway|continuing|next\s+step|still\s+need|working\s+on|triag(ed|ing))\b/i;

// Matches explicit Jira issue keys like CORE-12, DATA-104
const JIRA_KEY_REGEX = /\b([A-Z][A-Z0-9_]{1,15}-\d+)\b/g;

// Matches technical entities like `fct_orders`, `dim_customer`, `revenue_mart_daily`, `v2.sql`
const TECHNICAL_ENTITY_REGEX = /\b([a-z][a-z0-9]*(?:_[a-z0-9]+)+|[a-z0-9_-]+\.(?:sql|py|js|jsx|ts|tsx|yml|yaml|dbt))\b/gi;

/**
 * Extracts normalized tokens and technical entities from text for semantic matching.
 */
function extractFeatures(text) {
  const raw = String(text || '');
  const entities = new Set();
  for (const match of raw.matchAll(TECHNICAL_ENTITY_REGEX)) {
    entities.add(match[1].toLowerCase());
  }

  const tokens = new Set();
  const words = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));

  for (const word of words) {
    tokens.add(word);
    // Also index sub-parts of snake_case identifiers (e.g., fct_orders -> orders)
    if (word.includes('_')) {
      for (const part of word.split('_')) {
        if (part.length >= 3 && !STOP_WORDS.has(part)) {
          tokens.add(part);
        }
      }
    }
  }

  return { entities, tokens };
}

/**
 * Splits a pasted AI chat summary into distinct work-item chunks.
 */
export function splitSummaryIntoItems(chatText) {
  const normalized = String(chatText || '').trim();
  if (!normalized) return [];

  // Split by blank lines or bullet lines (`- `, `* `, `• `, `1. `)
  const rawBlocks = normalized
    .split(/\n\s*\n|(?=\n\s*(?:[-*•]|\d+[.)])\s+)/)
    .map((block) => block.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim())
    .filter((block) => block.length >= 8);

  if (rawBlocks.length > 0) {
    return rawBlocks.slice(0, 6);
  }
  return [normalized];
}

/**
 * Classifies the proposed Jira action strictly following SyncPulse's safety rules:
 * - Never propose `transition_done` from brainstorming or questions alone.
 * - Only propose `transition_done` when an explicit completion signal is present.
 * - Untracked work (no matching ticket) always proposes `create_ticket`.
 */
export function classifyProposedAction(text, hasMatchedTicket) {
  if (!hasMatchedTicket) {
    return 'create_ticket';
  }

  const hasCompletion = COMPLETION_REGEX.test(text);
  const hasBrainstorm = BRAINSTORM_REGEX.test(text) || /\?\s*$/.test(text.trim());
  const hasInProgress = IN_PROGRESS_REGEX.test(text);

  // Guardrail: explicit "not implemented / haven't tested" overrides incidental completion words
  const explicitlyIncomplete =
    /\b(haven't|have\s+not|not\s+yet|didn't|did\s+not|not\s+implemented|untested|still\s+wip|not\s+merged)\b/i.test(
      text
    );

  if (hasCompletion && !explicitlyIncomplete && !hasBrainstorm) {
    return 'transition_done';
  }
  if (hasBrainstorm && !hasInProgress) {
    return 'comment_only';
  }
  if (hasInProgress) {
    return 'keep_in_progress';
  }
  return 'comment_only';
}

/**
 * Builds a crisp Jira Task title for untracked work items.
 */
function buildUntrackedTitle(chunk) {
  const cleaned = chunk
    .replace(/^(we|i)\s+(also\s+)?/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  const firstClause = cleaned.split(/[.!?;]/)[0].trim();
  const title = firstClause.length > 90 ? `${firstClause.slice(0, 87).trim()}...` : firstClause;
  return title ? title.charAt(0).toUpperCase() + title.slice(1) : 'Follow up on untracked AI work';
}

/**
 * Matches a single AI summary chunk against real open Jira tickets in the project.
 */
export function matchChunkToTickets(chunk, openTickets, sourceTool = 'cursor', projectKey = '') {
  const tickets = Array.isArray(openTickets) ? openTickets : [];
  const ticketByKey = new Map(tickets.map((t) => [t.key.toUpperCase(), t]));

  // 1. Exact Jira key match takes top priority
  const mentionedKeys = [];
  for (const match of chunk.matchAll(JIRA_KEY_REGEX)) {
    const key = match[1].toUpperCase();
    if (ticketByKey.has(key) && !mentionedKeys.includes(key)) {
      mentionedKeys.push(key);
    }
  }

  if (mentionedKeys.length > 0) {
    const primaryKey = mentionedKeys[0];
    const proposedAction = classifyProposedAction(chunk, true);
    return {
      projectKey,
      sourceTool,
      matchedTicketKey: primaryKey,
      candidateTickets: mentionedKeys.slice(1, 3),
      proposedAction,
      proposedTitle: null,
      proposedComment: chunk.slice(0, 400),
      confidence: 'high',
      evidenceQuote: chunk.slice(0, 220),
    };
  }

  // 2. Semantic entity & keyword overlap scoring
  const chunkFeatures = extractFeatures(chunk);
  const scored = tickets
    .map((ticket) => {
      const ticketText = `${ticket.summary || ''} ${ticket.description || ''} ${(ticket.labels || []).join(' ')}`;
      const ticketFeatures = extractFeatures(ticketText);

      let score = 0;
      const matchedEntities = [];
      const matchedTokens = [];

      for (const entity of chunkFeatures.entities) {
        if (ticketFeatures.entities.has(entity) || ticketText.toLowerCase().includes(entity)) {
          score += 8;
          matchedEntities.push(entity);
        }
      }

      // Penalize when both sides name specific technical entities (e.g., revenue_mart_daily vs dim_customer) with zero entity overlap
      if (
        chunkFeatures.entities.size > 0 &&
        ticketFeatures.entities.size > 0 &&
        matchedEntities.length === 0
      ) {
        score -= 4;
      }

      for (const token of chunkFeatures.tokens) {
        if (ticketFeatures.tokens.has(token)) {
          score += GENERIC_TECH_WORDS.has(token) ? 1 : 2.5;
          matchedTokens.push(token);
        }
      }

      return {
        ticket,
        score,
        matchedEntities,
        matchedTokens,
      };
    })
    .filter((entry) => entry.score >= 4.5)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) {
    return {
      projectKey,
      sourceTool,
      matchedTicketKey: null,
      candidateTickets: [],
      proposedAction: 'create_ticket',
      proposedTitle: buildUntrackedTitle(chunk),
      proposedComment: chunk.slice(0, 400),
      confidence: 'high',
      evidenceQuote: chunk.slice(0, 220),
    };
  }

  const best = scored[0];
  const second = scored[1];
  const candidates = scored.slice(1, 3).map((s) => s.ticket.key);

  let confidence = 'low';
  if (best.score >= 8 || (best.matchedEntities.length > 0 && best.score >= 6)) {
    confidence = 'high';
  } else if (best.score >= 4) {
    confidence = 'medium';
  }

  // If top two tickets are very close in score, downgrade high -> medium so the developer sees candidate switcher
  if (confidence === 'high' && second && best.score - second.score <= 2) {
    confidence = 'medium';
  }

  const proposedAction = classifyProposedAction(chunk, true);

  return {
    projectKey,
    sourceTool,
    matchedTicketKey: best.ticket.key,
    candidateTickets: confidence === 'high' ? [] : candidates,
    proposedAction,
    proposedTitle: null,
    proposedComment: chunk.slice(0, 400),
    confidence,
    evidenceQuote: chunk.slice(0, 220),
  };
}

/**
 * Parses a full pasted AI chat summary into one or more SyncPulse proposal payloads.
 */
export function parseChatSummaryToProposals(chatText, openTickets, sourceTool, projectKey) {
  const chunks = splitSummaryIntoItems(chatText);
  return chunks.map((chunk) =>
    matchChunkToTickets(chunk, openTickets, sourceTool, projectKey)
  );
}

/**
 * Builds the 3 realistic Data Engineer demo proposals tailored to the real open
 * tickets in the judge's Jira project so clicking "Approve" immediately updates Jira.
 */
export function buildDataEngineerDemoProposals(projectKey, openTickets = []) {
  const tickets = Array.isArray(openTickets) ? openTickets : [];

  // Try to pick semantically relevant tickets if they exist, else bind to the top real open tickets
  const pickTicket = (regex, usedKeys) => {
    const byRegex = tickets.find(
      (t) =>
        !usedKeys.has(t.key) &&
        regex.test(`${t.summary || ''} ${t.description || ''}`)
    );
    if (byRegex) return byRegex;
    return tickets.find((t) => !usedKeys.has(t.key)) || null;
  };

  const used = new Set();

  // Case 1: High-confidence Done on fct_orders duplicate fix
  const ordersTicket = pickTicket(/fct_orders|orders|duplicate|etl|pipeline|bug/i, used);
  if (ordersTicket) used.add(ordersTicket.key);

  // Case 2: Medium-confidence brainstorming-only comment on dim_customer incremental dbt model
  const customerTicket = pickTicket(/dim_customer|customer|dbt|incremental|model/i, used);
  if (customerTicket) used.add(customerTicket.key);

  // Up to 2 alternative candidates for the medium-confidence card so judges can test the switcher
  const candidatePool = tickets
    .filter((t) => t.key !== customerTicket?.key)
    .slice(0, 2)
    .map((t) => t.key);

  const fallbackKey1 = ordersTicket?.key || `${projectKey}-1`;
  const fallbackKey2 = customerTicket?.key || ordersTicket?.key || `${projectKey}-2`;

  return [
    {
      projectKey,
      sourceTool: 'cursor',
      matchedTicketKey: fallbackKey1,
      candidateTickets: [],
      proposedAction: 'transition_done',
      proposedTitle: null,
      proposedComment:
        'Fixed duplicate order_id rows in fct_orders by deduplicating staging records on updated_at. All 14 dbt uniqueness & not-null tests passed and PR #184 was merged to main.',
      confidence: 'high',
      evidenceQuote:
        'Cursor session: "Fixed the duplicate order_id fan-out in fct_orders, verified all 14 dbt tests pass, and merged PR #184."',
      isDemo: true,
    },
    {
      projectKey,
      sourceTool: 'copilot',
      matchedTicketKey: fallbackKey2,
      candidateTickets: candidatePool,
      proposedAction: 'comment_only',
      proposedTitle: null,
      proposedComment:
        'Brainstormed merge vs. delete+insert incremental strategies for dim_customer in dbt to handle late-arriving attributes. No code changes implemented yet — keeping status unchanged.',
      confidence: 'medium',
      evidenceQuote:
        'Copilot chat: "Brainstorming whether dim_customer should use merge or delete+insert incremental strategy in dbt — haven\'t implemented or tested changes yet."',
      isDemo: true,
    },
    {
      projectKey,
      sourceTool: 'claude',
      matchedTicketKey: null,
      candidateTickets: [],
      proposedAction: 'create_ticket',
      proposedTitle: 'Investigate nightly Airflow SLA miss alert on revenue_mart_daily DAG',
      proposedComment:
        'Triaged overnight Airflow SLA miss alert on revenue_mart_daily DAG. Logs point to Snowflake warehouse auto-suspend contention during the 02:00 UTC load window — creating a follow-up ticket since no sprint issue covers this.',
      confidence: 'high',
      evidenceQuote:
        'Claude session: "Analyzed PagerDuty Airflow alert for revenue_mart_daily SLA miss; no matching sprint ticket exists, needs follow-up task."',
      isDemo: true,
    },
  ];
}
