import { Link } from 'react-router-dom';

import { MODULES, type PlaceholderKey } from '../navigation';
import { PageHeader, StatePanel } from '../ui';

export function ModulePlaceholder({ moduleKey }: { moduleKey: PlaceholderKey }) {
  const module = MODULES[moduleKey];
  return (
    <div className="page-frame">
      <PageHeader
        eyebrow={`${module.eyebrow} / ${module.label.toUpperCase()}`}
        title={`${module.label} 尚未接入`}
        description={module.description}
      />
      <StatePanel
        kind="unavailable"
        title="尚未接入真实数据"
        description="这里不会显示占位统计或虚构数据。"
        action={(
          <Link className="ui-link-button" to={MODULES.settings.path}>
            查看本地诊断
          </Link>
        )}
      />
      <p className="placeholder-note">该区域将在对应的纵向切片中接入。尚未实现的来源不会出现在 Overview、计数或 Needs Attention 中。</p>
    </div>
  );
}
