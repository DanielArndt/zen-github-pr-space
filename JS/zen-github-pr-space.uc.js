// ==UserScript==
// @name           Zen GitHub PR Space
// @description    Organize GitHub Pull Requests into status folders with repository and reason badges inside a Zen Browser space.
// @include        chrome://browser/content/browser.xhtml
// ==/UserScript==

(function () {
  "use strict";

  // =========================================================================
  // Pure Constants & Classification Engine (Node.js-testable)
  // =========================================================================

  const CATEGORIES = {
    ACTION_REQUIRED: "ACTION_REQUIRED",
    NEEDS_MY_REVIEW: "NEEDS_MY_REVIEW",
    READY_TO_MERGE: "READY_TO_MERGE",
    PENDING_CHECKS: "PENDING_CHECKS",
    WAITING_REVIEW: "WAITING_REVIEW",
    DRAFT: "DRAFT",
  };

  const CATEGORY_ORDER = [
    CATEGORIES.ACTION_REQUIRED,
    CATEGORIES.NEEDS_MY_REVIEW,
    CATEGORIES.READY_TO_MERGE,
    CATEGORIES.PENDING_CHECKS,
    CATEGORIES.WAITING_REVIEW,
    CATEGORIES.DRAFT,
  ];

  const CATEGORY_META = {
    [CATEGORIES.ACTION_REQUIRED]: {
      id: CATEGORIES.ACTION_REQUIRED,
      title: "Action Required",
      label: "⚠️ Action Required",
      color: "#ef4444",
    },
    [CATEGORIES.NEEDS_MY_REVIEW]: {
      id: CATEGORIES.NEEDS_MY_REVIEW,
      title: "Needs My Review",
      label: "💬 Needs My Review",
      color: "#3b82f6",
    },
    [CATEGORIES.READY_TO_MERGE]: {
      id: CATEGORIES.READY_TO_MERGE,
      title: "Ready to Merge",
      label: "✓ Ready to Merge",
      color: "#22c55e",
    },
    [CATEGORIES.PENDING_CHECKS]: {
      id: CATEGORIES.PENDING_CHECKS,
      title: "Pending Checks",
      label: "⚙️ Pending Checks",
      color: "#60a5fa",
    },
    [CATEGORIES.WAITING_REVIEW]: {
      id: CATEGORIES.WAITING_REVIEW,
      title: "Waiting on Review",
      label: "⏳ Waiting on Review",
      color: "#eab308",
    },
    [CATEGORIES.DRAFT]: {
      id: CATEGORIES.DRAFT,
      title: "Draft PRs",
      label: "📝 Draft PRs",
      color: "#9ca3af",
    },
  };

  const FAILING_CHECK_RUN_CONCLUSIONS = [
    "FAILURE",
    "TIMED_OUT",
    "CANCELLED",
    "ACTION_REQUIRED",
  ];
  const PASSING_CHECK_RUN_CONCLUSIONS = ["SUCCESS", "NEUTRAL"];
  const FAILING_STATUS_STATES = ["FAILURE", "ERROR"];
  const FAILING_ROLLUP_STATES = ["FAILURE", "ERROR"];

  function parseGitHubPRUrl(url) {
    if (!url || typeof url !== "string") {
      return null;
    }
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (host !== "github.com" && host !== "www.github.com") {
      return null;
    }
    const match = parsed.pathname.match(/^\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:\/|$)/i);
    if (!match) {
      return null;
    }
    const owner = match[1];
    const repo = match[2];
    const number = Number(match[3]);
    const nameWithOwner = `${owner}/${repo}`;
    return {
      owner,
      repo,
      nameWithOwner,
      number,
      key: `${nameWithOwner.toLowerCase()}#${number}`,
      canonicalUrl: `https://github.com/${owner}/${repo}/pull/${number}`,
    };
  }

  function reasonToSlug(reason) {
    switch (reason) {
      case "Changes Requested":
        return "changes-requested";
      case "CI Failed":
        return "ci-failed";
      case "Conflicts":
        return "conflict";
      case "Unresolved Comments":
        return "unresolved";
      case "Unsigned Commits":
        return "unsigned-commits";
      case "Approved":
        return "approved";
      case "Review Requested":
        return "review-requested";
      case "Awaiting Re-review":
        return "rereview";
      case "Draft":
        return "draft";
      case "Awaiting Workflow Approval":
        return "workflow-approval";
      case "Pending Checks":
        return "pending-checks";
      case "Assigned":
        return "assigned";
      default:
        return "default";
    }
  }

  function formatRepoBadge(nameWithOwner, number, showOwner = true) {
    const repoPart = showOwner
      ? nameWithOwner || ""
      : (nameWithOwner || "").split("/").pop() || "";
    return number ? `${repoPart} #${number}` : repoPart;
  }

  function contextName(ctx) {
    return ctx.name || ctx.context;
  }

  function matchesRequiredContext(ctx, requiredName) {
    const name = contextName(ctx);
    if (!name) {
      return false;
    }
    return name === requiredName || name.startsWith(`${requiredName} / `);
  }

  function isContextFailing(ctx) {
    switch (ctx.__typename) {
      case "CheckRun":
        return FAILING_CHECK_RUN_CONCLUSIONS.includes(ctx.conclusion);
      case "StatusContext":
        return FAILING_STATUS_STATES.includes(ctx.state);
      default:
        return false;
    }
  }

  function isContextPassing(ctx) {
    switch (ctx.__typename) {
      case "CheckRun":
        return PASSING_CHECK_RUN_CONCLUSIONS.includes(ctx.conclusion);
      case "StatusContext":
        return ctx.state === "SUCCESS";
      default:
        return true;
    }
  }

  function getCheckData(rawNode) {
    const rollup = rawNode?.statusCheckRollup || null;
    const commitNode =
      rawNode?.headCommit?.nodes?.[0]?.commit ||
      rawNode?.commits?.nodes?.[rawNode?.commits?.nodes?.length - 1]?.commit ||
      rawNode?.commits?.nodes?.[0]?.commit;
    const checkSuites = (commitNode?.checkSuites?.nodes || []).filter(Boolean);
    return {
      rollup,
      checkSuites,
      contexts: (rollup?.contexts?.nodes || []).filter(Boolean),
      required:
        rawNode?.baseRef?.branchProtectionRule?.requiredStatusCheckContexts || [],
    };
  }

  function requiresSignedCommits(rawNode) {
    if (rawNode?.baseRef?.branchProtectionRule?.requiresCommitSignatures) {
      return true;
    }
    const rules = rawNode?.baseRef?.rules?.nodes || [];
    return rules.some((r) => r?.type === "REQUIRED_SIGNATURES");
  }

  function isAwaitingWorkflowApproval(rawNode) {
    const { checkSuites, contexts } = getCheckData(rawNode);
    const hasAwaitingSuite = checkSuites.some(
      (s) => s.conclusion === "ACTION_REQUIRED" || s.status === "WAITING"
    );
    const hasAwaitingContext = contexts.some(
      (ctx) =>
        ctx.__typename === "CheckRun" &&
        (ctx.conclusion === "ACTION_REQUIRED" || ctx.status === "WAITING")
    );
    return hasAwaitingSuite || hasAwaitingContext;
  }

  function hasFailingRequiredChecks(rawNode) {
    const { rollup, contexts, required } = getCheckData(rawNode);
    if (!rollup) {
      return false;
    }
    if (required.length > 0) {
      return contexts.some(
        (ctx) =>
          required.some((req) => matchesRequiredContext(ctx, req)) &&
          isContextFailing(ctx)
      );
    }
    return (
      rawNode.mergeStateStatus === "BLOCKED" &&
      FAILING_ROLLUP_STATES.includes(rollup.state) &&
      contexts.some(isContextFailing)
    );
  }

  function areRequiredChecksPassing(rawNode) {
    if (isAwaitingWorkflowApproval(rawNode)) {
      return false;
    }
    const { rollup, checkSuites, contexts, required } = getCheckData(rawNode);
    if (
      rawNode.mergeStateStatus === "CLEAN" ||
      rawNode.mergeStateStatus === "HAS_HOOKS"
    ) {
      return true;
    }
    if (required.length > 0) {
      return required.every((name) => {
        const ctx = contexts.find((c) => contextName(c) === name);
        return !!ctx && isContextPassing(ctx);
      });
    }
    if (rawNode?.baseRef?.branchProtectionRule && !rollup) {
      return true;
    }
    if (!rollup || rollup.state === "SUCCESS") {
      return rollup !== null || checkSuites.length === 0;
    }
    return rawNode.mergeStateStatus === "UNSTABLE";
  }

  function hasUnsignedCommits(rawNode) {
    const commitNodes = (rawNode?.commits?.nodes || []).filter(Boolean);
    if (commitNodes.length === 0) {
      return false;
    }
    const hasAnyUnsigned = commitNodes.some((n) => {
      const sig = n?.commit?.signature;
      return !sig || !sig.isValid;
    });
    if (!hasAnyUnsigned) {
      return false;
    }
    if (requiresSignedCommits(rawNode)) {
      return true;
    }
    const hasRuleInfo =
      (rawNode?.baseRef?.branchProtectionRule !== null &&
        rawNode?.baseRef?.branchProtectionRule !== undefined) ||
      (rawNode?.baseRef?.rules !== null && rawNode?.baseRef?.rules !== undefined);

    if (!hasRuleInfo && rawNode?.mergeStateStatus === "BLOCKED") {
      const isApproved = rawNode?.reviewDecision === "APPROVED";
      const ciPassing = areRequiredChecksPassing(rawNode);
      if (isApproved && ciPassing) {
        return true;
      }
    }
    return false;
  }

  function classifyPR(rawNode, viewerLogin, options = {}) {
    if (!rawNode || !rawNode.url) {
      return null;
    }
    const parsedUrl = parseGitHubPRUrl(rawNode.url);
    const viewerLower = (viewerLogin || "").toLowerCase();
    const author = rawNode.author?.login || "unknown";
    const isAuthoredByViewer = author.toLowerCase() === viewerLower;
    const isDraft = !!rawNode.isDraft;
    const mergeable = rawNode.mergeable || "UNKNOWN";
    const reviewDecision = rawNode.reviewDecision || null;
    const reviewThreads = (rawNode.reviewThreads?.nodes || []).filter(Boolean);
    const latestReviews = (rawNode.latestReviews?.nodes || []).filter(Boolean);
    const reviewRequests = (rawNode.reviewRequests?.nodes || []).filter(Boolean);
    const assignees = (rawNode.assignees?.nodes || []).filter(Boolean);

    const isAssignedToViewer = assignees.some(
      (a) => a?.login?.toLowerCase() === viewerLower
    );
    const directReviewRequested = reviewRequests.some(
      (r) => r?.requestedReviewer?.login?.toLowerCase() === viewerLower
    );
    const includeAssignedPRs = options.includeAssignedPRs ?? true;
    const includeTeamReviews = options.includeTeamReviews ?? false;

    const isOwned =
      isAuthoredByViewer || (includeAssignedPRs && isAssignedToViewer);

    let category = null;
    let reasons = [];

    if (isOwned) {
      if (!Object.hasOwn(rawNode, "reviewDecision")) {
        return null;
      }

      if (isDraft) {
        reasons.push("Draft");
        if (hasFailingRequiredChecks(rawNode)) {
          reasons.push("CI Failed");
        } else if (!areRequiredChecksPassing(rawNode)) {
          reasons.push("Pending Checks");
        }
        if (isAwaitingWorkflowApproval(rawNode)) {
          reasons.push("Awaiting Workflow Approval");
        }
        if (mergeable === "CONFLICTING") {
          reasons.push("Conflicts");
        }
        if (hasUnsignedCommits(rawNode)) {
          reasons.push("Unsigned Commits");
        }
        if (!isAuthoredByViewer) {
          reasons.push("Assigned");
        }
        category = CATEGORIES.DRAFT;
      } else {
        const actionReasons = [];
        const pendingReviewers = new Set(
          reviewRequests
            .map((r) => r?.requestedReviewer?.login?.toLowerCase())
            .filter(Boolean)
        );
        const hasChangesRequestedReview = latestReviews.some(
          (r) =>
            r.state === "CHANGES_REQUESTED" &&
            r.author?.login?.toLowerCase() !== viewerLower &&
            !pendingReviewers.has(r.author?.login?.toLowerCase())
        );
        if (
          hasChangesRequestedReview ||
          (reviewDecision === "CHANGES_REQUESTED" && pendingReviewers.size === 0)
        ) {
          actionReasons.push("Changes Requested");
        }
        if (hasFailingRequiredChecks(rawNode)) {
          actionReasons.push("CI Failed");
        }
        if (mergeable === "CONFLICTING") {
          actionReasons.push("Conflicts");
        }
        const hasUnresolvedComments = reviewThreads.some(
          (t) => t.isResolved === false
        );
        if (hasUnresolvedComments) {
          actionReasons.push("Unresolved Comments");
        }
        if (hasUnsignedCommits(rawNode)) {
          actionReasons.push("Unsigned Commits");
        }

        if (actionReasons.length > 0) {
          if (!isAuthoredByViewer) {
            actionReasons.push("Assigned");
          }
          reasons = actionReasons;
          category = CATEGORIES.ACTION_REQUIRED;
        } else {
          const isApproved = reviewDecision === "APPROVED";
          const canMerge = mergeable !== "CONFLICTING";
          const ciPassing = areRequiredChecksPassing(rawNode);

          if (isApproved && canMerge && ciPassing && !hasUnresolvedComments) {
            reasons = ["Approved"];
            if (!isAuthoredByViewer) {
              reasons.push("Assigned");
            }
            category = CATEGORIES.READY_TO_MERGE;
          } else if (!ciPassing) {
            reasons = [
              "Pending Checks",
              isApproved ? "Approved" : "Awaiting Review",
            ];
            if (isAwaitingWorkflowApproval(rawNode)) {
              reasons.push("Awaiting Workflow Approval");
            }
            if (!isAuthoredByViewer) {
              reasons.push("Assigned");
            }
            category = CATEGORIES.PENDING_CHECKS;
          } else {
            reasons = ["Awaiting Review"];
            if (!isAuthoredByViewer) {
              reasons.push("Assigned");
            }
            category = CATEGORIES.WAITING_REVIEW;
          }
        }
      }
    } else {
      const previouslyReviewed = latestReviews.some(
        (r) => r.author?.login?.toLowerCase() === viewerLower
      );
      if (directReviewRequested) {
        reasons.push(
          previouslyReviewed ? "Awaiting Re-review" : "Review Requested"
        );
        category = CATEGORIES.NEEDS_MY_REVIEW;
      } else if (previouslyReviewed) {
        return null;
      } else if (includeTeamReviews) {
        reasons.push("Team Review");
        category = CATEGORIES.NEEDS_MY_REVIEW;
      } else {
        return null;
      }
    }

    const repoName =
      rawNode.repository?.nameWithOwner || parsedUrl?.nameWithOwner || "";
    const number = rawNode.number || parsedUrl?.number || 0;
    const key =
      parsedUrl?.key ||
      (repoName && number ? `${repoName.toLowerCase()}#${number}` : rawNode.id);

    return {
      id: rawNode.id || key,
      key,
      number,
      title: rawNode.title || "",
      url: parsedUrl?.canonicalUrl || rawNode.url,
      repoName,
      author,
      updatedAt: rawNode.updatedAt || "",
      category,
      reasons,
    };
  }

  function mergeAndClassifyBuckets({
    authored = [],
    assigned = [],
    reviewRequested = [],
    viewerLogin = "",
    options = {},
  }) {
    const byId = new Map();
    const insertNode = (node, detailed) => {
      if (!node || !node.url) {
        return;
      }
      if (node.repository?.isArchived) {
        return;
      }
      const key = node.id || node.url;
      const existing = byId.get(key);
      if (!existing || (detailed && !existing.detailed)) {
        byId.set(key, { node, detailed });
      }
    };

    for (const n of authored) insertNode(n, true);
    for (const n of assigned) insertNode(n, true);
    for (const n of reviewRequested) insertNode(n, false);

    const grouped = Object.fromEntries(CATEGORY_ORDER.map((c) => [c, []]));

    for (const { node } of byId.values()) {
      const classified = classifyPR(node, viewerLogin, options);
      if (classified && grouped[classified.category]) {
        grouped[classified.category].push(classified);
      }
    }

    for (const cat of CATEGORY_ORDER) {
      grouped[cat].sort((a, b) => {
        const ta = Date.parse(a.updatedAt) || 0;
        const tb = Date.parse(b.updatedAt) || 0;
        return tb - ta;
      });
    }

    return grouped;
  }

  function _preferCanonicalTab(candidate, current) {
    if (!current) {
      return true;
    }
    if (Boolean(candidate.selected) !== Boolean(current.selected)) {
      return Boolean(candidate.selected);
    }
    const candLoaded = !candidate.lazy;
    const currLoaded = !current.lazy;
    if (candLoaded !== currLoaded) {
      return candLoaded;
    }
    if (Boolean(candidate.managed) !== Boolean(current.managed)) {
      return Boolean(candidate.managed);
    }
    return false;
  }

  function computeSyncPlan({
    groupedPRs,
    existingTabs = [],
    existingFolderCategories = [],
    hideEmptyFolders = true,
  }) {
    const trackedByKey = new Map();
    for (const cat of CATEGORY_ORDER) {
      for (const pr of groupedPRs[cat] || []) {
        trackedByKey.set(pr.key, pr);
      }
    }

    // Group ALL PR tabs by canonical key (owner/repo#number) so only 1 tab per PR survives
    const allPrTabsByKey = new Map();
    for (const tab of existingTabs) {
      const parsed = parseGitHubPRUrl(tab.url);
      if (!parsed) {
        continue;
      }
      if (!allPrTabsByKey.has(parsed.key)) {
        allPrTabsByKey.set(parsed.key, []);
      }
      allPrTabsByKey.get(parsed.key).push(tab);
    }

    const tabsByPrKey = new Map();
    const duplicateTabsToRemove = [];
    const staleManagedTabs = [];

    for (const [key, tabs] of allPrTabsByKey.entries()) {
      let winner = null;
      for (const tab of tabs) {
        if (_preferCanonicalTab(tab, winner)) {
          winner = tab;
        }
      }
      for (const tab of tabs) {
        if (tab !== winner) {
          duplicateTabsToRemove.push(tab);
        }
      }

      if (trackedByKey.has(key)) {
        tabsByPrKey.set(key, winner);
      } else if (winner && winner.managed) {
        staleManagedTabs.push(winner);
      }
    }

    const tabsToCreate = [];
    const tabsToMove = [];
    const tabsToUpdate = [];

    for (const cat of CATEGORY_ORDER) {
      for (const pr of groupedPRs[cat] || []) {
        const existing = tabsByPrKey.get(pr.key);
        if (!existing) {
          tabsToCreate.push({ pr, category: cat });
        } else if (!existing.managed || existing.category !== cat) {
          tabsToMove.push({
            tabId: existing.tabId,
            pr,
            fromCategory: existing.category || null,
            toCategory: cat,
          });
        } else {
          tabsToUpdate.push({
            tabId: existing.tabId,
            pr,
            category: cat,
          });
        }
      }
    }

    const removeIds = new Set();
    const tabsToRemove = [];
    const tabsToUnmanage = [];
    for (const t of duplicateTabsToRemove) {
      if (!t.selected && !removeIds.has(t.tabId)) {
        removeIds.add(t.tabId);
        tabsToRemove.push({ tabId: t.tabId, url: t.url });
      }
    }
    for (const t of staleManagedTabs) {
      if (t.selected || t.lazy === false) {
        tabsToUnmanage.push({
          tabId: t.tabId,
          url: t.url,
          fromCategory: t.category || null,
        });
      } else if (!removeIds.has(t.tabId)) {
        removeIds.add(t.tabId);
        tabsToRemove.push({ tabId: t.tabId, url: t.url });
      }
    }

    const foldersToEnsure = CATEGORY_ORDER.filter((cat) => {
      if (!hideEmptyFolders) {
        return true;
      }
      return (groupedPRs[cat] || []).length > 0;
    });

    const ensureSet = new Set(foldersToEnsure);
    const foldersToRemove = existingFolderCategories.filter(
      (cat) => !ensureSet.has(cat)
    );

    return {
      foldersToEnsure,
      foldersToRemove,
      tabsToCreate,
      tabsToMove,
      tabsToUpdate,
      tabsToUnmanage,
      tabsToRemove,
    };
  }

  function resolveOriginalPRUrl({
    attrUrl = "",
    customUrl = "",
    currentUrl = "",
    pinnedInitialUrl = "",
  } = {}) {
    for (const candidate of [attrUrl, customUrl]) {
      if (candidate && candidate !== "about:blank") {
        return candidate;
      }
    }
    const parsed = parseGitHubPRUrl(currentUrl);
    if (parsed?.canonicalUrl) {
      return parsed.canonicalUrl;
    }
    for (const candidate of [pinnedInitialUrl, currentUrl]) {
      if (candidate && candidate !== "about:blank") {
        return candidate;
      }
    }
    return "";
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      CATEGORIES,
      CATEGORY_ORDER,
      CATEGORY_META,
      parseGitHubPRUrl,
      resolveOriginalPRUrl,
      reasonToSlug,
      formatRepoBadge,
      classifyPR,
      mergeAndClassifyBuckets,
      computeSyncPlan,
    };
  }

  if (typeof window === "undefined" || typeof document === "undefined") {
    return;
  }

  // =========================================================================
  // Browser Chrome Runtime
  // =========================================================================

  if (typeof window.__zenGithubPrSpaceCleanup === "function") {
    try {
      window.__zenGithubPrSpaceCleanup();
    } catch (e) {
      console.error("[zen-github-pr-space] Previous cleanup failed:", e);
    }
  }

  const XHTML_NS = "http://www.w3.org/1999/xhtml";
  const SVG_NS = "http://www.w3.org/2000/svg";
  const FOLDER_ID_PREFIX = "zen-pr-space-";
  const GITHUB_ICON_URL =
    "chrome://browser/skin/zen-icons/selectable/logo-github.svg";
  const PREF_PREFIX = "zen.prSpace.";
  const CONFIG_FILENAME = "zen-github-pr-space.json";
  const OBS_TOPIC = "zen-pr-space-state-updated";
  const PRS_PER_PAGE = 10;
  const MAX_PAGES_PER_BUCKET = 3;

  const AUTHORED_PR_FRAGMENT = `
fragment AuthoredPRDetails on PullRequest {
  id
  number
  title
  url
  isDraft
  mergeable
  mergeStateStatus
  reviewDecision
  updatedAt
  repository {
    nameWithOwner
    isArchived
    isFork
  }
  author {
    login
  }
  assignees(first: 100) {
    nodes { login }
  }
  baseRef {
    name
    branchProtectionRule {
      requiresCommitSignatures
      requiredStatusCheckContexts
    }
    rules(first: 30) {
      nodes { type }
    }
  }
  reviewRequests(first: 100) {
    nodes {
      requestedReviewer {
        __typename
        ... on User { login }
      }
    }
  }
  latestReviews(last: 100) {
    nodes {
      author { login }
      state
    }
  }
  reviewThreads(first: 100) {
    nodes { isResolved }
  }
  commits(last: 100) {
    nodes {
      commit {
        oid
        signature { isValid }
      }
    }
  }
  headCommit: commits(last: 1) {
    nodes {
      commit {
        checkSuites(first: 50) {
          nodes { status conclusion }
        }
      }
    }
  }
  statusCheckRollup {
    state
    contexts(first: 100) {
      nodes {
        __typename
        ... on CheckRun { name conclusion status }
        ... on StatusContext { context state }
      }
    }
  }
}`;

  const SEARCH_PR_FRAGMENT = `
fragment SearchPRDetails on PullRequest {
  id
  number
  title
  url
  isDraft
  mergeable
  updatedAt
  repository {
    nameWithOwner
    isArchived
    isFork
  }
  author { login }
  assignees(first: 100) {
    nodes { login }
  }
  reviewRequests(first: 100) {
    nodes {
      requestedReviewer {
        __typename
        ... on User { login }
      }
    }
  }
  latestReviews(last: 100) {
    nodes {
      author { login }
      state
    }
  }
}`;

  const AUTHORED_PRS_QUERY = `${AUTHORED_PR_FRAGMENT}
query AuthoredPullRequests($after: String) {
  viewer { login }
  authored: search(query: "type:pr state:open author:@me sort:updated-desc", type: ISSUE, first: ${PRS_PER_PAGE}, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest { ...AuthoredPRDetails } }
  }
}`;

  const ASSIGNED_PRS_QUERY = `${AUTHORED_PR_FRAGMENT}
query AssignedPullRequests($after: String) {
  viewer { login }
  assigned: search(query: "type:pr state:open assignee:@me sort:updated-desc", type: ISSUE, first: ${PRS_PER_PAGE}, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest { ...AuthoredPRDetails } }
  }
}`;

  const REVIEW_REQUESTED_PRS_QUERY = `${SEARCH_PR_FRAGMENT}
query ReviewRequestedPullRequests($after: String) {
  viewer { login }
  reviewRequested: search(query: "type:pr state:open review-requested:@me sort:updated-desc", type: ISSUE, first: ${PRS_PER_PAGE}, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest { ...SearchPRDetails } }
  }
}`;

  function getBoolPref(name, fallback) {
    try {
      return Services.prefs.getBoolPref(PREF_PREFIX + name, fallback);
    } catch {
      return fallback;
    }
  }

  function getStringPref(name, fallback) {
    try {
      return Services.prefs.getStringPref(PREF_PREFIX + name, fallback);
    } catch {
      return fallback;
    }
  }

  function getPrefs() {
    const mins = Math.max(
      1,
      Number.parseInt(getStringPref("refreshIntervalMins", "5"), 10) || 5
    );
    return {
      enabled: getBoolPref("enabled", true),
      spaceName: (getStringPref("spaceName", "Code") || "Code").trim(),
      refreshIntervalMs: mins * 60 * 1000,
      includeAssignedPRs: getBoolPref("includeAssignedPRs", true),
      includeTeamReviews: getBoolPref("includeTeamReviews", false),
      hideEmptyFolders: getBoolPref("hideEmptyFolders", true),
      showRepoOwner: getBoolPref("showRepoOwner", true),
      ghPath: (getStringPref("ghPath", "") || "").trim(),
    };
  }

  function getConfigPath() {
    return PathUtils.join(PathUtils.profileDir, CONFIG_FILENAME);
  }

  async function readConfigFile() {
    try {
      const raw = await IOUtils.readUTF8(getConfigPath());
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  async function writeConfigFile(data) {
    try {
      await IOUtils.writeUTF8(getConfigPath(), JSON.stringify(data, null, 2));
    } catch (e) {
      console.error("[zen-github-pr-space] Failed writing config:", e);
    }
  }

  async function resolveTokenFromGh(customPath) {
    const { Subprocess } = ChromeUtils.importESModule(
      "resource://gre/modules/Subprocess.sys.mjs"
    );
    const home = Services.dirsvc.get("Home", Ci.nsIFile).path;
    const candidates = [
      customPath,
      PathUtils.join(home, ".local", "bin", "gh"),
      "/usr/local/bin/gh",
      "/usr/bin/gh",
    ].filter(Boolean);

    for (const binPath of candidates) {
      try {
        if (!(await IOUtils.exists(binPath))) {
          continue;
        }
        const proc = await Subprocess.call({
          command: binPath,
          arguments: ["auth", "token"],
          stderr: "pipe",
        });
        let stdout = "";
        let chunk;
        while ((chunk = await proc.stdout.readString())) {
          stdout += chunk;
        }
        const { exitCode } = await proc.wait();
        const token = stdout.trim();
        if (exitCode === 0 && token) {
          return { token, source: `gh (${binPath})` };
        }
      } catch {
        // Try next candidate
      }
    }
    return null;
  }

  async function resolveGitHubToken(prefs) {
    const ghResult = await resolveTokenFromGh(prefs.ghPath);
    if (ghResult) {
      return ghResult;
    }
    const cfg = await readConfigFile();
    if (cfg.fallbackToken && typeof cfg.fallbackToken === "string") {
      return { token: cfg.fallbackToken.trim(), source: "Saved PAT" };
    }
    return { token: null, source: "Not configured" };
  }

  async function graphqlRequest(token, query, variables = {}, attempt = 0) {
    let response;
    try {
      response = await fetch("https://api.github.com/graphql", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "User-Agent": "zen-github-pr-space/0.1.0",
        },
        body: JSON.stringify({ query, variables }),
      });
    } catch (err) {
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
        return graphqlRequest(token, query, variables, attempt + 1);
      }
      throw err;
    }

    if ([502, 503, 504].includes(response.status) && attempt < 2) {
      await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
      return graphqlRequest(token, query, variables, attempt + 1);
    }

    if (response.status === 401) {
      throw new Error("GitHub authentication failed (401). Check `gh auth status` or your token.");
    }
    if (!response.ok) {
      throw new Error(`GitHub API HTTP ${response.status}`);
    }

    const payload = await response.json();
    if (payload.errors && !payload.data) {
      throw new Error(payload.errors.map((e) => e.message).join("; "));
    }
    return payload.data || {};
  }

  async function fetchPaginatedBucket(token, query, fieldName) {
    const nodes = [];
    let viewerLogin = "";
    let after = null;

    for (let page = 0; page < MAX_PAGES_PER_BUCKET; page++) {
      const data = await graphqlRequest(token, query, { after });
      if (!viewerLogin && data?.viewer?.login) {
        viewerLogin = data.viewer.login;
      }
      const bucket = data?.[fieldName];
      if (!bucket) {
        break;
      }
      for (const n of bucket.nodes || []) {
        if (n && n.url) {
          nodes.push(n);
        }
      }
      if (!bucket.pageInfo?.hasNextPage || !bucket.pageInfo?.endCursor) {
        break;
      }
      after = bucket.pageInfo.endCursor;
    }
    return { nodes, viewerLogin };
  }

  class ZenGithubPrSpace {
    constructor() {
      this._destroyed = false;
      this._syncing = false;
      this._timerId = null;
      this._modalEl = null;
      this._prByKey = new Map();
      this._state = {
        viewerLogin: "",
        tokenSource: "Not checked",
        lastSyncedAt: 0,
        lastError: null,
        counts: Object.fromEntries(CATEGORY_ORDER.map((c) => [c, 0])),
      };
      this._boundKeydown = (e) => this._onKeydown(e);
      this._boundTabEvent = (e) => this._onTabEvent(e);
      this._boundTooltipShowing = (e) => this._onTooltipShowing(e);
      this._prefObserver = {
        observe: () => this._onPrefChanged(),
      };
      this._stateObserver = {
        observe: (_subject, _topic, data) => this._onBroadcastState(data),
      };
      this._applyingSync = false;
      this._progressListener = {
        onLocationChange: (browser, _webProgress, _request, locationURI) => {
          if (this._destroyed || this._applyingSync) {
            return;
          }
          const tab = gBrowser.getTabForBrowser(browser);
          if (!tab) {
            return;
          }
          this._handleTabUrlUpdate(tab, locationURI?.spec || "");
        },
      };
    }

    async init() {
      if (typeof gZenWorkspaces === "undefined") {
        return;
      }
      await gZenWorkspaces.promiseInitialized;
      if (this._destroyed) {
        return;
      }

      Services.prefs.addObserver(PREF_PREFIX, this._prefObserver);
      Services.obs.addObserver(this._stateObserver, OBS_TOPIC);
      window.addEventListener("keydown", this._boundKeydown, true);
      gBrowser.tabContainer.addEventListener("TabOpen", this._boundTabEvent);
      gBrowser.tabContainer.addEventListener(
        "TabAttrModified",
        this._boundTabEvent
      );
      gBrowser.addTabsProgressListener(this._progressListener);
      document
        .getElementById("tabbrowser-tab-tooltip")
        ?.addEventListener("popupshowing", this._boundTooltipShowing);
      this._installContextMenu();

      const prefs = getPrefs();
      if (prefs.enabled) {
        this._scheduleTimer(prefs.refreshIntervalMs);
        // Delay initial sync slightly so session restore settles cleanly
        setTimeout(() => {
          if (!this._destroyed) {
            this.syncNow();
          }
        }, 2500);
      }
    }

    destroy() {
      this._destroyed = true;
      this._clearTimer();
      this._closeModal();
      try {
        Services.prefs.removeObserver(PREF_PREFIX, this._prefObserver);
      } catch {}
      try {
        Services.obs.removeObserver(this._stateObserver, OBS_TOPIC);
      } catch {}
      window.removeEventListener("keydown", this._boundKeydown, true);
      try {
        gBrowser.tabContainer.removeEventListener(
          "TabOpen",
          this._boundTabEvent
        );
        gBrowser.tabContainer.removeEventListener(
          "TabAttrModified",
          this._boundTabEvent
        );
        gBrowser.removeTabsProgressListener(this._progressListener);
      } catch {}
      document
        .getElementById("tabbrowser-tab-tooltip")
        ?.removeEventListener("popupshowing", this._boundTooltipShowing);
      document.getElementById("zprs-context-menu")?.remove();
      for (const el of document.querySelectorAll(
        ".zprs-badges, .zprs-repo-line, .zprs-reasons, .zprs-tab-actions"
      )) {
        el.remove();
      }
      for (const el of document.querySelectorAll(".zprs-folder-count")) {
        el.remove();
      }
      for (const tab of gBrowser.tabs) {
        tab.removeAttribute("zen-pr-space-tab");
        tab.style.removeProperty("--zprs-status-color");
      }
    }

    _isLeaderWindow() {
      const firstWin = Services.wm.getMostRecentWindow("navigator:browser");
      return !firstWin || firstWin === window;
    }

    _clearTimer() {
      if (this._timerId) {
        clearInterval(this._timerId);
        this._timerId = null;
      }
    }

    _scheduleTimer(intervalMs) {
      this._clearTimer();
      this._timerId = setInterval(() => {
        if (!this._destroyed && getPrefs().enabled) {
          this.syncNow();
        }
      }, intervalMs);
    }

    _onPrefChanged() {
      if (this._destroyed) {
        return;
      }
      const prefs = getPrefs();
      if (!prefs.enabled) {
        this._clearTimer();
        return;
      }
      this._scheduleTimer(prefs.refreshIntervalMs);
      this._renderAllBadgesInWorkspace();
    }

    _onKeydown(event) {
      if (
        event.altKey &&
        event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        event.key.toLowerCase() === "p"
      ) {
        event.preventDefault();
        event.stopPropagation();
        this.openModal();
      }
    }

    _onTabEvent(event) {
      if (this._applyingSync) {
        return;
      }
      const tab = event.target;
      if (!tab || tab.localName !== "tab") {
        return;
      }
      this._handleTabUrlUpdate(tab, this._getTabUrl(tab));
    }

    _handleTabUrlUpdate(tab, url) {
      if (!tab || tab.closing || tab.hasAttribute("zen-empty-tab")) {
        return;
      }
      const workspace = this._findTargetWorkspace();
      if (!workspace) {
        return;
      }
      if (tab.getAttribute("zen-workspace-id") !== workspace.uuid) {
        return;
      }
      const parsed = parseGitHubPRUrl(url);
      if (!parsed) {
        return;
      }

      // Live deduplication: keep only 1 tab per PR (including /files, /commits, etc.)
      const existing = this._findDuplicatePRTab(workspace.uuid, parsed.key, tab);
      if (existing) {
        if (tab.selected && !existing.selected) {
          // User actively opened/navigated this tab (e.g. /files) -> adopt it and close the old duplicate
          const existingFolder = existing.group?.isZenFolder ? existing.group : null;
          if (existingFolder && existingFolder.id?.startsWith(FOLDER_ID_PREFIX)) {
            tab.setAttribute("zen-pr-space-managed", "true");
            this._persistTabUrl(tab, url);
            this._persistOriginalTabUrl(
              tab,
              this._prByKey.get(parsed.key)?.url || parsed.canonicalUrl
            );
            if (!tab.pinned) {
              gBrowser.pinTab(tab);
            }
            existingFolder.addTabs([tab]);
          }
          try {
            gBrowser.removeTab(existing, { animate: false });
          } catch {}
        } else {
          // Existing tab wins -> focus it if needed and close the duplicate
          const wasSelected = tab.selected;
          if (wasSelected) {
            gBrowser.selectedTab = existing;
          }
          try {
            gBrowser.removeTab(tab, { animate: false });
          } catch {}
          return;
        }
      }

      const tracked = this._prByKey.get(parsed.key);
      if (tracked) {
        this._persistTabUrl(tab, url);
        this._persistOriginalTabUrl(tab, tracked.url);
        this._renderBadgesForTab(tab, tracked);
      } else {
        this._persistOriginalTabUrl(tab, parsed.canonicalUrl);
        this._renderAdHocPRBadge(tab, parsed);
      }
    }

    _getWorkspaceTabs(workspaceId) {
      const seen = new Set();
      const addIfValid = (tab) => {
        if (!tab || tab.closing || tab.hasAttribute("zen-empty-tab")) {
          return;
        }
        seen.add(tab);
      };

      try {
        const wsEl = gZenWorkspaces.workspaceElement?.(workspaceId);
        if (wsEl) {
          for (const tab of wsEl.querySelectorAll("tab.tabbrowser-tab")) {
            addIfValid(tab);
          }
        }
      } catch {}

      for (const folder of this._getManagedFolders(workspaceId).values()) {
        for (const tab of folder.tabs || []) {
          addIfValid(tab);
        }
      }

      const allTabs = gZenWorkspaces.allStoredTabs || gBrowser.tabs || [];
      for (const tab of allTabs) {
        if (tab?.getAttribute?.("zen-workspace-id") === workspaceId) {
          addIfValid(tab);
        }
      }

      return Array.from(seen);
    }

    _findDuplicatePRTab(workspaceId, prKey, excludeTab) {
      for (const other of this._getWorkspaceTabs(workspaceId)) {
        if (other === excludeTab) {
          continue;
        }
        const parsed = parseGitHubPRUrl(this._getTabUrl(other));
        if (parsed && parsed.key === prKey) {
          return other;
        }
      }
      return null;
    }

    _onBroadcastState(jsonStr) {
      try {
        const payload = JSON.parse(jsonStr);
        this._prByKey = new Map(payload.prs.map((p) => [p.key, p]));
        this._state = payload.state;
        this._renderAllBadgesInWorkspace();
      } catch {}
    }

    _findTargetWorkspace() {
      const prefs = getPrefs();
      const targetLower = prefs.spaceName.toLowerCase();
      const workspaces = gZenWorkspaces.getWorkspaces() || [];
      return (
        workspaces.find(
          (w) => (w.name || "").trim().toLowerCase() === targetLower
        ) || null
      );
    }

    _isTabLazy(tab) {
      return (
        !tab?.linkedPanel ||
        tab.getAttribute("pending") === "true" ||
        tab.linkedBrowser?.isConnected === false
      );
    }

    _persistTabUrl(tab, url) {
      if (!tab || !url) {
        return;
      }
      tab.setAttribute("zen-pr-space-url", url);
      try {
        if (typeof SessionStore !== "undefined" && SessionStore.setCustomTabValue) {
          SessionStore.setCustomTabValue(tab, "zenPrSpaceUrl", url);
        }
      } catch {}
    }

    _persistOriginalTabUrl(tab, url, { overwrite = false } = {}) {
      if (!tab || !url || url === "about:blank") {
        return;
      }
      if (!overwrite && tab.getAttribute("zen-pr-space-original-url")) {
        return;
      }
      tab.setAttribute("zen-pr-space-original-url", url);
      try {
        if (typeof SessionStore !== "undefined" && SessionStore.setCustomTabValue) {
          SessionStore.setCustomTabValue(tab, "zenPrSpaceOriginalUrl", url);
        }
      } catch {}
    }

    _getOriginalTabUrl(tab) {
      if (!tab) {
        return "";
      }
      let customUrl = "";
      try {
        customUrl =
          SessionStore?.getCustomTabValue?.(tab, "zenPrSpaceOriginalUrl") || "";
      } catch {}
      return resolveOriginalPRUrl({
        attrUrl: tab.getAttribute("zen-pr-space-original-url") || "",
        customUrl,
        currentUrl: this._getTabUrl(tab),
        pinnedInitialUrl: tab._zenPinnedInitialState?.entry?.url || "",
      });
    }

    _resetTabToOriginalUrl(tab) {
      const originalUrl = this._getOriginalTabUrl(tab);
      if (!originalUrl) {
        return;
      }
      try {
        const uri = Services.io.newURI(originalUrl);
        if (tab.linkedBrowser?.isLazyBrowser) {
          gBrowser.insertBrowser?.(tab);
        }
        const triggeringPrincipal =
          Services.scriptSecurityManager.getSystemPrincipal();
        tab.linkedBrowser?.loadURI(uri, { triggeringPrincipal });
        gZenPinnedTabManager?.resetPinChangedUrl?.(tab);
        this._persistTabUrl(tab, originalUrl);
      } catch (e) {
        console.error(
          "[zen-github-pr-space] Failed resetting tab to original URL:",
          originalUrl,
          e
        );
      }
    }

    _refreshTab(tab) {
      if (!tab) {
        return;
      }
      try {
        if (tab.linkedBrowser?.isLazyBrowser) {
          gBrowser.insertBrowser?.(tab);
        }
        gBrowser.reloadTab(tab);
      } catch (e) {
        console.error("[zen-github-pr-space] Failed refreshing tab:", e);
      }
      this.syncNow({ force: true }).catch((err) => {
        console.error("[zen-github-pr-space] Failed syncing PR status:", err);
      });
    }

    _getTabUrl(tab) {
      if (!tab) {
        return "";
      }
      try {
        const spec = tab?.linkedBrowser?.currentURI?.spec || "";
        if (spec && spec !== "about:blank") {
          return spec;
        }
      } catch {}
      try {
        const lazyUrl = SessionStore?.getLazyTabValue?.(tab, "url") || "";
        if (lazyUrl && lazyUrl !== "about:blank") {
          return lazyUrl;
        }
      } catch {}
      try {
        const customUrl =
          SessionStore?.getCustomTabValue?.(tab, "zenPrSpaceUrl") || "";
        if (customUrl && customUrl !== "about:blank") {
          return customUrl;
        }
      } catch {}
      const attrUrl = tab.getAttribute("zen-pr-space-url") || "";
      if (attrUrl && attrUrl !== "about:blank") {
        return attrUrl;
      }
      try {
        if (typeof SessionStore !== "undefined" && SessionStore.getTabState) {
          const state = JSON.parse(SessionStore.getTabState(tab));
          const entries = state?.entries;
          if (Array.isArray(entries) && entries.length > 0) {
            const idx =
              typeof state.index === "number" && state.index >= 1
                ? Math.min(state.index - 1, entries.length - 1)
                : entries.length - 1;
            const entryUrl = entries[idx]?.url || "";
            if (entryUrl && entryUrl !== "about:blank") {
              return entryUrl;
            }
          }
        }
      } catch {}
      return "";
    }

    _folderIdForCategory(category) {
      return `${FOLDER_ID_PREFIX}${category}`;
    }

    _getManagedFolders(workspaceId) {
      const map = new Map();
      const groups = gZenWorkspaces.allTabGroups || [];
      for (const group of groups) {
        if (!group?.isZenFolder) {
          continue;
        }
        if (group.getAttribute("zen-workspace-id") !== workspaceId) {
          continue;
        }
        if (group.id && group.id.startsWith(FOLDER_ID_PREFIX)) {
          const cat = group.id.slice(FOLDER_ID_PREFIX.length);
          if (CATEGORY_META[cat]) {
            map.set(cat, group);
          }
        }
      }
      return map;
    }

    async syncNow({ force = false } = {}) {
      if (this._destroyed || this._syncing) {
        return;
      }
      if (!force && !this._isLeaderWindow()) {
        return;
      }
      const prefs = getPrefs();
      if (!prefs.enabled && !force) {
        return;
      }
      const workspace = this._findTargetWorkspace();
      if (!workspace) {
        this._state.lastError = `Zen space "${prefs.spaceName}" not found.`;
        this._updateModalIfOpen();
        return;
      }

      this._syncing = true;
      try {
        const { token, source } = await resolveGitHubToken(prefs);
        this._state.tokenSource = source;
        if (!token) {
          this._state.lastError =
            "No GitHub token found. Run `gh auth login` or set a fallback PAT in Status & Settings (Alt+Shift+P).";
          this._updateModalIfOpen();
          return;
        }

        const [authoredRes, assignedRes, reviewRes] = await Promise.all([
          fetchPaginatedBucket(token, AUTHORED_PRS_QUERY, "authored"),
          prefs.includeAssignedPRs
            ? fetchPaginatedBucket(token, ASSIGNED_PRS_QUERY, "assigned")
            : Promise.resolve({ nodes: [], viewerLogin: "" }),
          fetchPaginatedBucket(
            token,
            REVIEW_REQUESTED_PRS_QUERY,
            "reviewRequested"
          ),
        ]);

        const viewerLogin =
          authoredRes.viewerLogin ||
          assignedRes.viewerLogin ||
          reviewRes.viewerLogin ||
          "";

        const grouped = mergeAndClassifyBuckets({
          authored: authoredRes.nodes,
          assigned: assignedRes.nodes,
          reviewRequested: reviewRes.nodes,
          viewerLogin,
          options: {
            includeAssignedPRs: prefs.includeAssignedPRs,
            includeTeamReviews: prefs.includeTeamReviews,
          },
        });

        this._prByKey.clear();
        const allPrs = [];
        for (const cat of CATEGORY_ORDER) {
          this._state.counts[cat] = grouped[cat].length;
          for (const pr of grouped[cat]) {
            this._prByKey.set(pr.key, pr);
            allPrs.push(pr);
          }
        }
        this._state.viewerLogin = viewerLogin;
        this._state.lastSyncedAt = Date.now();
        this._state.lastError = null;

        this._applySyncToWorkspace(workspace, grouped, prefs);

        Services.obs.notifyObservers(
          null,
          OBS_TOPIC,
          JSON.stringify({ prs: allPrs, state: this._state })
        );
      } catch (err) {
        console.error("[zen-github-pr-space] Sync failed:", err);
        this._state.lastError = err?.message || String(err);
      } finally {
        this._syncing = false;
        this._updateModalIfOpen();
      }
    }

    _applySyncToWorkspace(workspace, grouped, prefs) {
      this._applyingSync = true;
      try {
        this._applySyncToWorkspaceInner(workspace, grouped, prefs);
      } finally {
        this._applyingSync = false;
      }
    }

    _applySyncToWorkspaceInner(workspace, grouped, prefs) {
      const workspaceId = workspace.uuid;
      const folderMap = this._getManagedFolders(workspaceId);

      // Snapshot existing tabs in this workspace (works even when another space is active)
      const tabById = new Map();
      const existingTabs = [];
      let syntheticId = 0;

      for (const tab of this._getWorkspaceTabs(workspaceId)) {
        const url = this._getTabUrl(tab);
        const tabId = `tab-${++syntheticId}`;
        tabById.set(tabId, tab);

        const group = tab.group;
        let folderCategory = null;
        if (
          group?.isZenFolder &&
          group.id &&
          group.id.startsWith(FOLDER_ID_PREFIX)
        ) {
          folderCategory = group.id.slice(FOLDER_ID_PREFIX.length);
        }

        const managed =
          tab.getAttribute("zen-pr-space-managed") === "true" ||
          folderCategory !== null;

        existingTabs.push({
          tabId,
          url,
          managed,
          category: folderCategory,
          selected: tab.selected,
          lazy: this._isTabLazy(tab),
        });
      }

      const plan = computeSyncPlan({
        groupedPRs: grouped,
        existingTabs,
        existingFolderCategories: Array.from(folderMap.keys()),
        hideEmptyFolders: prefs.hideEmptyFolders,
      });

      // 1. Ensure needed folders exist in canonical order
      let prevFolder = null;
      for (const cat of plan.foldersToEnsure) {
        let folder = folderMap.get(cat);
        const meta = CATEGORY_META[cat];
        if (!folder) {
          folder = gZenFolders.createFolder([], {
            id: this._folderIdForCategory(cat),
            workspaceId,
            label: meta.label,
            renameFolder: false,
            collapsed: false,
            insertAfter: prevFolder || undefined,
          });
          folderMap.set(cat, folder);
        } else {
          if (folder.label !== meta.label) {
            folder.label = meta.label;
          }
          if (prevFolder && folder.previousElementSibling !== prevFolder) {
            prevFolder.after(folder);
          }
        }
        prevFolder = folder;
      }

      // 2. Remove duplicate/unopened stale managed tabs (never closing currently selected tab)
      for (const item of plan.tabsToRemove) {
        const tab = tabById.get(item.tabId);
        if (tab && !tab.closing && !tab.selected) {
          try {
            gBrowser.removeTab(tab, { animate: false });
          } catch {}
        }
      }

      // 2b. Move opened/active merged/closed PR tabs out of status folders to regular tabs
      for (const item of plan.tabsToUnmanage || []) {
        const tab = tabById.get(item.tabId);
        if (!tab || tab.closing) {
          continue;
        }
        try {
          tab.removeAttribute("zen-pr-space-managed");
          tab.querySelector(".zprs-tab-actions")?.remove();
          if (tab.group) {
            gBrowser.ungroupTab?.(tab);
          }
          if (tab.pinned) {
            gBrowser.unpinTab(tab);
          }
          tab.setAttribute("zen-workspace-id", workspaceId);
        } catch (e) {
          console.error(
            "[zen-github-pr-space] Failed moving stale tab to regular tabs:",
            e
          );
        }
      }

      // 3. Move existing/adopted tabs to their target folder
      for (const move of plan.tabsToMove) {
        const tab = tabById.get(move.tabId);
        const folder = folderMap.get(move.toCategory);
        if (!tab || !folder) {
          continue;
        }
        tab.setAttribute("zen-pr-space-managed", "true");
        this._persistTabUrl(tab, this._getTabUrl(tab) || move.pr.url);
        this._persistOriginalTabUrl(tab, move.pr.url);
        if (!tab.pinned) {
          gBrowser.pinTab(tab);
        }
        folder.addTabs([tab]);
        this._renderBadgesForTab(tab, move.pr);
      }

      // 4. Update metadata/badges on tabs staying in place
      for (const upd of plan.tabsToUpdate) {
        const tab = tabById.get(upd.tabId);
        if (!tab) {
          continue;
        }
        tab.setAttribute("zen-pr-space-managed", "true");
        this._persistTabUrl(tab, this._getTabUrl(tab) || upd.pr.url);
        this._persistOriginalTabUrl(tab, upd.pr.url);
        this._renderBadgesForTab(tab, upd.pr);
      }

      // 5. Create unloaded lazy tabs for newly tracked PRs
      const pendingAdds = new Map();
      for (const entry of plan.tabsToCreate) {
        const folder = folderMap.get(entry.category);
        if (!folder) {
          continue;
        }
        try {
          const tab = gBrowser.addTrustedTab(entry.pr.url, {
            createLazyBrowser: true,
            inBackground: true,
            skipAnimation: true,
            noInitialLabel: true,
            lazyTabTitle: entry.pr.title,
            userContextId: workspace.containerTabId || 0,
          });
          tab.setAttribute("zen-workspace-id", workspaceId);
          tab.setAttribute("zen-pr-space-managed", "true");
          this._persistTabUrl(tab, entry.pr.url);
          this._persistOriginalTabUrl(tab, entry.pr.url, { overwrite: true });
          gBrowser.pinTab(tab);
          // Re-apply workspace ID in case pinTab assigned the currently active workspace
          tab.setAttribute("zen-workspace-id", workspaceId);
          gBrowser.setIcon(tab, GITHUB_ICON_URL);
          this._renderBadgesForTab(tab, entry.pr);

          if (!pendingAdds.has(folder)) {
            pendingAdds.set(folder, []);
          }
          pendingAdds.get(folder).push(tab);
        } catch (e) {
          console.error("[zen-github-pr-space] Failed creating PR tab:", entry.pr.url, e);
        }
      }

      if (pendingAdds.size > 0) {
        setTimeout(() => {
          if (this._destroyed) {
            return;
          }
          for (const [folder, tabs] of pendingAdds.entries()) {
            try {
              for (const t of tabs) {
                t.setAttribute("zen-workspace-id", workspaceId);
              }
              folder.addTabs(tabs);
            } catch (e) {
              console.error("[zen-github-pr-space] folder.addTabs failed:", e);
            }
          }
          this._updateFolderCounts(workspaceId, grouped);
        }, 0);
      }

      // 6. Remove empty managed folders when hideEmptyFolders is on
      for (const cat of plan.foldersToRemove) {
        const folder = folderMap.get(cat);
        if (folder) {
          const realTabs = folder.tabs.filter(
            (t) => !t.hasAttribute("zen-empty-tab") && !t.closing
          );
          if (realTabs.length === 0) {
            folder.delete().catch(() => {});
          }
        }
      }

      this._updateFolderCounts(workspaceId, grouped);
      this._renderAllBadgesInWorkspace();
    }

    _updateFolderCounts(workspaceId, grouped) {
      const folderMap = this._getManagedFolders(workspaceId);
      for (const [cat, folder] of folderMap.entries()) {
        const count = (grouped[cat] || []).length;
        const header = folder.querySelector(".tab-group-label-container");
        if (!header) {
          continue;
        }
        let pill = header.querySelector(".zprs-folder-count");
        if (!pill) {
          pill = document.createElementNS(XHTML_NS, "span");
          pill.className = "zprs-folder-count";
          const resetBtn = header.querySelector(".tab-reset-button");
          if (resetBtn) {
            header.insertBefore(pill, resetBtn);
          } else {
            header.appendChild(pill);
          }
        }
        pill.textContent = String(count);
      }
    }

    _renderAllBadgesInWorkspace() {
      const workspace = this._findTargetWorkspace();
      if (!workspace) {
        return;
      }
      for (const tab of this._getWorkspaceTabs(workspace.uuid)) {
        const parsed = parseGitHubPRUrl(this._getTabUrl(tab));
        if (!parsed) {
          this._clearBadgesFromTab(tab);
          continue;
        }
        const tracked = this._prByKey.get(parsed.key);
        if (tracked) {
          this._renderBadgesForTab(tab, tracked);
        } else {
          this._renderAdHocPRBadge(tab, parsed);
        }
      }
    }

    _clearBadgesFromTab(tab) {
      tab.removeAttribute("zen-pr-space-tab");
      tab.style.removeProperty("--zprs-status-color");
      tab.querySelector(".zprs-badges")?.remove();
      tab.querySelector(".zprs-repo-line")?.remove();
      tab.querySelector(".zprs-reasons")?.remove();
      tab.querySelector(".zprs-tab-actions")?.remove();
    }

    _createActionIcon(pathD) {
      const svg = document.createElementNS(SVG_NS, "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("fill", "none");
      svg.setAttribute("stroke", "currentColor");
      svg.setAttribute("stroke-width", "1.9");
      svg.setAttribute("stroke-linecap", "round");
      svg.setAttribute("stroke-linejoin", "round");
      svg.setAttribute("aria-hidden", "true");
      for (const d of pathD) {
        const path = document.createElementNS(SVG_NS, "path");
        path.setAttribute("d", d);
        svg.appendChild(path);
      }
      return svg;
    }

    _onTooltipShowing(event) {
      const tooltip = event.currentTarget;
      const trigger = tooltip.triggerNode || document.tooltipNode;
      const btn = trigger?.closest?.(".zprs-tab-btn");
      if (!btn) {
        return;
      }
      const text =
        btn.getAttribute("tooltiptext") || btn.getAttribute("aria-label") || "";
      if (!text) {
        return;
      }
      event.stopPropagation();
      tooltip.removeAttribute("data-l10n-id");
      tooltip.label = text;
    }

    _ensureTabActionButtons(tab) {
      const tabContent = tab.querySelector(".tab-content");
      if (!tabContent || tabContent.querySelector(".zprs-tab-actions")) {
        return;
      }

      const actions = document.createElementNS(XHTML_NS, "div");
      actions.className = "zprs-tab-actions";
      for (const evtName of ["mousedown", "mouseup", "dblclick", "dragstart"]) {
        actions.addEventListener(evtName, (e) => {
          e.stopPropagation();
        });
      }

      const resetBtn = document.createElementNS(XHTML_NS, "button");
      resetBtn.type = "button";
      resetBtn.className = "zprs-tab-btn zprs-tab-reset";
      resetBtn.setAttribute("tooltiptext", "Reset to original PR page");
      resetBtn.setAttribute("aria-label", "Reset to original PR page");
      resetBtn.appendChild(
        this._createActionIcon([
          "M3 12a9 9 0 1 0 3-6.7L3 8",
          "M3 3v5h5",
        ])
      );
      resetBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        e.preventDefault();
        this._resetTabToOriginalUrl(tab);
      });

      const refreshBtn = document.createElementNS(XHTML_NS, "button");
      refreshBtn.type = "button";
      refreshBtn.className = "zprs-tab-btn zprs-tab-refresh";
      refreshBtn.setAttribute("tooltiptext", "Refresh tab and PR status");
      refreshBtn.setAttribute("aria-label", "Refresh tab and PR status");
      refreshBtn.appendChild(
        this._createActionIcon([
          "M21 12a9 9 0 1 1-2.64-6.36L21 8",
          "M21 3v5h-5",
        ])
      );
      refreshBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        e.preventDefault();
        this._refreshTab(tab);
      });

      actions.append(resetBtn, refreshBtn);
      tabContent.appendChild(actions);
    }

    _renderRepoLine(repoName, number, showRepoOwner) {
      const line = document.createElementNS(XHTML_NS, "div");
      line.className = "zprs-repo-line";

      const repoPart = showRepoOwner
        ? repoName || ""
        : (repoName || "").split("/").pop() || "";

      const repoSpan = document.createElementNS(XHTML_NS, "span");
      repoSpan.className = "zprs-repo-name";
      repoSpan.textContent = repoPart;
      line.appendChild(repoSpan);

      if (number) {
        const numSpan = document.createElementNS(XHTML_NS, "span");
        numSpan.className = "zprs-pr-number";
        numSpan.textContent = `#${number}`;
        line.appendChild(numSpan);
      }
      return line;
    }

    _placeRepoLine(labelContainer, repoLine) {
      labelContainer.querySelector(".zprs-badges")?.remove();
      labelContainer.querySelector(".zprs-repo-line")?.remove();
      const titleEl = labelContainer.querySelector(".tab-label");
      if (titleEl) {
        labelContainer.insertBefore(repoLine, titleEl);
      } else {
        labelContainer.prepend(repoLine);
      }
    }

    _renderAdHocPRBadge(tab, parsed) {
      const prefs = getPrefs();
      const labelContainer = tab.querySelector(".tab-label-container");
      if (!labelContainer) {
        return;
      }
      tab.setAttribute("zen-pr-space-tab", "true");
      tab.style.setProperty("--zprs-status-color", "#78a9ff");

      this._placeRepoLine(
        labelContainer,
        this._renderRepoLine(
          parsed.nameWithOwner,
          parsed.number,
          prefs.showRepoOwner
        )
      );
      labelContainer.querySelector(".zprs-reasons")?.remove();
      tab.querySelector(".zprs-tab-actions")?.remove();
    }

    _renderBadgesForTab(tab, pr) {
      const prefs = getPrefs();
      const labelContainer = tab.querySelector(".tab-label-container");
      if (!labelContainer) {
        return;
      }
      const meta = CATEGORY_META[pr.category] || CATEGORY_META.WAITING_REVIEW;
      tab.setAttribute("zen-pr-space-tab", "true");
      tab.style.setProperty("--zprs-status-color", meta.color);

      this._placeRepoLine(
        labelContainer,
        this._renderRepoLine(pr.repoName, pr.number, prefs.showRepoOwner)
      );

      labelContainer.querySelector(".zprs-reasons")?.remove();
      if (pr.reasons && pr.reasons.length > 0) {
        const reasonsRow = document.createElementNS(XHTML_NS, "div");
        reasonsRow.className = "zprs-reasons";
        for (const reason of pr.reasons) {
          const pill = document.createElementNS(XHTML_NS, "span");
          pill.className = `zprs-badge zprs-reason-${reasonToSlug(reason)}`;
          pill.textContent = reason;
          reasonsRow.appendChild(pill);
        }
        labelContainer.appendChild(reasonsRow);
      }
      if (tab.getAttribute("zen-pr-space-managed") === "true") {
        this._ensureTabActionButtons(tab);
      } else {
        tab.querySelector(".zprs-tab-actions")?.remove();
      }
    }

    _installContextMenu() {
      const tabContextMenu = document.getElementById("tabContextMenu");
      if (!tabContextMenu || document.getElementById("zprs-context-menu")) {
        return;
      }
      const menu = document.createXULElement("menu");
      menu.id = "zprs-context-menu";
      menu.setAttribute("label", "GitHub PR Space");

      const popup = document.createXULElement("menupopup");
      const syncItem = document.createXULElement("menuitem");
      syncItem.setAttribute("label", "Sync PRs Now");
      syncItem.addEventListener("command", () => this.syncNow({ force: true }));

      const statusItem = document.createXULElement("menuitem");
      statusItem.setAttribute("label", "Status & Settings...");
      statusItem.addEventListener("command", () => this.openModal());

      popup.appendChild(syncItem);
      popup.appendChild(statusItem);
      menu.appendChild(popup);
      tabContextMenu.appendChild(menu);
    }

    openModal() {
      this._closeModal();
      const backdrop = document.createElementNS(XHTML_NS, "div");
      backdrop.className = "zprs-modal-backdrop";
      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) {
          this._closeModal();
        }
      });

      const modal = document.createElementNS(XHTML_NS, "div");
      modal.className = "zprs-modal";
      backdrop.appendChild(modal);
      document.documentElement.appendChild(backdrop);
      this._modalEl = backdrop;
      this._renderModalContents();
    }

    _closeModal() {
      if (this._modalEl) {
        this._modalEl.remove();
        this._modalEl = null;
      }
    }

    _updateModalIfOpen() {
      if (this._modalEl) {
        this._renderModalContents();
      }
    }

    async _renderModalContents() {
      if (!this._modalEl) {
        return;
      }
      const modal = this._modalEl.firstElementChild;
      modal.replaceChildren();

      const prefs = getPrefs();
      const cfg = await readConfigFile();
      if (!this._modalEl) {
        return;
      }

      const header = document.createElementNS(XHTML_NS, "div");
      header.className = "zprs-modal-header";
      const title = document.createElementNS(XHTML_NS, "h2");
      title.className = "zprs-modal-title";
      title.textContent = `GitHub PR Space (${prefs.spaceName})`;
      const closeBtn = document.createElementNS(XHTML_NS, "button");
      closeBtn.className = "zprs-modal-close";
      closeBtn.textContent = "×";
      closeBtn.addEventListener("click", () => this._closeModal());
      header.append(title, closeBtn);
      modal.appendChild(header);

      const statusBox = document.createElementNS(XHTML_NS, "div");
      statusBox.className = "zprs-status-box";
      const viewerLine = document.createElementNS(XHTML_NS, "div");
      viewerLine.textContent = `Account: ${this._state.viewerLogin ? `@${this._state.viewerLogin}` : "—"} · Token: ${this._state.tokenSource}`;
      const timeLine = document.createElementNS(XHTML_NS, "div");
      timeLine.textContent = this._syncing
        ? "Status: Syncing..."
        : `Last synced: ${this._state.lastSyncedAt ? new Date(this._state.lastSyncedAt).toLocaleTimeString() : "Never"}`;
      statusBox.append(viewerLine, timeLine);
      if (this._state.lastError) {
        const errLine = document.createElementNS(XHTML_NS, "div");
        errLine.className = "zprs-status-error";
        errLine.textContent = this._state.lastError;
        statusBox.appendChild(errLine);
      }
      modal.appendChild(statusBox);

      const grid = document.createElementNS(XHTML_NS, "div");
      grid.className = "zprs-counts-grid";
      for (const cat of CATEGORY_ORDER) {
        const row = document.createElementNS(XHTML_NS, "div");
        row.className = "zprs-count-row";
        const label = document.createElementNS(XHTML_NS, "span");
        label.textContent = CATEGORY_META[cat].label;
        const count = document.createElementNS(XHTML_NS, "strong");
        count.textContent = String(this._state.counts[cat] || 0);
        row.append(label, count);
        grid.appendChild(row);
      }
      modal.appendChild(grid);

      const field = document.createElementNS(XHTML_NS, "div");
      field.className = "zprs-field";
      const patLabel = document.createElementNS(XHTML_NS, "label");
      patLabel.textContent =
        "Fallback GitHub Token (only needed if `gh auth token` is unavailable)";
      const patInput = document.createElementNS(XHTML_NS, "input");
      patInput.type = "password";
      patInput.placeholder = "ghp_... (leave blank to use gh CLI)";
      patInput.value = cfg.fallbackToken || "";
      field.append(patLabel, patInput);
      modal.appendChild(field);

      const actions = document.createElementNS(XHTML_NS, "div");
      actions.className = "zprs-modal-actions";

      const saveBtn = document.createElementNS(XHTML_NS, "button");
      saveBtn.className = "zprs-btn";
      saveBtn.textContent = "Save Token";
      saveBtn.addEventListener("click", async () => {
        const nextCfg = await readConfigFile();
        const val = patInput.value.trim();
        if (val) {
          nextCfg.fallbackToken = val;
        } else {
          delete nextCfg.fallbackToken;
        }
        await writeConfigFile(nextCfg);
        this.syncNow({ force: true });
      });

      const syncBtn = document.createElementNS(XHTML_NS, "button");
      syncBtn.className = "zprs-btn zprs-btn-primary";
      syncBtn.textContent = this._syncing ? "Syncing..." : "Sync Now";
      syncBtn.disabled = this._syncing;
      syncBtn.addEventListener("click", () => {
        this.syncNow({ force: true });
        this._updateModalIfOpen();
      });

      actions.append(saveBtn, syncBtn);
      modal.appendChild(actions);
    }
  }

  const instance = new ZenGithubPrSpace();
  window.__zenGithubPrSpaceCleanup = () => instance.destroy();
  instance.init().catch((err) => {
    console.error("[zen-github-pr-space] Init failed:", err);
  });
})();
