import { execFile } from 'child_process';
import { promisify } from 'util';
import { getCurrentBranch } from './gitService';

const execFileAsync = promisify(execFile);

export interface GhRepoInfo {
  nameWithOwner: string;
  url: string;
  defaultBranch: string;
  currentBranch: string;
}

export interface GhPullRequest {
  number: number;
  title: string;
  state: string;
  isDraft: boolean;
  headRefName: string;
  url: string;
  updatedAt: string;
  author?: { login: string };
  checkStatus: 'success' | 'failure' | 'pending' | 'none';
}

export interface GhIssue {
  number: number;
  title: string;
  state: string;
  url: string;
  updatedAt: string;
  author?: { login: string };
  labels: { name: string; color: string }[];
}

export interface GhWorkflowRun {
  databaseId: number;
  displayTitle: string;
  name: string;
  status: string;
  conclusion: string | null;
  headBranch: string;
  event: string;
  createdAt: string;
  url: string;
}

export interface GhRepoPayload {
  ok: boolean;
  error?: string;
  repo?: GhRepoInfo;
  prs: GhPullRequest[];
  issues: GhIssue[];
  runs: GhWorkflowRun[];
  /** Per-section load errors; a section with an error has an empty list that is NOT "no items". */
  prsError?: string;
  issuesError?: string;
  runsError?: string;
}

function buildEnv(): NodeJS.ProcessEnv {
  const extraPaths = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
  const currentPath = process.env.PATH || '';
  const merged = Array.from(new Set([...extraPaths, ...currentPath.split(':').filter(Boolean)])).join(':');
  return { ...process.env, PATH: merged };
}

async function runCmd(cmd: string, args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync(cmd, args, {
    cwd,
    env: buildEnv(),
    timeout: 20000,
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout.trim();
}

function summarizeChecks(rollup: unknown): 'success' | 'failure' | 'pending' | 'none' {
  if (!Array.isArray(rollup) || rollup.length === 0) return 'none';
  let hasPending = false;
  for (const item of rollup as Record<string, unknown>[]) {
    const conclusion = String(item.conclusion || '').toUpperCase();
    const state = String(item.state || '').toUpperCase();
    const status = String(item.status || '').toUpperCase();
    if (
      ['FAILURE', 'ERROR', 'TIMED_OUT', 'ACTION_REQUIRED', 'CANCELLED', 'STARTUP_FAILURE', 'STALE'].includes(
        conclusion
      ) ||
      ['FAILURE', 'ERROR'].includes(state)
    ) {
      return 'failure';
    }
    const isStatusContext = item.__typename === 'StatusContext' || (state !== '' && !status && !conclusion);
    if (isStatusContext) {
      // Commit-status API items only carry `state` (SUCCESS / PENDING / EXPECTED / ...).
      if (['PENDING', 'EXPECTED'].includes(state)) hasPending = true;
    } else if (
      ['IN_PROGRESS', 'QUEUED', 'PENDING', 'WAITING', 'REQUESTED'].includes(status) ||
      (!conclusion && status !== 'COMPLETED')
    ) {
      // CheckRun items: pending until completed with a conclusion.
      hasPending = true;
    }
  }
  return hasPending ? 'pending' : 'success';
}

export async function fetchGitHubData(cwd: string): Promise<GhRepoPayload> {
  if (!cwd) {
    return { ok: false, error: 'Select a folder or open a terminal to inspect its repo.', prs: [], issues: [], runs: [] };
  }

  // 1. Check that this is a git repo, then read the branch (works on an unborn HEAD too)
  try {
    await runCmd('git', ['rev-parse', '--show-toplevel'], cwd);
  } catch {
    return { ok: false, error: 'Not a git repository.', prs: [], issues: [], runs: [] };
  }
  const currentBranch = await getCurrentBranch(cwd);

  // 2. Get GitHub repo info via gh
  let repo: GhRepoInfo;
  try {
    const rawRepo = await runCmd(
      'gh',
      ['repo', 'view', '--json', 'nameWithOwner,url,defaultBranchRef'],
      cwd
    );
    const parsed = JSON.parse(rawRepo || '{}');
    repo = {
      nameWithOwner: parsed.nameWithOwner || '',
      url: parsed.url || '',
      defaultBranch: parsed.defaultBranchRef?.name || 'main',
      currentBranch,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('ENOENT')) {
      return {
        ok: false,
        error: 'GitHub CLI (gh) not found. Install with `brew install gh` and run `gh auth login`.',
        prs: [],
        issues: [],
        runs: [],
      };
    }
    const lower = msg.toLowerCase();
    // gh's "no GitHub remote" messages also mention `gh auth login`, so check them first.
    if (
      lower.includes('none of the git remotes') ||
      lower.includes('no git remotes') ||
      lower.includes('could not determine base repo')
    ) {
      return {
        ok: false,
        error: 'No GitHub remote found for this repository.',
        prs: [],
        issues: [],
        runs: [],
      };
    }
    if (
      lower.includes('not logged into') ||
      lower.includes('gh auth login') ||
      lower.includes('authentication') ||
      lower.includes('http 401')
    ) {
      return {
        ok: false,
        error: 'Not authenticated with GitHub CLI. Run `gh auth login` in a terminal.',
        prs: [],
        issues: [],
        runs: [],
      };
    }
    return {
      ok: false,
      error: 'No GitHub remote found for this repository.',
      prs: [],
      issues: [],
      runs: [],
    };
  }

  // 3. Fetch PRs, Issues, and CI runs in parallel
  const [prsRes, issuesRes, runsRes] = await Promise.allSettled([
    runCmd(
      'gh',
      [
        'pr',
        'list',
        '--limit',
        '500',
        '--json',
        'number,title,state,isDraft,headRefName,url,updatedAt,author,statusCheckRollup',
      ],
      cwd
    ),
    runCmd(
      'gh',
      ['issue', 'list', '--limit', '500', '--json', 'number,title,state,url,updatedAt,author,labels'],
      cwd
    ),
    runCmd(
      'gh',
      [
        'run',
        'list',
        '--limit',
        '30',
        '--json',
        'databaseId,displayTitle,name,status,conclusion,headBranch,event,createdAt,url',
      ],
      cwd
    ),
  ]);

  const errorText = (reason: unknown): string => {
    const msg = reason instanceof Error ? reason.message : String(reason);
    if ((reason as { killed?: boolean })?.killed || /timed? ?out|ETIMEDOUT/i.test(msg)) {
      return 'Timed out talking to GitHub.';
    }
    const lastLine = msg.trim().split('\n').filter(Boolean).pop() || msg;
    return lastLine.length > 300 ? `${lastLine.slice(0, 300)}…` : lastLine;
  };

  const parseSection = <T>(
    res: PromiseSettledResult<string>,
    map: (raw: unknown[]) => T[]
  ): { items: T[]; error?: string } => {
    if (res.status === 'rejected') return { items: [], error: errorText(res.reason) };
    try {
      const parsed: unknown = JSON.parse(res.value || '[]');
      if (!Array.isArray(parsed)) return { items: [], error: 'Unexpected response from gh.' };
      return { items: map(parsed) };
    } catch {
      return { items: [], error: 'Could not parse the response from gh.' };
    }
  };

  const prsSection = parseSection<GhPullRequest>(prsRes, (raw) =>
    (raw as Record<string, unknown>[]).map((pr) => ({
      number: Number(pr.number),
      title: String(pr.title || ''),
      state: String(pr.state || 'OPEN'),
      isDraft: Boolean(pr.isDraft),
      headRefName: String(pr.headRefName || ''),
      url: String(pr.url || ''),
      updatedAt: String(pr.updatedAt || ''),
      author: pr.author as { login: string } | undefined,
      checkStatus: summarizeChecks(pr.statusCheckRollup),
    }))
  );
  const issuesSection = parseSection<GhIssue>(issuesRes, (raw) => raw as GhIssue[]);
  const runsSection = parseSection<GhWorkflowRun>(runsRes, (raw) => raw as GhWorkflowRun[]);

  const prs = prsSection.items;
  const issues = issuesSection.items;
  const runs = runsSection.items;

  return {
    ok: true,
    repo,
    prs,
    issues,
    runs,
    prsError: prsSection.error,
    issuesError: issuesSection.error,
    runsError: runsSection.error,
  };
}
