import { useEffect, useState } from 'react';
import { Moon, Sun } from 'lucide-react';
import { NavLink, Outlet } from 'react-router-dom';

import { MODULES, NAV_GROUPS } from './navigation';
import {
  applyTheme,
  nextTheme,
  persistTheme,
  readStoredTheme,
  type AppTheme,
} from './theme';

export function BrandLockup() {
  return (
    <div className="brand-lockup">
      <span className="brand-mark" aria-hidden="true">D</span>
      <div>
        <div className="brand-name">DevDesk</div>
        <div className="brand-subtitle">本地开发者工作台</div>
      </div>
    </div>
  );
}

export function AppShell() {
  const [theme, setTheme] = useState<AppTheme>(() => readStoredTheme());
  const themeActionLabel = theme === 'dark' ? '切换到浅色主题' : '切换到深色主题';

  useEffect(() => {
    applyTheme(theme);
    persistTheme(theme);
  }, [theme]);

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <BrandLockup />

        <nav className="primary-nav" aria-label="主导航">
          <div className="nav-groups">
            {NAV_GROUPS.map((group) => (
              <div className="nav-group" key={group.label}>
                <span className="nav-group-label">{group.label}</span>
                <div className="nav-items">
                  {group.keys.map((key) => {
                    const module = MODULES[key];
                    const Icon = module.icon;
                    return (
                      <NavLink
                        key={key}
                        to={module.path}
                        end={key !== 'projects' && key !== 'github'}
                        className={({ isActive }) => `nav-link${isActive ? ' is-active' : ''}`}
                      >
                        <Icon size={17} strokeWidth={1.8} aria-hidden="true" />
                        <span>{module.label}</span>
                      </NavLink>
                    );
                  })}
                  {group.label === '系统' && (
                    <button
                      type="button"
                      className="nav-link theme-toggle"
                      aria-label={themeActionLabel}
                      title={themeActionLabel}
                      onClick={() => setTheme((current) => nextTheme(current))}
                    >
                      {theme === 'dark' ? (
                        <Sun size={17} strokeWidth={1.8} aria-hidden="true" />
                      ) : (
                        <Moon size={17} strokeWidth={1.8} aria-hidden="true" />
                      )}
                      <span>{theme === 'dark' ? '浅色模式' : '深色模式'}</span>
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </nav>

        <div className="sidebar-footer">
          <span className="local-mark"><i aria-hidden="true" />LOCAL-FIRST</span>
          <span className="sidebar-version">v0.1.0</span>
        </div>
      </aside>

      <div className="workspace" id="main-content">
        <Outlet />
      </div>
    </div>
  );
}
