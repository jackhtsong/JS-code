import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  GitPullRequest,
  GitPullRequestDraft,
  CircleDot,
  PlayCircle,
  GitBranch,
  RefreshCw,
  ExternalLink,
  CheckCircle2,
  XCircle,
  Clock,
} from 'lucide-react';
import { useModuleApi } from '../../core';
import { PanelCloseButton } from '../../components/PanelCloseButton';
import { GhRepoPayload } from '../../types';
import { useScrollHover } from '../../hooks/useScrollHover';

type GhTab = 'prs' | 'issues' | 'ci';

export interface GitHubPanelProps {
  activeCwd: string;
  availableDirs: { label: string; path: string }[];
  onSelectDir: (dir: string) => void;
  onClose: () => void;
}

function relativeTime(iso: string): string {
  if (!iso) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d`;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return `rgba(255, 255, 255, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) {
    return `rgba(255, 255, 255, ${alpha})`;
  }
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function lightenHex(hex: string): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return '#f3f3f6';
  const r = Math.min(255, Math.round(parseInt(clean.slice(0, 2), 16) * 0.72 + 85));
  const g = Math.min(255, Math.round(parseInt(clean.slice(2, 4), 16) * 0.72 + 85));
  const b = Math.min(255, Math.round(parseInt(clean.slice(4, 6), 16) * 0.72 + 85));
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return '#f3f3f6';
  return `rgb(${r}, ${g}, ${b})`;
}

export const GitHubPanel: React.FC<GitHubPanelProps> = ({
  activeCwd,
  availableDirs,
  onSelectDir,
  onClose,
}) => {
  const { host } = useModuleApi();
  const [tab, setTab] = useState<GhTab>('prs');
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<GhRepoPayload | null>(null);
  // Each load gets a sequence number; only the latest one may update state, so a slow
  // response for a previously selected directory can't overwrite the current one.
  const requestSeqRef = useRef(0);
  const lastLoadAtRef = useRef(0);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  useScrollHover(bodyRef, '.gh-item-card');

  const load = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    if (!activeCwd) {
      setData(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    lastLoadAtRef.current = Date.now();
    try {
      const res = await host.github.fetch(activeCwd);
      if (seq === requestSeqRef.current) setData(res);
    } catch (err) {
      if (seq === requestSeqRef.current) {
        setData({
          ok: false,
          error: err instanceof Error ? err.message : 'Unable to load GitHub data.',
          prs: [],
          issues: [],
          runs: [],
        });
      }
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  }, [host, activeCwd]);

  useEffect(() => {
    load();
  }, [load]);

  // Hover refresh is throttled: each load runs several gh API calls (500 PRs with check rollups),
  // which would quickly exhaust GitHub's rate limit if repeated on every mouse enter.
  const HOVER_REFRESH_MIN_MS = 60_000;
  const handleMouseEnter = () => {
    if (Date.now() - lastLoadAtRef.current < HOVER_REFRESH_MIN_MS) return;
    load();
  };

  const renderSectionError = (message: string) => (
    <div className="gh-status-msg" style={{ color: '#fca5a5' }}>
      Failed to load: {message}
    </div>
  );

  const renderCheckBadge = (status: 'success' | 'failure' | 'pending' | 'none') => {
    if (status === 'success') {
      return (
        <span className="gh-status-tag success" title="Checks passing">
          CI pass
        </span>
      );
    }
    if (status === 'failure') {
      return (
        <span className="gh-status-tag failure" title="Checks failing">
          CI fail
        </span>
      );
    }
    if (status === 'pending') {
      return (
        <span className="gh-status-tag pending" title="Checks running">
          CI running
        </span>
      );
    }
    return null;
  };

  const renderRunMeta = (status: string, conclusion: string | null) => {
    const s = status.toLowerCase();
    const c = (conclusion || '').toLowerCase();
    if (s !== 'completed') {
      return {
        icon: <Clock size={14} style={{ color: '#fbbf24', flexShrink: 0, marginTop: 2 }} />,
        cls: 'pending',
        text: s.replace('_', ' '),
      };
    }
    if (c === 'success') {
      return {
        icon: <CheckCircle2 size={14} style={{ color: '#4ade80', flexShrink: 0, marginTop: 2 }} />,
        cls: 'success',
        text: 'passed',
      };
    }
    if (c === 'skipped' || c === 'neutral' || c === 'cancelled' || c === 'stale') {
      return {
        icon: <CircleDot size={14} style={{ color: '#a1a1aa', flexShrink: 0, marginTop: 2 }} />,
        cls: 'draft',
        text: c,
      };
    }
    return {
      icon: <XCircle size={14} style={{ color: '#f87171', flexShrink: 0, marginTop: 2 }} />,
      cls: 'failure',
      text: c || 'failed',
    };
  };

  return (
    <aside className="gh-panel" onMouseEnter={handleMouseEnter}>
      <div className="gh-header">
        <div className="gh-header-top">
          <div className="gh-header-actions">
            <button className="icon-btn" onClick={load} title="Refresh GitHub data">
              <RefreshCw size={13} className={loading ? 'spin' : undefined} />
            </button>
            <PanelCloseButton onClose={onClose} title="Close GitHub panel" />
          </div>
          {data?.repo ? (
            <span
              className="gh-repo-name"
              onClick={() => data.repo?.url && host.url.openExternal(data.repo.url)}
              title={`Open ${data.repo.nameWithOwner} on GitHub`}
            >
              {data.repo.nameWithOwner}
            </span>
          ) : (
            <span className="gh-repo-name" style={{ cursor: 'default' }}>
              GitHub
            </span>
          )}
          {data?.repo?.url && (
            <div className="gh-header-actions gh-header-actions-right">
              <button
                className="icon-btn"
                onClick={() => host.url.openExternal(data.repo!.url)}
                title="Open repo on GitHub"
              >
                <ExternalLink size={13} />
              </button>
            </div>
          )}
        </div>

        {availableDirs.length > 0 && (
          <select
            className="gh-dir-select"
            value={activeCwd}
            onChange={(e) => onSelectDir(e.target.value)}
            title="Select repository directory"
          >
            {availableDirs.map((d) => (
              <option key={d.path} value={d.path}>
                {d.label}
              </option>
            ))}
          </select>
        )}

        {data?.repo && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className="gh-branch-pill" title={`Current branch: ${data.repo.currentBranch}`}>
              <GitBranch size={11} />
              {data.repo.currentBranch}
            </span>
          </div>
        )}

        <div className="gh-tabs">
          <button
            className={`gh-tab-btn${tab === 'prs' ? ' active' : ''}`}
            onClick={() => setTab('prs')}
          >
            <GitPullRequest size={13} style={{ color: '#4ade80' }} />
            PRs
            {data?.ok && !data.prsError && <span className="gh-tab-count">{data.prs.length}</span>}
          </button>
          <button
            className={`gh-tab-btn${tab === 'issues' ? ' active' : ''}`}
            onClick={() => setTab('issues')}
          >
            <CircleDot size={13} style={{ color: '#c084fc' }} />
            Issues
            {data?.ok && !data.issuesError && <span className="gh-tab-count">{data.issues.length}</span>}
          </button>
          <button
            className={`gh-tab-btn${tab === 'ci' ? ' active' : ''}`}
            onClick={() => setTab('ci')}
          >
            <PlayCircle size={13} style={{ color: '#38bdf8' }} />
            CI
            {data?.ok && !data.runsError && <span className="gh-tab-count">{data.runs.length}</span>}
          </button>
        </div>
      </div>

      <div ref={bodyRef} className="gh-body">
        {loading && !data && <div className="gh-status-msg">Loading from GitHub CLI...</div>}

        {!loading && data && !data.ok && (
          <div className="gh-status-msg">{data.error || 'Unable to load GitHub data.'}</div>
        )}

        {!loading && !data && (
          <div className="gh-status-msg">
            Open a terminal or pin a git repository to inspect PRs, Issues, and CI runs.
          </div>
        )}

        {data?.ok && tab === 'prs' && (
          <>
            {data.prsError ? (
              renderSectionError(data.prsError)
            ) : data.prs.length === 0 ? (
              <div className="gh-status-msg">No open pull requests.</div>
            ) : (
              data.prs.map((pr) => (
                <div
                  key={pr.number}
                  className="gh-item-card"
                  onClick={() => host.url.openExternal(pr.url)}
                  title={`Open PR #${pr.number} on GitHub`}
                >
                  <div className="gh-item-top">
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 7, minWidth: 0 }}>
                      {pr.isDraft ? (
                        <GitPullRequestDraft
                          size={14}
                          style={{ color: '#a1a1aa', flexShrink: 0, marginTop: 2 }}
                        />
                      ) : (
                        <GitPullRequest
                          size={14}
                          style={{ color: '#4ade80', flexShrink: 0, marginTop: 2 }}
                        />
                      )}
                      <span className="gh-item-title">{pr.title}</span>
                    </div>
                    {renderCheckBadge(pr.checkStatus)}
                  </div>
                  <div className="gh-item-meta">
                    <span style={{ color: '#e4e4e7' }}>#{pr.number}</span>
                    {pr.isDraft && <span className="gh-status-tag draft">draft</span>}
                    <span className="gh-branch-text">{pr.headRefName}</span>
                    {pr.author?.login && <span>@{pr.author.login}</span>}
                    <span>{relativeTime(pr.updatedAt)}</span>
                  </div>
                </div>
              ))
            )}
          </>
        )}

        {data?.ok && tab === 'issues' && (
          <>
            {data.issuesError ? (
              renderSectionError(data.issuesError)
            ) : data.issues.length === 0 ? (
              <div className="gh-status-msg">No open issues.</div>
            ) : (
              data.issues.map((issue) => (
                <div
                  key={issue.number}
                  className="gh-item-card"
                  onClick={() => host.url.openExternal(issue.url)}
                  title={`Open Issue #${issue.number} on GitHub`}
                >
                  <div className="gh-item-top">
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 7, minWidth: 0 }}>
                      <CircleDot
                        size={14}
                        style={{ color: '#4ade80', flexShrink: 0, marginTop: 2 }}
                      />
                      <span className="gh-item-title">{issue.title}</span>
                    </div>
                  </div>
                  <div className="gh-item-meta">
                    <span style={{ color: '#e4e4e7' }}>#{issue.number}</span>
                    {issue.author?.login && <span>@{issue.author.login}</span>}
                    <span>{relativeTime(issue.updatedAt)}</span>
                  </div>
                  {issue.labels && issue.labels.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 2 }}>
                      {issue.labels.slice(0, 5).map((l) => (
                        <span
                          key={l.name}
                          className="gh-label-pill"
                          style={{
                            background: hexToRgba(l.color, 0.2),
                            color: lightenHex(l.color),
                          }}
                        >
                          {l.name}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ))
            )}
          </>
        )}

        {data?.ok && tab === 'ci' && (
          <>
            {data.runsError ? (
              renderSectionError(data.runsError)
            ) : data.runs.length === 0 ? (
              <div className="gh-status-msg">No recent workflow runs.</div>
            ) : (
              data.runs.map((run) => {
                const meta = renderRunMeta(run.status, run.conclusion);
                return (
                  <div
                    key={run.databaseId}
                    className="gh-item-card"
                    onClick={() => host.url.openExternal(run.url)}
                    title={`Open workflow run on GitHub`}
                  >
                    <div className="gh-item-top">
                      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 7, minWidth: 0 }}>
                        {meta.icon}
                        <span className="gh-item-title">{run.displayTitle || run.name}</span>
                      </div>
                      <span className={`gh-status-tag ${meta.cls}`}>{meta.text}</span>
                    </div>
                    <div className="gh-item-meta">
                      <span className="gh-workflow-text">{run.name}</span>
                      <span className="gh-branch-text">{run.headBranch}</span>
                      <span>{relativeTime(run.createdAt)}</span>
                    </div>
                  </div>
                );
              })
            )}
          </>
        )}
      </div>
    </aside>
  );
};
