import api from './api';
import type { PaginatedResponse } from '@/types';

export interface ErrorLogItem {
  id: number;
  source: 'backend' | 'frontend';
  message: string | null;
  stack: string | null;
  statusCode: number | null;
  method: string | null;
  url: string | null;
  userId: number | null;
  userName: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
}

export const errorService = {
  getErrors: async (params?: {
    page?: number;
    pageSize?: number;
    source?: string;
  }): Promise<PaginatedResponse<ErrorLogItem>> => {
    const response = await api.get<PaginatedResponse<ErrorLogItem>>('/errors', { params });
    return response.data;
  },
};

export default errorService;
