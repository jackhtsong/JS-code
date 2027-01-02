import type { AgentCli } from './tools';

export const AGENT_ROLES = ['planner', 'implementer', 'reviewer', 'tester', 'security', 'docs'] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

/** Which CLI and model does this kind of work. An empty model is the CLI's default. */
export interface AgentRoleConfig {
  cli: AgentCli;
  model: string;
}

interface RoleDefinition {
  title: string;
  summary: string;
  /** Gets no permission to change files. */
  readOnly: boolean;
  instructions: string;
}

export const ROLE_DEFINITIONS: Record<AgentRole, RoleDefinition> = {
  planner: {
    title: 'Planner / architect',
    summary: 'designs the approach before any code is written',
    readOnly: true,
    instructions:
      'You plan and design. Read the code that matters, then give a concrete step-by-step plan: the files to change, the risks, and how to check the result. Do not change files.',
  },
  implementer: {
    title: 'Implementer',
    summary: 'writes the code',
    readOnly: false,
    instructions:
      'You implement. Make the smallest change that fully does the task, follow the conventions of the project, and run its checks before you finish.',
  },
  reviewer: {
    title: 'Code reviewer',
    summary: 'reviews changes for bugs',
    readOnly: true,
    instructions:
      'You review code. Look for real bugs, missed cases and broken conventions in the changes. List each finding with its file, line and a way to trigger it, worst first. Do not change files.',
  },
  tester: {
    title: 'Test / QA',
    summary: 'writes and runs tests',
    readOnly: false,
    instructions:
      'You test. Run the existing checks, add tests for the behavior in question, and report exactly what passed and what failed. Do not change product code to make a test pass.',
  },
  security: {
    title: 'Security reviewer',
    summary: 'looks for vulnerabilities',
    readOnly: true,
    instructions:
      'You review security. Look for exploitable problems such as injection, missing checks, leaked secrets and unsafe defaults. Describe how each could be abused and how to fix it. Do not change files.',
  },
  docs: {
    title: 'Documentation',
    summary: 'writes documentation',
    readOnly: false,
    instructions:
      'You document. Write short, plain and accurate documentation, and check every claim against the code. Only change documentation and comments.',
  },
};

export function isAgentRole(value: unknown): value is AgentRole {
  return AGENT_ROLES.includes(value as AgentRole);
}

const CLIS: AgentCli[] = ['claude', 'codex', 'agy'];

export function parseAgentRoles(raw: unknown): Record<AgentRole, AgentRoleConfig> {
  const stored = raw && typeof raw === 'object' ? (raw as Record<string, Partial<AgentRoleConfig> | null>) : {};
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  return Object.fromEntries(
    AGENT_ROLES.map((role) => {
      const item = stored[role];
      const known = item && CLIS.includes(item.cli as AgentCli);
      return [
        role,
        known
          ? { cli: item.cli, model: text(item.model) }
          : { cli: 'claude', model: '' },
      ];
    })
  ) as Record<AgentRole, AgentRoleConfig>;
}

const READ_ONLY_MODE: Record<AgentCli, string> = { claude: 'plan', agy: 'plan', codex: 'read-only' };

export function permissionMode(cli: AgentCli, role: AgentRole | undefined): string | undefined {
  return role && ROLE_DEFINITIONS[role].readOnly ? READ_ONLY_MODE[cli] : undefined;
}

export function rolePrompt(role: AgentRole | undefined, prompt: string): string {
  if (!role) return prompt;
  return `<role>\n${ROLE_DEFINITIONS[role].instructions}\n</role>\n\n${prompt}`;
}
