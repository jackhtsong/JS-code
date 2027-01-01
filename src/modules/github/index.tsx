import { Github } from 'lucide-react';
import type { FeatureModule } from '../../core';
import { GitHubPanel } from './GitHubPanel';

export { GitHubPanel } from './GitHubPanel';

export interface GitHubPanelState {
  activeCwd: string;
  availableDirs: { label: string; path: string }[];
  onSelectDir: (dir: string) => void;
}

export function createGitHubModule(getState: () => GitHubPanelState): FeatureModule {
  return {
    id: 'github',
    register(api) {
      return api.panels.register({
        id: 'github',
        title: 'GitHub',
        icon: Github,
        tooltip: 'Toggle GitHub panel',
        shortcutAction: 'toggleGitHub',
        order: 20,
        render: ({ onClose }) => {
          const { activeCwd, availableDirs, onSelectDir } = getState();
          return (
            <GitHubPanel
              activeCwd={activeCwd}
              availableDirs={availableDirs}
              onSelectDir={onSelectDir}
              onClose={onClose}
            />
          );
        },
      });
    },
  };
}
