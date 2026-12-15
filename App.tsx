import React, { useState, useMemo, useEffect, useRef, useCallback, Suspense, lazy } from 'react';
import {
  Role,
  Task,
  TaskStatus,
  Urgency,
  User,
  DepartmentDef,
  Announcement,
  UNASSIGNED_DEPT_ID,
  Report,
  TaskTimelineEntry,
  FinanceRecord,
  Suggestion,
  SuggestionStatus,
  SuggestionComment,
  hasPermission,
  MenuItemId,
  DEFAULT_MENU_GROUPS,
  MENU_LABELS,
  MenuGroup,
} from './types';
import { CreateTaskModal } from './components/CreateTaskModal';
import { Badge } from './components/Badge';
import { TaskCard } from './components/TaskCard';
import { LoginPage } from './components/LoginPage';
import { SetupPage } from './components/SetupPage';
import { UserModal } from './components/UserModal';
import { ChangePasswordModal } from './components/ChangePasswordModal';
import { api, request, getAuthToken } from './services/api';
import { NotificationToast, Notification } from './components/NotificationToast';
import { ToastProvider, useToast } from './components/Toast';
import { WebSocketClient, WebSocketMessage } from './utils/websocketClient';
import { GlobalDialogs } from './components/GlobalDialogs';
import { ErrorBoundary } from './components/ErrorBoundary';
import {
  normalizeTaskStatus,
  normalizeUrgency,
  urgencyRank,
  isTaskOverdue,
  taskCompletedAt,
  startOfWeek,
} from './utils/taskStatus';
import { showToast, showSuccess, showError, showWarning, showConfirm } from './utils/dialogService';
import {
  ScheduleRequest,
  getReviewScope,
  pickPendingSchedules,
  isStaleResponse,
  countPendingTotal,
} from './components/leave/leaveModel';
import { PunchFixReviewItem, canSeePunchReview } from './components/attendance/punchFixModel';
import { withSlowGuard } from './components/attendance/slowGuard';

// 動態載入大型組件 - 程式碼分割優化
import { FloatingChatButton } from './components/FloatingChatButton';
import { FloatingChatList } from './components/FloatingChatList';
import { MiniChatWindow } from './components/MiniChatWindow';
const SubordinateView = lazy(() =>
  import('./components/SubordinateView').then((m) => ({ default: m.SubordinateView }))
);
const SubordinateRoutineView = lazy(() =>
  import('./components/SubordinateRoutineView').then((m) => ({ default: m.SubordinateRoutineView }))
);
const PersonnelView = lazy(() =>
  import('./components/PersonnelView').then((m) => ({ default: m.PersonnelView }))
);
const BulletinView = lazy(() =>
  import('./components/BulletinView').then((m) => ({ default: m.BulletinView }))
);
const ReportView = lazy(() =>
  import('./components/ReportView').then((m) => ({ default: m.ReportView }))
);
const FinanceView = lazy(() =>
  import('./components/FinanceView').then((m) => ({ default: m.FinanceView }))
);
const ForumView = lazy(() =>
  import('./components/ForumView').then((m) => ({ default: m.ForumView }))
);
const ChatSystem = lazy(() =>
  import('./components/ChatSystem').then((m) => ({ default: m.ChatSystem }))
);
const MemoView = lazy(() => import('./components/MemoView').then((m) => ({ default: m.MemoView })));
const CalendarView = lazy(() =>
  import('./components/CalendarView').then((m) => ({ default: m.CalendarView }))
);
const SystemSettingsView = lazy(() =>
  import('./components/SystemSettingsView').then((m) => ({ default: m.SystemSettingsView }))
);
const DashboardView = lazy(() =>
  import('./components/DashboardView').then((m) => ({ default: m.DashboardView }))
);
const PerformanceView = lazy(() =>
  import('./components/PerformanceView').then((m) => ({ default: m.PerformanceView }))
);
const SOPView = lazy(() => import('./components/SOPView').then((m) => ({ default: m.SOPView })));
const KOLManagementView = lazy(() =>
  import('./components/KOLManagementView').then((m) => ({ default: m.KOLManagementView }))
);
const LeaveManagementView = lazy(() =>
  import('./components/LeaveManagementView').then((m) => ({ default: m.LeaveManagementView }))
);
const DepartmentDataView = lazy(() =>
  import('./components/DepartmentDataView').then((m) => ({ default: m.DepartmentDataView }))
);
const AIAssistantView = lazy(() =>
  import('./components/AIAssistantView').then((m) => ({ default: m.default }))
);
const BackupMonitorView = lazy(() =>
  import('./components/BackupMonitorView').then((m) => ({ default: m.BackupMonitorView }))
);
const CentralDashboardView = lazy(() =>
  import('./components/CentralDashboardView').then((m) => ({ default: m.CentralDashboardView }))
);

// 載入中骨架屏組件
const PageSkeleton = () => (
  <div className="space-y-4">
    <div className="h-8 animate-shimmer rounded-lg w-1/3"></div>
    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
      <div className="h-32 animate-shimmer rounded-xl"></div>
      <div className="h-32 animate-shimmer rounded-xl"></div>
      <div className="h-32 animate-shimmer rounded-xl"></div>
    </div>
    <div className="h-64 animate-shimmer rounded-xl"></div>
  </div>
);

function AppContent() {
  const toast = useToast();
  const isCentralMode = (import.meta as any).env?.VITE_INSTANCE_MODE === 'central';
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSetupMode, setIsSetupMode] = useState(false);
  const [isProcessingSetup, setIsProcessingSetup] = useState(false);

  // Data States
  const [users, setUsers] = useState<User[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [departments, setDepartments] = useState<DepartmentDef[]>([]);
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [reports, setReports] = useState<Report[]>([]);
  const [financeRecords, setFinanceRecords] = useState<FinanceRecord[]>([]);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [leaves, setLeaves] = useState<any[]>([]);
  // 待審排休（只存 PENDING；假表頁抓完清單後回寫，側欄徽章與 tab-review 共用）
  const [pendingSchedules, setPendingSchedules] = useState<ScheduleRequest[]>([]);
  // 每次更新待審（回前景、60 秒）就 +1，讓假表頁決定要不要重抓自己的清單
  const [refreshTick, setRefreshTick] = useState(0);
  // 排休推播訊號：收到 SCHEDULE_* 就 +1，假表頁據此無條件重抓
  const [scheduleSignal, setScheduleSignal] = useState(0);
  const scheduleSignalTimerRef = useRef<number | null>(null);
  const punchFixTimerRef = useRef<number | null>(null);
  // 等我確認的補登申請（伺服器已依權限過濾；只有主管、經理、老闆會抓）
  const [pendingPunchFixes, setPendingPunchFixes] = useState<PunchFixReviewItem[]>([]);
  const punchFetchSeqRef = useRef(0);
  const punchReviewerRef = useRef(false);
  // 從今日總覽點「N 筆補登等你確認」：每次 +1，假表頁據此切到待我審核
  const [openReviewSignal, setOpenReviewSignal] = useState(0);
  // 請假 WS 事件的重抓去抖（批次批准會連發很多 LEAVE_UPDATED）；本人動作後的直接重抓不經這裡
  const leaveRefreshTimerRef = useRef<number | null>(null);
  const [backendVersion, setBackendVersion] = useState<string>('載入中...');

  // WebSocket Client
  const wsClientRef = useRef<WebSocketClient | null>(null);

  // 目前登入者 id：非同步回應回來時用來丟棄「換人／登出之後才到」的過期資料
  const currentUserIdRef = useRef<string | null>(null);

  // UI States
  const [isCreateModalOpen, setCreateModalOpen] = useState(false);
  const [isUserModalOpen, setUserModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [editingTask, setEditingTask] = useState<Task | null>(null);

  const [currentPage, setCurrentPage] = useState<MenuItemId>(
    isCentralMode ? 'central-dashboard' : 'dashboard'
  );
  const [boardTab, setBoardTab] = useState<'my_tasks' | 'available' | 'all' | 'archived'>('all');
  const [selectedTaskCategory, setSelectedTaskCategory] = useState<string | null>(null);
  // 任務看板：篩選、排序與快速篩選（統計列 chip）
  const [taskFilterAssignee, setTaskFilterAssignee] = useState<string>('ALL');
  const [taskFilterDept, setTaskFilterDept] = useState<string>('ALL');
  const [taskFilterUrgency, setTaskFilterUrgency] = useState<string>('ALL');
  const [taskSort, setTaskSort] = useState<'deadline' | 'created' | 'urgency'>('deadline');
  const [taskQuickFilter, setTaskQuickFilter] = useState<
    'overdue' | 'in_progress' | 'done_week' | null
  >(null);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [teamViewTab, setTeamViewTab] = useState<'tasks' | 'routines'>('tasks');
  const [isCalendarExpanded, setIsCalendarExpanded] = useState(false);

  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [isNotificationMenuOpen, setIsNotificationMenuOpen] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchStartDate, setSearchStartDate] = useState('');
  const [searchEndDate, setSearchEndDate] = useState('');
  const [isSearchFilterOpen, setIsSearchFilterOpen] = useState(false);

  const [menuGroups, setMenuGroups] = useState<MenuGroup[]>(DEFAULT_MENU_GROUPS);
  const [unreadChatCount, setUnreadChatCount] = useState(0);
  const [isChangePasswordOpen, setChangePasswordOpen] = useState(false);

  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [hasShownInitialNotifications, setHasShownInitialNotifications] = useState(false);

  // 懸浮聊天狀態
  const [isFloatingChatOpen, setIsFloatingChatOpen] = useState(false);
  const [chatChannels, setChatChannels] = useState<any[]>([]);
  const [openChatWindows, setOpenChatWindows] = useState<
    Array<{
      userId: string;
      userName: string;
      channelId: string | null;
      isMinimized: boolean;
    }>
  >([]);

  const taskListRef = useRef<HTMLDivElement>(null);

  const loadData = async (skipUserRestore = false) => {
    setIsLoading(true);
    try {
      // First check if setup is needed
      const setupStatus = await api.auth.checkSetup();
      if (setupStatus.needsSetup) {
        setIsSetupMode(true);
        setIsLoading(false);
        return;
      }

      // Try to restore login session from token (only on initial load)
      if (!skipUserRestore) {
        const token = localStorage.getItem('auth_token');
        if (token) {
          try {
            // Decode token to get user ID
            const payload = JSON.parse(atob(token.split('.')[1]));
            console.log('[App] Restoring session for user:', payload.id);

            // Fetch current user by ID (works for all roles including EMPLOYEE)
            const currentUserData = await api.users.getById(payload.id);

            if (currentUserData) {
              console.log('[App] Session restored:', currentUserData.name);
              setCurrentUser(currentUserData);
            } else {
              console.warn('[App] User not found in database, clearing token');
              localStorage.removeItem('auth_token');
            }
          } catch (error) {
            // Only clear token if it's a 401 (unauthorized)
            if (error instanceof Error && error.message.includes('401')) {
              console.error('[App] Token invalid (401), clearing');
              localStorage.removeItem('auth_token');
            } else {
              // For other errors (network, etc), keep token and try again later
              console.warn('[App] Failed to restore session, but keeping token:', error);
            }
          }
        }
      }

      // If setup is complete, load all data
      // Use Promise.allSettled to allow partial failures
      const results = await Promise.allSettled([
        api.users.getAll(),
        api.departments.getAll(),
        api.tasks.getAll(),
        api.announcements.getAll(),
        api.finance.getAll(),
        api.forum.getAll(),
        api.leaves.getAll(),
        api.system.getSettings(),
        fetch('/api/version').then((r) => r.json()),
      ]);

      // Extract successful results - 確保所有值都是陣列
      if (results[0].status === 'fulfilled')
        setUsers(Array.isArray(results[0].value) ? results[0].value : []);
      if (results[1].status === 'fulfilled')
        setDepartments(Array.isArray(results[1].value) ? results[1].value : []);
      if (results[2].status === 'fulfilled')
        setTasks(Array.isArray(results[2].value) ? results[2].value : []);
      if (results[3].status === 'fulfilled')
        setAnnouncements(Array.isArray(results[3].value) ? results[3].value : []);
      if (results[4].status === 'fulfilled')
        setFinanceRecords(Array.isArray(results[4].value) ? results[4].value : []);
      if (results[5].status === 'fulfilled')
        setSuggestions(Array.isArray(results[5].value) ? results[5].value : []);
      if (results[6].status === 'fulfilled')
        setLeaves(Array.isArray(results[6].value) ? results[6].value : []);
      if (results[7].status === 'fulfilled' && results[7].value.menuGroups) {
        setMenuGroups(results[7].value.menuGroups);
      }
      if (results[8].status === 'fulfilled') {
        setBackendVersion(results[8].value.version || '未知');
      }
    } catch (err) {
      console.error('Failed to load initial data', err);
    } finally {
      setIsLoading(false);
    }
  };

  // 只重抓假單（不顯示整頁載入畫面）；失敗保留舊清單
  const refreshLeaves = async (silent = false) => {
    const requestedBy = currentUserIdRef.current;
    try {
      const latest = await api.leaves.getAll();
      // 回應回來時使用者已換人或已登出：丟棄，避免舊帳號的假單蓋掉新帳號的畫面
      if (!requestedBy || currentUserIdRef.current !== requestedBy) return;
      setLeaves(Array.isArray(latest) ? latest : []);
    } catch (error) {
      console.error('更新假單資料失敗:', error);
      if (!silent) showError('更新假單資料失敗，顯示的可能不是最新資料');
    }
  };

  // 假表頁回寫排休清單：App 自己過濾出待審，不再觸發重抓
  const handleSchedulesChanged = useCallback((list: ScheduleRequest[], requestedBy?: string) => {
    // 發出請求的人已登出或換人：丟棄，不寫進 App
    if (requestedBy && isStaleResponse(requestedBy, currentUserIdRef.current)) return;
    setPendingSchedules(pickPendingSchedules(list));
  }, []);

  // 只重抓待審排休；失敗保留舊值（不當成 0 筆）
  const refreshPendingSchedules = async () => {
    const requestedBy = currentUserIdRef.current;
    try {
      const list = await api.schedules.getAll();
      if (!requestedBy || currentUserIdRef.current !== requestedBy) return;
      handleSchedulesChanged(list);
    } catch (error) {
      console.error('更新待審排休失敗:', error);
    }
  };

  punchReviewerRef.current = canSeePunchReview(currentUser?.role);

  // 只重抓等我確認的補登；失敗保留舊值（不當成 0 筆），也不影響請假與排休
  // 回傳這次抓到的清單（失敗、逾時、帳號已換回 null），讓主管確認／退回斷線後能判斷「其實已處理」
  const refreshPendingPunchFixes = async (): Promise<PunchFixReviewItem[] | null> => {
    if (!punchReviewerRef.current) return null;
    const requestedBy = currentUserIdRef.current;
    const seq = ++punchFetchSeqRef.current;
    try {
      const list = await withSlowGuard(api.attendance.fixes.review('pending'));
      // 帳號換了：丟棄這份回應
      if (!requestedBy || currentUserIdRef.current !== requestedBy) return null;
      const clean = Array.isArray(list) ? list : [];
      // 已有更新的請求：不蓋掉較新的資料，但這份結果仍交給呼叫端判斷
      if (seq === punchFetchSeqRef.current) setPendingPunchFixes(clean);
      return clean;
    } catch (error) {
      console.error('更新待確認補登失敗:', error);
      return null;
    }
  };

  // 換人或登出：清掉上一個人的補登清單
  useEffect(() => {
    punchFetchSeqRef.current++;
    setPendingPunchFixes([]);
  }, [currentUser?.id]);

  // 離開假表頁就收掉「切到待我審核」的訊號，下次從側欄進來才不會被硬切分頁
  useEffect(() => {
    if (currentPage !== 'leaves') setOpenReviewSignal(0);
  }, [currentPage]);

  // 側欄待審數的更新時機：登入後、回到前景、審核者每 60 秒（頁面可見時）。全 App 只有這一個計時器
  const reviewerUserId =
    currentUser && getReviewScope(currentUser) !== 'NONE' ? currentUser.id : null;
  useEffect(() => {
    if (!reviewerUserId) return;
    const tick = () => {
      refreshLeaves(true);
      refreshPendingSchedules().then(() => setRefreshTick((t) => t + 1));
      void refreshPendingPunchFixes();
    };
    tick();
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') tick();
    }, 60000);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reviewerUserId]);

  const pendingReviewTotal = currentUser
    ? countPendingTotal(leaves, pendingSchedules, currentUser) +
      (canSeePunchReview(currentUser.role) ? pendingPunchFixes.length : 0)
    : 0;

  useEffect(() => {
    loadData();
  }, []);

  useEffect(() => {
    currentUserIdRef.current = currentUser ? currentUser.id : null;
  }, [currentUser]);

  // WebSocket 即時更新監聽
  useEffect(() => {
    if (!currentUser) return;

    // 初始化 WebSocket 連接
    // 使用 Cloudflare Tunnel 提供有效的 HTTPS/WSS
    const wsUrl =
      import.meta.env.VITE_WS_URL ||
      `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws`;
    console.log('[WebSocket] 連接到:', wsUrl);
    // 連線（含每次重連）時由 client 用 getAuthToken 送 AUTH，否則伺服器不會推播給這個連線
    const wsClient = new WebSocketClient(wsUrl, getAuthToken);
    wsClientRef.current = wsClient;

    // 添加訊息處理器
    const handleMessage = async (msg: WebSocketMessage) => {
      console.log('[WebSocket] 收到事件:', msg.type);

      // 人員管理事件
      if (
        msg.type === 'USER_CREATED' ||
        msg.type === 'USER_UPDATED' ||
        msg.type === 'USER_DELETED'
      ) {
        try {
          const updatedUsers = await api.users.getAll();
          setUsers(Array.isArray(updatedUsers) ? updatedUsers : []);
          toast.success('人員資料已更新');
        } catch (error) {
          console.error('更新人員資料失敗:', error);
        }
      }

      // 任務管理事件
      if (
        msg.type === 'TASK_CREATED' ||
        msg.type === 'TASK_UPDATED' ||
        msg.type === 'TASK_DELETED'
      ) {
        try {
          const updatedTasks = await api.tasks.getAll();
          setTasks(Array.isArray(updatedTasks) ? updatedTasks : []);
          toast.success('任務資料已更新');
        } catch (error) {
          console.error('更新任務資料失敗:', error);
        }
      }

      // 財務管理事件
      if (
        msg.type === 'FINANCE_CREATED' ||
        msg.type === 'FINANCE_UPDATED' ||
        msg.type === 'FINANCE_DELETED'
      ) {
        try {
          const updatedFinance = await api.finance.getAll();
          setFinanceRecords(Array.isArray(updatedFinance) ? updatedFinance : []);
          toast.success('財務資料已更新');
        } catch (error) {
          console.error('更新財務資料失敗:', error);
        }
      }

      // 部門管理事件
      if (
        msg.type === 'DEPARTMENT_CREATED' ||
        msg.type === 'DEPARTMENT_UPDATED' ||
        msg.type === 'DEPARTMENT_DELETED'
      ) {
        try {
          const updatedDepts = await api.departments.getAll();
          setDepartments(Array.isArray(updatedDepts) ? updatedDepts : []);
          toast.success('部門資料已更新');
        } catch (error) {
          console.error('更新部門資料失敗:', error);
        }
      }

      // 公告系統事件
      if (
        msg.type === 'ANNOUNCEMENT_CREATED' ||
        msg.type === 'ANNOUNCEMENT_UPDATED' ||
        msg.type === 'ANNOUNCEMENT_DELETED'
      ) {
        try {
          const updatedAnnouncements = await api.announcements.getAll();
          setAnnouncements(Array.isArray(updatedAnnouncements) ? updatedAnnouncements : []);
          toast.success('公告資料已更新');
        } catch (error) {
          console.error('更新公告資料失敗:', error);
        }
      }

      // 報表系統事件
      if (
        msg.type === 'REPORT_CREATED' ||
        msg.type === 'REPORT_UPDATED' ||
        msg.type === 'REPORT_DELETED'
      ) {
        try {
          const updatedReports = await api.reports.getAll();
          setReports(Array.isArray(updatedReports) ? updatedReports : []);
          toast.success('報表資料已更新');
        } catch (error) {
          console.error('更新報表資料失敗:', error);
        }
      }

      // 工作日誌系統事件
      if (
        msg.type === 'work_log_created' ||
        msg.type === 'work_log_updated' ||
        msg.type === 'work_log_deleted'
      ) {
        window.dispatchEvent(new CustomEvent('worklog-updated'));
      }

      // 請假事件：靜默重抓，不跳訊息
      if (
        msg.type === 'LEAVE_CREATED' ||
        msg.type === 'LEAVE_UPDATED' ||
        msg.type === 'LEAVE_DELETED'
      ) {
        if (leaveRefreshTimerRef.current !== null)
          window.clearTimeout(leaveRefreshTimerRef.current);
        leaveRefreshTimerRef.current = window.setTimeout(() => {
          leaveRefreshTimerRef.current = null;
          refreshLeaves(true);
        }, 500);
      }

      // 排休事件：500ms 尾端去抖後，審核者重抓待審、所有人通知假表頁重抓
      if (
        msg.type === 'SCHEDULE_CREATED' ||
        msg.type === 'SCHEDULE_UPDATED' ||
        msg.type === 'SCHEDULE_DELETED'
      ) {
        if (scheduleSignalTimerRef.current !== null) {
          window.clearTimeout(scheduleSignalTimerRef.current);
        }
        scheduleSignalTimerRef.current = window.setTimeout(() => {
          scheduleSignalTimerRef.current = null;
          if (reviewerUserId) refreshPendingSchedules();
          setScheduleSignal((n) => n + 1);
        }, 500);
      }

      // 補登申請事件：500ms 尾端去抖後通知打卡卡片重抓（只送編號與狀態，不含內容）
      if (msg.type === 'ATTENDANCE_FIX_UPDATED') {
        if (punchFixTimerRef.current !== null) window.clearTimeout(punchFixTimerRef.current);
        punchFixTimerRef.current = window.setTimeout(() => {
          punchFixTimerRef.current = null;
          window.dispatchEvent(new Event('punch-fix-updated'));
          void refreshPendingPunchFixes();
        }, 500);
      }

      // 建議系統事件
      if (
        msg.type === 'SUGGESTION_CREATED' ||
        msg.type === 'SUGGESTION_UPDATED' ||
        msg.type === 'SUGGESTION_DELETED'
      ) {
        try {
          const updatedSuggestions = await api.forum.getAll();
          setSuggestions(Array.isArray(updatedSuggestions) ? updatedSuggestions : []);
          toast.success('建議資料已更新');
        } catch (error) {
          console.error('更新建議資料失敗:', error);
        }
      }
    };

    wsClient.onMessage(handleMessage);
    wsClient.connect();

    // 清理函數
    return () => {
      if (scheduleSignalTimerRef.current !== null) {
        window.clearTimeout(scheduleSignalTimerRef.current);
        scheduleSignalTimerRef.current = null;
      }
      if (punchFixTimerRef.current !== null) {
        window.clearTimeout(punchFixTimerRef.current);
        punchFixTimerRef.current = null;
      }
      if (leaveRefreshTimerRef.current !== null) {
        window.clearTimeout(leaveRefreshTimerRef.current);
        leaveRefreshTimerRef.current = null;
      }
      if (wsClientRef.current) {
        wsClientRef.current.disconnect();
        wsClientRef.current = null;
      }
    };
  }, [currentUser]);

  useEffect(() => {
    if (currentUser) {
      const fetchChatCount = async () => {
        // Optimization: Skip polling if tab is hidden
        if (document.hidden) return;

        try {
          const channels = await api.chat.getChannels(currentUser.id);
          const channelArray = Array.isArray(channels) ? channels : [];
          const total = channelArray.reduce((acc, ch) => acc + (ch.unreadCount || 0), 0);
          setUnreadChatCount(total);
          setChatChannels(channelArray);
        } catch (error) {
          console.error('Failed to fetch chat count', error);
          setUnreadChatCount(0);
          setChatChannels([]);
        }
      };
      fetchChatCount();
      // Optimization: Increase interval to 15s
      const interval = setInterval(fetchChatCount, 15000);
      return () => clearInterval(interval);
    }
  }, [currentUser]);

  // 檢查任務通知
  useEffect(() => {
    if (!currentUser || !tasks.length || hasShownInitialNotifications) return;

    const newNotifications: Notification[] = [];

    // 檢查指派給當前用戶的任務
    const assignedTasks = tasks.filter(
      (t) =>
        !t.isArchived && t.status === TaskStatus.ASSIGNED && t.assignedToUserId === currentUser.id
    );

    if (assignedTasks.length > 0) {
      newNotifications.push({
        id: 'assigned-' + Date.now(),
        type: 'assigned',
        title: `您有 ${assignedTasks.length} 個任務待接取`,
        message:
          assignedTasks.length === 1
            ? `任務「${assignedTasks[0].title}」已指派給您`
            : `包含：${assignedTasks
                .slice(0, 2)
                .map((t) => t.title)
                .join('、')}${assignedTasks.length > 2 ? '...' : ''}`,
        onClick: () => {
          setCurrentPage('tasks');
          setBoardTab('available');
        },
      });
    }

    // 檢查公開的可接取任務（排除已指定特定人員的任務）
    const openTasks = tasks.filter(
      (t) => !t.isArchived && t.status === TaskStatus.OPEN && !t.assignedToUserId // 只通知真正公開的任務，不包含已指定人員的任務
    );

    if (openTasks.length > 0) {
      newNotifications.push({
        id: 'available-' + Date.now(),
        type: 'available',
        title: `有 ${openTasks.length} 個公開任務可接取`,
        message:
          openTasks.length === 1
            ? `任務「${openTasks[0].title}」等待認領`
            : `包含：${openTasks
                .slice(0, 2)
                .map((t) => t.title)
                .join('、')}${openTasks.length > 2 ? '...' : ''}`,
        onClick: () => {
          setCurrentPage('tasks');
          setBoardTab('available');
        },
      });
    }

    if (newNotifications.length > 0) {
      setNotifications(newNotifications);
      setHasShownInitialNotifications(true);

      // 10秒後自動清除通知
      setTimeout(() => {
        setNotifications([]);
      }, 10000);
    }
  }, [currentUser, tasks, hasShownInitialNotifications]);

  const dismissNotification = (id: string) => {
    setNotifications((prev) => prev.filter((n) => n.id !== id));
  };

  const addNotification = (notification: Omit<Notification, 'id'>) => {
    const newNotification = { ...notification, id: Date.now().toString() };
    setNotifications((prev) => [...prev, newNotification]);
    setTimeout(() => {
      setNotifications((prev) => prev.filter((n) => n.id !== newNotification.id));
    }, 8000);
  };

  const handleSetupComplete = async (adminData: any) => {
    setIsProcessingSetup(true);
    try {
      const user = await api.auth.setup(adminData);
      setUsers([user]);
      setCurrentUser(user);
      setIsSetupMode(false);
      setCurrentPage(isCentralMode ? 'central-dashboard' : 'dashboard');
    } catch (err) {
      showError('初始化失敗');
    } finally {
      setIsProcessingSetup(false);
    }
  };

  const handleLogin = async (user: User) => {
    currentUserIdRef.current = user.id;
    setCurrentUser(user);
    setCurrentPage(isCentralMode ? 'central-dashboard' : 'dashboard');

    // Load all data after login
    try {
      const results = await Promise.allSettled([
        api.users.getAll(),
        api.departments.getAll(),
        api.tasks.getAll(),
        api.announcements.getAll(),
        api.finance.getAll(),
        api.forum.getAll(),
        api.system.getSettings(),
        api.leaves.getAll(),
      ]);

      if (results[0].status === 'fulfilled') setUsers(results[0].value);
      if (results[1].status === 'fulfilled') setDepartments(results[1].value);
      if (results[2].status === 'fulfilled') setTasks(results[2].value);
      if (results[3].status === 'fulfilled') setAnnouncements(results[3].value);
      if (results[4].status === 'fulfilled') setFinanceRecords(results[4].value);
      if (results[5].status === 'fulfilled') setSuggestions(results[5].value);
      if (results[6].status === 'fulfilled' && results[6].value.menuGroups) {
        setMenuGroups(results[6].value.menuGroups);
      }
      // 回應回來時已登出或換人：不要把這個人的假單塞進別人的畫面
      if (currentUserIdRef.current === user.id) {
        setLeaves(
          results[7].status === 'fulfilled' && Array.isArray(results[7].value)
            ? results[7].value
            : []
        );
      }
    } catch (err) {
      console.error('Failed to load data after login', err);
    }
  };

  const handleLogout = () => {
    api.auth.logout(); // 清除 token
    currentUserIdRef.current = null;
    setCurrentUser(null); // WebSocket effect 的清理會關閉連線，下次登入再重連＋AUTH
    setLeaves([]); // 避免下一個登入的人看到上一個人的假單
    setPendingSchedules([]);
    setCurrentPage(isCentralMode ? 'central-dashboard' : 'dashboard');
    setBoardTab('all');
    setSelectedTaskCategory(null);
    loadData();
  };

  const handleAddTask = async (newTaskData: any) => {
    // Convert camelCase to snake_case for backend API
    const backendData = {
      title: newTaskData.title,
      description: newTaskData.description,
      urgency: newTaskData.urgency,
      deadline: newTaskData.deadline,
      target_department: newTaskData.targetDepartment,
      assigned_to_user_id: newTaskData.assignedToUserId,
      assigned_to_department: newTaskData.assignedToDepartment,
    };

    // 判斷是編輯還是新建
    if (newTaskData.id) {
      // 編輯模式
      try {
        await api.tasks.update({ id: newTaskData.id, ...backendData } as any);
        setTasks(
          tasks.map((t) =>
            t.id === newTaskData.id
              ? {
                  ...t,
                  title: newTaskData.title,
                  description: newTaskData.description,
                  urgency: newTaskData.urgency,
                  deadline: newTaskData.deadline,
                  targetDepartment: newTaskData.targetDepartment,
                  assignedToUserId: newTaskData.assignedToUserId,
                }
              : t
          )
        );
        setEditingTask(null);
        showSuccess('任務已更新');
      } catch (error: any) {
        showError(error?.message || '更新任務失敗');
      }
    } else {
      // 新建模式
      try {
        const response = await api.tasks.create(backendData as any);
        // 轉換後端返回的 snake_case 到 camelCase
        const taskData = (response as any).task || response;
        const createdTask: Task = {
          id: taskData.id,
          title: taskData.title,
          description: taskData.description,
          urgency: taskData.urgency,
          deadline: taskData.deadline,
          createdAt: taskData.created_at,
          status: taskData.status,
          targetDepartment: taskData.target_department,
          assignedToUserId: taskData.assigned_to_user_id,
          acceptedByUserId: taskData.accepted_by_user_id,
          completionNotes: taskData.completion_notes,
          progress: taskData.progress || 0,
          createdBy: taskData.created_by,
          isArchived: taskData.is_archived === 1 || taskData.is_archived === true,
          timeline: taskData.timeline || [],
          unreadUpdatesForUserIds: taskData.unread_updates_for_user_ids || [],
        };
        setTasks([createdTask, ...tasks]);
      } catch (error: any) {
        showError(error?.message || '建立任務失敗');
      }
    }
  };

  const handleAcceptTask = async (taskId: string) => {
    if (!currentUser) return;
    try {
      const response = await api.tasks.accept(taskId);
      // 轉換後端返回的 snake_case 到 camelCase
      const taskData = (response as any).task || response;
      const updatedTask: Task = {
        id: taskData.id,
        title: taskData.title,
        description: taskData.description,
        urgency: taskData.urgency,
        deadline: taskData.deadline,
        createdAt: taskData.created_at,
        status: taskData.status,
        targetDepartment: taskData.target_department,
        assignedToUserId: taskData.assigned_to_user_id,
        assignedToDepartment: taskData.assigned_to_department,
        acceptedByUserId: taskData.accepted_by_user_id,
        completionNotes: taskData.completion_notes,
        progress: taskData.progress || 0,
        createdBy: taskData.created_by,
        isArchived: taskData.is_archived === 1 || taskData.is_archived === true,
        timeline: taskData.timeline || [],
        unreadUpdatesForUserIds: taskData.unread_updates_for_user_ids || [],
      };
      setTasks(tasks.map((t) => (t.id === taskId ? updatedTask : t)));
    } catch (error: any) {
      showError(error?.message || '接取任務失敗');
    }
  };

  const handleUpdateProgress = async (
    taskId: string,
    progress: number,
    note: string,
    isComplete: boolean,
    files?: File[]
  ) => {
    if (!currentUser) return;
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;

    const newEntry: TaskTimelineEntry = {
      timestamp: new Date().toISOString(),
      userId: currentUser.id,
      content: note || (isComplete ? '任務結案' : '進度更新'),
      progress: progress,
    };

    const unreadList = new Set(task.unreadUpdatesForUserIds || []);
    if (task.createdBy !== currentUser.id) unreadList.add(task.createdBy);
    if (currentUser.role === Role.EMPLOYEE) {
      const supervisor = users.find(
        (u) => u.role === Role.SUPERVISOR && u.department === currentUser.department
      );
      if (supervisor && supervisor.id !== currentUser.id) unreadList.add(supervisor.id);
    }

    // 後端使用中文狀態值和 snake_case 欄位名
    const newStatus = isComplete ? '已完成' : '進行中';

    const updatedTask = {
      ...task,
      status: newStatus,
      completionNotes: isComplete ? note : task.completionNotes,
      progress: progress,
      timeline: [newEntry, ...(task.timeline || [])],
      unreadUpdatesForUserIds: Array.from(unreadList),
    };

    console.log('[App] 更新進度 - 發送數據:', {
      taskId,
      progress,
      note,
      isComplete,
      status: newStatus,
    });

    // 發送 snake_case 欄位給後端 PUT API
    const updateResp = await request<{ timelineId?: string | null }>('PUT', `/tasks/${taskId}`, {
      status: newStatus,
      progress: progress,
      note: note || (isComplete ? '任務結案' : '進度更新'),
      completion_notes: isComplete ? note : undefined,
    });

    // 上傳這次進度回報附帶的圖片到新建立的 timeline entry
    const newTimelineId = updateResp?.timelineId;
    if (newTimelineId && files && files.length > 0) {
      let failed = 0;
      for (const f of files) {
        try {
          await api.tasks.timelineImages.upload(taskId, newTimelineId, f);
        } catch (e) {
          console.error('[App] 上傳進度圖片失敗:', e);
          failed++;
        }
      }
      if (failed > 0) showError(`${failed} 張進度圖片上傳失敗`);
    }

    // 重新獲取所有任務以刷新 UI（包含 timeline）
    try {
      const refreshedTasks = await api.tasks.getAll();
      setTasks(refreshedTasks);
    } catch (error) {
      console.error('[App] 重新獲取任務失敗:', error);
      // 如果獲取失敗，使用本地更新的數據
      setTasks(tasks.map((t) => (t.id === taskId ? updatedTask : t)));
    }
  };

  // Listen for soft-refresh events from child components (e.g. timeline image delete)
  useEffect(() => {
    const handler = async () => {
      try {
        const refreshed = await api.tasks.getAll();
        setTasks(Array.isArray(refreshed) ? refreshed : []);
      } catch (e) {
        console.error('[App] tasks:refresh failed:', e);
      }
    };
    window.addEventListener('tasks:refresh', handler);
    return () => window.removeEventListener('tasks:refresh', handler);
  }, []);

  const handleArchiveTask = async (taskId: string) => {
    try {
      const task = tasks.find((t) => t.id === taskId);
      if (!task) return;

      // 使用 PUT 路由更新任務
      const updatedTask = { ...task, isArchived: true, is_archived: true };
      await api.tasks.update(updatedTask);
      setTasks(tasks.map((t) => (t.id === taskId ? { ...t, isArchived: true } : t)));
      console.log('✅ 任務封存成功:', taskId);
    } catch (error) {
      console.error('❌ 封存任務失敗:', error);
      showError('封存任務失敗，請重試');
    }
  };

  const handleEditTask = (task: Task) => {
    setEditingTask(task);
    setCreateModalOpen(true);
  };

  const handleCancelTask = async (taskId: string) => {
    if (!(await showConfirm('確定要撤銷此任務嗎？撤銷後任務將移至已封存分頁，可隨時重新開啟。')))
      return;
    try {
      await api.tasks.updateProgress(taskId, { status: TaskStatus.CANCELLED });
      setTasks(tasks.map((t) => (t.id === taskId ? { ...t, status: TaskStatus.CANCELLED } : t)));
      showSuccess('任務已撤銷，可在「已封存」分頁中重新開啟');
    } catch (error: any) {
      showError(error?.message || '撤銷任務失敗');
    }
  };

  const handleReopenTask = async (taskId: string) => {
    if (!(await showConfirm('確定要重新開啟此任務嗎？'))) return;
    try {
      await api.tasks.updateProgress(taskId, { status: TaskStatus.OPEN });
      setTasks(
        tasks.map((t) => (t.id === taskId ? { ...t, status: TaskStatus.OPEN, progress: 0 } : t))
      );
      showSuccess('任務已重新開啟');
    } catch (error: any) {
      showError(error?.message || '重新開啟任務失敗');
    }
  };

  const handleDeleteTask = async (taskId: string) => {
    try {
      await api.tasks.delete(taskId);
      setTasks(tasks.filter((t) => t.id !== taskId));
      showSuccess('任務已刪除');
    } catch (error: any) {
      showError(error?.message || '刪除任務失敗');
    }
  };

  const handleAddUser = async (userData: any) => {
    try {
      const newUser: User = { ...userData, id: `u-${Date.now()}` };
      const createdUser = await api.users.create(newUser);
      setUsers([...users, createdUser]);
      showSuccess('用戶創建成功！');
    } catch (error: any) {
      const errorMessage = error?.message || '創建用戶失敗';
      showError(errorMessage);
      throw error; // 重新拋出錯誤，防止模態框關閉
    }
  };

  const handleUpdateUser = async (userData: any) => {
    if (!editingUser) return;
    const isSelf = currentUser && currentUser.id === editingUser.id;

    // 編輯自己時只發送允許的欄位，不合併原始資料中的敏感欄位
    const dataToSend = isSelf
      ? { id: editingUser.id, name: userData.name, avatar: userData.avatar }
      : { ...editingUser, ...userData };

    console.log('[DEBUG] Sending to API:', dataToSend);
    console.log('[DEBUG] Permissions in dataToSend:', dataToSend.permissions);

    try {
      // 使用後端返回的完整用戶數據（包含 permissions）
      const response = await api.users.update(dataToSend);
      const updatedUser = (response as any).user || response;

      console.log('[DEBUG] Received from API:', updatedUser);
      console.log('[DEBUG] Permissions in updatedUser:', updatedUser.permissions);

      setUsers(users.map((u) => (u.id === editingUser.id ? updatedUser : u)));
      if (isSelf) {
        setCurrentUser(updatedUser);
      }
      setEditingUser(null);
    } catch (error: any) {
      showError(error?.message || '更新用戶失敗');
      throw error; // 重新拋出錯誤，防止模態框關閉
    }
  };

  const handleDeleteUser = async (userId: string) => {
    if (!window.confirm('確定要刪除此使用者嗎？')) return;
    try {
      await api.users.delete(userId);
      setUsers(users.filter((u) => u.id !== userId));
      showSuccess('用戶已刪除');
    } catch (error: any) {
      const msg = error?.message || '';
      // 有關聯資料時後端回 400：BOSS 可二次確認後強制刪除（歷史紀錄保留）
      if (
        error?.status === 400 &&
        msg.includes('相關聯的數據') &&
        currentUser?.role === Role.BOSS
      ) {
        const confirmForce = window.confirm(
          `${msg}\n\n仍要永久刪除嗎？\n（歷史任務與出勤紀錄會保留，但操作人名稱將無法顯示；若想保留完整資訊請改用「停用帳號」）`
        );
        if (!confirmForce) return;
        try {
          await api.users.delete(userId, true);
          setUsers(users.filter((u) => u.id !== userId));
          showSuccess('用戶已永久刪除（歷史紀錄保留）');
        } catch (err2: any) {
          showError(err2?.message || '刪除用戶失敗');
        }
        return;
      }
      showError(msg || '刪除用戶失敗');
    }
  };

  const handleSetUserActive = async (userId: string, active: boolean) => {
    const target = users.find((u) => u.id === userId);
    if (!target) return;
    const ok = window.confirm(
      active
        ? `確定要重新啟用「${target.name}」的帳號嗎？`
        : `確定要停用「${target.name}」的帳號嗎？停用後將立即無法登入，可隨時重新啟用。`
    );
    if (!ok) return;
    try {
      await api.users.setActive(userId, active);
      setUsers(users.map((u) => (u.id === userId ? { ...u, is_active: active } : u)));
      showSuccess(active ? '帳號已啟用' : '帳號已停用');
    } catch (error: any) {
      showError(error?.message || '操作失敗');
    }
  };

  const handleAddDepartment = async (dept: DepartmentDef) => {
    try {
      await api.departments.create(dept);
      // Re-fetch to get fresh hierarchical structure (includes subdepartments array)
      setDepartments(await api.departments.getAll());
    } catch (error: any) {
      showError(error?.message || '創建部門失敗');
    }
  };

  const handleUpdateDepartment = async (dept: DepartmentDef) => {
    try {
      await api.departments.update(dept);
      // Re-fetch to rebuild hierarchy in case parent_department_id changed
      setDepartments(await api.departments.getAll());
    } catch (error: any) {
      showError(error?.message || '更新部門失敗');
    }
  };

  const handleDeleteDepartment = async (id: string) => {
    const hasUsers = users.some((u) => u.department === id);
    if (hasUsers) {
      showError('無法刪除：該部門尚有員工，請先轉移人員。');
      return;
    }
    if (id === UNASSIGNED_DEPT_ID) {
      showError('無法刪除系統預設部門。');
      return;
    }
    try {
      await api.departments.delete(id);
      // Re-fetch to rebuild hierarchy (deleted parent's children may become roots)
      setDepartments(await api.departments.getAll());
    } catch (error: any) {
      showError(error?.message || '刪除部門失敗');
    }
  };

  const handleCreateAnnouncement = async (data: any) => {
    if (!currentUser) return;
    const newAnn: Announcement = {
      id: `ann-${Date.now()}`,
      ...data,
      createdAt: new Date().toISOString().split('T')[0],
      createdBy: currentUser.id,
      readBy: [],
    };
    try {
      const result = await api.announcements.create(newAnn);
      const savedAnn = {
        ...newAnn,
        id: (result as any)?.id || (result as any)?.announcement?.id || newAnn.id,
      };
      setAnnouncements([savedAnn, ...announcements]);
    } catch (error: any) {
      showError(error.message || '建立公告失敗');
    }
  };

  const handleConfirmRead = async (annId: string) => {
    if (!currentUser) return;
    try {
      await api.announcements.markRead(annId, currentUser.id);
      // 重新加載公告列表以確保前後端狀態同步
      const updatedAnnouncements = await api.announcements.getAll();
      setAnnouncements(Array.isArray(updatedAnnouncements) ? updatedAnnouncements : []);
      toast.success('已確認閱讀');
    } catch (error) {
      console.error('標記已讀失敗:', error);
      toast.error('標記已讀失敗');
    }
  };

  const handleUpdateAnnouncement = async (id: string, data: Partial<Announcement>) => {
    if (!currentUser) return;
    try {
      const updated = await api.announcements.update(id, data);
      setAnnouncements(announcements.map((a) => (a.id === id ? updated : a)));
      toast.success('公告已更新');
    } catch (error) {
      console.error('Update announcement error:', error);
      toast.error('更新公告失敗');
    }
  };

  const handleDeleteAnnouncement = async (id: string) => {
    if (!currentUser) return;
    if (!window.confirm('確定要刪除此公告嗎？')) return;
    try {
      await api.announcements.delete(id);
      setAnnouncements(announcements.filter((a) => a.id !== id));
      toast.success('公告已刪除');
    } catch (error) {
      console.error('Delete announcement error:', error);
      toast.error('刪除公告失敗');
    }
  };

  const handleAddFinanceRecord = async (record: Omit<FinanceRecord, 'id'>) => {
    try {
      const result = await api.finance.create(record as FinanceRecord);
      // 使用後端返回的記錄（包含正確的 ID）
      const newRecord: FinanceRecord = {
        ...record,
        id: result.id || `fr-${Date.now()}`,
        status: result.status || record.status,
      };
      setFinanceRecords([newRecord, ...financeRecords]);
    } catch (error: any) {
      showError(error?.message || '新增財務紀錄失敗');
    }
  };

  const handleConfirmFinanceRecord = async (id: string) => {
    try {
      await api.finance.confirm(id);
      setFinanceRecords((prev) =>
        prev.map((r) => (r.id === id ? { ...r, status: 'COMPLETED' } : r))
      );
    } catch (error: any) {
      showError(error?.message || '確認財務紀錄失敗');
    }
  };

  const handleDeleteFinanceRecord = async (id: string) => {
    try {
      await api.finance.delete(id);
      setFinanceRecords(financeRecords.filter((r) => r.id !== id));
    } catch (error: any) {
      showError(error?.message || '刪除財務紀錄失敗');
    }
  };

  const handleAddSuggestion = async (
    suggestion: Omit<Suggestion, 'id' | 'status' | 'upvotes' | 'comments' | 'createdAt'>
  ) => {
    const newSuggestion: Suggestion = {
      ...suggestion,
      id: `sug-${Date.now()}`,
      status: SuggestionStatus.OPEN,
      upvotes: [],
      comments: [],
      createdAt: new Date().toISOString().split('T')[0],
    };
    try {
      const result = await api.forum.create(newSuggestion);
      const savedSuggestion = {
        ...newSuggestion,
        id: (result as any)?.id || (result as any)?.suggestion?.id || newSuggestion.id,
      };
      setSuggestions([savedSuggestion, ...suggestions]);
    } catch (error: any) {
      showError(error.message || '建立提案失敗');
    }
  };

  const handleUpdateSuggestionStatus = async (id: string, status: SuggestionStatus) => {
    const sug = suggestions.find((s) => s.id === id);
    if (sug) {
      const updated = { ...sug, status };
      try {
        await api.forum.update(updated);
        setSuggestions((prev) => prev.map((s) => (s.id === id ? updated : s)));
      } catch (error: any) {
        showError(error?.message || '更新提案狀態失敗');
      }
    }
  };

  const handleToggleUpvote = async (id: string) => {
    if (!currentUser) return;
    const sug = suggestions.find((s) => s.id === id);
    if (sug) {
      const hasUpvoted = sug.upvotes.includes(currentUser.id);
      const newUpvotes = hasUpvoted
        ? sug.upvotes.filter((uid) => uid !== currentUser.id)
        : [...sug.upvotes, currentUser.id];
      const updated = { ...sug, upvotes: newUpvotes };
      try {
        await api.forum.update(updated);
        setSuggestions((prev) => prev.map((s) => (s.id === id ? updated : s)));
      } catch (error: any) {
        showError(error?.message || '按讚操作失敗');
      }
    }
  };

  const handleAddSuggestionComment = async (suggestionId: string, content: string) => {
    if (!currentUser) return;
    let isOfficial = false;
    const suggestion = suggestions.find((s) => s.id === suggestionId);
    if (currentUser.role === Role.BOSS || currentUser.role === Role.MANAGER) {
      isOfficial = true;
    } else if (
      currentUser.role === Role.SUPERVISOR &&
      suggestion?.targetDeptId === currentUser.department
    ) {
      isOfficial = true;
    }

    try {
      // 使用專門的評論 API
      const result = await api.forum.addComment(suggestionId, content, isOfficial);

      // 使用後端返回的評論資料更新本地狀態
      const newComment: SuggestionComment = {
        id: result.comment?.id || `c-${Date.now()}`,
        userId: result.comment?.author_id || currentUser.id,
        content,
        createdAt: result.comment?.created_at || new Date().toISOString().split('T')[0],
        isOfficialReply: isOfficial,
      };

      if (suggestion) {
        const updated = { ...suggestion, comments: [...suggestion.comments, newComment] };
        setSuggestions((prev) => prev.map((s) => (s.id === suggestionId ? updated : s)));
      }
    } catch (error: any) {
      showError(error?.message || '新增評論失敗');
    }
  };

  // 懸浮聊天處理函數
  const handleOpenChat = (userId: string, userName: string) => {
    const existingWindow = openChatWindows.find((w) => w.userId === userId);
    if (existingWindow) {
      setOpenChatWindows((prev) =>
        prev.map((w) => (w.userId === userId ? { ...w, isMinimized: false } : w))
      );
    } else {
      if (openChatWindows.length >= 3) {
        toast.error('最多只能同時開啟 3 個聊天視窗');
        return;
      }
      setOpenChatWindows((prev) => [
        ...prev,
        {
          userId,
          userName,
          channelId: null,
          isMinimized: false,
        },
      ]);
    }
  };

  const handleCloseChatWindow = (userId: string) => {
    setOpenChatWindows((prev) => prev.filter((w) => w.userId !== userId));
  };

  const handleMinimizeChatWindow = (userId: string) => {
    setOpenChatWindows((prev) =>
      prev.map((w) => (w.userId === userId ? { ...w, isMinimized: !w.isMinimized } : w))
    );
  };

  const handleNotificationClick = () => {
    setCurrentPage('tasks');
    setBoardTab('my_tasks');
    setSearchQuery('');
    setSearchStartDate('');
    setSearchEndDate('');

    const target = tasks.find(
      (t) =>
        (t.assignedToUserId === currentUser?.id || t.acceptedByUserId === currentUser?.id) &&
        !t.isArchived
    );
    if (target) {
      setHighlightId(target.id);
      setExpandedTaskId(target.id);
      setTimeout(() => {
        if (taskListRef.current)
          taskListRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 100);
      setTimeout(() => setHighlightId(null), 2500);
    }
  };

  const toggleExpandTask = (taskId: string) => {
    if (expandedTaskId !== taskId && currentUser) {
      setTasks((prevTasks) =>
        prevTasks.map((t) => {
          if (t.id === taskId && t.unreadUpdatesForUserIds?.includes(currentUser.id)) {
            return {
              ...t,
              unreadUpdatesForUserIds: t.unreadUpdatesForUserIds.filter(
                (id) => id !== currentUser.id
              ),
            };
          }
          return t;
        })
      );
    }
    setExpandedTaskId((prev) => (prev === taskId ? null : taskId));
  };

  const displayedTasks = useMemo(() => {
    if (!currentUser) return [];
    if (!Array.isArray(tasks)) return [];
    let filtered = tasks;

    console.log('[App] displayedTasks 計算:', {
      boardTab,
      totalTasks: tasks.length,
      tasksWithArchiveStatus: tasks.map((t) => ({
        id: t.id,
        title: t.title,
        isArchived: t.isArchived,
        status: t.status,
      })),
    });

    if (boardTab === 'archived') {
      // 已封存或已取消的任務都顯示在此分頁
      filtered = filtered.filter((t) => t.isArchived || t.status === TaskStatus.CANCELLED);
      console.log('[App] 封存頁篩選結果:', {
        filteredCount: filtered.length,
        filtered: filtered.map((t) => ({
          id: t.id,
          title: t.title,
          isArchived: t.isArchived,
          status: t.status,
        })),
      });
    } else {
      // 排除已封存和已取消的任務
      filtered = filtered.filter((t) => !t.isArchived && t.status !== TaskStatus.CANCELLED);
      if (boardTab === 'my_tasks') {
        filtered = filtered.filter(
          (t) =>
            t.assignedToUserId === currentUser.id ||
            t.acceptedByUserId === currentUser.id ||
            t.createdBy === currentUser.id
        );
      } else if (boardTab === 'available') {
        // 待接取：公開任務 + 指派給我的任務 + 指派給我部門的任務
        filtered = filtered.filter((t) => {
          // 公開任務（未指派給任何人或部門）
          if (t.status === TaskStatus.OPEN && !t.assignedToUserId && !t.assignedToDepartment) {
            return true;
          }
          // 指派給我的任務
          if (t.assignedToUserId === currentUser.id && t.status !== TaskStatus.COMPLETED) {
            return true;
          }
          // 指派給我部門的任務（員工和主管都可以接取）
          if (
            t.assignedToDepartment === currentUser.department &&
            t.status !== TaskStatus.COMPLETED
          ) {
            return true;
          }
          return false;
        });
      }
    }

    if (selectedDate)
      filtered = filtered.filter((t) => t.deadline && t.deadline.startsWith(selectedDate));
    if (searchQuery)
      filtered = filtered.filter(
        (t) =>
          t.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
          t.description.toLowerCase().includes(searchQuery.toLowerCase())
      );
    if (boardTab === 'all' && selectedTaskCategory) {
      if (selectedTaskCategory === 'OPEN') filtered = filtered.filter((t) => !t.targetDepartment);
      else filtered = filtered.filter((t) => t.targetDepartment === selectedTaskCategory);
    }

    // 篩選器：負責人 / 部門 / 緊急度（AND 疊加）
    if (taskFilterAssignee !== 'ALL')
      filtered = filtered.filter(
        (t) =>
          t.assignedToUserId === taskFilterAssignee || t.acceptedByUserId === taskFilterAssignee
      );
    if (taskFilterDept !== 'ALL')
      filtered = filtered.filter(
        (t) => t.assignedToDepartment === taskFilterDept || t.targetDepartment === taskFilterDept
      );
    if (taskFilterUrgency !== 'ALL')
      filtered = filtered.filter((t) => normalizeUrgency(t.urgency) === taskFilterUrgency);

    // 統計列 chip 的快速篩選
    if (taskQuickFilter === 'overdue') {
      filtered = filtered.filter(isTaskOverdue);
    } else if (taskQuickFilter === 'in_progress') {
      filtered = filtered.filter((t) => normalizeTaskStatus(t.status) === TaskStatus.IN_PROGRESS);
    } else if (taskQuickFilter === 'done_week') {
      const ws = startOfWeek();
      filtered = filtered.filter((t) => {
        const c = taskCompletedAt(t);
        return !!c && new Date(c) >= ws;
      });
    }

    // 排序（預設截止日近→遠，無期限沉底）
    const sorted = [...filtered];
    if (taskSort === 'deadline') {
      sorted.sort(
        (a, b) =>
          (a.deadline ? new Date(a.deadline).getTime() : Infinity) -
          (b.deadline ? new Date(b.deadline).getTime() : Infinity)
      );
    } else if (taskSort === 'created') {
      sorted.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    } else {
      sorted.sort((a, b) => urgencyRank(a.urgency) - urgencyRank(b.urgency));
    }
    return sorted;
  }, [
    tasks,
    boardTab,
    currentUser,
    searchQuery,
    selectedTaskCategory,
    selectedDate,
    taskFilterAssignee,
    taskFilterDept,
    taskFilterUrgency,
    taskQuickFilter,
    taskSort,
  ]);

  // 任務統計列（全量計算，不受篩選影響，數字才穩定）
  const taskStats = useMemo(() => {
    const active = tasks.filter(
      (t) => !t.isArchived && normalizeTaskStatus(t.status) !== TaskStatus.CANCELLED
    );
    const ws = startOfWeek();
    return {
      inProgress: active.filter((t) => normalizeTaskStatus(t.status) === TaskStatus.IN_PROGRESS)
        .length,
      open: active.filter((t) => normalizeTaskStatus(t.status) === TaskStatus.OPEN).length,
      overdue: active.filter(isTaskOverdue).length,
      doneThisWeek: active.filter((t) => {
        const c = taskCompletedAt(t);
        return !!c && new Date(c) >= ws;
      }).length,
    };
  }, [tasks]);

  const hasTaskFilters =
    taskFilterAssignee !== 'ALL' ||
    taskFilterDept !== 'ALL' ||
    taskFilterUrgency !== 'ALL' ||
    taskQuickFilter !== null;

  const clearTaskFilters = () => {
    setTaskFilterAssignee('ALL');
    setTaskFilterDept('ALL');
    setTaskFilterUrgency('ALL');
    setTaskQuickFilter(null);
  };

  const renderTaskCard = (t: Task) => (
    <TaskCard
      key={t.id}
      task={t}
      currentUser={currentUser!}
      users={users}
      departments={departments}
      onAccept={handleAcceptTask}
      onUpdateProgress={handleUpdateProgress}
      onArchive={handleArchiveTask}
      onEdit={handleEditTask}
      onDelete={handleDeleteTask}
      onCancel={handleCancelTask}
      onReopen={handleReopenTask}
      isHighlighted={t.id === highlightId}
      isExpanded={expandedTaskId === t.id}
      onToggleExpand={() => toggleExpandTask(t.id)}
    />
  );

  const deptGroups = useMemo(() => {
    if (boardTab !== 'all' || !currentUser) return { openTasks: [], groups: [] };
    if (!Array.isArray(displayedTasks) || !Array.isArray(departments))
      return { openTasks: [], groups: [] };
    const openTasks = displayedTasks.filter((t) => !t.targetDepartment);
    let visibleDepts = departments;
    if (currentUser.role === Role.EMPLOYEE)
      visibleDepts = departments.filter((d) => d.id === currentUser.department);
    const groups = visibleDepts.map((d) => ({
      def: d,
      tasks: displayedTasks.filter((t) => t.targetDepartment === d.id),
    }));
    return { openTasks, groups };
  }, [displayedTasks, boardTab, departments, currentUser]);

  // 計算任務通知數量
  const taskNotificationCount = useMemo(() => {
    if (!currentUser) return 0;
    return tasks.filter(
      (t) =>
        !t.isArchived &&
        // 新分配給我的任務（ASSIGNED 狀態且尚未接受）
        ((t.status === TaskStatus.ASSIGNED && t.assignedToUserId === currentUser.id) ||
          // 公開任務（OPEN 狀態且未指定特定人員，任何人都可以接取）
          (t.status === TaskStatus.OPEN && !t.assignedToUserId) ||
          // 有未讀更新的任務
          t.unreadUpdatesForUserIds?.includes(currentUser.id))
    ).length;
  }, [tasks, currentUser]);

  // 計算未讀公告數量
  const unreadAnnouncementCount = useMemo(() => {
    if (!currentUser) return 0;
    return announcements.filter((a) => !a.readBy?.includes(currentUser.id)).length;
  }, [announcements, currentUser]);

  // 計算總通知數量
  const totalNotificationCount = useMemo(() => {
    return taskNotificationCount + unreadChatCount + unreadAnnouncementCount;
  }, [taskNotificationCount, unreadChatCount, unreadAnnouncementCount]);

  const getDeptName = (id: string) => departments.find((d) => d.id === id)?.name || id;

  const renderSidebarItem = (id: MenuItemId) => {
    const config = MENU_LABELS[id];
    if (!config) return null;
    if (
      id === 'team' &&
      !(
        hasPermission(currentUser!, 'CREATE_TASK') ||
        currentUser!.role === Role.BOSS ||
        currentUser!.role === Role.MANAGER ||
        currentUser!.role === Role.SUPERVISOR
      )
    )
      return null;
    if (
      id === 'personnel' &&
      !(
        hasPermission(currentUser!, 'MANAGE_USERS') ||
        currentUser!.role === Role.BOSS ||
        currentUser!.role === Role.MANAGER ||
        currentUser!.role === Role.SUPERVISOR
      )
    )
      return null;
    if (id === 'backup-monitor' && currentUser!.role !== Role.BOSS) return null;
    if (id === 'chat') {
      const badge = unreadChatCount > 0 ? <Badge count={unreadChatCount} /> : null;
      return (
        <button
          key={id}
          onClick={() => {
            setCurrentPage(id);
            setIsMobileMenuOpen(false);
          }}
          className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition font-bold ${isSidebarCollapsed ? 'justify-center' : ''} ${currentPage === id ? 'bg-blue-50 text-blue-700 shadow-sm' : 'text-slate-600 hover:bg-slate-50 hover:text-slate-800'}`}
        >
          {isSidebarCollapsed ? (
            <span className="text-xl">{config.icon}</span>
          ) : (
            <span>{config.label}</span>
          )}
          {!isSidebarCollapsed && badge}
        </button>
      );
    }
    const leavesPending = id === 'leaves' ? pendingReviewTotal : 0;
    return (
      <button
        data-testid={id === 'leaves' ? 'nav-leaves' : undefined}
        aria-label={leavesPending > 0 ? `${config.label}，${leavesPending} 筆待審` : undefined}
        key={id}
        onClick={() => {
          setCurrentPage(id);
          setIsMobileMenuOpen(false);
        }}
        className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition font-bold ${isSidebarCollapsed ? 'justify-center relative' : ''} ${currentPage === id ? 'bg-blue-50 text-blue-700 shadow-sm' : 'text-slate-600 hover:bg-slate-50 hover:text-slate-800'}`}
      >
        {isSidebarCollapsed ? (
          <span className="text-xl">{config.icon}</span>
        ) : (
          <span>{config.label}</span>
        )}
        {leavesPending > 0 && (
          <span
            data-testid="nav-leaves-badge"
            aria-hidden="true"
            className={
              isSidebarCollapsed
                ? 'absolute top-1 right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[11px] leading-[18px] text-center'
                : 'ml-auto min-w-[22px] h-[22px] px-1.5 rounded-full bg-red-500 text-white text-xs leading-[22px] text-center'
            }
          >
            {leavesPending > 99 ? '99+' : leavesPending}
          </span>
        )}
      </button>
    );
  };

  if (isLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center">
        <div className="w-12 h-12 border-4 border-blue-200 border-t-blue-600 rounded-full animate-spin mb-4"></div>
        <p className="text-slate-400 font-bold">載入中...</p>
      </div>
    );
  }

  if (isSetupMode) {
    return <SetupPage onComplete={handleSetupComplete} isProcessing={isProcessingSetup} />;
  }

  if (!currentUser) {
    return <LoginPage users={users} onLogin={handleLogin} />;
  }

  return (
    <div className="flex flex-col md:flex-row min-h-screen font-sans bg-slate-50 text-slate-900">
      {isMobileMenuOpen && (
        <div
          className="fixed inset-0 bg-slate-900/50 z-40 md:hidden backdrop-blur-sm"
          onClick={() => setIsMobileMenuOpen(false)}
        ></div>
      )}

      <aside
        className={`${isSidebarCollapsed ? 'w-20' : 'w-72'} bg-white border-r border-slate-200 flex flex-col flex-shrink-0 z-50 fixed inset-y-0 left-0 transform transition-all duration-300 md:translate-x-0 md:static ${isMobileMenuOpen ? 'translate-x-0 shadow-2xl' : '-translate-x-full'}`}
      >
        <div className="p-3 border-b border-slate-200 bg-gradient-to-r from-slate-50 to-white">
          <div className="flex items-center justify-end">
            <div className="flex items-center gap-2">
              <button
                onClick={() => setIsSidebarCollapsed(!isSidebarCollapsed)}
                className="hidden md:flex items-center gap-2 px-3 py-2 bg-gradient-to-r from-blue-500 to-blue-600 text-white rounded-lg hover:from-blue-600 hover:to-blue-700 transition-all active:scale-95 shadow-md font-bold text-sm"
                title={isSidebarCollapsed ? '展開選單' : '收起選單'}
              >
                <svg
                  className="w-4 h-4"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                  strokeWidth="2.5"
                >
                  {isSidebarCollapsed ? (
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M13 5l7 7-7 7M5 5l7 7-7 7"
                    />
                  ) : (
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M11 19l-7-7 7-7m8 14l-7-7 7-7"
                    />
                  )}
                </svg>
                {!isSidebarCollapsed && <span>{isSidebarCollapsed ? '展開' : '收起'}</span>}
              </button>
              {!isSidebarCollapsed && (
                <button
                  onClick={() => {
                    loadData(true);
                    toast.success('資料已更新');
                  }}
                  className="hidden md:flex items-center gap-2 px-3 py-2 bg-slate-100 text-slate-600 rounded-lg hover:bg-slate-200 transition active:scale-95 font-bold text-sm"
                  title="手動更新所有資料"
                >
                  <svg
                    className="w-4 h-4"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                    strokeWidth="2"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                    />
                  </svg>
                  <span>更新</span>
                </button>
              )}
              <button
                onClick={() => setIsMobileMenuOpen(false)}
                className="md:hidden text-slate-400 p-2 hover:bg-slate-100 rounded-lg transition"
              >
                <svg
                  className="w-5 h-5"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                  strokeWidth="2"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M6 18L18 6M6 6l12 12"
                  ></path>
                </svg>
              </button>
            </div>
          </div>
        </div>

        <div className={`p-6 ${isSidebarCollapsed ? 'px-2' : ''}`}>
          <button
            onClick={() => {
              setEditingUser(currentUser);
              setUserModalOpen(true);
            }}
            className={`w-full text-left bg-slate-50 rounded-2xl border border-slate-200 shadow-sm group hover:border-blue-300 transition ${isSidebarCollapsed ? 'p-2' : 'p-4'}`}
          >
            <div className="flex items-center gap-3 justify-center">
              <img
                src={
                  currentUser.avatar ||
                  `https://api.dicebear.com/9.x/avataaars/svg?seed=${encodeURIComponent(currentUser.name || 'default')}`
                }
                className="w-12 h-12 rounded-full border border-slate-200 flex-shrink-0"
              />
              {!isSidebarCollapsed && (
                <div className="min-w-0">
                  <h2 className="font-bold text-slate-800 truncate">{currentUser.name}</h2>
                  <p className="text-[10px] font-bold text-slate-400 uppercase">
                    {getDeptName(currentUser.department)}
                  </p>
                </div>
              )}
            </div>
          </button>
        </div>

        <nav className="flex-1 px-4 overflow-y-auto pb-4 space-y-4">
          {isCentralMode && (
            <div className="space-y-1">
              {!isSidebarCollapsed && (
                <h3 className="px-4 text-[10px] font-black text-slate-300 uppercase tracking-widest mb-1 mt-2">
                  總部管理
                </h3>
              )}
              <button
                onClick={() => {
                  setCurrentPage('central-dashboard');
                  setIsMobileMenuOpen(false);
                }}
                className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl transition font-bold ${isSidebarCollapsed ? 'justify-center' : ''} ${currentPage === 'central-dashboard' ? 'bg-blue-50 text-blue-700 shadow-sm' : 'text-slate-600 hover:bg-slate-50 hover:text-slate-800'}`}
              >
                {isSidebarCollapsed ? <span className="text-xl">🏢</span> : <span>總部儀表板</span>}
              </button>
            </div>
          )}
          {Array.isArray(menuGroups) &&
            menuGroups.map((group) => {
              if (!group || !Array.isArray(group.items)) return null;
              const items = group.items.map((id) => renderSidebarItem(id)).filter(Boolean);
              if (items.length === 0) return null;
              return (
                <div key={group.id} className="space-y-1">
                  {!isSidebarCollapsed && (
                    <h3 className="px-4 text-[10px] font-black text-slate-300 uppercase tracking-widest mb-1 mt-2">
                      {group.label}
                    </h3>
                  )}
                  {items}
                </div>
              );
            })}
        </nav>

        <div className="p-4 border-t border-slate-100 space-y-2">
          <button
            onClick={() => setChangePasswordOpen(true)}
            className="w-full py-3 bg-slate-50 text-slate-500 rounded-xl font-bold hover:bg-blue-50 hover:text-blue-600 transition flex items-center justify-center gap-2"
            title="修改密碼"
          >
            {isSidebarCollapsed ? '🔐' : <>🔐 修改密碼</>}
          </button>
          <button
            onClick={handleLogout}
            className="w-full py-3 bg-slate-50 text-slate-500 rounded-xl font-bold hover:bg-red-50 hover:text-red-600 transition flex items-center justify-center gap-2"
            title="登出系統"
          >
            {isSidebarCollapsed ? '🚪' : <>登出系統</>}
          </button>
        </div>
      </aside>

      <main className="flex-1 flex flex-col h-screen overflow-hidden relative bg-white md:bg-slate-50">
        <header className="bg-white border-b border-slate-200 py-3 px-4 md:px-8 flex items-center justify-between sticky top-0 z-30">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setIsMobileMenuOpen(true)}
              className="md:hidden text-slate-500 active:scale-95 transition"
            >
              <svg
                className="w-6 h-6"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
                strokeWidth="2"
              >
                <path d="M4 6h16M4 12h16M4 18h16"></path>
              </svg>
            </button>
            <h2 className="text-lg md:text-xl font-black text-slate-800 tracking-tight truncate">
              {MENU_LABELS[currentPage]?.label}
            </h2>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={() => {
                loadData(true);
                toast.success('資料已更新');
              }}
              className="md:hidden p-2 text-blue-600 hover:bg-blue-50 rounded-lg transition active:scale-95"
              title="更新資料"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                  d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                />
              </svg>
            </button>

            {/* 通知鈴鐺 */}
            <div className="relative">
              <button
                onClick={() => setIsNotificationMenuOpen(!isNotificationMenuOpen)}
                className="relative flex items-center justify-center w-11 h-11 md:w-9 md:h-9 bg-white border-2 border-slate-200 text-slate-600 rounded-lg hover:bg-slate-50 hover:border-blue-300 transition-all active:scale-95"
                title={`${totalNotificationCount} 個待處理通知`}
              >
                <svg
                  className="w-5 h-5"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                  strokeWidth="2"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9"
                  />
                </svg>
                {totalNotificationCount > 0 && (
                  <span className="absolute -top-1 -right-1 w-5 h-5 bg-red-500 text-white text-[10px] font-bold rounded-full flex items-center justify-center animate-pulse">
                    {totalNotificationCount > 9 ? '9+' : totalNotificationCount}
                  </span>
                )}
              </button>

              {/* 通知下拉選單 */}
              {isNotificationMenuOpen && (
                <>
                  <div
                    className="fixed inset-0 z-40"
                    onClick={() => setIsNotificationMenuOpen(false)}
                  ></div>
                  <div className="absolute right-0 mt-2 w-[calc(100vw-2rem)] max-w-xs sm:max-w-sm md:w-80 bg-white rounded-xl shadow-2xl border border-slate-200 z-50 overflow-hidden">
                    <div className="p-4 border-b border-slate-200 bg-gradient-to-r from-blue-50 to-indigo-50">
                      <h3 className="font-bold text-slate-800 text-lg">通知中心</h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {totalNotificationCount} 個未讀通知
                      </p>
                    </div>
                    <div className="max-h-96 overflow-y-auto">
                      {/* 任務通知 */}
                      {taskNotificationCount > 0 && (
                        <button
                          onClick={() => {
                            setCurrentPage('tasks');
                            setBoardTab('available');
                            setIsNotificationMenuOpen(false);
                          }}
                          className="w-full p-4 hover:bg-blue-50 transition text-left border-b border-slate-100 group"
                        >
                          <div className="flex items-start gap-3">
                            <div className="w-10 h-10 bg-blue-100 rounded-lg flex items-center justify-center flex-shrink-0 group-hover:bg-blue-200 transition">
                              <svg
                                className="w-5 h-5 text-blue-600"
                                fill="none"
                                stroke="currentColor"
                                viewBox="0 0 24 24"
                                strokeWidth="2"
                              >
                                <path
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2"
                                />
                              </svg>
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="font-bold text-slate-800 text-sm">待接取任務</p>
                              <p className="text-xs text-slate-500 mt-1">
                                有 {taskNotificationCount} 個任務等待處理
                              </p>
                            </div>
                            <span className="w-6 h-6 bg-red-500 text-white text-xs font-bold rounded-full flex items-center justify-center flex-shrink-0">
                              {taskNotificationCount}
                            </span>
                          </div>
                        </button>
                      )}

                      {/* 聊天訊息通知 */}
                      {unreadChatCount > 0 && (
                        <button
                          onClick={() => {
                            setCurrentPage('chat');
                            setIsNotificationMenuOpen(false);
                          }}
                          className="w-full p-4 hover:bg-green-50 transition text-left border-b border-slate-100 group"
                        >
                          <div className="flex items-start gap-3">
                            <div className="w-10 h-10 bg-green-100 rounded-lg flex items-center justify-center flex-shrink-0 group-hover:bg-green-200 transition">
                              <svg
                                className="w-5 h-5 text-green-600"
                                fill="none"
                                stroke="currentColor"
                                viewBox="0 0 24 24"
                                strokeWidth="2"
                              >
                                <path
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z"
                                />
                              </svg>
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="font-bold text-slate-800 text-sm">新訊息</p>
                              <p className="text-xs text-slate-500 mt-1">
                                有 {unreadChatCount} 則未讀訊息
                              </p>
                            </div>
                            <span className="w-6 h-6 bg-red-500 text-white text-xs font-bold rounded-full flex items-center justify-center flex-shrink-0">
                              {unreadChatCount}
                            </span>
                          </div>
                        </button>
                      )}

                      {/* 公告通知 */}
                      {unreadAnnouncementCount > 0 && (
                        <button
                          onClick={() => {
                            setCurrentPage('bulletin');
                            setIsNotificationMenuOpen(false);
                          }}
                          className="w-full p-4 hover:bg-amber-50 transition text-left border-b border-slate-100 group"
                        >
                          <div className="flex items-start gap-3">
                            <div className="w-10 h-10 bg-amber-100 rounded-lg flex items-center justify-center flex-shrink-0 group-hover:bg-amber-200 transition">
                              <svg
                                className="w-5 h-5 text-amber-600"
                                fill="none"
                                stroke="currentColor"
                                viewBox="0 0 24 24"
                                strokeWidth="2"
                              >
                                <path
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  d="M11 5.882V19.24a1.76 1.76 0 01-3.417.592l-2.147-6.15M18 13a3 3 0 100-6M5.436 13.683A4.001 4.001 0 017 6h1.832c4.1 0 7.625-1.234 9.168-3v14c-1.543-1.766-5.067-3-9.168-3H7a3.988 3.988 0 01-1.564-.317z"
                                />
                              </svg>
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="font-bold text-slate-800 text-sm">新公告</p>
                              <p className="text-xs text-slate-500 mt-1">
                                有 {unreadAnnouncementCount} 則未讀公告
                              </p>
                            </div>
                            <span className="w-6 h-6 bg-red-500 text-white text-xs font-bold rounded-full flex items-center justify-center flex-shrink-0">
                              {unreadAnnouncementCount}
                            </span>
                          </div>
                        </button>
                      )}

                      {/* 無通知狀態 */}
                      {totalNotificationCount === 0 && (
                        <div className="p-8 text-center">
                          <div className="w-16 h-16 bg-slate-100 rounded-full flex items-center justify-center mx-auto mb-3">
                            <svg
                              className="w-8 h-8 text-slate-400"
                              fill="none"
                              stroke="currentColor"
                              viewBox="0 0 24 24"
                              strokeWidth="2"
                            >
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                d="M5 13l4 4L19 7"
                              />
                            </svg>
                          </div>
                          <p className="text-slate-500 font-bold">沒有新通知</p>
                          <p className="text-xs text-slate-400 mt-1">所有通知都已處理完畢</p>
                        </div>
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>

            <div className="hidden md:flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
              <span className="text-xs font-bold text-slate-400">已連線</span>
            </div>
          </div>
        </header>

        <div className="flex-1 overflow-y-auto overflow-x-hidden p-3 md:p-8 pb-safe-20 md:pb-8">
          <ErrorBoundary key={currentPage} fallbackTitle="此頁面載入時發生錯誤">
            <Suspense fallback={<PageSkeleton />}>
              {currentPage === 'dashboard' && (
                <DashboardView
                  currentUser={currentUser}
                  tasks={tasks}
                  announcements={announcements}
                  reports={reports}
                  departments={departments}
                  onChangePage={setCurrentPage}
                  onTaskUpdate={() => loadData(true)}
                  onAnnouncementUpdate={() => loadData(true)}
                  onOpenCreateTask={() => setCreateModalOpen(true)}
                />
              )}
              {currentPage === 'bulletin' && (
                <BulletinView
                  currentUser={currentUser}
                  announcements={announcements}
                  users={users}
                  departments={departments}
                  onCreateAnnouncement={handleCreateAnnouncement}
                  onUpdateAnnouncement={handleUpdateAnnouncement}
                  onDeleteAnnouncement={handleDeleteAnnouncement}
                  onConfirmRead={handleConfirmRead}
                />
              )}
              {currentPage === 'leaves' && (
                <LeaveManagementView
                  currentUser={currentUser}
                  users={users}
                  departments={departments}
                  leaves={leaves}
                  onRefresh={() => refreshLeaves()}
                  pendingTotal={pendingReviewTotal}
                  onSchedulesChanged={handleSchedulesChanged}
                  refreshTick={refreshTick}
                  scheduleSignal={scheduleSignal}
                  appPendingScheduleIds={pendingSchedules.map((s) => s.id)}
                  punchFixes={pendingPunchFixes}
                  onPunchFixesChanged={() => refreshPendingPunchFixes()}
                  openReviewSignal={openReviewSignal}
                />
              )}
              {currentPage === 'personnel' && (
                <PersonnelView
                  currentUser={currentUser}
                  users={users}
                  departments={departments}
                  onAddUser={() => {
                    setEditingUser(null);
                    setUserModalOpen(true);
                  }}
                  onEditUser={(u) => {
                    setEditingUser(u);
                    setUserModalOpen(true);
                  }}
                  onDeleteUser={handleDeleteUser}
                  onSetUserActive={handleSetUserActive}
                  onAddDepartment={handleAddDepartment}
                  onUpdateDepartment={handleUpdateDepartment}
                  onDeleteDepartment={handleDeleteDepartment}
                />
              )}
              {currentPage === 'team' && (
                <div className="space-y-4">
                  <div className="flex gap-2 border-b border-slate-200 pb-2">
                    <button
                      onClick={() => setTeamViewTab('tasks')}
                      className={`px-4 py-2 rounded-lg font-bold transition ${
                        teamViewTab === 'tasks'
                          ? 'bg-blue-600 text-white'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                      }`}
                    >
                      📋 任務狀況
                    </button>
                    <button
                      onClick={() => setTeamViewTab('routines')}
                      className={`px-4 py-2 rounded-lg font-bold transition ${
                        teamViewTab === 'routines'
                          ? 'bg-blue-600 text-white'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                      }`}
                    >
                      ✓ 每日任務執行狀況
                    </button>
                  </div>
                  {teamViewTab === 'tasks' && (
                    <SubordinateView
                      currentUser={currentUser}
                      users={users}
                      tasks={tasks}
                      departments={departments}
                    />
                  )}
                  {teamViewTab === 'routines' && (
                    <SubordinateRoutineView
                      currentUser={currentUser}
                      users={users}
                      departments={departments}
                    />
                  )}
                </div>
              )}
              {currentPage === 'reports' && (
                <ReportView currentUser={currentUser} users={users} departments={departments} />
              )}
              {currentPage === 'finance' && (
                <FinanceView
                  currentUser={currentUser}
                  users={users}
                  departments={departments}
                  records={financeRecords}
                  onAddRecord={handleAddFinanceRecord}
                  onConfirmRecord={handleConfirmFinanceRecord}
                  onDeleteRecord={handleDeleteFinanceRecord}
                />
              )}
              {currentPage === 'data_center' && (
                <DepartmentDataView
                  currentUser={currentUser}
                  users={users}
                  departments={departments}
                  tasks={tasks}
                  reports={reports}
                  financeRecords={financeRecords}
                  onOpenPunchReview={() => {
                    setCurrentPage('leaves');
                    setOpenReviewSignal((n) => n + 1);
                  }}
                />
              )}
              {currentPage === 'forum' && (
                <ForumView
                  currentUser={currentUser}
                  users={users}
                  suggestions={suggestions}
                  departments={departments}
                  onAddSuggestion={handleAddSuggestion}
                  onUpdateStatus={handleUpdateSuggestionStatus}
                  onToggleUpvote={handleToggleUpvote}
                  onAddComment={handleAddSuggestionComment}
                />
              )}
              {currentPage === 'chat' && (
                <ChatSystem currentUser={currentUser} users={users} departments={departments} />
              )}
              {currentPage === 'memo' && <MemoView currentUser={currentUser} />}
              {currentPage === 'performance' && (
                <PerformanceView
                  currentUser={currentUser}
                  users={users}
                  departments={departments}
                />
              )}
              {currentPage === 'sop' && (
                <SOPView currentUser={currentUser} users={users} departments={departments} />
              )}
              {currentPage === 'ai-assistant' && <AIAssistantView currentUser={currentUser} />}
              {currentPage === 'backup-monitor' && <BackupMonitorView />}
              {currentPage === 'central-dashboard' && <CentralDashboardView />}
              {currentPage === 'settings' && (
                <SystemSettingsView
                  currentUser={currentUser}
                  onLogout={handleLogout}
                  backendVersion={backendVersion}
                />
              )}
            </Suspense>
          </ErrorBoundary>

          {currentPage === 'tasks' && (
            <div className="max-w-6xl mx-auto pb-20">
              <div className="flex items-center justify-between mb-8">
                <h2 className="text-2xl font-black text-slate-800 tracking-tight">任務看板</h2>
                {(hasPermission(currentUser, 'CREATE_TASK') ||
                  currentUser.role === Role.BOSS ||
                  currentUser.role === Role.MANAGER ||
                  currentUser.role === Role.SUPERVISOR) && (
                  <button
                    onClick={() => {
                      setEditingTask(null);
                      setCreateModalOpen(true);
                    }}
                    className="bg-blue-600 hover:bg-blue-700 text-white px-6 py-2.5 rounded-xl font-bold shadow-lg transition"
                  >
                    ＋ 建立任務
                  </button>
                )}
              </div>
              {/* 任務統計列 */}
              <div className="flex flex-wrap gap-3 mb-6">
                <button
                  type="button"
                  onClick={() =>
                    setTaskQuickFilter(taskQuickFilter === 'in_progress' ? null : 'in_progress')
                  }
                  className={`px-4 py-2 rounded-xl text-sm font-bold border transition ${taskQuickFilter === 'in_progress' ? 'bg-blue-600 text-white border-blue-600 shadow-sm' : 'bg-white text-slate-600 border-slate-200 hover:border-blue-300'}`}
                >
                  🔵 進行中 <span className="font-black">{taskStats.inProgress}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setBoardTab('available');
                    setSelectedTaskCategory(null);
                  }}
                  className={`px-4 py-2 rounded-xl text-sm font-bold border transition ${boardTab === 'available' ? 'bg-slate-800 text-white border-slate-800 shadow-sm' : 'bg-white text-slate-600 border-slate-200 hover:border-slate-400'}`}
                >
                  📋 待接取 <span className="font-black">{taskStats.open}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setTaskQuickFilter(taskQuickFilter === 'overdue' ? null : 'overdue')
                  }
                  className={`px-4 py-2 rounded-xl text-sm font-bold border transition ${taskQuickFilter === 'overdue' ? 'bg-red-600 text-white border-red-600 shadow-sm' : taskStats.overdue > 0 ? 'bg-red-50 text-red-600 border-red-200 hover:border-red-400' : 'bg-white text-slate-600 border-slate-200'}`}
                >
                  ⚠️ 逾期 <span className="font-black">{taskStats.overdue}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setTaskQuickFilter(taskQuickFilter === 'done_week' ? null : 'done_week')
                  }
                  className={`px-4 py-2 rounded-xl text-sm font-bold border transition ${taskQuickFilter === 'done_week' ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm' : 'bg-white text-slate-600 border-slate-200 hover:border-emerald-300'}`}
                >
                  ✅ 本週完成 <span className="font-black">{taskStats.doneThisWeek}</span>
                </button>
              </div>

              {/* 搜尋欄 */}
              <div className="mb-6">
                <div className="relative">
                  <input
                    type="text"
                    placeholder="🔍 搜尋任務標題或描述..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full px-4 py-3 pl-12 rounded-xl border border-slate-200 bg-white text-slate-700 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent shadow-sm"
                  />
                  <svg
                    className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth="2"
                      d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
                    />
                  </svg>
                  {searchQuery && (
                    <button
                      onClick={() => setSearchQuery('')}
                      className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                    >
                      ✕
                    </button>
                  )}
                </div>
                {searchQuery && (
                  <div className="mt-2 text-sm text-slate-500">
                    找到 <span className="font-bold text-blue-600">{displayedTasks.length}</span>{' '}
                    個符合「{searchQuery}」的任務
                  </div>
                )}
              </div>

              {/* 篩選與排序 */}
              <div className="flex flex-wrap items-center gap-3 mb-6 bg-white p-3 rounded-xl border border-slate-200 shadow-sm">
                <select
                  value={taskFilterAssignee}
                  onChange={(e) => setTaskFilterAssignee(e.target.value)}
                  className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="ALL">👤 全部負責人</option>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </select>
                <select
                  value={taskFilterDept}
                  onChange={(e) => setTaskFilterDept(e.target.value)}
                  className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="ALL">🏢 全部部門</option>
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
                <select
                  value={taskFilterUrgency}
                  onChange={(e) => setTaskFilterUrgency(e.target.value)}
                  className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="ALL">⚡ 全部緊急度</option>
                  <option value="urgent">緊急</option>
                  <option value="high">高</option>
                  <option value="medium">中</option>
                  <option value="low">低</option>
                </select>
                <select
                  value={taskSort}
                  onChange={(e) =>
                    setTaskSort(e.target.value as 'deadline' | 'created' | 'urgency')
                  }
                  className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="deadline">排序：截止日</option>
                  <option value="created">排序：最新建立</option>
                  <option value="urgency">排序：緊急度</option>
                </select>
                {hasTaskFilters && (
                  <button
                    type="button"
                    onClick={clearTaskFilters}
                    className="px-3 py-1.5 text-sm font-bold text-blue-600 hover:underline"
                  >
                    清除篩選 ✕
                  </button>
                )}
              </div>

              <div className="flex gap-2 mb-6 overflow-x-auto pb-2">
                {['all', 'my_tasks', 'available', 'archived'].map((tab) => (
                  <button
                    key={tab}
                    onClick={() => {
                      setBoardTab(tab as any);
                      setSelectedTaskCategory(null);
                    }}
                    className={`px-4 py-2 rounded-lg text-sm font-bold whitespace-nowrap transition ${boardTab === tab ? 'bg-slate-800 text-white' : 'bg-white text-slate-500 border border-slate-200'}`}
                  >
                    {tab === 'all'
                      ? '總覽'
                      : tab === 'my_tasks'
                        ? '我的任務'
                        : tab === 'available'
                          ? '📋 待接取'
                          : '已封存'}
                  </button>
                ))}
              </div>
              {boardTab === 'all' ? (
                // 總覽：依狀態分組（進行中 → 已指派 → 待接取 → 已完成最近 10 筆）
                <div className="space-y-8">
                  {[
                    { key: TaskStatus.IN_PROGRESS, label: '🔵 進行中' },
                    { key: TaskStatus.ASSIGNED, label: '🟡 已指派待開始' },
                    { key: TaskStatus.OPEN, label: '📋 待接取' },
                    { key: TaskStatus.COMPLETED, label: '✅ 已完成' },
                  ].map(({ key, label }) => {
                    let groupTasks = displayedTasks.filter(
                      (t) => normalizeTaskStatus(t.status) === key
                    );
                    const total = groupTasks.length;
                    if (key === TaskStatus.COMPLETED) {
                      groupTasks = [...groupTasks]
                        .sort(
                          (a, b) =>
                            new Date(taskCompletedAt(b) || 0).getTime() -
                            new Date(taskCompletedAt(a) || 0).getTime()
                        )
                        .slice(0, 10);
                    }
                    if (total === 0) return null;
                    return (
                      <section key={key}>
                        <h3 className="flex items-center gap-2 text-sm font-black text-slate-500 uppercase mb-3">
                          {label}
                          <span className="px-2 py-0.5 bg-slate-100 rounded-full text-xs">
                            {total}
                          </span>
                          {key === TaskStatus.COMPLETED && total > 10 && (
                            <span className="text-xs font-bold text-slate-400">
                              （顯示最近 10 筆）
                            </span>
                          )}
                        </h3>
                        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
                          {groupTasks.map(renderTaskCard)}
                        </div>
                      </section>
                    );
                  })}
                  {displayedTasks.length === 0 && (
                    <div className="text-center py-20 text-slate-400 font-bold border-2 border-dashed rounded-2xl">
                      目前沒有任務
                    </div>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-6">
                  {displayedTasks.map(renderTaskCard)}
                  {displayedTasks.length === 0 && (
                    <div className="text-center py-20 text-slate-400 font-bold border-2 border-dashed rounded-2xl">
                      目前沒有任務
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Brand Footer */}
          <div className="text-center text-xs text-slate-400 py-4 border-t border-slate-100 mt-8">
            &copy; 2026 TaskFlow Pro
          </div>
        </div>
      </main>

      <CreateTaskModal
        isOpen={isCreateModalOpen}
        onClose={() => {
          setCreateModalOpen(false);
          setEditingTask(null);
        }}
        onSubmit={handleAddTask}
        users={users}
        currentUser={currentUser}
        departments={departments}
        editingTask={editingTask}
      />
      <UserModal
        isOpen={isUserModalOpen}
        onClose={() => {
          setUserModalOpen(false);
          setEditingUser(null);
        }}
        onSubmit={editingUser ? handleUpdateUser : handleAddUser}
        currentUser={currentUser}
        editingUser={editingUser}
        departments={departments}
      />
      {isChangePasswordOpen && (
        <ChangePasswordModal
          userId={currentUser.id}
          userName={currentUser.name}
          onClose={() => setChangePasswordOpen(false)}
          onSuccess={() => {}}
        />
      )}

      {/* 任務通知 */}
      <NotificationToast notifications={notifications} onDismiss={dismissNotification} />

      {/* 手機底部導航欄 */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 bg-white border-t border-slate-200 z-40 safe-area-pb">
        <div className="flex items-center justify-around px-2 py-2">
          <button
            onClick={() => {
              setCurrentPage('dashboard');
              setIsMobileMenuOpen(false);
            }}
            className={`flex flex-col items-center gap-1 px-3 py-2 rounded-xl transition active:scale-95 ${currentPage === 'dashboard' ? 'text-blue-600' : 'text-slate-400'}`}
          >
            <span className="text-xl">{MENU_LABELS['dashboard']?.icon}</span>
            <span className="text-[10px] font-bold">首頁</span>
          </button>
          <button
            onClick={() => {
              setCurrentPage('tasks');
              setIsMobileMenuOpen(false);
            }}
            className={`flex flex-col items-center gap-1 px-3 py-2 rounded-xl transition active:scale-95 ${currentPage === 'tasks' ? 'text-blue-600' : 'text-slate-400'}`}
          >
            <span className="text-xl">{MENU_LABELS['tasks']?.icon}</span>
            <span className="text-[10px] font-bold">任務</span>
          </button>
          <button
            onClick={() => {
              setCurrentPage('chat');
              setIsMobileMenuOpen(false);
            }}
            className={`flex flex-col items-center gap-1 px-3 py-2 rounded-xl transition active:scale-95 relative ${currentPage === 'chat' ? 'text-blue-600' : 'text-slate-400'}`}
          >
            <span className="text-xl">{MENU_LABELS['chat']?.icon}</span>
            {unreadChatCount > 0 && (
              <span className="absolute -top-1 -right-1 bg-red-500 text-white text-[10px] font-bold rounded-full w-5 h-5 flex items-center justify-center">
                {unreadChatCount > 9 ? '9+' : unreadChatCount}
              </span>
            )}
            <span className="text-[10px] font-bold">聊天</span>
          </button>
          <button
            onClick={() => {
              setCurrentPage('data_center');
              setIsMobileMenuOpen(false);
            }}
            className={`flex flex-col items-center gap-1 px-3 py-2 rounded-xl transition active:scale-95 ${currentPage === 'data_center' ? 'text-blue-600' : 'text-slate-400'}`}
          >
            <span className="text-xl">{MENU_LABELS['data_center']?.icon}</span>
            <span className="text-[10px] font-bold">數據</span>
          </button>
          <button
            onClick={() => setIsMobileMenuOpen(true)}
            className="flex flex-col items-center gap-1 px-3 py-2 rounded-xl transition active:scale-95 text-slate-400"
          >
            <span className="text-xl">☰</span>
            <span className="text-[10px] font-bold">更多</span>
          </button>
        </div>
      </nav>

      {/* 懸浮聊天功能（僅桌面版顯示，不在聊天頁面時顯示） */}
      <div className={currentPage === 'chat' ? 'hidden' : ''}>
        {/* 懸浮聊天按鈕 */}
        <FloatingChatButton
          unreadCount={unreadChatCount}
          onClick={() => setIsFloatingChatOpen(!isFloatingChatOpen)}
          isOpen={isFloatingChatOpen}
        />

        {/* 聊天列表彈窗 */}
        {isFloatingChatOpen && (
          <FloatingChatList
            currentUser={currentUser}
            users={users}
            channels={chatChannels}
            onSelectChat={handleOpenChat}
            onClose={() => setIsFloatingChatOpen(false)}
          />
        )}

        {/* 迷你聊天視窗（可開啟多個） */}
        {openChatWindows.map((window, index) => (
          <MiniChatWindow
            key={window.userId}
            currentUser={currentUser}
            targetUserId={window.userId}
            targetUserName={window.userName}
            channelId={window.channelId}
            position={index}
            onClose={() => handleCloseChatWindow(window.userId)}
            onMinimize={() => handleMinimizeChatWindow(window.userId)}
            isMinimized={window.isMinimized}
          />
        ))}
      </div>
    </div>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <AppContent />
      <GlobalDialogs />
    </ToastProvider>
  );
}
