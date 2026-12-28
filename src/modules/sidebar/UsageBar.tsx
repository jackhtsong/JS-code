import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useModuleApi } from '../../core';
import { CLI_PRESETS, UsagePayload } from '../../types';
import { CliIcon } from '../../components/CliIcons';

const RING_STROKE_COLORS: Record<'agy' | 'claude' | 'codex', string> = {
  agy: '#4b9bfe',
  claude: '#e28b6a',
  codex: 'rgba(255, 255, 255, 0.85)',
};

const RING_SIZE = 16;
const RING_STROKE_WIDTH = 2.2;
const RING_CENTER = RING_SIZE / 2;
const RING_RADIUS = (RING_SIZE - RING_STROKE_WIDTH) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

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

export const UsageBar: React.FC = () => {
  const { host } = useModuleApi();
  const [usage, setUsage] = useState<UsagePayload | null>(null);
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

  if (!usage) return null;

  return (
    <footer
      className="usage-bar"
      onMouseEnter={() => refresh(true)}
      onClick={() => refresh(true)}
      title="Hover or click to refresh usage stats"
    >
      {usage.items.map((item) => {
        const preset = CLI_PRESETS[item.kind];
        const strokeColor = RING_STROKE_COLORS[item.kind];
        return (
          <div
            key={item.kind}
            className={`usage-item${item.active ? ' active' : ''}`}
            title={item.detailTooltip}
          >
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
  );
};
