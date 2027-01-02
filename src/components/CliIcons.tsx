import React from 'react';
import { Terminal } from 'lucide-react';
import { CliKind } from '../types';
import agyLogo from '../assets/logos/agy.svg';
import claudeLogo from '../assets/logos/claude.svg';
import codexLogo from '../assets/logos/codex.svg';

interface CliIconProps {
  kind: CliKind;
  size?: number;
  className?: string;
}

export const CliIcon: React.FC<CliIconProps> = ({ kind, size = 14, className }) => {
  const imgStyle: React.CSSProperties = {
    width: size,
    height: size,
    objectFit: 'contain',
    display: 'block',
    flexShrink: 0,
  };

  const pixelSize = Math.round(size * 1.125);
  const pixelStyle: React.CSSProperties = {
    ...imgStyle,
    width: pixelSize,
    height: pixelSize,
    imageRendering: 'pixelated',
  };

  switch (kind) {
    case 'agy':
      return <img src={agyLogo} alt="agy" style={pixelStyle} className={className} draggable={false} />;
    case 'claude':
      return (
        <img
          src={claudeLogo}
          alt="claude"
          style={pixelStyle}
          className={className}
          draggable={false}
        />
      );
    case 'codex':
      return (
        <img
          src={codexLogo}
          alt="codex"
          style={pixelStyle}
          className={className}
          draggable={false}
        />
      );
    default:
      return <Terminal size={size} className={className} />;
  }
};
