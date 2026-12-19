import React from 'react';
import type { FeatureModule } from '../../core';
import { SkillsPanel } from './SkillsPanel';

export { SkillsPanel } from './SkillsPanel';

export function createSkillsModule(): FeatureModule {
  return {
    id: 'skills',
    register(api) {
      return api.panels.register({
        id: 'skills',
        title: 'Skills',
        tooltip: 'Universal j-code skills (~/.j-code/skills)',
        shortcutAction: 'toggleSkills',
        order: 10,
        render: ({ onClose }) => <SkillsPanel onClose={onClose} />,
      });
    },
  };
}
