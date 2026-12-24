import React from 'react';
import type { LibraryFilterMode } from '../types/ipc.js';

export interface ThreeCircleCardsProps {
  total: number;
  read: number;
  unread: number;
  onSelectFilter: (filter: LibraryFilterMode) => void;
}

export const ThreeCircleCards: React.FC<ThreeCircleCardsProps> = ({
  total,
  read,
  unread,
  onSelectFilter,
}) => {
  return (
    <section className="paper-card three-circles-card" aria-label="文献三圆计数卡">
      <div className="card-section-label">
        <span>文献三圆总览</span>
        <span>点击跳转筛选</span>
      </div>

      <div className="three-circles-row">
        <button
          type="button"
          className="circle-stat-btn total"
          data-testid="circle-filter-all"
          aria-label={`总篇数 ${total} 篇，点击查看全部文献`}
          onClick={() => onSelectFilter('all')}
        >
          <span className="circle-stat-count">{total}</span>
          <span className="circle-stat-label">总篇数</span>
          <span className="circle-stat-hint">全部目录</span>
        </button>

        <button
          type="button"
          className="circle-stat-btn read"
          data-testid="circle-filter-read"
          aria-label={`已读 ${read} 篇，点击查看已读文献`}
          onClick={() => onSelectFilter('read')}
        >
          <span className="circle-stat-count">{read}</span>
          <span className="circle-stat-label">已读</span>
          <span className="circle-stat-hint">≥4栏且含2核心</span>
        </button>

        <button
          type="button"
          className="circle-stat-btn unread"
          data-testid="circle-filter-unread"
          aria-label={`未读 ${unread} 篇，点击查看未读文献`}
          onClick={() => onSelectFilter('unread')}
        >
          <span className="circle-stat-count">{unread}</span>
          <span className="circle-stat-label">未读</span>
          <span className="circle-stat-hint">待精读</span>
        </button>
      </div>
    </section>
  );
};
