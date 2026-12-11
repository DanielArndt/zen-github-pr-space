import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const mod = require("../JS/zen-github-pr-space.uc.js");

const {
  CATEGORIES,
  CATEGORY_ORDER,
  parseGitHubPRUrl,
  resolveOriginalPRUrl,
  classifyPR,
  mergeAndClassifyBuckets,
  computeSyncPlan,
  reasonToSlug,
  formatRepoBadge,
} = mod;

function makePRNode(overrides = {}) {
  return {
    id: "PR_1",
    number: 42,
    title: "Add feature X",
    url: "https://github.com/acme/widget/pull/42",
    isDraft: false,
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    reviewDecision: "APPROVED",
    updatedAt: "2026-12-01T12:00:00Z",
    repository: {
      nameWithOwner: "acme/widget",
      isArchived: false,
      isFork: false,
    },
    author: { login: "dan" },
    assignees: { nodes: [] },
    baseRef: {
      name: "main",
      branchProtectionRule: null,
      rules: { nodes: [] },
    },
    reviewRequests: { nodes: [] },
    latestReviews: { nodes: [] },
    reviewThreads: { nodes: [] },
    commits: {
      nodes: [{ commit: { oid: "abc123", signature: { isValid: true } } }],
    },
    headCommit: {
      nodes: [{ commit: { checkSuites: { nodes: [] } } }],
    },
    statusCheckRollup: {
      state: "SUCCESS",
      contexts: { nodes: [] },
    },
    ...overrides,
  };
}

test("parseGitHubPRUrl normalizes PR URLs and rejects non-PR URLs", () => {
  assert.deepEqual(
    parseGitHubPRUrl("https://github.com/acme/widget/pull/42/files?w=1#diff-1"),
    {
      owner: "acme",
      repo: "widget",
      nameWithOwner: "acme/widget",
      number: 42,
      key: "acme/widget#42",
      canonicalUrl: "https://github.com/acme/widget/pull/42",
    }
  );
  assert.deepEqual(
    parseGitHubPRUrl("https://www.github.com/Acme/Widget/pull/7/commits"),
    {
      owner: "Acme",
      repo: "Widget",
      nameWithOwner: "Acme/Widget",
      number: 7,
      key: "acme/widget#7",
      canonicalUrl: "https://github.com/Acme/Widget/pull/7",
    }
  );
  assert.equal(parseGitHubPRUrl("https://github.com/acme/widget/issues/42"), null);
  assert.equal(parseGitHubPRUrl("https://github.com/acme/widget/pulls"), null);
  assert.equal(parseGitHubPRUrl("https://example.com/acme/widget/pull/42"), null);
  assert.equal(parseGitHubPRUrl(""), null);
});

test("classifyPR puts approved passing PR into READY_TO_MERGE", () => {
  const pr = classifyPR(makePRNode(), "dan");
  assert.equal(pr.category, CATEGORIES.READY_TO_MERGE);
  assert.deepEqual(pr.reasons, ["Approved"]);
});

test("classifyPR detects ACTION_REQUIRED reasons (changes requested, CI failed, conflicts, unresolved, unsigned)", () => {
  const node = makePRNode({
    mergeable: "CONFLICTING",
    mergeStateStatus: "BLOCKED",
    reviewDecision: "CHANGES_REQUESTED",
    reviewThreads: { nodes: [{ isResolved: false }] },
    baseRef: {
      name: "main",
      branchProtectionRule: {
        requiresCommitSignatures: true,
        requiredStatusCheckContexts: ["CI / Tests"],
      },
      rules: { nodes: [] },
    },
    commits: {
      nodes: [{ commit: { oid: "deadbeef", signature: { isValid: false } } }],
    },
    statusCheckRollup: {
      state: "FAILURE",
      contexts: {
        nodes: [
          {
            __typename: "CheckRun",
            name: "CI / Tests / unit",
            conclusion: "FAILURE",
            status: "COMPLETED",
          },
        ],
      },
    },
  });

  const pr = classifyPR(node, "dan");
  assert.equal(pr.category, CATEGORIES.ACTION_REQUIRED);
  assert.deepEqual(pr.reasons, [
    "Changes Requested",
    "CI Failed",
    "Conflicts",
    "Unresolved Comments",
    "Unsigned Commits",
  ]);
});

test("classifyPR detects PENDING_CHECKS and Awaiting Workflow Approval", () => {
  const node = makePRNode({
    mergeStateStatus: "BLOCKED",
    reviewDecision: null,
    headCommit: {
      nodes: [
        {
          commit: {
            checkSuites: {
              nodes: [{ status: "WAITING", conclusion: "ACTION_REQUIRED" }],
            },
          },
        },
      ],
    },
    statusCheckRollup: {
      state: "PENDING",
      contexts: { nodes: [] },
    },
  });

  const pr = classifyPR(node, "dan");
  assert.equal(pr.category, CATEGORIES.PENDING_CHECKS);
  assert.deepEqual(pr.reasons, [
    "Pending Checks",
    "Awaiting Review",
    "Awaiting Workflow Approval",
  ]);
});

test("classifyPR puts passing unapproved PR into WAITING_REVIEW", () => {
  const node = makePRNode({
    mergeStateStatus: "BLOCKED",
    reviewDecision: "REVIEW_REQUIRED",
    statusCheckRollup: { state: "SUCCESS", contexts: { nodes: [] } },
  });

  const pr = classifyPR(node, "dan");
  assert.equal(pr.category, CATEGORIES.WAITING_REVIEW);
  assert.deepEqual(pr.reasons, ["Awaiting Review"]);
});

test("classifyPR moves CHANGES_REQUESTED PR to WAITING_REVIEW when re-review is requested and no other changes-requested reviews remain", () => {
  const node = makePRNode({
    mergeStateStatus: "BLOCKED",
    reviewDecision: "CHANGES_REQUESTED",
    latestReviews: { nodes: [] },
    reviewRequests: {
      nodes: [{ requestedReviewer: { __typename: "User", login: "alice" } }],
    },
    reviewThreads: { nodes: [{ isResolved: true }] },
    statusCheckRollup: { state: "SUCCESS", contexts: { nodes: [] } },
  });

  const pr = classifyPR(node, "dan");
  assert.equal(pr.category, CATEGORIES.WAITING_REVIEW);
  assert.deepEqual(pr.reasons, ["Awaiting Review"]);
});

test("classifyPR keeps CHANGES_REQUESTED PR in ACTION_REQUIRED when another reviewer still has changes requested", () => {
  const node = makePRNode({
    mergeStateStatus: "BLOCKED",
    reviewDecision: "CHANGES_REQUESTED",
    latestReviews: {
      nodes: [
        { author: { login: "alice" }, state: "CHANGES_REQUESTED" },
        { author: { login: "bob" }, state: "CHANGES_REQUESTED" },
      ],
    },
    reviewRequests: {
      nodes: [{ requestedReviewer: { __typename: "User", login: "alice" } }],
    },
    statusCheckRollup: { state: "SUCCESS", contexts: { nodes: [] } },
  });

  const pr = classifyPR(node, "dan");
  assert.equal(pr.category, CATEGORIES.ACTION_REQUIRED);
  assert.deepEqual(pr.reasons, ["Changes Requested"]);
});

test("classifyPR puts draft PR into DRAFT with sub-reasons", () => {
  const node = makePRNode({
    isDraft: true,
    mergeable: "CONFLICTING",
    mergeStateStatus: "BLOCKED",
    statusCheckRollup: { state: "PENDING", contexts: { nodes: [] } },
  });

  const pr = classifyPR(node, "dan");
  assert.equal(pr.category, CATEGORIES.DRAFT);
  assert.deepEqual(pr.reasons, ["Draft", "Pending Checks", "Conflicts"]);
});

test("classifyPR handles assigned PRs as owned when includeAssignedPRs is true", () => {
  const node = makePRNode({
    author: { login: "alice" },
    assignees: { nodes: [{ login: "dan" }] },
    reviewDecision: "APPROVED",
  });

  const pr = classifyPR(node, "dan", { includeAssignedPRs: true });
  assert.equal(pr.category, CATEGORIES.READY_TO_MERGE);
  assert.deepEqual(pr.reasons, ["Approved", "Assigned"]);

  const excluded = classifyPR(node, "dan", { includeAssignedPRs: false });
  assert.equal(excluded, null);
});

test("classifyPR classifies review requests from others (direct, re-review, team)", () => {
  const direct = makePRNode({
    author: { login: "bob" },
    reviewRequests: {
      nodes: [{ requestedReviewer: { __typename: "User", login: "dan" } }],
    },
  });
  assert.deepEqual(classifyPR(direct, "dan").reasons, ["Review Requested"]);
  assert.equal(classifyPR(direct, "dan").category, CATEGORIES.NEEDS_MY_REVIEW);

  const rereview = makePRNode({
    author: { login: "bob" },
    reviewRequests: {
      nodes: [{ requestedReviewer: { __typename: "User", login: "dan" } }],
    },
    latestReviews: { nodes: [{ author: { login: "dan" }, state: "COMMENTED" }] },
  });
  assert.deepEqual(classifyPR(rereview, "dan").reasons, ["Awaiting Re-review"]);

  const teamOnly = makePRNode({
    author: { login: "bob" },
    reviewRequests: { nodes: [] },
  });
  assert.equal(classifyPR(teamOnly, "dan", { includeTeamReviews: false }), null);
  const teamIncluded = classifyPR(teamOnly, "dan", { includeTeamReviews: true });
  assert.equal(teamIncluded.category, CATEGORIES.NEEDS_MY_REVIEW);
  assert.deepEqual(teamIncluded.reasons, ["Team Review"]);
});

test("classifyPR returns null for owned PR missing reviewDecision (partial node guard)", () => {
  const partial = makePRNode();
  delete partial.reviewDecision;
  assert.equal(classifyPR(partial, "dan"), null);
});

test("mergeAndClassifyBuckets deduplicates preferring detailed nodes, skips archived, sorts by updatedAt desc", () => {
  const detailed = makePRNode({
    id: "PR_1",
    number: 1,
    updatedAt: "2026-12-01T10:00:00Z",
    reviewDecision: "APPROVED",
  });
  const lightweightDup = {
    id: "PR_1",
    number: 1,
    title: "Add feature X",
    url: "https://github.com/acme/widget/pull/1",
    isDraft: false,
    mergeable: "MERGEABLE",
    updatedAt: "2026-12-01T10:00:00Z",
    repository: { nameWithOwner: "acme/widget", isArchived: false, isFork: false },
    author: { login: "dan" },
    assignees: { nodes: [] },
    reviewRequests: { nodes: [] },
    latestReviews: { nodes: [] },
  };
  const newer = makePRNode({
    id: "PR_2",
    number: 2,
    url: "https://github.com/acme/widget/pull/2",
    updatedAt: "2026-12-01T14:00:00Z",
    reviewDecision: "APPROVED",
  });
  const archived = makePRNode({
    id: "PR_3",
    number: 3,
    url: "https://github.com/acme/old/pull/3",
    repository: { nameWithOwner: "acme/old", isArchived: true, isFork: false },
  });

  const grouped = mergeAndClassifyBuckets({
    authored: [detailed, newer, archived],
    assigned: [],
    reviewRequested: [lightweightDup],
    viewerLogin: "dan",
  });

  assert.equal(grouped[CATEGORIES.READY_TO_MERGE].length, 2);
  assert.deepEqual(
    grouped[CATEGORIES.READY_TO_MERGE].map((p) => p.number),
    [2, 1]
  );
});

test("computeSyncPlan reconciles folders, moves changed PRs, adopts ad-hoc PR tabs, spares active stale tab", () => {
  const prAction = classifyPR(
    makePRNode({
      id: "PR_10",
      number: 10,
      url: "https://github.com/acme/app/pull/10",
      reviewDecision: "CHANGES_REQUESTED",
    }),
    "dan"
  );
  const prReady = classifyPR(
    makePRNode({
      id: "PR_20",
      number: 20,
      url: "https://github.com/acme/app/pull/20",
      reviewDecision: "APPROVED",
    }),
    "dan"
  );
  const prNew = classifyPR(
    makePRNode({
      id: "PR_30",
      number: 30,
      url: "https://github.com/acme/app/pull/30",
      isDraft: true,
    }),
    "dan"
  );

  const grouped = Object.fromEntries(CATEGORY_ORDER.map((c) => [c, []]));
  grouped[CATEGORIES.ACTION_REQUIRED].push(prAction);
  grouped[CATEGORIES.READY_TO_MERGE].push(prReady);
  grouped[CATEGORIES.DRAFT].push(prNew);

  const existingTabs = [
    // PR 10 was previously in WAITING_REVIEW -> should move to ACTION_REQUIRED
    {
      tabId: "t1",
      url: "https://github.com/acme/app/pull/10",
      managed: true,
      category: CATEGORIES.WAITING_REVIEW,
      selected: false,
    },
    // PR 20 is an ad-hoc unpinned tab opened on /files -> should be adopted into READY_TO_MERGE
    {
      tabId: "t2",
      url: "https://github.com/acme/app/pull/20/files",
      managed: false,
      category: null,
      selected: false,
    },
    // Stale managed tab, not selected -> should be removed
    {
      tabId: "t3",
      url: "https://github.com/acme/app/pull/99",
      managed: true,
      category: CATEGORIES.WAITING_REVIEW,
      selected: false,
    },
    // Stale managed tab, currently selected -> should NOT be removed
    {
      tabId: "t4",
      url: "https://github.com/acme/app/pull/100",
      managed: true,
      category: CATEGORIES.READY_TO_MERGE,
      selected: true,
    },
    // Non-PR ad-hoc browsing tab -> untouched
    {
      tabId: "t5",
      url: "https://docs.github.com/",
      managed: false,
      category: null,
      selected: false,
    },
  ];

  const plan = computeSyncPlan({
    groupedPRs: grouped,
    existingTabs,
    existingFolderCategories: [
      CATEGORIES.WAITING_REVIEW,
      CATEGORIES.READY_TO_MERGE,
    ],
    hideEmptyFolders: true,
  });

  assert.deepEqual(plan.foldersToEnsure, [
    CATEGORIES.ACTION_REQUIRED,
    CATEGORIES.READY_TO_MERGE,
    CATEGORIES.DRAFT,
  ]);
  assert.deepEqual(plan.foldersToRemove, [CATEGORIES.WAITING_REVIEW]);
  assert.equal(plan.tabsToCreate.length, 1);
  assert.equal(plan.tabsToCreate[0].pr.number, 30);
  assert.equal(plan.tabsToMove.length, 2);
  assert.deepEqual(
    plan.tabsToMove.map((m) => [m.tabId, m.toCategory]),
    [
      ["t1", CATEGORIES.ACTION_REQUIRED],
      ["t2", CATEGORIES.READY_TO_MERGE],
    ]
  );
  assert.deepEqual(
    plan.tabsToUnmanage.map((u) => u.tabId),
    ["t4"]
  );
  assert.deepEqual(
    plan.tabsToRemove.map((r) => r.tabId),
    ["t3"]
  );
});

test("computeSyncPlan moves opened stale PR tabs to regular tabs and removes unopened lazy ones", () => {
  const grouped = Object.fromEntries(CATEGORY_ORDER.map((c) => [c, []]));
  const existingTabs = [
    {
      tabId: "opened-merged",
      url: "https://github.com/acme/app/pull/101",
      managed: true,
      category: CATEGORIES.WAITING_REVIEW,
      selected: false,
      lazy: false,
    },
    {
      tabId: "unopened-merged",
      url: "https://github.com/acme/app/pull/102",
      managed: true,
      category: CATEGORIES.WAITING_REVIEW,
      selected: false,
      lazy: true,
    },
  ];

  const plan = computeSyncPlan({
    groupedPRs: grouped,
    existingTabs,
    existingFolderCategories: [CATEGORIES.WAITING_REVIEW],
    hideEmptyFolders: true,
  });

  assert.deepEqual(plan.foldersToEnsure, []);
  assert.deepEqual(plan.foldersToRemove, [CATEGORIES.WAITING_REVIEW]);
  assert.deepEqual(
    plan.tabsToUnmanage.map((u) => [u.tabId, u.fromCategory]),
    [["opened-merged", CATEGORIES.WAITING_REVIEW]]
  );
  assert.deepEqual(
    plan.tabsToRemove.map((r) => r.tabId),
    ["unopened-merged"]
  );
});

test("computeSyncPlan deduplicates multiple tabs for the same PR (including /files, /commits)", () => {
  const pr = classifyPR(
    makePRNode({
      id: "PR_42",
      number: 42,
      url: "https://github.com/acme/app/pull/42",
      reviewDecision: "APPROVED",
    }),
    "dan"
  );
  const grouped = Object.fromEntries(CATEGORY_ORDER.map((c) => [c, []]));
  grouped[CATEGORIES.READY_TO_MERGE].push(pr);

  const existingTabs = [
    // Two unloaded managed duplicates + one selected /files tab for PR 42
    {
      tabId: "dup1",
      url: "https://github.com/acme/app/pull/42",
      managed: true,
      category: CATEGORIES.READY_TO_MERGE,
      selected: false,
      lazy: true,
    },
    {
      tabId: "dup2",
      url: "https://github.com/acme/app/pull/42/commits",
      managed: true,
      category: CATEGORIES.READY_TO_MERGE,
      selected: false,
      lazy: true,
    },
    {
      tabId: "winner",
      url: "https://github.com/acme/app/pull/42/files",
      managed: false,
      category: null,
      selected: true,
      lazy: false,
    },
    // Two untracked ad-hoc tabs for the same PR #999
    {
      tabId: "adhoc1",
      url: "https://github.com/other/repo/pull/999",
      managed: false,
      category: null,
      selected: false,
      lazy: true,
    },
    {
      tabId: "adhoc2",
      url: "https://github.com/other/repo/pull/999/files",
      managed: false,
      category: null,
      selected: false,
      lazy: false,
    },
  ];

  const plan = computeSyncPlan({
    groupedPRs: grouped,
    existingTabs,
    existingFolderCategories: [CATEGORIES.READY_TO_MERGE],
    hideEmptyFolders: true,
  });

  assert.equal(plan.tabsToCreate.length, 0);
  assert.deepEqual(
    plan.tabsToMove.map((m) => [m.tabId, m.toCategory]),
    [["winner", CATEGORIES.READY_TO_MERGE]]
  );
  assert.deepEqual(
    plan.tabsToRemove.map((r) => r.tabId).sort(),
    ["adhoc1", "dup1", "dup2"]
  );
});

test("reasonToSlug and formatRepoBadge format badges cleanly", () => {
  assert.equal(reasonToSlug("Changes Requested"), "changes-requested");
  assert.equal(reasonToSlug("CI Failed"), "ci-failed");
  assert.equal(reasonToSlug("Awaiting Re-review"), "rereview");
  assert.equal(reasonToSlug("Unknown Reason"), "default");

  assert.equal(formatRepoBadge("acme/widget", 42, true), "acme/widget #42");
  assert.equal(formatRepoBadge("acme/widget", 42, false), "widget #42");
});

test("resolveOriginalPRUrl prefers persisted original URL, then canonical PR URL, then pinned/current URL", () => {
  assert.equal(
    resolveOriginalPRUrl({
      attrUrl: "https://github.com/acme/widget/pull/42",
      customUrl: "https://github.com/acme/widget/pull/99",
      currentUrl: "https://github.com/acme/widget/pull/42/files",
      pinnedInitialUrl: "https://github.com/acme/widget/pull/1",
    }),
    "https://github.com/acme/widget/pull/42"
  );

  assert.equal(
    resolveOriginalPRUrl({
      attrUrl: "about:blank",
      customUrl: "https://github.com/acme/widget/pull/42",
      currentUrl: "https://github.com/acme/widget/issues/7",
    }),
    "https://github.com/acme/widget/pull/42"
  );

  assert.equal(
    resolveOriginalPRUrl({
      currentUrl: "https://github.com/acme/widget/pull/42/files#diff-1",
    }),
    "https://github.com/acme/widget/pull/42"
  );

  assert.equal(
    resolveOriginalPRUrl({
      currentUrl: "https://github.com/acme/widget/actions/runs/123",
      pinnedInitialUrl: "https://github.com/acme/widget/pull/42",
    }),
    "https://github.com/acme/widget/pull/42"
  );

  assert.equal(resolveOriginalPRUrl({ currentUrl: "about:blank" }), "");
});
