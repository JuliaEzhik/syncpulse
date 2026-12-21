/**
 * Server-side work session splitter, keyword/entity matcher, strict Done
 * classifier, and Data Engineer demo builder for SyncPulse.
 *
 * Shared by BOTH:
 * 1. The primary `sync_work_session` MCP & Rovo action
 * 2. The Jira UI "Paste AI Chat Summary" box
 * so MCP clients and UI testing run the exact same matching & guardrail code path.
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

// Broad platform/generic words carry lower weight than specific feature/entity terms
const GENERIC_TECH_WORDS = new Set([
  'snowflake', 'warehouse', 'database', 'table', 'data', 'model', 'pipeline',
  'service', 'server', 'cloud', 'api', 'query', 'test', 'tests', 'bug', 'fix',
  'fixed', 'issue', 'error', 'logs', 'prod', 'production', 'staging',
  'frontend', 'backend', 'mobile', 'web', 'app', 'client', 'deploy', 'deployed',
  'deployment', 'bundle', 'live', 'image', 'revision', 'docker', 'build', 'unit',
  'vitest', 'eslint', 'jest', 'pytest', 'verify', 'verified',
]);

// Recognized domain tool & artifact terms that get boosted when BOTH work item & ticket mention them
const DOMAIN_TOOLS_REGEX =
  /\b(dbt|sql|power\s*bi|powerbi|airflow|looker|tableau|bigquery|redshift|spark|kafka|dag|dags|dashboard|dashboards|etl|elt|sla|webhook|oauth|mcp|rovo)\b/gi;

// Explicit completion signals required before proposing `transition_done`
const COMPLETION_REGEX =
  /\b(fixed|merged|deployed|shipped|finished|completed|resolved|released|launched|closed|done|live\s+in\s+prod(uction)?|pushed\s+to\s+(prod(uction)?|main|master)|committed\s+(and|&)\s+pushed|tests?\s+pass(ed|ing)?|all\s+[\w\s-]{0,20}tests?\s+pass(ed|ing)?|pr\s*#?\d+\s*merged|verified|rolled\s+out)\b/i;

// Exploration / question signals — NEVER allow `transition_done`
const EXPLORATION_REGEX =
  /\b(explor(e|ed|ing)|research(ed|ing)?|asked|how\s+to|brainstorm(ed|ing)?|consider(ed|ing)?|compar(e|ed|ing)|question(s)?|wondering|should\s+we|thinking\s+about|evaluating|pros\s+and\s+cons|trade-?offs?|ideas?\s+for)\b/i;

// Strong ongoing signals that block `transition_done` even if a completion word appears nearby
const STRONG_ONGOING_WORK_REGEX =
  /\b(debugging|investigating|started|working\s+on|in\s+progress|wip|partially|halfway|continuing|next\s+step|still\s+need|triag(ed|ing))\b/i;

// Activity / implementation / commit verbs that move a To Do ticket to In Progress when not yet completed/deployed
const SOFT_ONGOING_WORK_REGEX =
  /\b(implementing|building|refactoring|drafting|committed|pushed|opened\s+pr|pr\s+opened|in\s+review|code\s+review|implemented|built|added|created|updated|wired|styled)\b/i;

// Negation / incomplete guards override incidental completion terms
const EXPLICITLY_INCOMPLETE_REGEX =
  /\b(haven't|have\s+not|not\s+yet|didn't|did\s+not|not\s+implemented|untested|still\s+wip|not\s+merged|not\s+deployed|not\s+fixed)\b/i;

// Matches GitHub, GitLab, or Bitbucket commit / PR URLs embedded in a work summary
const COMMIT_OR_PR_URL_REGEX =
  /https:\/\/(?:github\.com|gitlab\.com|bitbucket\.org)\/[^\s)>]+/i;

// Pure negative/absence metadata lines that should NEVER become tickets or bullets
const NOISE_METADATA_REGEX =
  /^(?:no\s+(?:git\s+)?commit(?:\s+or\s+deploy|\s+yet|\s+made)?|no\s+(?:pr|pull\s+request|deploy|deployment|changes?\s+committed)(?:\s+yet)?|not\s+(?:committed|pushed|deployed)\s+yet|none|n\/a)\.?$/i;

// Supporting operational detail lines (deploys, image tags, verification notes, test runs)
// that belong as bullets inside a work summary rather than standalone Jira tasks or titles
const SUPPORTING_DETAIL_REGEX =
  /^(?:verified\b|tested\b|all\s+tests?\s+pass|added\s+(?:unit\s+|integration\s+)?tests?\b|deployed\b|pushed\b|frontend\s+image\b|backend\s+image\b|docker\s+image\b|image\s*[: ]|build\s+(?:tag|id)\b|cloud\s+run\b|commit\s*[: ]|pr\s*#?\d+)/i;

const ACTION_PRIORITY = {
  transition_done: 3,
  keep_in_progress: 2,
  comment_only: 1,
  create_ticket: 0,
};

/**
 * Returns true if a sentence is pure metadata noise (e.g. "No git commit.").
 */
export function isNoiseMetadataChunk(chunk) {
  const cleaned = String(chunk || '').replace(/^\s*[-*•–—]\s*/, '').trim();
  if (cleaned.length < 6) return true;
  return NOISE_METADATA_REGEX.test(cleaned);
}

/**
 * Returns true if a sentence is an operational follow-up detail (deploy, image tag,
 * verification note) rather than a primary feature/task description.
 */
export function isSupportingDetailChunk(chunk) {
  const cleaned = String(chunk || '').replace(/^\s*[-*•–—]\s*/, '').trim();
  return SUPPORTING_DETAIL_REGEX.test(cleaned);
}

/**
 * Extracts clean, deduplicated, non-noise bullet lines from plain or bulleted text.
 */
export function extractSummaryBullets(text) {
  const raw = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!raw) return [];

  const lines = raw
    .split(/\n+/)
    .map((line) => line.replace(/^\s*(?:[-*•–—]|\d+[.)])\s+/, '').trim())
    .filter((line) => line.length > 0 && !isNoiseMetadataChunk(line));

  const seen = new Set();
  const deduped = [];
  for (const line of lines) {
    const norm = line.toLowerCase().replace(/\s+/g, ' ').replace(/\.$/, '');
    if (seen.has(norm)) continue;
    seen.add(norm);
    deduped.push(line);
  }
  return deduped;
}

/**
 * Formats an array of summary items into concise bullet points (`- ...`), capped at `maxBullets`.
 */
export function formatBulletSummary(items, maxBullets = 6) {
  const seen = new Set();
  const bullets = [];
  for (const item of items) {
    for (const sub of extractSummaryBullets(item)) {
      const norm = sub.toLowerCase().replace(/\s+/g, ' ').replace(/\.$/, '');
      if (seen.has(norm)) continue;
      seen.add(norm);
      bullets.push(sub);
      if (bullets.length >= maxBullets) break;
    }
    if (bullets.length >= maxBullets) break;
  }
  if (bullets.length === 0) return '';
  if (bullets.length === 1) return bullets[0];
  return bullets.map((b) => `- ${b}`).join('\n');
}

// Matches explicit Jira issue keys like CE-12, CORE-4, DATA-104
const JIRA_KEY_REGEX = /\b([A-Z][A-Z0-9_]{1,15}-\d+)\b/g;

// Matches technical entities like `fct_orders`, `dim_customer`, `revenue_mart_daily`, `v2.sql`
const TECHNICAL_ENTITY_REGEX =
  /\b([a-z][a-z0-9]*(?:_[a-z0-9]+)+|[a-z0-9_-]+\.(?:sql|py|js|jsx|ts|tsx|yml|yaml|dbt))\b/gi;

/**
 * Lightweight English stemmer for matching singular/plural & common verb forms
 * (e.g. "trips" -> "trip", "refreshes" -> "refresh", "polling" -> "poll").
 */
function normalizeTokenStem(word) {
  if (!word || word.length < 4) return word;
  if (word.endsWith('ies') && word.length > 5) return `${word.slice(0, -3)}y`;
  if (word.endsWith('ing') && word.length > 6) return word.slice(0, -3);
  if (word.endsWith('es') && /(?:sh|ch|x|z|s)es$/.test(word) && word.length > 5) {
    return word.slice(0, -2);
  }
  if (word.endsWith('ed') && word.length > 5) return word.slice(0, -2);
  if (word.endsWith('s') && !word.endsWith('ss') && word.length > 4) {
    return word.slice(0, -1);
  }
  return word;
}

/**
 * Extracts normalized technical entities, domain tools, and content tokens from text.
 */
function extractFeatures(text) {
  const raw = String(text || '');

  const entities = new Set();
  for (const match of raw.matchAll(TECHNICAL_ENTITY_REGEX)) {
    const ent = match[1].toLowerCase();
    entities.add(ent);
    // Normalize test filenames (e.g. PersonalAccountCustomer.test.jsx -> personalaccountcustomer.jsx)
    const withoutTest = ent.replace(/\.(?:test|spec)\./, '.');
    if (withoutTest !== ent) {
      entities.add(withoutTest);
    }
  }

  const tools = new Set();
  for (const match of raw.matchAll(DOMAIN_TOOLS_REGEX)) {
    // Normalize "power bi" -> "powerbi", "dags" -> "dag", "dashboards" -> "dashboard"
    const normalized = match[1]
      .toLowerCase()
      .replace(/\s+/g, '')
      .replace(/s$/, '');
    tools.add(normalized);
  }

  const tokens = new Set();
  const words = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));

  for (const word of words) {
    tokens.add(word);
    const stem = normalizeTokenStem(word);
    if (stem && stem.length >= 3 && !STOP_WORDS.has(stem)) {
      tokens.add(stem);
    }
    // Also index sub-parts of snake_case identifiers (e.g., fct_orders -> orders)
    if (word.includes('_')) {
      for (const part of word.split('_')) {
        if (part.length >= 3 && !STOP_WORDS.has(part)) {
          tokens.add(part);
          const partStem = normalizeTokenStem(part);
          if (partStem && partStem.length >= 3 && !STOP_WORDS.has(partStem)) {
            tokens.add(partStem);
          }
        }
      }
    }
  }

  return { entities, tools, tokens };
}

/**
 * Splits a plain-text or bulleted work summary into individual work items.
 * Handles:
 * 1. Bulleted / numbered lists (`- `, `* `, `• `, `1. `)
 * 2. Multi-line paragraphs (newline-separated items)
 * 3. Single-paragraph multi-sentence summaries (split on sentence boundaries)
 */
export function splitSummaryIntoItems(workSummary) {
  const normalized = String(workSummary || '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  // Step 1: Split by blank lines or explicit bullet/list markers
  const hasMultipleLines = normalized.includes('\n');
  if (hasMultipleLines) {
    const lines = normalized
      .split(/\n+/)
      .map((line) => line.replace(/^\s*(?:[-*•–—]|\d+[.)])\s+/, '').trim())
      .filter((line) => line.length >= 8);

    if (lines.length > 0) {
      return lines.slice(0, 8);
    }
  }

  // Step 2: Single-line plain text — split on sentence boundaries if multiple distinct sentences exist
  const cleanedSingle = normalized.replace(/^\s*(?:[-*•–—]|\d+[.)])\s+/, '').trim();
  const sentences = cleanedSingle
    .split(/(?<=[.!?])\s+(?=[A-Z0-9])/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 8);

  if (sentences.length > 1) {
    return sentences.slice(0, 8);
  }

  return cleanedSingle.length > 0 ? [cleanedSingle] : [];
}

/**
 * Enforces SyncPulse's strict server-side Done classification guardrail:
 * - Only set `transition_done` when explicit completion words appear AND the item
 *   is not exploration, questions, ongoing work, or explicitly incomplete.
 * - Ongoing work (`debugging`, `investigating`, `started`, `working on`) -> `keep_in_progress`.
 * - Exploration / questions (`explored`, `researched`, `asked`, `how to`, `brainstorming`, `?`)
 *   -> `comment_only`.
 * - Untracked work (no matched ticket) -> `create_ticket`.
 */
export function classifyProposedAction(text, hasMatchedTicket) {
  if (!hasMatchedTicket) {
    return 'create_ticket';
  }

  const snippet = String(text || '').trim();
  const hasCompletion = COMPLETION_REGEX.test(snippet);
  const hasExploration = EXPLORATION_REGEX.test(snippet) || /\?\s*$/.test(snippet);
  const hasStrongOngoing = STRONG_ONGOING_WORK_REGEX.test(snippet);
  const hasSoftOngoing = SOFT_ONGOING_WORK_REGEX.test(snippet);
  const isIncomplete = EXPLICITLY_INCOMPLETE_REGEX.test(snippet);

  // Strict Done guardrail: never Done if incomplete, exploratory/question, or clearly still ongoing
  if (hasCompletion && !isIncomplete && !hasExploration && !hasStrongOngoing) {
    return 'transition_done';
  }

  // Brainstorming, research, or open questions stay comment-only (don't move To Do -> In Progress)
  if (hasExploration && !hasStrongOngoing) {
    return 'comment_only';
  }

  if (hasStrongOngoing || hasSoftOngoing) {
    return 'keep_in_progress';
  }

  return 'comment_only';
}

/**
 * Extracts a GitHub, GitLab, or Bitbucket commit/PR URL from plain text if present.
 */
export function extractCommitUrl(text) {
  const match = String(text || '').match(COMMIT_OR_PR_URL_REGEX);
  return match ? match[0].replace(/[.,;]+$/, '') : null;
}

/**
 * Builds a clean, concise Jira Task title for untracked work items without
 * splitting on dots inside URLs or container image registries.
 */
export function buildUntrackedTitle(chunk) {
  const cleaned = String(chunk || '')
    .replace(/^\s*(?:[-*•–—]|\d+[.)])\s+/, '')
    .replace(/^(we|i)\s+(also\s+)?/i, '')
    // Strip raw URLs and container registry paths from the title (they remain in description bullets)
    .replace(/\bon\s+https?:\/\/\S+/gi, '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\b[a-z0-9-]+-docker\.pkg\.dev\/\S+/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  // Split only on real sentence endings (punctuation followed by whitespace) or semicolons
  const firstSentence = cleaned
    .split(/(?<=[.!?])\s+|;/)[0]
    .replace(/[.:,;]+$/, '')
    .trim();

  let title = firstSentence;
  if (title.length > 85) {
    const cut = title.slice(0, 82);
    const lastSpace = cut.lastIndexOf(' ');
    title = `${(lastSpace > 45 ? cut.slice(0, lastSpace) : cut).trim()}...`;
  }

  return title
    ? title.charAt(0).toUpperCase() + title.slice(1)
    : 'Summary of untracked work';
}

/**
 * Matches a single work item against real open Jira tickets in the project.
 */
export function matchChunkToTickets(
  chunk,
  openTickets,
  sourceTool = 'cursor',
  projectKey = '',
  explicitCommitUrl = null
) {
  const tickets = Array.isArray(openTickets) ? openTickets : [];
  const ticketByKey = new Map(tickets.map((t) => [t.key.toUpperCase(), t]));
  const commitUrl = explicitCommitUrl || extractCommitUrl(chunk);

  // 1. Exact Jira ticket key match (e.g. CE-12) -> confidence: "high"
  const mentionedKeys = [];
  for (const match of chunk.matchAll(JIRA_KEY_REGEX)) {
    const key = match[1].toUpperCase();
    if (ticketByKey.has(key) && !mentionedKeys.includes(key)) {
      mentionedKeys.push(key);
    }
  }

  if (mentionedKeys.length > 0) {
    const primaryKey = mentionedKeys[0];
    const primaryTicket = ticketByKey.get(primaryKey);
    const resolvedProjectKey =
      primaryTicket?.projectKey || primaryKey.split('-')[0] || projectKey;
    const proposedAction = classifyProposedAction(chunk, true);
    return {
      projectKey: resolvedProjectKey,
      sourceTool,
      matchedTicketKey: primaryKey,
      candidateTickets: mentionedKeys.slice(1, 3),
      proposedAction,
      proposedTitle: null,
      proposedComment: chunk.slice(0, 400),
      confidence: 'high',
      evidenceQuote: chunk.slice(0, 240),
      commitUrl,
    };
  }

  // 2. Semantic score across ticket summary, description, and labels
  // Down-weight broad project/product tokens that appear across most open tickets (e.g. app/repo names)
  const ticketFeatureEntries = tickets.map((ticket) => {
    const ticketText = `${ticket.summary || ''} ${ticket.description || ''} ${(ticket.labels || []).join(' ')}`;
    return {
      ticket,
      ticketText,
      features: extractFeatures(ticketText),
    };
  });

  const tokenDocFreq = new Map();
  for (const entry of ticketFeatureEntries) {
    for (const token of entry.features.tokens) {
      tokenDocFreq.set(token, (tokenDocFreq.get(token) || 0) + 1);
    }
  }
  const ubiquitousThreshold =
    tickets.length >= 4 ? Math.max(3, Math.ceil(tickets.length * 0.5)) : Infinity;

  const chunkFeatures = extractFeatures(chunk);
  const scored = ticketFeatureEntries
    .map(({ ticket, ticketText, features: ticketFeatures }) => {
      let score = 0;
      const matchedEntities = [];
      const matchedTools = [];
      const matchedTokens = [];
      let specificTokenMatches = 0;

      // High-signal technical entity matches (table names, dbt models, filenames)
      for (const entity of chunkFeatures.entities) {
        if (
          ticketFeatures.entities.has(entity) ||
          ticketText.toLowerCase().includes(entity)
        ) {
          score += 8;
          matchedEntities.push(entity);
        }
      }

      // Penalize conflicting snake_case data entities (e.g., revenue_mart_daily vs dim_customer),
      // but do NOT penalize newly added helper code files (e.g., tripSync.js vs PersonalAccountCustomer.jsx).
      const chunkDataEntities = Array.from(chunkFeatures.entities).filter((e) =>
        e.includes('_')
      );
      const ticketDataEntities = Array.from(ticketFeatures.entities).filter((e) =>
        e.includes('_')
      );
      if (
        chunkDataEntities.length > 0 &&
        ticketDataEntities.length > 0 &&
        matchedEntities.length === 0
      ) {
        score -= 4;
      }

      // Boost matching domain tools/artifacts (dbt, SQL, Power BI, Airflow, dashboard)
      for (const tool of chunkFeatures.tools) {
        if (ticketFeatures.tools.has(tool)) {
          score += 2.5;
          matchedTools.push(tool);
        }
      }

      // Content token overlap
      for (const token of chunkFeatures.tokens) {
        if (ticketFeatures.tokens.has(token)) {
          const isGeneric =
            GENERIC_TECH_WORDS.has(token) ||
            (tokenDocFreq.get(token) || 0) >= ubiquitousThreshold;
          score += isGeneric ? 0.75 : 2.5;
          if (!isGeneric) specificTokenMatches += 1;
          matchedTokens.push(token);
        }
      }

      return {
        ticket,
        score,
        matchedEntities,
        matchedTools,
        matchedTokens,
        specificTokenMatches,
      };
    })
    // Require real semantic signal: either an entity/tool match, >= 2 specific tokens, or strong score
    .filter(
      (entry) =>
        entry.score >= 4.5 &&
        (entry.matchedEntities.length > 0 ||
          entry.matchedTools.length > 0 ||
          entry.specificTokenMatches >= 2)
    )
    // Gentle tie-breaker for tickets assigned to the current developer ONLY after real semantic overlap
    .map((entry) => ({
      ...entry,
      score: entry.ticket.isAssignedToCurrentUser ? entry.score + 1.5 : entry.score,
    }))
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
      evidenceQuote: chunk.slice(0, 240),
      commitUrl,
    };
  }

  const best = scored[0];
  const second = scored[1];
  const hasCloseRunnerUp = Boolean(second && best.score - second.score <= 3);

  let confidence = 'medium';
  if (
    !hasCloseRunnerUp &&
    (best.score >= 9 || (best.matchedEntities.length > 0 && best.score >= 7))
  ) {
    confidence = 'high';
  } else if (best.score < 5.5) {
    confidence = 'low';
  }

  // Provide up to 2 alternative candidate keys whenever confidence is medium or low
  const candidates =
    confidence === 'high' ? [] : scored.slice(1, 3).map((s) => s.ticket.key);

  const proposedAction = classifyProposedAction(chunk, true);
  const resolvedProjectKey =
    best.ticket.projectKey || best.ticket.key.split('-')[0] || projectKey;

  return {
    projectKey: resolvedProjectKey,
    sourceTool,
    matchedTicketKey: best.ticket.key,
    candidateTickets: candidates,
    proposedAction,
    proposedTitle: null,
    proposedComment: chunk.slice(0, 400),
    confidence,
    evidenceQuote: chunk.slice(0, 240),
    commitUrl,
  };
}

/**
 * Picks the strongest proposed action when merging multiple bullets for the same matched ticket.
 */
export function pickStrongerAction(actionA, actionB) {
  const rankA = ACTION_PRIORITY[actionA] ?? 0;
  const rankB = ACTION_PRIORITY[actionB] ?? 0;
  return rankB > rankA ? actionB : actionA;
}

/**
 * Picks the best title from a list of untracked work bullets (preferring substantive
 * feature/fix work over deploy/verification/image metadata lines).
 */
export function pickBestUntrackedTitle(items) {
  const bullets = [];
  for (const item of items) {
    bullets.push(...extractSummaryBullets(item));
  }
  const substantive = bullets.find((b) => !isSupportingDetailChunk(b));
  return buildUntrackedTitle(substantive || bullets[0] || '');
}

/**
 * Parses a full plain-text or bulleted AI work summary into clean SyncPulse proposals:
 * 1. Filters out pure metadata noise (e.g. "No git commit.", "No commit or deploy.").
 * 2. Matches each substantive item against open Jira tickets and merges multiple
 *    bullets targeting the same ticket into ONE card.
 * 3. If a ticket matched AND remaining unmatched items are only supporting deploy/
 *    verification/image notes, folds them into the matched ticket instead of creating
 *    a separate untracked ticket.
 * 4. If untracked work remains (no existing ticket fits), consolidates ALL untracked
 *    items into AT MOST ONE single `create_ticket` suggestion with a concise bulleted
 *    summary of what was done.
 */
export function parseChatSummaryToProposals(
  workSummary,
  openTickets,
  sourceTool,
  projectKey,
  commitUrl = null
) {
  const rawChunks = splitSummaryIntoItems(workSummary);
  const chunks = rawChunks.filter((chunk) => !isNoiseMetadataChunk(chunk));
  if (chunks.length === 0) return [];

  const sessionCommitUrl = commitUrl || extractCommitUrl(workSummary);
  const ticketByKey = new Map(
    (Array.isArray(openTickets) ? openTickets : []).map((t) => [
      String(t.key || '').toUpperCase(),
      t,
    ])
  );
  const matchedByKey = new Map();
  const unmatchedChunks = [];
  const supportingChunks = [];

  for (const chunk of chunks) {
    // Supporting operational lines (deploys, image tags, verification, unit test runs)
    // should NEVER match an unrelated ticket on generic words like "frontend" unless
    // the line explicitly names an open Jira key (e.g. DP-8).
    const explicitKeyMatches = Array.from(chunk.matchAll(JIRA_KEY_REGEX)).filter((m) =>
      ticketByKey.has(m[1].toUpperCase())
    );
    if (isSupportingDetailChunk(chunk) && explicitKeyMatches.length === 0) {
      supportingChunks.push(chunk);
      continue;
    }

    const result = matchChunkToTickets(
      chunk,
      openTickets,
      sourceTool,
      projectKey,
      sessionCommitUrl
    );

    if (result.matchedTicketKey) {
      const existing = matchedByKey.get(result.matchedTicketKey);
      if (!existing) {
        matchedByKey.set(result.matchedTicketKey, {
          ...result,
          _chunks: [chunk],
        });
      } else {
        existing._chunks.push(chunk);
        existing.proposedAction = pickStrongerAction(
          existing.proposedAction,
          result.proposedAction
        );
        if (result.confidence === 'high') existing.confidence = 'high';
        if (!existing.commitUrl && result.commitUrl) {
          existing.commitUrl = result.commitUrl;
        }
      }
    } else {
      unmatchedChunks.push(chunk);
    }
  }

  const proposals = [];
  const matchedList = Array.from(matchedByKey.values());
  let remainingUnmatched = [...unmatchedChunks];

  // Fold supporting deploy / verification / test lines into the matched ticket
  // from the same session (never letting them spawn an unrelated ticket or New Task).
  if (matchedList.length > 0 && supportingChunks.length > 0) {
    const primary = matchedList[0];
    primary._chunks.push(...supportingChunks);
    const combinedText = primary._chunks.join(' ');
    primary.proposedAction = pickStrongerAction(
      primary.proposedAction,
      classifyProposedAction(combinedText, true)
    );
  } else if (supportingChunks.length > 0) {
    remainingUnmatched.push(...supportingChunks);
  }

  for (const item of matchedList) {
    const combinedComment = formatBulletSummary(item._chunks);
    const { _chunks, ...cleanItem } = item;
    proposals.push({
      ...cleanItem,
      proposedComment: combinedComment.slice(0, 1000),
      evidenceQuote: _chunks.join(' ').slice(0, 240),
    });
  }

  // Consolidate ALL untracked items into AT MOST ONE single suggestion card with bullets
  if (remainingUnmatched.length > 0) {
    const bulletSummary = formatBulletSummary(remainingUnmatched, 6);
    const title = pickBestUntrackedTitle(remainingUnmatched);
    proposals.push({
      projectKey,
      sourceTool,
      matchedTicketKey: null,
      candidateTickets: [],
      proposedAction: 'create_ticket',
      proposedTitle: title,
      proposedComment: bulletSummary.slice(0, 1000),
      confidence: 'high',
      evidenceQuote: remainingUnmatched.join(' ').slice(0, 240),
      commitUrl: sessionCommitUrl,
    });
  }

  return proposals;
}

/**
 * Builds the 3 realistic Data Engineer demo proposals tailored to real open
 * tickets in the current Jira project so judges can click Approve live.
 */
export function buildDataEngineerDemoProposals(projectKey, openTickets = []) {
  const tickets = Array.isArray(openTickets) ? openTickets : [];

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

  const ordersTicket = pickTicket(/fct_orders|orders|duplicate|etl|pipeline|bug/i, used);
  if (ordersTicket) used.add(ordersTicket.key);

  const customerTicket = pickTicket(/dim_customer|customer|dbt|incremental|model/i, used);
  if (customerTicket) used.add(customerTicket.key);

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
