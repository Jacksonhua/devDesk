import {
  Activity as ActivityIcon,
  Bot,
  CircleCheck,
  CircleCheckBig,
  CircleDot,
  CircleHelp,
  CirclePlus,
  CircleX,
  Folder,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequest,
  RotateCcw,
  Trash2,
  type LucideIcon,
} from 'lucide-react';

import type { ActivityIconName } from './activityPresentation';

const ICONS: Record<ActivityIconName, LucideIcon> = {
  'git-commit': GitCommitHorizontal,
  'git-branch': GitBranch,
  'folder-git': FolderGit2,
  'git-pull-request': GitPullRequest,
  'git-merge': GitMerge,
  'check-circle': CircleCheckBig,
  'circle-plus': CirclePlus,
  'circle-dot': CircleDot,
  'circle-check': CircleCheck,
  'rotate-ccw': RotateCcw,
  trash: Trash2,
  folder: Folder,
  bot: Bot,
  activity: ActivityIcon,
  'circle-help': CircleHelp,
  'circle-x': CircleX,
};

export function ActivityEventIcon({
  icon,
  tone,
  size = 15,
}: {
  icon: ActivityIconName;
  tone: 'indigo' | 'sage' | 'neutral';
  size?: number;
}) {
  const Icon = ICONS[icon];
  return (
    <span className={`activity-event-icon tone-${tone}`} aria-hidden="true">
      <Icon size={size} strokeWidth={1.8} />
    </span>
  );
}
