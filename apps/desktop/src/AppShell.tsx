import { NavLink, Outlet } from 'react-router-dom';

import desktopPackage from '../package.json';
import devdeskMarkUrl from './assets/devdesk-mark.svg';
import { MODULES, NAV_GROUPS } from './navigation';

export function BrandLockup() {
  return (
    <div className="brand-lockup">
      <img className="brand-mark" src={devdeskMarkUrl} alt="" aria-hidden="true" />
      <div>
        <div className="brand-name">DevDesk</div>
        <div className="brand-subtitle">本地开发者工作台</div>
      </div>
    </div>
  );
}

export function AppShell() {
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
                </div>
              </div>
            ))}
          </div>
        </nav>

        <div className="sidebar-footer">
          <span className="local-mark"><i aria-hidden="true" />LOCAL-FIRST</span>
          <span className="sidebar-version">v{desktopPackage.version}</span>
        </div>
      </aside>

      <div className="workspace" id="main-content">
        <Outlet />
      </div>
    </div>
  );
}
