import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useModuleApi } from '../../core';
import { CLI_PRESETS, CliUsageSummary, UsagePayload } from '../../types';
import { CliIcon } from '../../components/CliIcons';

const RING_STROKE_COLORS: Record<'agy' | 'claude' | 'codex', string> = {
  agy: '#4b9bfe',
  claude: '#e28b6a',
  codex: 'rgba(255, 255, 255, 0.85)',
};

const DISPLAY_NAMES: Record<'agy' | 'claude' | 'codex', string> = {
  agy: 'Antigravity',
  claude: 'Claude',
  codex: 'Codex',
};

const RING_SIZE = 16;
const RING_STROKE_WIDTH = 2.2;
const RING_CENTER = RING_SIZE / 2;
const RING_RADIUS = (RING_SIZE - RING_STROKE_WIDTH) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function formatCountdown(iso: string | null | undefined, now: number): {
  remaining: string;
  exact: string;
} | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return null;
  const diffMs = ts - now;
  const clock = new Date(ts).toLocaleString([], {
    ...(diffMs >= 20 * 60 * 60_000 ? { weekday: 'short' } : {}),
    hour: 'numeric',
    minute: '2-digit',
  });
  if (diffMs <= 0) return { remaining: 'now', exact: `Resets ${clock}` };
  const totalMin = Math.ceil(diffMs / 60_000);
  let remaining: string;
  if (totalMin < 60) {
    remaining = `${totalMin}m`;
  } else if (totalMin < 24 * 60) {
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    remaining = m > 0 ? `${h}h ${m}m` : `${h}h`;
  } else {
    const d = Math.floor(totalMin / (24 * 60));
    const h = Math.floor((totalMin % (24 * 60)) / 60);
    remaining = h > 0 ? `${d}d ${h}h` : `${d}d`;
  }
  return { remaining, exact: `Resets ${clock}` };
}

const UsageRing: React.FC<{
  label: string;
  pct: number;
  strokeColor: string;
  ariaLabel: string;
}> = ({ label, pct, strokeColor, ariaLabel }) => {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  const dashOffset = RING_CIRCUMFERENCE * (1 - clamped / 100);
  return (
    <div
      className={`usage-ring-group${clamped > 0 ? ' has-usage' : ''}`}
      role="progressbar"
      aria-valuenow={clamped}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={`${ariaLabel}: ${clamped}%`}
    >
      <span className="usage-ring-label">{label}</span>
      <svg
        className="usage-ring-svg"
        width={RING_SIZE}
        height={RING_SIZE}
        viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
        aria-hidden="true"
      >
        <circle
          className="usage-ring-track"
          cx={RING_CENTER}
          cy={RING_CENTER}
          r={RING_RADIUS}
          strokeWidth={RING_STROKE_WIDTH}
        />
        {clamped > 0 && (
          <circle
            className="usage-ring-progress"
            cx={RING_CENTER}
            cy={RING_CENTER}
            r={RING_RADIUS}
            strokeWidth={RING_STROKE_WIDTH}
            stroke={strokeColor}
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeDashoffset={dashOffset}
            strokeLinecap="round"
            transform={`rotate(-90 ${RING_CENTER} ${RING_CENTER})`}
          />
        )}
      </svg>
    </div>
  );
};

const UsageStatRow: React.FC<{
  label: string;
  pct: number;
  estimated?: boolean;
  reset: { remaining: string; exact: string } | null;
}> = ({ label, pct, estimated, reset }) => {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  return (
    <div className="usage-card-row" title={reset?.exact}>
      <span className="usage-card-row-label">{label}</span>
      <span className="usage-card-row-right">
        {reset && (
          <span className="usage-card-countdown">
            {reset.remaining === 'now' ? 'resets now' : `in ${reset.remaining}`}
          </span>
        )}
        <span
          className="usage-card-pct"
          title={estimated ? "Estimated from token counts. The CLI hasn't reported this window." : undefined}
        >
          {estimated ? `~${clamped}` : clamped}%
        </span>
      </span>
    </div>
  );
};

const UsageCardSection: React.FC<{ item: CliUsageSummary; now: number }> = ({ item, now }) => {
  const available = item.pct5h !== null && item.pctWk !== null;
  return (
    <div className="usage-card-section">
      <div className="usage-card-section-head">
        <span className="usage-card-cli">
          <CliIcon kind={item.kind} size={13} />
          <span>{DISPLAY_NAMES[item.kind]}</span>
        </span>
        {item.meta && <span className="usage-card-meta">{item.meta}</span>}
      </div>

      {available ? (
        <>
          <div className="usage-card-rows">
            <UsageStatRow
              label="5-hour"
              pct={item.pct5h!}
              estimated={item.estimated5h}
              reset={formatCountdown(item.resets5h, now)}
            />
            <UsageStatRow
              label="Weekly"
              pct={item.pctWk!}
              estimated={item.estimatedWk}
              reset={formatCountdown(item.resetsWk, now)}
            />
          </div>
          {item.groups && item.groups.length > 1 && (
            <div className="usage-card-groups">
              {item.groups.map((g) => {
                const gReset = formatCountdown(g.resets5h ?? g.resetsWk, now);
                return (
                  <div key={g.name} className="usage-card-group-row" title={gReset?.exact}>
                    <span className="usage-card-group-name">{g.name}</span>
                    <span className="usage-card-group-vals">
                      {gReset && <span className="usage-card-countdown">in {gReset.remaining}</span>}
                      <span>
                        {g.pct5h !== null ? `${g.pct5h}%` : '—'} / {g.pctWk !== null ? `${g.pctWk}%` : '—'}
                      </span>
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </>
      ) : (
        <div className="usage-card-unavailable">Unavailable</div>
      )}
    </div>
  );
};

export const UsageBar: React.FC = () => {
  const { host } = useModuleApi();
  const [usage, setUsage] = useState<UsagePayload | null>(null);
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<{ left: number; bottom: number; width: number } | null>(null);
  const [now, setNow] = useState(Date.now);
  const barRef = useRef<HTMLElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const inFlightRef = useRef(false);
  const pendingForceRef = useRef(false);

  const refresh = useCallback(async (force = false) => {
    if (inFlightRef.current) {
      if (force) pendingForceRef.current = true;
      return;
    }
    inFlightRef.current = true;
    let shouldForce = force;
    try {
      while (true) {
        const res = await host.usage.get(shouldForce);
        setUsage(res);
        setNow(Date.now());
        if (!pendingForceRef.current) break;
        pendingForceRef.current = false;
        shouldForce = true;
      }
    } finally {
      pendingForceRef.current = false;
      inFlightRef.current = false;
    }
  }, [host]);

  useEffect(() => {
    refresh();
    const timer = setInterval(() => refresh(), 15000);
    const onFocus = () => refresh();
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [refresh]);

  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const tick = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(tick);
  }, [open]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    };
  }, []);

  const openCard = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    const rect = barRef.current?.getBoundingClientRect();
    if (rect) {
      setAnchor({
        left: rect.left + 10,
        bottom: window.innerHeight - rect.top + 4,
        width: Math.max(180, rect.width - 20),
      });
    }
    setOpen(true);
  };

  const scheduleClose = () => {
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = window.setTimeout(() => setOpen(false), 140);
  };

  if (!usage) return null;

  return (
    <>
      <footer
        ref={barRef}
        className="usage-bar"
        onMouseEnter={() => {
          openCard();
          void refresh(true);
        }}
        onMouseLeave={scheduleClose}
        onClick={() => void refresh(true)}
      >
        {usage.items.map((item) => {
          const preset = CLI_PRESETS[item.kind];
          const strokeColor = RING_STROKE_COLORS[item.kind];
          return (
            <div key={item.kind} className={`usage-item${item.active ? ' active' : ''}`}>
              <div className="usage-label">
                <span className="usage-icon-slot">
                  <CliIcon kind={item.kind} size={12} />
                </span>
                <span className="usage-name" style={{ color: item.active ? preset.accent : undefined }}>
                  {item.kind}
                </span>
              </div>
              <div className="usage-meters">
                {item.pct5h === null || item.pctWk === null ? (
                  <span className="usage-ring-label">unavailable</span>
                ) : (
                  <>
                    <UsageRing
                      label="5h"
                      pct={item.pct5h}
                      strokeColor={strokeColor}
                      ariaLabel={`${item.kind} 5 hour usage`}
                    />
                    <UsageRing
                      label="week"
                      pct={item.pctWk}
                      strokeColor={strokeColor}
                      ariaLabel={`${item.kind} weekly usage`}
                    />
                  </>
                )}
              </div>
            </div>
          );
        })}
      </footer>

      {open && anchor && (
        <div
          className="usage-card"
          role="dialog"
          aria-label="Usage details"
          style={{ left: anchor.left, bottom: anchor.bottom, width: anchor.width }}
          onMouseEnter={openCard}
          onMouseLeave={scheduleClose}
        >
          {usage.items.map((item) => (
            <UsageCardSection key={item.kind} item={item} now={now} />
          ))}
        </div>
      )}
    </>
  );
};
