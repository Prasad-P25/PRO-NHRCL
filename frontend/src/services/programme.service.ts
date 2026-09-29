import api from './api';
import type { ApiResponse } from '@/types';

export interface AuditProgramme {
  id: number;
  packageId: number;
  packageCode: string;
  packageName: string;
  sectionCode?: string | null;
  checklistType: string;
  plannedDate: string;
  leadAuditorId?: number;
  leadAuditorName?: string;
  notes?: string;
  storedStatus: string;
  status: 'Planned' | 'Overdue' | 'In Progress' | 'Completed' | 'Cancelled';
  auditId?: number;
  auditNumber?: string;
  auditStatus?: string;
}

export interface CreateProgrammeData {
  packageId: number;
  checklistType: string;
  plannedDate: string;
  leadAuditorId?: number;
  notes?: string;
}

export const programmeService = {
  getProgrammes: async (): Promise<ApiResponse<AuditProgramme[]>> => {
    const response = await api.get<ApiResponse<AuditProgramme[]>>('/audit-programmes');
    return response.data;
  },

  createProgramme: async (data: CreateProgrammeData): Promise<ApiResponse<{ id: number }>> => {
    const response = await api.post<ApiResponse<{ id: number }>>('/audit-programmes', data);
    return response.data;
  },

  updateProgramme: async (
    id: number,
    data: Partial<CreateProgrammeData> & { status?: string }
  ): Promise<ApiResponse<void>> => {
    const response = await api.put<ApiResponse<void>>(`/audit-programmes/${id}`, data);
    return response.data;
  },

  deleteProgramme: async (id: number): Promise<ApiResponse<void>> => {
    const response = await api.delete<ApiResponse<void>>(`/audit-programmes/${id}`);
    return response.data;
  },
};
