import api from './api';
import type { ApiResponse } from '@/types';

export interface QualityAnalytics {
  summary: { audits: number; avgConformance: number | null; totalNC: number; totalOFI: number };
  byClause: { code: string; name: string; nc: number; ofi: number }[];
  repeatNCs: {
    auditItemId: number;
    clauseCode: string;
    clauseName: string;
    auditPoint: string;
    standardReference?: string;
    ncCount: number;
    packageCount: number;
  }[];
  conformanceTrend: { auditNumber: string; packageCode: string; date: string; conformance: number | null }[];
}

export const analyticsService = {
  getQualityAnalytics: async (type: string): Promise<ApiResponse<QualityAnalytics>> => {
    const response = await api.get<ApiResponse<QualityAnalytics>>('/audit-analytics/quality', { params: { type } });
    return response.data;
  },
};
