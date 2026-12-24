import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  collectArchivedPaperIds,
  getRollingMilestoneProgress,
  selectContinueReadingPaper,
  sortLibraryIndexItems,
  type LibraryIndexItem,
} from '@anti-economic/core';
import { SidebarNav } from './components/SidebarNav.js';
import { ConnectionsPage } from './pages/ConnectionsPage.js';
import { DiscoverPage } from './pages/DiscoverPage.js';
import { LibraryPage } from './pages/LibraryPage.js';
import { OverviewPage } from './pages/OverviewPage.js';
import { ReportsPage } from './pages/ReportsPage.js';
import { SettingsPage } from './pages/SettingsPage.js';
import { WhiteboardPage } from './pages/WhiteboardPage.js';
import { WorkbenchPage } from './pages/WorkbenchPage.js';
import { getDesktopApi } from './services/desktop-api.js';
import type {
  AppBootstrapPayload,
  AppPageProps,
  LibraryFilterMode,
  NavPageId,
} from './types/ipc.js';

export interface AppProps {
  initialPage?: NavPageId;
}

const WORKBENCH_TABS_STORAGE_KEY = 'antiecon.workbench.openTabs.v1';
const MAX_OPEN_TABS = 8;

function readSavedWorkbenchTabs(): string[] {
  try {
    const raw = window.localStorage?.getItem(WORKBENCH_TABS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export const App: React.FC<AppProps> = ({ initialPage = 'overview' }) => {
  const api = getDesktopApi();

  const [bootstrap, setBootstrap] = useState<AppBootstrapPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [activePage, setActivePage] = useState<NavPageId>(initialPage);
  const [hasVisitedWorkbench, setHasVisitedWorkbench] = useState<boolean>(
    initialPage === 'workbench'
  );
  const [hasVisitedWhiteboard, setHasVisitedWhiteboard] = useState<boolean>(
    initialPage === 'whiteboard'
  );
  const [openTabPaperIds, setOpenTabPaperIds] = useState<string[]>(() => readSavedWorkbenchTabs());
  const [selectedPaperId, setSelectedPaperId] = useState<string | null>(null);
  const [libraryFilter, setLibraryFilter] = useState<LibraryFilterMode>('all');

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [sidebarBeforeWorkbench, setSidebarBeforeWorkbench] = useState<boolean | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const activePageRef = useRef<NavPageId>(activePage);
  activePageRef.current = activePage;
  const sidebarCollapsedRef = useRef<boolean>(sidebarCollapsed);
  sidebarCollapsedRef.current = sidebarCollapsed;
  const sidebarBeforeWorkbenchRef = useRef<boolean | null>(sidebarBeforeWorkbench);
  sidebarBeforeWorkbenchRef.current = sidebarBeforeWorkbench;

  const ensurePaperInTabs = useCallback((paperId: string) => {
    setOpenTabPaperIds((prev) => {
      if (prev.includes(paperId)) return prev;
      const next = [...prev, paperId].slice(-MAX_OPEN_TABS);
      try {
        window.localStorage?.setItem(WORKBENCH_TABS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  const handleCloseWorkbenchTab = useCallback((paperId: string) => {
    setOpenTabPaperIds((prev) => {
      const idx = prev.indexOf(paperId);
      if (idx === -1) return prev;
      const next = prev.filter((id) => id !== paperId);
      try {
        window.localStorage?.setItem(WORKBENCH_TABS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      setSelectedPaperId((curr) => {
        if (curr !== paperId) return curr;
        if (next.length === 0) return null;
        return next[Math.min(idx, next.length - 1)] ?? next[0] ?? null;
      });
      return next;
    });
  }, []);

  const loadBootstrap = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await api.bootstrap();
      setBootstrap(data);
      const validIds = new Set(data.papers.map((p) => p.paper_id));
      setOpenTabPaperIds((prev) => {
        const cleaned = prev.filter((id) => validIds.has(id));
        if (cleaned.length > 0) return cleaned;
        const firstId = selectContinueReadingPaper(data.papers)?.paper_id;
        return firstId ? [firstId] : [];
      });
      setSelectedPaperId((prev) => {
        if (prev && validIds.has(prev)) {
          return prev;
        }
        return selectContinueReadingPaper(data.papers)?.paper_id ?? null;
      });
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [api]);

  const refreshState = useCallback(async () => {
    const state = await api.getAppState();
    setBootstrap((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        ...state,
      };
    });
  }, [api]);

  const handlePaperIndexUpdated = useCallback((updatedItem: LibraryIndexItem) => {
    setBootstrap((prev) => {
      if (!prev) return prev;
      const filtered = prev.papers.filter((p) => p.paper_id !== updatedItem.paper_id);
      filtered.push(updatedItem);
      return {
        ...prev,
        papers: sortLibraryIndexItems(filtered),
      };
    });
  }, []);

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap]);

  const handleNavigate = useCallback(
    (
      page: NavPageId,
      options?: { paperId?: string | null; libraryFilter?: LibraryFilterMode }
    ) => {
      if (options?.libraryFilter !== undefined) {
        setLibraryFilter(options.libraryFilter);
      }
      if (options?.paperId !== undefined) {
        setSelectedPaperId(options.paperId);
        if (options.paperId) {
          ensurePaperInTabs(options.paperId);
        }
      }
      if (page === 'workbench') {
        setHasVisitedWorkbench(true);
      } else if (page === 'whiteboard') {
        setHasVisitedWhiteboard(true);
      }
      const prevPage = activePageRef.current;
      if (prevPage !== 'workbench' && page === 'workbench') {
        setSidebarBeforeWorkbench(sidebarCollapsedRef.current);
        setSidebarCollapsed(true);
      } else if (
        prevPage === 'workbench' &&
        page !== 'workbench' &&
        sidebarBeforeWorkbenchRef.current !== null
      ) {
        setSidebarCollapsed(sidebarBeforeWorkbenchRef.current);
        setSidebarBeforeWorkbench(null);
      }
      setActivePage(page);
    },
    []
  );

  const handleOpenPaperInWorkbench = useCallback(
    async (paperId: string) => {
      setSelectedPaperId(paperId);
      ensurePaperInTabs(paperId);
      setHasVisitedWorkbench(true);
      if (activePageRef.current !== 'workbench') {
        setSidebarBeforeWorkbench(sidebarCollapsedRef.current);
        setSidebarCollapsed(true);
      }
      setActivePage('workbench');
      try {
        await api.markPaperOpened(paperId);
        await refreshState();
      } catch {
        // Ignore non-fatal metadata update failure when entering workbench
      }
    },
    [api, refreshState, ensurePaperInTabs]
  );

  const sidebarBadges = useMemo(() => {
    if (!bootstrap) {
      return { milestoneUnlockedCount: 0, unresolvedQuestionsCount: 0 };
    }
    const archivedIds = new Set(collectArchivedPaperIds(bootstrap.rollingReports));
    const milestone = getRollingMilestoneProgress(bootstrap.papers, archivedIds);
    const unresolvedQuestionsCount = bootstrap.papers.reduce(
      (sum, p) => sum + (p.unresolved_questions_count || 0),
      0
    );
    return {
      milestoneUnlockedCount: milestone.nextMilestoneBatchIndex ?? 0,
      unresolvedQuestionsCount,
    };
  }, [bootstrap]);

  if (loading && !bootstrap) {
    return (
      <div
        style={{
          height: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--bg-paper-canvas)',
          color: 'var(--text-secondary)',
        }}
      >
        正在初始化 Anti-economic 本地书库与学术工作台...
      </div>
    );
  }

  if (loadError || !bootstrap) {
    return (
      <div
        style={{
          height: '100vh',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 12,
          background: 'var(--bg-paper-canvas)',
          padding: 24,
        }}
      >
        <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--color-crimson)' }}>
          应用启动初始化失败
        </div>
        <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{loadError}</div>
        <button type="button" className="btn btn-primary" onClick={() => void loadBootstrap()}>
          重试初始化
        </button>
      </div>
    );
  }

  const pageProps: AppPageProps = {
    bootstrap,
    activePage,
    selectedPaperId,
    libraryFilter,
    onNavigate: handleNavigate,
    onOpenPaperInWorkbench: handleOpenPaperInWorkbench,
    onRefreshState: refreshState,
    onPaperIndexUpdated: handlePaperIndexUpdated,
  };

  return (
    <div className="app-shell">
      <header className="mobile-topbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button
            type="button"
            className="sidebar-collapse-btn"
            onClick={() => setMobileMenuOpen(true)}
            aria-label="打开导航菜单"
          >
            ☰
          </button>
          <span style={{ fontWeight: 700, fontSize: 15 }}>Anti-economic</span>
        </div>
        <span className="status-pill indigo">{bootstrap.papers.length} 篇文献</span>
      </header>

      <SidebarNav
        activePage={activePage}
        collapsed={sidebarCollapsed}
        mobileOpen={mobileMenuOpen}
        offlineMode={bootstrap.config.offline_mode}
        customIconDataUrl={bootstrap.customIconDataUrl}
        milestoneUnlockedCount={sidebarBadges.milestoneUnlockedCount}
        unresolvedQuestionsCount={sidebarBadges.unresolvedQuestionsCount}
        onSelectPage={(page) => handleNavigate(page)}
        onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <main
        className={`main-content ${activePage === 'workbench' || activePage === 'whiteboard' ? 'workbench-fullbleed' : ''}`}
      >
        {activePage === 'overview' && <OverviewPage {...pageProps} />}
        {activePage === 'library' && <LibraryPage {...pageProps} />}
        {hasVisitedWorkbench && (
          <div
            style={{ display: activePage === 'workbench' ? 'contents' : 'none' }}
            aria-hidden={activePage !== 'workbench'}
          >
            <WorkbenchPage
              {...pageProps}
              isWorkbenchActive={activePage === 'workbench'}
              openTabPaperIds={openTabPaperIds}
              onCloseTab={handleCloseWorkbenchTab}
            />
          </div>
        )}
        {hasVisitedWhiteboard && (
          <div
            style={{ display: activePage === 'whiteboard' ? 'contents' : 'none' }}
            aria-hidden={activePage !== 'whiteboard'}
          >
            <WhiteboardPage {...pageProps} isActive={activePage === 'whiteboard'} />
          </div>
        )}
        {activePage === 'connections' && <ConnectionsPage {...pageProps} />}
        {activePage === 'discover' && <DiscoverPage {...pageProps} />}
        {activePage === 'reports' && <ReportsPage {...pageProps} />}
        {activePage === 'settings' && <SettingsPage {...pageProps} />}
      </main>
    </div>
  );
};
export default App;
