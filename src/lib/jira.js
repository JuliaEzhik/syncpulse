/**
 * Jira REST API v3 helpers for SyncPulse.
 *
 * All Jira calls prefer `api.asUser()` so Jira's own project and issue
 * permissions are enforced for the active developer. When an external MCP
 * client invokes a tool without a stored user consent token, we only fall back
 * to `api.asApp()` if `asUser()` throws a missing-auth / consent error.
 */
import api, { route } from '@forge/api';

const PROJECT_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,20}$/;
const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,20}-\d+$/;

const MAX_DESCRIPTION_LENGTH = 260;

/**
 * Validates and normalizes a Jira project key to prevent JQL injection.
 */
export function sanitizeProjectKey(projectKey) {
  const normalized = String(projectKey || '').trim().toUpperCase();
  if (!PROJECT_KEY_PATTERN.test(normalized)) {
    throw new Error(
      `Invalid Jira projectKey "${projectKey}". Expected an alphanumeric Jira key such as CORE or DATA.`
    );
  }
  return normalized;
}

/**
 * Validates and normalizes an optional Jira project key.
 * Returns `null` when omitted or set to a wildcard sentinel ("ALL", "AUTO", "*").
 */
export function normalizeOptionalProjectKey(projectKey) {
  if (projectKey === null || projectKey === undefined) return null;
  const trimmed = String(projectKey).trim().toUpperCase();
  if (!trimmed || trimmed === 'ALL' || trimmed === 'AUTO' || trimmed === '*') {
    return null;
  }
  return sanitizeProjectKey(trimmed);
}

/**
 * Validates and normalizes a Jira issue key (e.g., CORE-12).
 */
export function sanitizeIssueKey(issueKey) {
  const normalized = String(issueKey || '').trim().toUpperCase();
  if (!ISSUE_KEY_PATTERN.test(normalized)) {
    throw new Error(
      `Invalid Jira issue key "${issueKey}". Expected format like CORE-12.`
    );
  }
  return normalized;
}

/**
 * Recursively extracts plain text from Jira Cloud v3 Atlassian Document Format (ADF).
 */
export function adfToPlainText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) {
    return node.map(adfToPlainText).filter(Boolean).join(' ');
  }
  if (typeof node === 'object') {
    if (node.type === 'text' && typeof node.text === 'string') {
      return node.text;
    }
    if (node.type === 'hardBreak') {
      return '\n';
    }
    if (Array.isArray(node.content)) {
      const joiner = node.type === 'doc' ? '\n' : ' ';
      return node.content.map(adfToPlainText).filter(Boolean).join(joiner);
    }
  }
  return '';
}

/**
 * Trims and normalizes whitespace for concise ticket descriptions returned to AI tools.
 */
export function trimText(text, maxLength = MAX_DESCRIPTION_LENGTH) {
  const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLength) return cleaned;
  return `${cleaned.slice(0, maxLength - 3).trim()}...`;
}

/**
 * Converts plain text paragraphs into a valid Jira Cloud v3 ADF document.
 * Optionally appends a clickable Commit/PR link and an italicized audit footer.
 */
export function buildAdfDocument(text, footerNote = null, commitUrl = null) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const paragraphs = (lines.length > 0 ? lines : ['Updated via SyncPulse.']).map(
    (line) => ({
      type: 'paragraph',
      content: [{ type: 'text', text: line }],
    })
  );

  const cleanCommitUrl = String(commitUrl || '').trim();
  if (cleanCommitUrl && /^https:\/\/[^\s]+$/i.test(cleanCommitUrl)) {
    paragraphs.push({
      type: 'paragraph',
      content: [
        { type: 'text', text: 'Commit / PR: ', marks: [{ type: 'strong' }] },
        {
          type: 'text',
          text: cleanCommitUrl,
          marks: [{ type: 'link', attrs: { href: cleanCommitUrl } }],
        },
      ],
    });
  }

  if (footerNote) {
    paragraphs.push({
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: footerNote,
          marks: [{ type: 'em' }],
        },
      ],
    });
  }

  return {
    type: 'doc',
    version: 1,
    content: paragraphs,
  };
}

/**
 * Executes a Jira REST request preferring `asUser()`, with a narrow fallback to
 * `asApp()` ONLY when user-context authentication is unavailable (for example,
 * third-party MCP clients without an interactive consent grant).
 */
export async function requestJiraWithAuth(routeUrl, init = {}, { allowAppFallback = false } = {}) {
  try {
    const response = await api.asUser().requestJira(routeUrl, init);
    if (allowAppFallback && response.status === 401) {
      return await api.asApp().requestJira(routeUrl, init);
    }
    return response;
  } catch (err) {
    const message = String(err?.message || err?.name || '');
    const isMissingUserContext =
      message.includes('NeedsAuthenticationError') ||
      message.includes('NO_USER_CONTEXT') ||
      message.includes('asUser') ||
      message.includes('authorization') ||
      err?.name === 'NeedsAuthenticationError';

    if (allowAppFallback && isMissingUserContext) {
      return await api.asApp().requestJira(routeUrl, init);
    }
    throw err;
  }
}

/**
 * Runs a single JQL search against the current Jira Cloud enhanced search API
 * (`POST /rest/api/3/search/jql`). Remember: `/search/jql` returns only issue
 * IDs unless `fields` is explicitly requested.
 */
async function runJqlSearch(jql, { maxResults = 50, allowAppFallback = false } = {}) {
  const response = await requestJiraWithAuth(
    route`/rest/api/3/search/jql`,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        jql,
        fields: [
          'summary',
          'description',
          'status',
          'labels',
          'assignee',
          'issuetype',
          'priority',
          'project',
        ],
        maxResults,
      }),
    },
    { allowAppFallback }
  );

  if (!response.ok) {
    const bodyText = await response.text();
    const error = new Error(
      `Jira JQL search failed (${response.status}): ${bodyText.slice(0, 300)}`
    );
    error.status = response.status;
    throw error;
  }

  const data = await response.json();
  return Array.isArray(data?.issues) ? data.issues : [];
}

/**
 * Lists Jira projects accessible to the caller via `GET /rest/api/3/project/search`
 * (covered by `read:jira-work`). Used for auto-discovery when an AI client omits
 * or guesses a projectKey.
 */
export async function fetchAccessibleProjects({ allowAppFallback = false } = {}) {
  try {
    const response = await requestJiraWithAuth(
      route`/rest/api/3/project/search?maxResults=50`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
      },
      { allowAppFallback }
    );
    if (!response.ok) return [];
    const data = await response.json();
    const values = Array.isArray(data?.values) ? data.values : [];
    return values
      .filter((p) => p?.key)
      .map((p) => ({
        key: String(p.key).toUpperCase(),
        name: p.name || p.key,
      }));
  } catch (_err) {
    return [];
  }
}

/**
 * Formats raw Jira issue JSON into the lightweight shape expected by MCP tools and UI.
 */
function mapJiraIssue(issue, { isAssignedToCurrentUser = false } = {}) {
  const fields = issue?.fields || {};
  const inferredProjectKey =
    fields.project?.key ||
    (typeof issue?.key === 'string' && issue.key.includes('-')
      ? issue.key.split('-')[0]
      : null);

  return {
    key: issue.key,
    id: issue.id,
    projectKey: inferredProjectKey ? String(inferredProjectKey).toUpperCase() : null,
    summary: fields.summary || '(Untitled issue)',
    description: trimText(adfToPlainText(fields.description)),
    status: fields.status?.name || 'Unknown',
    statusCategory: fields.status?.statusCategory?.key || 'undefined',
    labels: Array.isArray(fields.labels) ? fields.labels : [],
    assignee: fields.assignee?.displayName || 'Unassigned',
    assigneeAccountId: fields.assignee?.accountId || null,
    isAssignedToCurrentUser: Boolean(isAssignedToCurrentUser),
    issueType: fields.issuetype?.name || 'Task',
  };
}

/**
 * Merges current-user assigned issues ahead of broader site-wide open issues,
 * deduplicating by issue key and capping at `maxResults`.
 */
export function mergePrioritizedTickets(myRawIssues = [], siteRawIssues = [], maxResults = 50) {
  const seen = new Set();
  const merged = [];

  for (const issue of myRawIssues) {
    const key = String(issue?.key || '').toUpperCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push(mapJiraIssue(issue, { isAssignedToCurrentUser: true }));
    if (merged.length >= maxResults) return merged;
  }

  for (const issue of siteRawIssues) {
    const key = String(issue?.key || '').toUpperCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push(mapJiraIssue(issue, { isAssignedToCurrentUser: false }));
    if (merged.length >= maxResults) break;
  }

  return merged;
}

/**
 * Fetches open issues across all accessible Jira projects, prioritizing tickets
 * assigned to `currentUser()` first so busy multi-team Jira sites never crowd out
 * the developer's own work.
 */
async function fetchCrossProjectOpenIssues({ allowAppFallback = false, maxResults = 50 } = {}) {
  // Query `assignee = currentUser()` strictly with `asUser()` so it always reflects the developer
  const myIssuesPromise = runJqlSearch(
    'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC',
    { maxResults, allowAppFallback: false }
  ).catch(() => []);

  const siteIssuesPromise = runJqlSearch(
    'statusCategory != Done ORDER BY updated DESC',
    { maxResults, allowAppFallback }
  );

  const [myRawIssues, siteRawIssues] = await Promise.all([
    myIssuesPromise,
    siteIssuesPromise,
  ]);

  const tickets = mergePrioritizedTickets(myRawIssues, siteRawIssues, maxResults);
  const myTicketCount = tickets.filter((t) => t.isAssignedToCurrentUser).length;

  return { tickets, myTicketCount };
}

/**
 * Fetches active open sprint/backlog tickets for a project, OR across all
 * accessible Jira projects when `projectKey` is omitted (or nonexistent when
 * `fallbackToAllProjects: true` for external AI/MCP clients).
 *
 * Strategy:
 * 1. If `projectKey` is omitted, query `assignee = currentUser() AND statusCategory != Done`
 *    first, then fill remaining slots with recently updated open issues across all
 *    accessible projects, and return `availableProjects` too.
 * 2. If `projectKey` is provided, query open sprint tickets first, then all
 *    non-Done issues in that project.
 * 3. When `fallbackToAllProjects` is true and a provided `projectKey` does not
 *    exist on the site (e.g., an AI guessed "SG" instead of "DP"), automatically
 *    fall back to prioritized cross-project search and return a note +
 *    `availableProjects` so the AI never hits a dead end.
 */
export async function fetchActiveTickets(
  projectKey,
  { allowAppFallback = false, fallbackToAllProjects = false } = {}
) {
  const safeKey = normalizeOptionalProjectKey(projectKey);

  // Case 1: No projectKey provided -> cross-project discovery (currentUser prioritized)
  if (!safeKey) {
    const [{ tickets, myTicketCount }, availableProjects] = await Promise.all([
      fetchCrossProjectOpenIssues({ allowAppFallback, maxResults: 50 }),
      fetchAccessibleProjects({ allowAppFallback }),
    ]);

    return {
      projectKey: null,
      scope: myTicketCount > 0 ? 'my_tickets_then_all_projects' : 'all_projects',
      myTicketCount,
      tickets,
      availableProjects,
    };
  }

  // Case 2: Specific projectKey provided
  let rawIssues = [];
  let scope = 'open_sprint';

  try {
    rawIssues = await runJqlSearch(
      `project = "${safeKey}" AND sprint in openSprints() AND statusCategory != Done ORDER BY updated DESC`,
      { maxResults: 50, allowAppFallback }
    );
  } catch (_sprintErr) {
    // Kanban or simplified projects may reject `openSprints()` — fall back cleanly.
    rawIssues = [];
  }

  if (rawIssues.length === 0) {
    scope = 'project_open';
    try {
      rawIssues = await runJqlSearch(
        `project = "${safeKey}" AND statusCategory != Done ORDER BY updated DESC`,
        { maxResults: 50, allowAppFallback }
      );
    } catch (projectErr) {
      if (!fallbackToAllProjects) {
        throw projectErr;
      }
      rawIssues = [];
    }
  }

  // Case 3: MCP fallback when an AI guessed a nonexistent project key (e.g., "SG" or "SVANGO")
  if (rawIssues.length === 0 && fallbackToAllProjects) {
    const availableProjects = await fetchAccessibleProjects({ allowAppFallback });
    const projectExists = availableProjects.some((p) => p.key === safeKey);

    if (!projectExists) {
      const { tickets, myTicketCount } = await fetchCrossProjectOpenIssues({
        allowAppFallback,
        maxResults: 50,
      });
      const projectListPreview = availableProjects
        .slice(0, 10)
        .map((p) => `${p.key} (${p.name})`)
        .join(', ');

      return {
        projectKey: null,
        requestedProjectKey: safeKey,
        scope:
          myTicketCount > 0
            ? 'my_tickets_then_all_projects_fallback'
            : 'all_projects_fallback',
        myTicketCount,
        tickets,
        availableProjects,
        note: `Project "${safeKey}" was not found on this Jira site. Showing your assigned open tickets first, followed by open tickets across all accessible projects.${projectListPreview ? ` Available projects include: ${projectListPreview}.` : ''}`,
      };
    }

    return {
      projectKey: safeKey,
      scope,
      tickets: [],
      availableProjects,
    };
  }

  return {
    projectKey: safeKey,
    scope,
    tickets: rawIssues.map((issue) => mapJiraIssue(issue)),
  };
}

/**
 * Looks up available workflow transitions for an issue and transitions it
 * toward either a Done status or an In Progress status.
 */
export async function transitionIssueStatus(
  issueKey,
  targetMode,
  { allowAppFallback = false } = {}
) {
  const safeIssueKey = sanitizeIssueKey(issueKey);
  const transitionsRes = await requestJiraWithAuth(
    route`/rest/api/3/issue/${safeIssueKey}/transitions`,
    {
      method: 'GET',
      headers: { Accept: 'application/json' },
    },
    { allowAppFallback }
  );

  if (!transitionsRes.ok) {
    const bodyText = await transitionsRes.text();
    throw new Error(
      `Failed to fetch transitions for ${safeIssueKey} (${transitionsRes.status}): ${bodyText.slice(0, 240)}`
    );
  }

  const data = await transitionsRes.json();
  const transitions = Array.isArray(data?.transitions) ? data.transitions : [];

  let chosen = null;
  if (targetMode === 'done') {
    // Prefer Jira's canonical statusCategory key ('done') so localized workflows work.
    chosen =
      transitions.find((t) => t?.to?.statusCategory?.key === 'done') ||
      transitions.find((t) => /done|complete|resolved|closed|готово/i.test(t?.name || '')) ||
      null;
  } else if (targetMode === 'in_progress') {
    chosen =
      transitions.find((t) => t?.to?.statusCategory?.key === 'indeterminate') ||
      transitions.find((t) =>
        /in progress|doing|active|start|в работе/i.test(t?.name || '')
      ) ||
      null;
  }

  if (!chosen) {
    return {
      transitioned: false,
      targetStatus: null,
      reason: `No matching "${targetMode}" transition found for ${safeIssueKey}.`,
    };
  }

  const applyRes = await requestJiraWithAuth(
    route`/rest/api/3/issue/${safeIssueKey}/transitions`,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        transition: { id: String(chosen.id) },
      }),
    },
    { allowAppFallback }
  );

  if (!applyRes.ok) {
    const bodyText = await applyRes.text();
    throw new Error(
      `Failed to transition ${safeIssueKey} to "${chosen.name}" (${applyRes.status}): ${bodyText.slice(0, 240)}`
    );
  }

  return {
    transitioned: true,
    transitionId: String(chosen.id),
    targetStatus: chosen?.to?.name || chosen.name,
  };
}

/**
 * Posts a Jira Cloud v3 ADF comment to an existing issue.
 */
export async function addIssueComment(
  issueKey,
  commentText,
  footerNote,
  { allowAppFallback = false, commitUrl = null } = {}
) {
  const safeIssueKey = sanitizeIssueKey(issueKey);
  const response = await requestJiraWithAuth(
    route`/rest/api/3/issue/${safeIssueKey}/comment`,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        body: buildAdfDocument(commentText, footerNote, commitUrl),
      }),
    },
    { allowAppFallback }
  );

  if (!response.ok) {
    const bodyText = await response.text();
    throw new Error(
      `Failed to comment on ${safeIssueKey} (${response.status}): ${bodyText.slice(0, 240)}`
    );
  }

  const created = await response.json();
  return {
    commentId: created?.id || null,
    issueKey: safeIssueKey,
  };
}

/**
 * Resolves a valid non-subtask Task issue type for creating untracked work tickets
 * so issue creation succeeds even in localized or custom-typed Jira projects.
 */
async function resolveTaskIssueType(projectKey, { allowAppFallback = false } = {}) {
  try {
    const res = await requestJiraWithAuth(
      route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
      },
      { allowAppFallback }
    );

    if (res.ok) {
      const data = await res.json();
      const types = Array.isArray(data?.issueTypes)
        ? data.issueTypes
        : Array.isArray(data?.values)
          ? data.values
          : [];

      const standardTypes = types.filter((t) => !t.subtask);
      const preferred =
        standardTypes.find((t) => /^task$/i.test(t.name || '')) ||
        standardTypes.find((t) => /task|задача/i.test(t.name || '')) ||
        standardTypes.find((t) => /story|general|issue|work/i.test(t.name || '')) ||
        standardTypes[0];

      if (preferred?.id) {
        return { id: String(preferred.id) };
      }
      if (preferred?.name) {
        return { name: preferred.name };
      }
    }
  } catch (_err) {
    // Fall back to standard Task name if createmeta is unavailable.
  }
  return { name: 'Task' };
}

export const JIRA_SUMMARY_MAX_LENGTH = 255;

/**
 * Creates a new Jira Task in the project for untracked AI work approved by the developer.
 */
export async function createProjectTask(
  projectKey,
  { title, description, footerNote, commitUrl = null, labels = ['syncpulse'] },
  { allowAppFallback = false } = {}
) {
  const safeProjectKey = sanitizeProjectKey(projectKey);
  const normalizedTitle = String(title || '').replace(/\s+/g, ' ').trim();
  const cleanTitle =
    normalizedTitle.length > JIRA_SUMMARY_MAX_LENGTH
      ? normalizedTitle.slice(0, JIRA_SUMMARY_MAX_LENGTH).trim()
      : normalizedTitle;
  if (!cleanTitle) {
    throw new Error('A proposedTitle is required to create a new Jira ticket.');
  }

  const issuetype = await resolveTaskIssueType(safeProjectKey, { allowAppFallback });

  const response = await requestJiraWithAuth(
    route`/rest/api/3/issue`,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        fields: {
          project: { key: safeProjectKey },
          summary: cleanTitle,
          issuetype,
          description: buildAdfDocument(description || cleanTitle, footerNote, commitUrl),
          labels,
        },
      }),
    },
    { allowAppFallback }
  );

  if (!response.ok) {
    const bodyText = await response.text();
    throw new Error(
      `Failed to create Jira task in ${safeProjectKey} (${response.status}): ${bodyText.slice(0, 300)}`
    );
  }

  const created = await response.json();
  return {
    issueId: created?.id || null,
    issueKey: created?.key || null,
  };
}

/**
 * Loads one Jira issue with its full ADF description so the Daily Sync UI can
 * preview what the ticket is about. Uses asUser() so Jira permissions apply.
 */
export async function fetchIssueDetails(issueKey, { allowAppFallback = false } = {}) {
  const safeIssueKey = sanitizeIssueKey(issueKey);
  const response = await requestJiraWithAuth(
    route`/rest/api/3/issue/${safeIssueKey}?fields=summary,description,status,labels,assignee,issuetype,priority,project`,
    {
      method: 'GET',
      headers: { Accept: 'application/json' },
    },
    { allowAppFallback }
  );

  if (!response.ok) {
    const bodyText = await response.text();
    throw new Error(
      `Failed to load ${safeIssueKey} (${response.status}): ${bodyText.slice(0, 240)}`
    );
  }

  const issue = await response.json();
  const fields = issue?.fields || {};
  const mapped = mapJiraIssue(issue);
  const descriptionAdf =
    fields.description && fields.description.type === 'doc' ? fields.description : null;

  return {
    ...mapped,
    description: adfToPlainText(fields.description),
    descriptionAdf,
    priority: fields.priority?.name || null,
  };
}
