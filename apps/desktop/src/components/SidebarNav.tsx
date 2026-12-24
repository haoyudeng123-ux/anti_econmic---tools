import React from 'react';
import type { NavPageId } from '../types/ipc.js';

export interface SidebarNavProps {
  activePage: NavPageId;
  collapsed: boolean;
  mobileOpen: boolean;
  offlineMode: boolean;
  customIconDataUrl: string | null;
  milestoneUnlockedCount: number;
  unresolvedQuestionsCount: number;
  onSelectPage: (page: NavPageId) => void;
  onToggleCollapse: () => void;
  onCloseMobile: () => void;
}

interface NavItemDef {
  id: NavPageId;
  label: string;
  shortIcon: string;
}

const NAV_ITEMS: readonly NavItemDef[] = [
  { id: 'overview', label: '概览', shortIcon: '◎' },
  { id: 'library', label: '文献库', shortIcon: '▤' },
  { id: 'workbench', label: '精读工作台', shortIcon: '◫' },
  { id: 'whiteboard', label: '白板', shortIcon: '✎' },
  { id: 'connections', label: '知识连线(笔记)', shortIcon: '◈' },
  { id: 'discover', label: '发现推荐', shortIcon: '✦' },
  { id: 'reports', label: '成长报告(通知)', shortIcon: '◔' },
  { id: 'settings', label: '设置', shortIcon: '⚙' },
];

export const SidebarNav: React.FC<SidebarNavProps> = ({
  activePage,
  collapsed,
  mobileOpen,
  offlineMode,
  customIconDataUrl,
  milestoneUnlockedCount,
  unresolvedQuestionsCount,
  onSelectPage,
  onToggleCollapse,
  onCloseMobile,
}) => {
  return (
    <>
      <div
        className={`sidebar-backdrop ${mobileOpen ? 'mobile-open' : ''}`}
        onClick={onCloseMobile}
        aria-hidden="true"
      />
      <aside
        className={`sidebar ${collapsed ? 'collapsed' : ''} ${mobileOpen ? 'mobile-open' : ''}`}
        aria-label="主导航栏"
      >
        <div className="sidebar-brand">
          <div className="brand-mark-wrap">
            <span className="econ-logo-badge" title="Anti-economic">
              {customIconDataUrl ? (
                <img src={customIconDataUrl} alt="econ icon" className="econ-logo-img" />
              ) : (
                <span className="econ-logo-text">econ</span>
              )}
            </span>
            {!collapsed && (
              <div className="brand-titles">
                <span className="brand-name">Anti-economic</span>
                <span className="brand-sub">学术精读工作台</span>
              </div>
            )}
          </div>
          <button
            type="button"
            className="sidebar-collapse-btn"
            onClick={onToggleCollapse}
            title={collapsed ? '展开导航栏' : '折叠导航栏'}
            aria-label={collapsed ? '展开导航栏' : '折叠导航栏'}
          >
            {collapsed ? '›' : '‹'}
          </button>
        </div>

        <nav className="sidebar-nav-list">
          {NAV_ITEMS.map((item) => {
            const isActive = activePage === item.id;
            let badgeText: string | null = null;
            if (item.id === 'discover' && milestoneUnlockedCount > 0) {
              badgeText = `第${milestoneUnlockedCount}期`;
            } else if (item.id === 'connections' && unresolvedQuestionsCount > 0) {
              badgeText = `${unresolvedQuestionsCount}?`;
            }

            return (
              <button
                key={item.id}
                type="button"
                className={`sidebar-nav-item ${isActive ? 'active' : ''}`}
                data-testid={`nav-${item.id}`}
                aria-current={isActive ? 'page' : undefined}
                title={collapsed ? item.label : undefined}
                onClick={() => {
                  onSelectPage(item.id);
                  onCloseMobile();
                }}
              >
                <span className="sidebar-nav-icon" aria-hidden="true">
                  {item.shortIcon}
                </span>
                {!collapsed && <span>{item.label}</span>}
                {!collapsed && badgeText && (
                  <span className="sidebar-nav-badge">{badgeText}</span>
                )}
              </button>
            );
          })}
        </nav>

        {!collapsed && (
          <div className="sidebar-footer">
            <span className={`status-pill ${offlineMode ? 'amber' : 'sage'}`}>
              {offlineMode ? '● 离线阅读模式' : '● 本地同步就绪'}
            </span>
            <span>一文一目录 · 隐私隔离</span>
          </div>
        )}
      </aside>
    </>
  );
};
