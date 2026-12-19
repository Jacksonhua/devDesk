import {
  Activity as ActivityIcon,
  Bot,
  FolderKanban,
  GitPullRequest,
  LayoutDashboard,
  Settings2,
  SquareCheckBig,
  type LucideIcon,
} from 'lucide-react';

export type ModuleKey = 'overview' | 'projects' | 'agents' | 'tasks' | 'github' | 'activity' | 'settings';
/** Modules that still render the honest unavailable placeholder; implemented pages are excluded. */
export type PlaceholderKey = Extract<ModuleKey, 'overview' | 'activity' | 'agents'>;

export interface ModuleInfo {
  path: string;
  label: string;
  eyebrow: string;
  description: string;
  icon: LucideIcon;
}

export const MODULES: Record<ModuleKey, ModuleInfo> = {
  overview: {
    path: '/overview',
    label: 'Overview',
    eyebrow: 'WORKSPACE',
    description: '从 Projects、Tasks、Activity 和真实来源聚合个人开发工作状态。',
    icon: LayoutDashboard,
  },
  projects: {
    path: '/projects',
    label: 'Projects',
    eyebrow: 'WORKSPACE',
    description: '管理已确认的本地工作流容器、ProjectPath 与远程仓库关联。',
    icon: FolderKanban,
  },
  tasks: {
    path: '/tasks',
    label: 'Tasks',
    eyebrow: 'WORKSPACE',
    description: '由用户自己维护的个人任务与看板。',
    icon: SquareCheckBig,
  },
  activity: {
    path: '/activity',
    label: 'Activity',
    eyebrow: 'WORKSPACE',
    description: '跨 Project、Agent、Git、GitHub 和 Task 的证据时间线。',
    icon: ActivityIcon,
  },
  agents: {
    path: '/agents',
    label: 'Agents',
    eyebrow: 'CONNECTIONS',
    description: '经过验证的本地 AI Coding 工具及其会话元数据。',
    icon: Bot,
  },
  github: {
    path: '/github',
    label: 'GitHub',
    eyebrow: 'CONNECTIONS',
    description: '只读同步用户明确选择的 GitHub 仓库、PR 与 Issue。',
    icon: GitPullRequest,
  },
  settings: {
    path: '/settings',
    label: 'Settings',
    eyebrow: 'SYSTEM',
    description: '本地数据库健康、数据源状态与工作环境诊断。',
    icon: Settings2,
  },
};

export const NAV_GROUPS: { label: string; keys: ModuleKey[] }[] = [
  { label: '工作台', keys: ['overview', 'projects', 'tasks', 'activity'] },
  { label: '连接', keys: ['agents', 'github'] },
  { label: '系统', keys: ['settings'] },
];
