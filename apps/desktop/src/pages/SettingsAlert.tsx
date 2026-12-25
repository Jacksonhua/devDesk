import { useEffect, useState } from 'react';
import { ArrowRight, ChevronDown, TriangleAlert } from 'lucide-react';

import type { SettingsAlertItem, SettingsAlertView } from './settingsModel';

interface SettingsAlertProps {
  view: SettingsAlertView;
  onLocate: (item: SettingsAlertItem) => void;
}

/** One lightweight summary; extra targets stay behind a compact disclosure. */
export function SettingsAlert({ view, onLocate }: SettingsAlertProps) {
  const [expanded, setExpanded] = useState(false);
  const hasMultiple = view.total > 1;

  useEffect(() => {
    setExpanded(false);
  }, [view.total]);

  function handleSummary() {
    if (hasMultiple) {
      setExpanded((current) => !current);
    } else {
      onLocate(view.top);
    }
  }

  return (
    <section className="settings-alert" aria-label="数据异常提醒">
      <button
        type="button"
        className="settings-alert-summary"
        aria-expanded={hasMultiple ? expanded : undefined}
        onClick={handleSummary}
      >
        <TriangleAlert size={16} strokeWidth={1.8} aria-hidden="true" />
        <span className="settings-alert-count">{view.total} 项数据需要关注</span>
        <span className="settings-alert-title">{view.top.title}</span>
        <span className="settings-alert-action">
          {hasMultiple ? (expanded ? '收起' : '查看位置') : '查看位置'}
          {hasMultiple
            ? <ChevronDown size={14} strokeWidth={1.8} aria-hidden="true" className={expanded ? 'is-open' : ''} />
            : <ArrowRight size={14} strokeWidth={1.8} aria-hidden="true" />}
        </span>
      </button>
      {hasMultiple && expanded && (
        <ul className="settings-alert-locators" aria-label="需要关注的问题">
          {view.items.map((item) => (
            <li key={item.id}>
              <button type="button" onClick={() => onLocate(item)}>
                <span>{item.title}</span>
                <span className="settings-alert-locator-action">
                  定位
                  <ArrowRight size={13} strokeWidth={1.8} aria-hidden="true" />
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
