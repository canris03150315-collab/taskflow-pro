import {
  User,
  Role,
  DepartmentDef,
  DEFAULT_DEPARTMENTS,
  Task,
  Announcement,
  Report,
  FinanceRecord,
  Suggestion,
  Memo,
  RoutineTemplate,
  AttendanceRecord,
  SystemLog,
  PerformanceReview,
  ChatChannel,
  ChatMessage,
  TaskStatus,
  Urgency,
  MenuItemId,
  DEFAULT_MENU_GROUPS,
  MenuGroup,
  RoutineRecord,
  ReviewMetrics,
} from '../types';
import type {
  TodayResponse,
  DaysResponse,
  ShiftRule,
  AbsenceReply,
} from '../components/attendance/attendanceModel';
import type {
  MyFixes,
  PunchFix,
  PunchFixKind,
  PunchFixReviewItem,
} from '../components/attendance/punchFixModel';
import type {
  RangeResult,
  WorkLogRow,
  TaskRow,
  FinanceRow,
  PerfRow,
} from '../components/datacenter/dataCenterModel';

// 數據中心的區間查詢：不吞錯誤（失敗就丟出帶後端訊息的錯誤，由畫面顯示並可重試）
const rangeQuery = (from: string, to: string, department?: string) =>
  `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}` +
  (department ? `&department=${encodeURIComponent(department)}` : '');

// ============================================================================
// CONFIGURATION
// ============================================================================

const USE_MOCK_API = false;
const API_BASE_URL = (import.meta as any).env?.VITE_API_URL || '/api';

const MOCK_DB = {
  users: [] as User[],
  departments: [...DEFAULT_DEPARTMENTS],
  tasks: [] as Task[],
  announcements: [] as Announcement[],
  reports: [] as Report[],
  finance: [] as FinanceRecord[],
  suggestions: [] as Suggestion[],
  memos: [] as Memo[],
  routineTemplates: [] as RoutineTemplate[],
  attendance: [] as AttendanceRecord[],
  performance: [] as PerformanceReview[],
  logs: [] as SystemLog[],
  chatChannels: [] as ChatChannel[],
  chatMessages: [] as ChatMessage[],
  settings: {
    menuGroups: DEFAULT_MENU_GROUPS as MenuGroup[],
  },
};

const STORAGE_KEY = 'TASKFLOW_PRO_DB_V2';

const loadFromStorage = () => {
  const data = localStorage.getItem(STORAGE_KEY);
  if (data) {
    try {
      const parsed = JSON.parse(data);
      Object.keys(parsed).forEach((key) => {
        if ((MOCK_DB as any)[key] !== undefined && parsed[key] !== undefined) {
          (MOCK_DB as any)[key] = parsed[key];
        }
      });
      if (MOCK_DB.attendance) {
        MOCK_DB.attendance.forEach((r) => {
          if (!r.status) r.status = r.clockOut ? 'OFFLINE' : 'ONLINE';
        });
      }
    } catch (e) {
      console.error('Failed to load mock DB', e);
    }
  }
};

const saveToStorage = () => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(MOCK_DB));
};

if (USE_MOCK_API) {
  loadFromStorage();
}

const delay = (ms = 400) => new Promise((resolve) => setTimeout(resolve, ms));

// 目前登入的 token（REST 與 WebSocket AUTH 共用同一個來源）
export const getAuthToken = (): string | null => localStorage.getItem('auth_token');

const getAuthHeaders = () => {
  const token = localStorage.getItem('auth_token');
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
};

export const request = async <T>(method: string, endpoint: string, body?: any): Promise<T> => {
  try {
    const response = await fetch(`${API_BASE_URL}${endpoint}`, {
      method,
      headers: getAuthHeaders(),
      body: body ? JSON.stringify(body) : undefined,
    });

    const text = await response.text();
    const data = text ? JSON.parse(text) : {};

    if (!response.ok) {
      const errorMessage = data.error || `API Error: ${response.statusText}`;
      const err = new Error(errorMessage);
      (err as any).status = response.status;
      // 補登 API 的錯誤會帶 code（如 HAS_MISSING）與 item（該天的漏卡紀錄）；message 不受影響
      if (data.code !== undefined) (err as any).code = data.code;
      if (data.item !== undefined) (err as any).item = data.item;
      throw err;
    }

    return data;
  } catch (error) {
    // Suppress console noise for 403 (expected for EMPLOYEE role on restricted endpoints)
    if (!((error as any).status === 403)) {
      console.error(`Request failed: ${method} ${endpoint}`, error);
    }
    throw error;
  }
};

const RealApi = {
  auth: {
    login: async (username: string, password: string): Promise<User | undefined> => {
      const res = await request<{ user: User; token: string }>('POST', '/auth/login', {
        username,
        password,
      });
      if (res.token) {
        localStorage.setItem('auth_token', res.token);
        return res.user;
      }
      return undefined;
    },
    setup: async (userData: any): Promise<User> => {
      const res = await request<{ user: User; token: string }>('POST', '/auth/setup', userData);
      if (res.token) {
        localStorage.setItem('auth_token', res.token);
      }
      return res.user;
    },
    verify: async (): Promise<User | null> => {
      try {
        const token = localStorage.getItem('auth_token');
        if (!token) return null;
        const res = await request<{ user: User }>('POST', '/auth/verify', {});
        return res.user;
      } catch (error) {
        localStorage.removeItem('auth_token');
        return null;
      }
    },
    logout: () => {
      localStorage.removeItem('auth_token');
    },
    checkSetup: async (): Promise<{ needsSetup: boolean; userCount: number }> => {
      return request<{ needsSetup: boolean; userCount: number }>('GET', '/auth/setup/check');
    },
    changePassword: (userId: string, currentPassword: string, newPassword: string) =>
      request<{ success: boolean }>('POST', `/users/${userId}/change-password`, {
        currentPassword,
        newPassword,
      }),
  },
  users: {
    getAll: async (): Promise<User[]> => {
      try {
        const response = await request<{ users: any[] } | any[]>('GET', '/users');
        const users = Array.isArray(response) ? response : response.users || [];
        return users.map((u: any) => ({
          ...u,
          password: u.password || '',
          permissions: u.permissions || [],
        }));
      } catch (error) {
        // 403 is expected for EMPLOYEE role — silently return empty
        if ((error as any).status !== 403) {
          console.error('Failed to get users', error);
        }
        return [];
      }
    },
    create: async (user: User) => {
      const response = await request<{ user: User; message: string }>('POST', '/users', user);
      return response.user;
    },
    update: (user: User) => request<User>('PUT', `/users/${user.id}`, user),
    getById: async (id: string): Promise<User | null> => {
      try {
        const response = await request<any>('GET', `/users/${id}`);
        return response
          ? {
              ...response,
              password: response.password || '',
              permissions: response.permissions || [],
            }
          : null;
      } catch (error) {
        console.error('Failed to get user by id', error);
        return null;
      }
    },
    delete: (id: string, force?: boolean) =>
      request<void>('DELETE', `/users/${id}${force ? '?force=true' : ''}`),
    setActive: (id: string, active: boolean) =>
      request<{ message: string }>('POST', `/users/${id}/set-active`, { active }),
    updateAvatar: async (userId: string, avatar: string) => {
      return await request<{ avatar: string; message: string }>('POST', `/users/${userId}/avatar`, {
        avatar,
      });
    },
  },
  departments: {
    getAll: async (): Promise<DepartmentDef[]> => {
      try {
        const response = await request<{ departments: any[] } | any[]>('GET', '/departments');
        return Array.isArray(response) ? response : response.departments || [];
      } catch (error) {
        console.error('Failed to get departments', error);
        return [];
      }
    },
    create: async (dept: DepartmentDef) => {
      const response = await request<{ department: DepartmentDef; message: string }>(
        'POST',
        '/departments',
        dept
      );
      return response.department;
    },
    update: async (dept: DepartmentDef) => {
      const response = await request<{ department: DepartmentDef; message: string }>(
        'PUT',
        `/departments/${dept.id}`,
        dept
      );
      return response.department;
    },
    delete: (id: string) => request<void>('DELETE', `/departments/${id}`),
  },
  tasks: {
    getRange: (from: string, to: string, department?: string) =>
      request<RangeResult<TaskRow>>('GET', `/tasks/range?${rangeQuery(from, to, department)}`),
    getAll: async (): Promise<Task[]> => {
      const response = await request<{ tasks: any[]; pagination?: any }>('GET', '/tasks');
      return (response.tasks || []).map((task: any) => ({
        id: task.id,
        title: task.title,
        description: task.description,
        urgency: task.urgency,
        deadline: task.deadline,
        createdAt: task.created_at,
        status: task.status,
        targetDepartment: task.target_department,
        assignedToUserId: task.assigned_to_user_id,
        assignedToDepartment: task.assigned_to_department,
        acceptedByUserId: task.accepted_by_user_id,
        completionNotes: task.completion_notes,
        progress: task.progress || 0,
        createdBy: task.created_by,
        isArchived: task.is_archived === 1 || task.is_archived === true,
        timeline: task.timeline || [],
        unreadUpdatesForUserIds: task.unread_updates_for_user_ids || [],
      }));
    },
    create: (task: Task) => request<Task>('POST', '/tasks', task),
    update: (task: Task) => request<Task>('PUT', `/tasks/${task.id}`, task),
    updateProgress: (id: string, updates: Partial<Task>) =>
      request<void>('PUT', `/tasks/${id}`, updates),
    accept: (id: string) => request<{ task: any }>('POST', `/tasks/${id}/accept`, {}),
    delete: (id: string) => request<void>('DELETE', `/tasks/${id}`),
    timelineImages: {
      async upload(taskId: string, timelineId: string, file: File): Promise<any> {
        const form = new FormData();
        form.append('file', file);
        const token = localStorage.getItem('auth_token');
        const res = await fetch(`/api/tasks/${taskId}/timeline/${timelineId}/images`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
          body: form,
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error || `上傳失敗 (${res.status})`);
        }
        return res.json();
      },
      getUrl(hash: string, filename: string): string {
        return `/api/tasks/timeline-images/${hash}/${encodeURIComponent(filename)}`;
      },
      async fetchBlobUrl(hash: string, filename: string): Promise<string> {
        const token = localStorage.getItem('auth_token');
        const res = await fetch(
          `/api/tasks/timeline-images/${hash}/${encodeURIComponent(filename)}`,
          {
            headers: { Authorization: `Bearer ${token}` },
          }
        );
        if (!res.ok) throw new Error(`載入圖片失敗 (${res.status})`);
        const blob = await res.blob();
        return URL.createObjectURL(blob);
      },
      async delete(taskId: string, timelineId: string, hash: string): Promise<void> {
        await request<void>('DELETE', `/tasks/${taskId}/timeline/${timelineId}/images/${hash}`);
      },
    },
  },
  announcements: {
    getAll: async (): Promise<Announcement[]> => {
      try {
        const response = await request<{ announcements: any[] }>('GET', '/announcements');
        return (response.announcements || []).map((a: any) => ({
          ...a,
          readBy: a.read_by || a.readBy || [],
          createdAt: a.created_at || a.createdAt,
        }));
      } catch (error) {
        console.error('Failed to get announcements', error);
        return [];
      }
    },
    create: (ann: Announcement) => request<Announcement>('POST', '/announcements', ann),
    update: (id: string, ann: Partial<Announcement>) =>
      request<Announcement>('PUT', `/announcements/${id}`, ann),
    delete: (id: string) => request<void>('DELETE', `/announcements/${id}`),
    markRead: (id: string, userId: string) =>
      request<void>('POST', `/announcements/${id}/read`, { userId }),
  },
  reports: {
    getAll: async (): Promise<Report[]> => {
      try {
        const response = await request<{ reports: any[] }>('GET', '/reports');
        return (response.reports || []).map((r: any) => ({
          ...r,
          createdAt: r.created_at || r.createdAt,
          userId: r.user_id || r.userId,
        }));
      } catch (error) {
        console.error('Failed to get reports', error);
        return [];
      }
    },
    create: (report: Report) => request<Report>('POST', '/reports', report),
    update: (id: string, content: any) => request<Report>('PUT', `/reports/${id}`, { content }),
    delete: (id: string) => request<void>('DELETE', `/reports/${id}`),
    approval: {
      checkStatus: async (
        authId: string
      ): Promise<{ isAuthorized: boolean; authorization: any | null }> => {
        try {
          return await request<{ isAuthorized: boolean; authorization: any | null }>(
            'GET',
            '/reports/approval/status'
          );
        } catch (error) {
          console.error('Failed to check approval status', error);
          return { isAuthorized: false, authorization: null };
        }
      },
      getPending: async (): Promise<{ pending: any[] }> => {
        try {
          return await request<{ pending: any[] }>('GET', '/reports/approval/pending');
        } catch (error) {
          console.error('Failed to get pending approvals', error);
          return { pending: [] };
        }
      },
      revoke: async (authId: string | undefined): Promise<void> => {
        return request<void>('POST', `/reports/approval/revoke`, { authorizationId: authId });
      },
      getAuditLog: async (params: {
        action?: string;
        startDate?: string;
        endDate?: string;
        limit?: number;
        offset?: number;
      }): Promise<{ logs: any[]; total: number }> => {
        try {
          const query = new URLSearchParams();
          if (params.action && params.action !== 'ALL') query.append('action', params.action);
          if (params.startDate) query.append('startDate', params.startDate);
          if (params.endDate) query.append('endDate', params.endDate);
          if (params.limit) query.append('limit', params.limit.toString());
          if (params.offset) query.append('offset', params.offset.toString());
          const qs = query.toString();
          return await request<{ logs: any[]; total: number }>(
            'GET',
            `/reports/approval/audit-log${qs ? '?' + qs : ''}`
          );
        } catch (error) {
          console.error('Failed to get audit log', error);
          return { logs: [], total: 0 };
        }
      },
    },
  },
  finance: {
    getRange: (from: string, to: string, department?: string) =>
      request<RangeResult<FinanceRow>>('GET', `/finance/range?${rangeQuery(from, to, department)}`),
    getAll: async (): Promise<FinanceRecord[]> => {
      try {
        const response = await request<{ records: any[] }>('GET', '/finance');
        return (response.records || []).map((r: any) => ({
          ...r,
          departmentId: r.department_id || r.departmentId,
          ownerId: r.owner_id || r.ownerId,
          recordedBy: r.recorded_by || r.recordedBy,
        }));
      } catch (error) {
        console.error('Failed to get finance', error);
        return [];
      }
    },
    create: (record: FinanceRecord) => request<FinanceRecord>('POST', '/finance', record),
    confirm: (id: string) => request<void>('POST', `/finance/${id}/confirm`),
    delete: (id: string) => request<void>('DELETE', `/finance/${id}`),
  },
  forum: {
    getAll: async (): Promise<Suggestion[]> => {
      try {
        const response = await request<{ suggestions: any[] }>('GET', '/forum');
        return (response.suggestions || []).map((s: any) => ({
          ...s,
          authorId: s.author_id || s.authorId,
          targetDeptId: s.target_dept_id || s.targetDeptId,
          isAnonymous: s.is_anonymous === 1 || s.isAnonymous,
          createdAt: s.created_at || s.createdAt,
          upvotes: s.upvotes || [],
          comments: s.comments || [],
        }));
      } catch (error) {
        console.error('Failed to get forum', error);
        return [];
      }
    },
    create: (sug: Suggestion) => request<Suggestion>('POST', '/forum', sug),
    update: (sug: Suggestion) => request<Suggestion>('PUT', `/forum/${sug.id}`, sug),
    addComment: (suggestionId: string, content: string, isOfficial: boolean) =>
      request<{ comment: any }>('POST', `/forum/${suggestionId}/comments`, {
        content,
        is_official: isOfficial,
      }),
  },
  memos: {
    getAll: async (userId: string): Promise<Memo[]> => {
      try {
        const response = await request<{ memos: any[] }>('GET', `/memos`);
        return (response.memos || []).map((m: any) => ({
          ...m,
          userId: m.user_id || m.userId,
          createdAt: m.created_at || m.createdAt,
          todos: m.todos || [],
        }));
      } catch (error) {
        console.error('Failed to get memos', error);
        return [];
      }
    },
    create: (memo: Memo) => request<Memo>('POST', '/memos', memo),
    update: (memo: Memo) => request<Memo>('PUT', `/memos/${memo.id}`, memo),
    delete: (id: string) => request<void>('DELETE', `/memos/${id}`),
  },
  routines: {
    getTemplates: async (): Promise<RoutineTemplate[]> => {
      await delay();
      return [...MOCK_DB.routineTemplates];
    },
    saveTemplate: async (tpl: RoutineTemplate): Promise<RoutineTemplate> => {
      await delay();
      const idx = MOCK_DB.routineTemplates.findIndex((t) => t.id === tpl.id);
      if (idx !== -1) {
        MOCK_DB.routineTemplates[idx] = tpl;
      } else {
        MOCK_DB.routineTemplates.push(tpl);
      }
      saveToStorage();
      return tpl;
    },
    deleteTemplate: async (id: string): Promise<void> => {
      await delay();
      MOCK_DB.routineTemplates = MOCK_DB.routineTemplates.filter((t) => t.id !== id);
      saveToStorage();
    },
    markAsRead: async (userId: string, templateId: string): Promise<void> => {
      await delay();
      const tpl = MOCK_DB.routineTemplates.find((t) => t.id === templateId);
      if (tpl) {
        if (!tpl.readBy) tpl.readBy = [];
        if (!tpl.readBy.includes(userId)) {
          tpl.readBy.push(userId);
          saveToStorage();
        }
      }
    },
    getTodayRecord: async (userId: string, deptId: string): Promise<RoutineRecord | null> => {
      await delay();
      // Simplified mock
      return null;
    },
    getHistory: async (): Promise<RoutineRecord[]> => {
      await delay();
      return [];
    },
    toggleItem: async (recordId: string, index: number, isCompleted: boolean): Promise<void> => {
      await delay();
    },
  },
  attendance: {
    getTodayStatus: async (userId: string): Promise<AttendanceRecord | null> => {
      try {
        const response = await request<{ today: { record: any } }>('GET', `/attendance/status`);
        const record = response.today?.record;
        if (!record) return null;
        return {
          id: record.id,
          userId: record.user_id,
          date: record.date,
          clockIn: record.clock_in,
          clockOut: record.clock_out || null,
          durationMinutes: record.duration_minutes || 0,
          status: record.status,
          clockoutMissing: Boolean(record.clockout_missing),
          locationLat: record.location_lat ?? null,
          locationLng: record.location_lng ?? null,
          locationAddress: record.location_address ?? null,
        };
      } catch (error) {
        console.error('Failed to get attendance status', error);
        return null;
      }
    },
    /** 同 getTodayStatus，但請求失敗會拋錯（不把「查不到」誤當成「沒有紀錄」）；回到前景重抓狀態用 */
    getStatus: async (): Promise<AttendanceRecord | null> => {
      const response = await request<{ today: { record: any } }>('GET', `/attendance/status`);
      const record = response.today?.record;
      if (!record) return null;
      return {
        id: record.id,
        userId: record.user_id,
        date: record.date,
        clockIn: record.clock_in,
        clockOut: record.clock_out || null,
        durationMinutes: record.duration_minutes || 0,
        status: record.status,
        clockoutMissing: Boolean(record.clockout_missing),
        locationLat: record.location_lat ?? null,
        locationLng: record.location_lng ?? null,
        locationAddress: record.location_address ?? null,
      };
    },
    getHistory: async (): Promise<AttendanceRecord[]> => {
      const response = await request<{ records: any[] }>('GET', `/attendance`);
      return (response.records || []).map((r: any) => ({
        id: r.id,
        userId: r.user_id,
        date: r.date,
        clockIn: r.clock_in,
        clockOut: r.clock_out,
        durationMinutes: r.duration_minutes,
        status: r.status,
        clockoutMissing: Boolean(r.clockout_missing),
        isManual: Boolean(r.is_manual),
        manualReason: r.manual_reason || null,
        manualBy: r.manual_by || null,
        manualAt: r.manual_at || null,
        locationLat: r.location_lat ?? null,
        locationLng: r.location_lng ?? null,
        locationAddress: r.location_address ?? null,
      }));
    },
    clockIn: async (
      userId: string,
      location?: { lat: number; lng: number; address?: string } | null
    ): Promise<AttendanceRecord> => {
      const body: Record<string, unknown> = {};
      if (location) {
        body.location_lat = location.lat;
        body.location_lng = location.lng;
        if (location.address) body.location_address = location.address;
      }
      const response = await request<{ record: any }>('POST', '/attendance/clock-in', body);
      const record = response.record;
      return {
        id: record.id,
        userId: userId,
        date: record.date,
        clockIn: record.clock_in,
        clockOut: record.clock_out || null,
        durationMinutes: record.duration_minutes || 0,
        status: record.status || 'ONLINE',
        clockoutMissing: Boolean(record.clockout_missing),
        locationLat: record.location_lat ?? null,
        locationLng: record.location_lng ?? null,
        locationAddress: record.location_address ?? null,
      };
    },
    clockOut: async (
      recordId: string,
      location?: { lat: number; lng: number; address?: string } | null
    ): Promise<AttendanceRecord & { attemptedAt?: string }> => {
      const body: Record<string, unknown> = { id: recordId };
      if (location) {
        body.location_lat = location.lat;
        body.location_lng = location.lng;
        if (location.address) body.location_address = location.address;
      }
      const response = await request<{ record: any; attemptedAt?: string }>(
        'POST',
        '/attendance/clock-out',
        body
      );
      const record = response.record;
      return {
        // 超過 13 小時才按下班時，伺服器回「剛才按下班的時間」，補登面板當建議用
        ...(response.attemptedAt ? { attemptedAt: response.attemptedAt } : {}),
        id: record.id,
        userId: record.user_id,
        date: record.date,
        clockIn: record.clock_in,
        clockOut: record.clock_out,
        durationMinutes: record.duration_minutes,
        status: record.status || 'OFFLINE',
        clockoutMissing: Boolean(record.clockout_missing),
        locationLat: record.location_lat ?? null,
        locationLng: record.location_lng ?? null,
        locationAddress: record.location_address ?? null,
      };
    },
    manualEntry: async (
      userId: string,
      date: string,
      clockIn: string,
      clockOut: string,
      reason: string
    ): Promise<any> => {
      const response = await request<{ success: boolean; mode: string; record: any }>(
        'POST',
        '/attendance/manual',
        {
          userId,
          date,
          clockIn,
          clockOut,
          reason,
        }
      );
      return response;
    },
    updateManualEntry: async (
      id: string,
      clockIn: string,
      clockOut: string,
      reason: string
    ): Promise<any> => {
      const response = await request<{ success: boolean; record: any }>(
        'PUT',
        `/attendance/manual/${id}`,
        {
          clockIn,
          clockOut,
          reason,
        }
      );
      return response;
    },
    // BOSS / MANAGER / SUPERVISOR — edit any attendance record (snake_case fields)
    update: async (
      id: string,
      body: { clock_in?: string; clock_out?: string; notes?: string }
    ): Promise<any> => {
      return request<{ success: boolean; record: any }>('PUT', `/attendance/${id}`, body);
    },
    // BOSS / MANAGER / SUPERVISOR — delete an attendance record
    delete: async (id: string): Promise<void> => {
      await request<{ success: boolean }>('DELETE', `/attendance/${id}`);
    },

    // ---- 出勤升級（計畫 4.2、4.7）：回應形狀見 docs/superpowers/plans/2026-12-07-attendance-api.md ----

    /** 上班（冪等）。不帶位置；位置由 updateLocation 事後補上。 */
    clockInEx: async (
      userId: string,
      opts?: { forgotPrevious?: boolean; forgotPreviousId?: string }
    ): Promise<{
      record: AttendanceRecord | null;
      alreadyClockedIn: boolean;
      forgotPreviousAborted: boolean;
      flaggedRecordIds: string[];
      message: string;
    }> => {
      const body: Record<string, unknown> = {};
      if (opts?.forgotPrevious) body.forgotPrevious = true;
      if (opts?.forgotPrevious && opts.forgotPreviousId)
        body.forgotPreviousId = opts.forgotPreviousId;
      const res = await request<{
        record: any;
        alreadyClockedIn?: boolean;
        forgotPreviousAborted?: boolean;
        flaggedRecordIds?: string[];
        message?: string;
      }>('POST', '/attendance/clock-in', body);
      const r = res.record;
      return {
        record: r
          ? {
              id: r.id,
              userId: r.user_id || userId,
              date: r.date,
              clockIn: r.clock_in,
              clockOut: r.clock_out || null,
              durationMinutes: r.duration_minutes || 0,
              status: r.status || 'ONLINE',
              clockoutMissing: Boolean(r.clockout_missing),
              locationLat: r.location_lat ?? null,
              locationLng: r.location_lng ?? null,
              locationAddress: r.location_address ?? null,
            }
          : null,
        alreadyClockedIn: Boolean(res.alreadyClockedIn),
        forgotPreviousAborted: Boolean(res.forgotPreviousAborted),
        flaggedRecordIds: res.flaggedRecordIds || [],
        message: res.message || '',
      };
    },
    /** 背景補位置（只有該筆原本沒座標才會寫入）；呼叫端自行吞掉失敗 */
    updateLocation: async (
      recordId: string,
      loc: { lat: number; lng: number; address?: string }
    ): Promise<{ updated: boolean }> => {
      const body: Record<string, unknown> = { lat: loc.lat, lng: loc.lng };
      if (loc.address) body.address = loc.address;
      const res = await request<{ updated?: boolean }>(
        'PATCH',
        `/attendance/${recordId}/location`,
        body
      );
      return { updated: Boolean(res.updated) };
    },
    /** 今日出勤總覽（BOSS／MANAGER 全部、SUPERVISOR 本部門、EMPLOYEE 403） */
    getToday: async (department?: string): Promise<TodayResponse> => {
      const qs =
        department && department !== 'ALL' ? `?department=${encodeURIComponent(department)}` : '';
      return request<TodayResponse & { success: boolean }>('GET', `/attendance/today${qs}`);
    },
    /** 一人一天一列（後端彙整好的） */
    getDays: async (params: {
      from?: string;
      to?: string;
      department?: string;
      userId?: string;
    }): Promise<DaysResponse> => {
      const q: string[] = [];
      if (params.from) q.push(`from=${encodeURIComponent(params.from)}`);
      if (params.to) q.push(`to=${encodeURIComponent(params.to)}`);
      if (params.department && params.department !== 'ALL')
        q.push(`department=${encodeURIComponent(params.department)}`);
      if (params.userId) q.push(`userId=${encodeURIComponent(params.userId)}`);
      return request<DaysResponse & { success: boolean }>(
        'GET',
        `/attendance/days${q.length ? `?${q.join('&')}` : ''}`
      );
    },
    /** 補登下班：只動這一筆的下班時間 */
    resolve: async (
      recordId: string,
      body: { clockOut: string; clockOutDate?: string; reason: string }
    ): Promise<any> => {
      return request<{ success: boolean; record: any }>(
        'POST',
        `/attendance/${recordId}/resolve`,
        body
      );
    },
    /** 各部門上班時間；noFixedDepartments 是標記為「不用設時間」的部門（缺欄位補空陣列） */
    getShiftRules: async (): Promise<{ rules: ShiftRule[]; noFixedDepartments: string[] }> => {
      const res = await request<{ rules: ShiftRule[]; noFixedDepartments?: string[] }>(
        'GET',
        '/attendance/shift-rules'
      );
      return { rules: res.rules || [], noFixedDepartments: res.noFixedDepartments || [] };
    },
    /** startTime=null 代表取消該部門設定 */
    setShiftRule: async (
      departmentId: string,
      body: { startTime: string | null; graceMinutes?: number }
    ): Promise<any> => {
      return request<{ success: boolean; rule: ShiftRule | null }>(
        'PUT',
        `/attendance/shift-rules/${encodeURIComponent(departmentId)}`,
        body
      );
    },
    /**
     * 標記或復原「不用設時間」。replaceTime:true 才能蓋掉已有的時間（面板明知有時間才帶）；
     * 該部門剛被別人設了時間時後端回 409，錯誤的 status 是 409。
     */
    setNoFixedHours: async (
      departmentId: string,
      body: { noFixedHours: boolean; replaceTime?: true }
    ): Promise<any> => {
      return request<{ success: boolean; rule: ShiftRule | null }>(
        'PUT',
        `/attendance/shift-rules/${encodeURIComponent(departmentId)}`,
        body
      );
    },
    /**
     * 補登申請。失敗時丟出與其他 API 相同的 Error（message 是後端中文訊息、status 是 HTTP 狀態碼），
     * 另外帶 code（例如 409 的 'HAS_MISSING'）與 item（該天的漏卡紀錄，可能沒有）。
     * 沒拿到回應（斷線、逾時）的錯誤沒有 status。
     */
    fixes: {
      /** 我的漏卡清單與申請狀態（隨打卡卡片載入、回前景、送出後更新） */
      mine: async (): Promise<MyFixes> => {
        const res = await request<MyFixes & { success: boolean }>('GET', '/attendance/fixes/mine');
        return {
          nowIso: res.nowIso,
          missing: res.missing || [],
          requests: res.requests || [],
          absent: Array.isArray(res.absent) ? res.absent : [],
        };
      },
      /**
       * 送出申請。CLOCK_OUT 帶 recordId；FULL_DAY 帶 date 與 clockIn（HH:mm）。
       * clockOut 是 HH:mm；下班在隔天時 clockOutDate 帶隔天日期。
       */
      submit: async (body: {
        kind: PunchFixKind;
        recordId?: string;
        date?: string;
        clockIn?: string;
        clockOut: string;
        clockOutDate?: string;
        reason: string;
      }): Promise<PunchFix> => {
        const res = await request<{ request: PunchFix }>('POST', '/attendance/fixes', body);
        return res.request;
      },
      /** 修改等確認或已退回的申請（重送）；version 是目前看到的版本號 */
      edit: async (
        id: string,
        body: {
          version: number;
          clockIn?: string;
          clockOut: string;
          clockOutDate?: string;
          reason: string;
        }
      ): Promise<PunchFix> => {
        const res = await request<{ request: PunchFix }>(
          'PUT',
          `/attendance/fixes/${encodeURIComponent(id)}`,
          body
        );
        return res.request;
      },
      withdraw: async (id: string, version: number): Promise<PunchFix> => {
        const res = await request<{ request: PunchFix }>(
          'POST',
          `/attendance/fixes/${encodeURIComponent(id)}/withdraw`,
          { version }
        );
        return res.request;
      },
      /** 標記已看過結果（已確認、主管已直接處理）；之後 mine 不再回傳 */
      seen: async (id: string): Promise<void> => {
        await request<{ success: boolean }>(
          'POST',
          `/attendance/fixes/${encodeURIComponent(id)}/seen`,
          {}
        );
      },
      /** 面板主動跳出一次就記一次（伺服器計數，換裝置不重算）；回傳目前次數 */
      prompt: async (recordId: string): Promise<number> => {
        const res = await request<{ count: number }>('POST', '/attendance/fixes/prompt', {
          recordId,
        });
        return res.count;
      },
      /** 整天沒打卡：員工回覆「不是漏打」；之後這一天不再提醒，也不會建立假單 */
      absentReply: async (date: string, reply: AbsenceReply, note?: string): Promise<void> => {
        await request<{ success: boolean }>('POST', '/attendance/fixes/absent-reply', {
          date,
          reply,
          ...(note !== undefined ? { note } : {}),
        });
      },
      /** 主管清單：pending＝等我確認；done＝近 60 天已處理（最多 100 筆） */
      review: async (status: 'pending' | 'done' = 'pending'): Promise<PunchFixReviewItem[]> => {
        const res = await request<{ requests: PunchFixReviewItem[] }>(
          'GET',
          `/attendance/fixes/review?status=${status}`
        );
        return res.requests || [];
      },
      approve: async (id: string, version: number): Promise<PunchFix> => {
        const res = await request<{ request: PunchFix }>(
          'POST',
          `/attendance/fixes/${encodeURIComponent(id)}/approve`,
          { version }
        );
        return res.request;
      },
      reject: async (id: string, version: number, reason: string): Promise<PunchFix> => {
        const res = await request<{ request: PunchFix }>(
          'POST',
          `/attendance/fixes/${encodeURIComponent(id)}/reject`,
          { version, reason }
        );
        return res.request;
      },
    },
  },
  chat: {
    getChannels: async (userId: string): Promise<ChatChannel[]> => {
      try {
        const response = await request<{ channels: any[] }>('GET', '/chat/channels');
        return (response.channels || []).map((ch: any) => ({
          id: ch.id,
          type: ch.type,
          name: ch.name,
          participants: ch.participants || [],
          lastMessage:
            ch.lastMessage || ch.last_message
              ? {
                  id: (ch.lastMessage || ch.last_message).id,
                  channelId:
                    (ch.lastMessage || ch.last_message).channel_id ||
                    (ch.lastMessage || ch.last_message).channelId,
                  userId:
                    (ch.lastMessage || ch.last_message).user_id ||
                    (ch.lastMessage || ch.last_message).userId,
                  userName:
                    (ch.lastMessage || ch.last_message).user_name ||
                    (ch.lastMessage || ch.last_message).userName,
                  avatar: (ch.lastMessage || ch.last_message).avatar,
                  content: (ch.lastMessage || ch.last_message).content,
                  timestamp: (ch.lastMessage || ch.last_message).timestamp,
                  readBy:
                    (ch.lastMessage || ch.last_message).read_by ||
                    (ch.lastMessage || ch.last_message).readBy ||
                    [],
                }
              : undefined,
          unreadCount: ch.unreadCount || ch.unread_count || 0,
          participantDetails: ch.participantDetails || ch.participant_details,
          created_at: ch.created_at,
        }));
      } catch (error) {
        console.error('Failed to get channels', error);
        return [];
      }
    },
    getMessages: async (
      channelId: string,
      options?: { limit?: number; before?: string; after?: string }
    ): Promise<{ messages: ChatMessage[]; hasMore: boolean }> => {
      const params = new URLSearchParams();
      if (options?.limit) params.append('limit', options.limit.toString());
      if (options?.before) params.append('before', options.before);
      if (options?.after) params.append('after', options.after);
      const queryString = params.toString();
      const response = await request<{ messages: any[]; hasMore?: boolean }>(
        'GET',
        `/chat/channels/${channelId}/messages${queryString ? `?${queryString}` : ''}`
      );
      return {
        messages: (response.messages || []).map((m: any) => ({
          id: m.id,
          channelId: m.channelId || m.channel_id,
          userId: m.userId || m.user_id,
          userName: m.userName || m.user_name,
          avatar: m.avatar,
          content: m.content,
          timestamp: m.timestamp || m.created_at,
          readBy: m.read_by || m.readBy || [],
        })),
        hasMore: response.hasMore || false,
      };
    },
    sendMessage: async (
      channelId: string,
      userId: string,
      content: string,
      sender: User
    ): Promise<ChatMessage> => {
      const response = await request<{ message: any }>(
        'POST',
        `/chat/channels/${channelId}/messages`,
        { content }
      );
      const m = response.message;
      return {
        id: m.id,
        channelId: m.channelId || m.channel_id,
        userId: m.userId || m.user_id,
        userName: m.userName || m.user_name,
        avatar: m.avatar,
        content: m.content,
        timestamp: m.timestamp,
        readBy: m.read_by || m.readBy || [],
      };
    },
    markRead: async (channelId: string, userId: string): Promise<void> => {
      await request('POST', `/chat/channels/${channelId}/read`, {});
    },
    createDirectChannel: async (userId1: string, userId2: string): Promise<ChatChannel> => {
      const response = await request<any>('POST', '/chat/channels/direct', {
        user1: userId1,
        user2: userId2,
      });
      const ch = response.channel || response;
      return {
        id: ch.id,
        type: ch.type || 'DIRECT',
        name: ch.name || '',
        participants: Array.isArray(ch.participants) ? ch.participants : [],
        unreadCount: ch.unreadCount || ch.unread_count || 0,
      };
    },
    createGroupChannel: async (name: string, participantIds: string[]): Promise<ChatChannel> => {
      const response = await request<any>('POST', '/chat/channels', {
        type: 'GROUP',
        name: name,
        participant_ids: participantIds,
      });
      const ch = response.channel || response;
      return {
        id: ch.id,
        type: ch.type || 'GROUP',
        name: ch.name || name,
        participants: Array.isArray(ch.participants) ? ch.participants : participantIds,
        unreadCount: ch.unreadCount || ch.unread_count || 0,
      };
    },
    getUsers: async (): Promise<User[]> => {
      try {
        const response = await request<{ users: any[] }>('GET', '/chat/users');
        return (response.users || []).map((u: any) => ({
          id: u.id,
          name: u.name,
          avatar: u.avatar,
          department: u.department,
          role: u.role,
          username: u.username || '',
          password: '',
          permissions: u.permissions || [],
        }));
      } catch (error) {
        console.error('Failed to get chat users', error);
        return [];
      }
    },
    recallMessage: async (channelId: string, messageId: string): Promise<void> => {
      await request('POST', `/chat/channels/${channelId}/messages/${messageId}/recall`, {});
    },
    leaveChannel: async (channelId: string): Promise<void> => {
      await request('POST', `/chat/channels/${channelId}/leave`, {});
    },
    // Permanently delete a channel + all its messages (creator/manager only — backend enforces)
    deleteChannel: async (channelId: string): Promise<void> => {
      await request('DELETE', `/chat/channels/${channelId}`);
    },
    editChannel: async (
      channelId: string,
      name: string,
      participantIds: string[]
    ): Promise<ChatChannel> => {
      const response = await request<{ channel: any }>('PUT', `/chat/channels/${channelId}`, {
        name: name,
        participant_ids: participantIds,
      });
      const ch = response.channel;
      return {
        id: ch.id,
        type: ch.type,
        name: ch.name,
        participants: ch.participants,
        unreadCount: 0,
      };
    },
  },
  performance: {
    getReviewsRange: (periodFrom: string, periodTo: string, department?: string) =>
      request<RangeResult<PerfRow>>(
        'GET',
        `/performance/reviews/range?periodFrom=${encodeURIComponent(periodFrom)}&periodTo=${encodeURIComponent(periodTo)}` +
          (department ? `&department=${encodeURIComponent(department)}` : '')
      ),
    getReviews: async (period: string, userId?: string): Promise<PerformanceReview[]> => {
      let endpoint = `/performance/reviews?period=${encodeURIComponent(period)}`;
      if (userId) endpoint += `&userId=${encodeURIComponent(userId)}`;
      return await request<PerformanceReview[]>('GET', endpoint);
    },
    getUserStats: async (userId: string, period: string): Promise<ReviewMetrics> => {
      await delay();
      return { taskCompletionRate: 85, sopCompletionRate: 90, attendanceRate: 100 };
    },
    saveReview: async (review: PerformanceReview): Promise<PerformanceReview> => {
      return await request<PerformanceReview>('POST', '/performance/reviews', review);
    },
  },
  system: {
    resetFactoryDefault: async (): Promise<void> => {
      // 真的呼叫後端恢復原廠（BOSS-only；後端會清空所有資料表並重建預設部門）。
      // 清空後 users 表為空，下次載入會進入 SetupPage 讓管理員重新建立帳號。
      await request<{ success: boolean; message: string }>('POST', '/system/reset-factory');
      // 自己的帳號已被刪除、token 失效，清掉本機殘留登入/快取狀態
      localStorage.removeItem('auth_token');
      localStorage.removeItem(STORAGE_KEY);
    },
    exportData: async (): Promise<string> => {
      await delay();
      return JSON.stringify(MOCK_DB);
    },
    importData: async (json: string): Promise<boolean> => {
      await delay();
      try {
        const data = JSON.parse(json);
        // Validate...
        Object.assign(MOCK_DB, data);
        saveToStorage();
        return true;
      } catch (e) {
        return false;
      }
    },
    getSettings: async (): Promise<{ menuGroups?: MenuGroup[] }> => {
      await delay();
      return MOCK_DB.settings;
    },
    saveSettings: async (settings: { menuGroups?: MenuGroup[] }): Promise<void> => {
      await delay();
      if (settings.menuGroups) MOCK_DB.settings.menuGroups = settings.menuGroups;
      saveToStorage();
    },
    downloadBackup: async (): Promise<void> => {
      const token = localStorage.getItem('auth_token');
      const response = await fetch(`${API_BASE_URL}/backup/download`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || '下載備份失敗');
      }
      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `taskflow-backup-${new Date().toISOString().slice(0, 10)}.tar.gz`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
    },
    uploadBackup: async (_file: File): Promise<void> => {
      // 還原功能尚未實作（tar.gz 還原需要停機操作，建議手動執行）。
      throw new Error('還原功能尚未開放，請聯繫系統管理員手動還原備份檔案');
    },
  },
  logs: {
    getAll: async (): Promise<SystemLog[]> => {
      await delay();
      return [...MOCK_DB.logs];
    },
  },
  leaves: {
    getAll: async (): Promise<any[]> => {
      // 不吞錯誤：由呼叫端決定失敗時要保留舊清單或提示
      const response = await request<any[] | { leaves: any[] }>('GET', '/leaves');
      return Array.isArray(response) ? response : response.leaves || [];
    },
    create: async (data: any) => request<any>('POST', '/leaves', data),
    delete: async (id: string) => request<void>('DELETE', `/leaves/${id}`),
    approve: async (id: string, data?: any) =>
      request<any>('POST', `/leaves/${id}/approve`, data || {}),
    reject: async (id: string, data?: any) =>
      request<any>('POST', `/leaves/${id}/reject`, data || {}),
    // Department leave rules (max concurrent / min on-duty / min advance days)
    updateRules: async (departmentId: string, rules: any): Promise<void> =>
      request<void>('PUT', `/leaves/rules/${departmentId}`, rules),
  },
  schedules: {
    // 失敗要丟出去：呼叫端保留舊資料並提示重試，不可悄悄變成空清單
    getAll: async (): Promise<any[]> => {
      const response = await request<any[] | { schedules: any[] }>('GET', '/schedules');
      return Array.isArray(response) ? response : response.schedules || [];
    },
    submit: async (data: any) => request<any>('POST', '/schedules', data),
    update: async (id: string, data: any) => request<any>('PUT', `/schedules/${id}`, data),
    delete: async (id: string) => request<void>('DELETE', `/schedules/${id}`),
    approve: async (id: string, data: any) =>
      request<any>('POST', `/schedules/${id}/approve`, data),
    reject: async (id: string, data: any) => request<any>('POST', `/schedules/${id}/reject`, data),
    getRules: async (departmentId: string): Promise<any> => {
      try {
        return await request<any>('GET', `/schedules/rules/${departmentId}`);
      } catch (error) {
        console.error('Failed to get schedule rules', error);
        return null;
      }
    },
    updateRules: async (departmentId: string, rules: any) =>
      request<any>('PUT', `/schedules/rules/${departmentId}`, rules),
  },
  workLogs: {
    /** 數據中心「工作報表」：依營業日區間取工作日誌（不吞錯誤，讓畫面顯示失敗與重試） */
    getRange: (from: string, to: string, department?: string) =>
      request<RangeResult<WorkLogRow>>(
        'GET',
        `/work-logs/range?${rangeQuery(from, to, department)}`
      ),
    getAll: async (params?: any): Promise<any> => {
      try {
        const query = params ? '?' + new URLSearchParams(params).toString() : '';
        const response = await request<any>('GET', `/work-logs${query}`);
        return response;
      } catch (error) {
        console.error('Failed to get work logs', error);
        return [];
      }
    },
    create: async (data: {
      date: string;
      todayTasks: string;
      tomorrowTasks: string;
      notes?: string;
      specialNotes?: string;
    }) => {
      return request<any>('POST', '/work-logs', {
        date: data.date,
        todayTasks: data.todayTasks,
        tomorrowTasks: data.tomorrowTasks,
        notes: data.notes || data.specialNotes || '',
      });
    },
    update: async (
      id: string,
      data: { todayTasks: string; tomorrowTasks: string; notes?: string; specialNotes?: string }
    ) => {
      return request<any>('PUT', `/work-logs/${id}`, {
        todayTasks: data.todayTasks,
        tomorrowTasks: data.tomorrowTasks,
        notes: data.notes || data.specialNotes || '',
      });
    },
    delete: async (id: string) => request<void>('DELETE', `/work-logs/${id}`),

    images: {
      async upload(
        workLogId: string,
        section: 'today' | 'tomorrow' | 'notes',
        file: File
      ): Promise<any> {
        const form = new FormData();
        form.append('file', file);
        form.append('section', section);
        const token = localStorage.getItem('auth_token');
        const res = await fetch(`/api/work-logs/${workLogId}/images`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
          body: form,
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error || `上傳失敗 (${res.status})`);
        }
        return res.json();
      },

      getUrl(hash: string, filename: string): string {
        return `/api/work-logs/images/${hash}/${encodeURIComponent(filename)}`;
      },

      async fetchBlobUrl(hash: string, filename: string): Promise<string> {
        const token = localStorage.getItem('auth_token');
        const res = await fetch(`/api/work-logs/images/${hash}/${encodeURIComponent(filename)}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) throw new Error(`載入圖片失敗 (${res.status})`);
        const blob = await res.blob();
        return URL.createObjectURL(blob);
      },

      async delete(
        workLogId: string,
        hash: string,
        section: 'today' | 'tomorrow' | 'notes'
      ): Promise<void> {
        await request<void>('DELETE', `/work-logs/${workLogId}/images/${hash}?section=${section}`);
      },
    },
  },
  platformAccounts: {
    uploadPreview: async (file: File, yearMonth: string): Promise<any> => {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('yearMonth', yearMonth);
      const token = localStorage.getItem('auth_token');
      const res = await fetch(`${API_BASE_URL}/platform-accounts/upload-preview`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || res.statusText);
      }
      return res.json();
    },
    uploadConfirm: async (pendingData: string, fileName: string): Promise<any> => {
      return request<any>('POST', '/platform-accounts/upload-confirm', { pendingData, fileName });
    },
    getRecords: async (params: {
      month?: string;
      platform?: string;
      startDate?: string;
      endDate?: string;
    }): Promise<any> => {
      const qs = new URLSearchParams(params as any).toString();
      return request<any>('GET', `/platform-accounts/records?${qs}`);
    },
    getPlatforms: async (): Promise<any> => {
      return request<any>('GET', '/platform-accounts/platforms');
    },
    getSummary: async (month: string): Promise<any> => {
      return request<any>('GET', `/platform-accounts/summary?month=${month}`);
    },
    getGrandTotal: async (month: string): Promise<any> => {
      return request<any>('GET', `/platform-accounts/grand-total?month=${month}`);
    },
    getUploadHistory: async (): Promise<any> => {
      return request<any>('GET', '/platform-accounts/upload-history');
    },
    deleteMonth: async (month: string): Promise<any> => {
      return request<any>('DELETE', `/platform-accounts/records/${month}`);
    },
    getVersions: async (month: string): Promise<any> => {
      return request<any>('GET', `/platform-accounts/versions?month=${month}`);
    },
    getDiff: async (batchA: string, batchB: string): Promise<any> => {
      return request<any>('GET', `/platform-accounts/diff?batchA=${batchA}&batchB=${batchB}`);
    },
  },
  kol: {
    getProfiles: async (params?: {
      status?: string;
      search?: string;
      departmentId?: string;
    }): Promise<{ profiles: any[] }> => {
      const qs = new URLSearchParams(
        Object.entries(params || {}).filter(([_, v]) => v !== undefined) as [string, string][]
      ).toString();
      return request<{ profiles: any[] }>('GET', `/kol/profiles${qs ? '?' + qs : ''}`);
    },
    getStats: async (params?: { departmentId?: string }): Promise<any> => {
      const qs = new URLSearchParams(
        Object.entries(params || {}).filter(([_, v]) => v !== undefined) as [string, string][]
      ).toString();
      return request<any>('GET', `/kol/stats${qs ? '?' + qs : ''}`);
    },
    createProfile: async (data: any): Promise<any> => {
      return request<any>('POST', '/kol/profiles', data);
    },
    updateProfile: async (id: string, data: any): Promise<any> => {
      return request<any>('PUT', `/kol/profiles/${id}`, data);
    },
    deleteProfile: async (id: string): Promise<void> => {
      return request<void>('DELETE', `/kol/profiles/${id}`);
    },
    getKolPayments: async (
      kolId: string,
      params?: { startDate?: string; endDate?: string }
    ): Promise<{ payments: any[]; total: number }> => {
      const qs = new URLSearchParams(
        Object.entries(params || {}).filter(([_, v]) => v !== undefined) as [string, string][]
      ).toString();
      return request<{ payments: any[]; total: number }>(
        'GET',
        `/kol/profiles/${kolId}/payments${qs ? '?' + qs : ''}`
      );
    },
    createKolPayment: async (data: {
      kolId: string;
      amount: number;
      paymentDate: string;
      notes?: string;
    }): Promise<any> => {
      return request<any>('POST', '/kol/payments', data);
    },
    updateKolPayment: async (paymentId: string, data: any): Promise<any> => {
      return request<any>('PUT', `/kol/payments/${paymentId}`, data);
    },
    deleteKolPayment: async (paymentId: string): Promise<void> => {
      return request<void>('DELETE', `/kol/payments/${paymentId}`);
    },
    getPaymentStats: async (params?: any): Promise<any> => {
      const qs = new URLSearchParams(
        Object.entries(params || {}).filter(([_, v]) => v !== undefined) as [string, string][]
      ).toString();
      return request<any>('GET', `/kol/payment-stats${qs ? '?' + qs : ''}`);
    },
    importExcel: async (data: any[]): Promise<any> => {
      return request<any>('POST', '/kol/import-excel', { data });
    },
    exportExcel: async (): Promise<{ profiles: any[] }> => {
      return request<{ profiles: any[] }>('GET', '/kol/export-excel');
    },
  },
  aiAssistant: {
    getConversations: async (): Promise<{ conversations: any[] }> => {
      return request<{ conversations: any[] }>('GET', '/ai-assistant/conversations');
    },
    sendQuery: async (message: string): Promise<any> => {
      const isCentral = (import.meta as any).env?.VITE_INSTANCE_MODE === 'central';
      return request<any>('POST', isCentral ? '/central/super-ai/query' : '/ai-assistant/query', {
        message,
      });
    },
    confirmAction: async (pendingActionId: string): Promise<any> => {
      const isCentral = (import.meta as any).env?.VITE_INSTANCE_MODE === 'central';
      return request<any>(
        'POST',
        isCentral ? '/central/super-ai/confirm' : '/ai-assistant/confirm',
        { pendingActionId }
      );
    },
    cancelAction: async (pendingActionId: string): Promise<any> => {
      const isCentral = (import.meta as any).env?.VITE_INSTANCE_MODE === 'central';
      return request<any>('POST', isCentral ? '/central/super-ai/cancel' : '/ai-assistant/cancel', {
        pendingActionId,
      });
    },
    getAlerts: async (): Promise<{ alerts: any[] }> => {
      const isCentral = (import.meta as any).env?.VITE_INSTANCE_MODE === 'central';
      return request<{ alerts: any[] }>(
        'GET',
        isCentral ? '/central/super-ai/alerts' : '/ai-assistant/alerts'
      );
    },
    getMemory: async (): Promise<{ memory: any[] }> => {
      return request<{ memory: any[] }>('GET', '/ai-assistant/memory');
    },
    deleteMemory: async (key: string): Promise<void> => {
      return request<void>('DELETE', `/ai-assistant/memory/${key}`);
    },
    generateReport: async (params: any): Promise<any> => {
      return request<any>('POST', '/ai-assistant/generate-report', params);
    },
    deleteConversation: async (id: string): Promise<void> => {
      return request<void>('DELETE', `/ai-assistant/conversations/${id}`);
    },
    clearConversations: async (): Promise<void> => {
      return request<void>('DELETE', '/ai-assistant/conversations');
    },
  },
  files: {
    async computeHash(file: File): Promise<string> {
      const buffer = await file.arrayBuffer();
      const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
      return Array.from(new Uint8Array(hashBuffer))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    },

    async checkConflict(filename: string, contentHash: string): Promise<any> {
      return request('POST', '/files/check-conflict', { filename, content_hash: contentHash });
    },

    async upload(file: File, targetFileId?: string, note?: string): Promise<any> {
      const formData = new FormData();
      formData.append('file', file);
      if (targetFileId) formData.append('target_file_id', targetFileId);
      if (note) formData.append('note', note);

      const token = localStorage.getItem('auth_token');
      const res = await fetch('/api/files/upload', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Upload failed: ${res.status}`);
      }
      return res.json();
    },

    async list(scope: 'mine' | 'company', filters: any = {}): Promise<any[]> {
      const params = new URLSearchParams({ scope, ...filters });
      const res = await request<{ files: any[] }>('GET', `/files?${params.toString()}`);
      return res.files || [];
    },

    async getDetail(fileId: string): Promise<any> {
      return request('GET', `/files/${fileId}`);
    },

    async getPreview(fileId: string, versionNo: number): Promise<any> {
      return request('GET', `/files/${fileId}/v/${versionNo}/preview`);
    },

    // Fetches the binary preview (PDF) with auth and returns a blob URL.
    // Caller is responsible for revoking the URL when done.
    async getPreviewBlobUrl(fileId: string, versionNo: number): Promise<string> {
      const token = localStorage.getItem('auth_token');
      const res = await fetch(`/api/files/${fileId}/v/${versionNo}/preview`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `預覽失敗 (${res.status})`);
      }
      const blob = await res.blob();
      return URL.createObjectURL(blob);
    },

    // Auth-aware download. Triggers a save dialog with the original filename.
    async download(fileId: string, versionNo: number, filename: string): Promise<void> {
      const token = localStorage.getItem('auth_token');
      const res = await fetch(`/api/files/${fileId}/v/${versionNo}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `下載失敗 (${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    },

    async deleteVersion(fileId: string, versionNo: number): Promise<void> {
      await request('DELETE', `/files/${fileId}/v/${versionNo}`);
    },

    async restoreVersion(fileId: string, versionNo: number): Promise<void> {
      await request('POST', `/files/${fileId}/v/${versionNo}/restore`, {});
    },

    async listTrash(): Promise<any[]> {
      const res = await request<{ items: any[] }>('GET', '/files/trash/list');
      return res.items || [];
    },

    async listOperations(filters: any = {}): Promise<any[]> {
      const params = new URLSearchParams(filters);
      const res = await request<{ items: any[] }>(
        'GET',
        `/files/operations/list?${params.toString()}`
      );
      return res.items || [];
    },
  },
};

const MockApi = RealApi;

export const api = USE_MOCK_API ? MockApi : RealApi;
