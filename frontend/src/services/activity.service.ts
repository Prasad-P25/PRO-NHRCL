import api from './api';
import type { PaginatedResponse } from '@/types';

export interface ActivityItem {
  timestamp: string;
  actorId: number | null;
  actorName: string;
  action: string;
  entityType: 'response' | 'audit';
  auditId: number | null;
  auditNumber: string | null;
  packageId: number | null;
  packageCode: string | null;
  projectId: number | null;
  detail: string | null;
  ipAddress: string | null;
}

export interface ActivityParams {
  page?: number;
  pageSize?: number;
  userId?: number;
  projectId?: number;
  packageId?: number;
  action?: string;
  from?: string;
  to?: string;
}

export interface AuditorSummary {
  id: number;
  name: string;
  lastActive: string | null;
  editsToday: number;
  editsWeek: number;
  auditsInProgress: number;
}

export const activityService = {
  getActivity: async (params?: ActivityParams): Promise<PaginatedResponse<ActivityItem>> => {
    const response = await api.get<PaginatedResponse<ActivityItem>>('/activity', { params });
    return response.data;
  },

  getSummary: async (): Promise<{ success: boolean; data: AuditorSummary[] }> => {
    const response = await api.get<{ success: boolean; data: AuditorSummary[] }>('/activity/summary');
    return response.data;
  },
};

export default activityService;
