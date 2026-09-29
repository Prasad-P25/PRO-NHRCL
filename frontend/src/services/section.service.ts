import api from './api';
import type { ApiResponse, ProjectSection } from '@/types';

export interface CreateSectionData {
  code: string;
  name: string;
  description?: string;
  displayOrder?: number;
  projectId?: number;
  contractorName?: string | null;
  checklistTypes?: string[] | null; // default standards for the section; empty/null = all
}

const projectHeader = (projectId?: number) => (projectId ? { 'X-Project-Id': String(projectId) } : {});

export const sectionService = {
  // Sections for the current project (X-Project-Id header). Pass projectId to target a
  // specific project (ProjectSettings does this).
  getSections: async (projectId?: number): Promise<ApiResponse<ProjectSection[]>> => {
    const response = await api.get<ApiResponse<ProjectSection[]>>('/sections', {
      headers: projectHeader(projectId),
    });
    return response.data;
  },

  createSection: async (data: CreateSectionData): Promise<ApiResponse<{ id: number }>> => {
    const response = await api.post<ApiResponse<{ id: number }>>('/sections', data, {
      headers: projectHeader(data.projectId),
    });
    return response.data;
  },

  updateSection: async (
    id: number,
    data: Partial<CreateSectionData> & { status?: string }
  ): Promise<ApiResponse<void>> => {
    const response = await api.put<ApiResponse<void>>(`/sections/${id}`, data, {
      headers: projectHeader(data.projectId),
    });
    return response.data;
  },

  deleteSection: async (id: number, projectId?: number): Promise<ApiResponse<void>> => {
    const response = await api.delete<ApiResponse<void>>(`/sections/${id}`, {
      headers: projectHeader(projectId),
    });
    return response.data;
  },
};

/** "S1 · Section 1 — NCC" style label for a section (used by pickers and lists). */
export const sectionLabel = (s: {
  code?: string | null; name?: string | null; contractorName?: string | null;
}): string => {
  const parts: string[] = [];
  parts.push(s.name && s.name !== s.code ? `${s.code} · ${s.name}` : String(s.code ?? ''));
  if (s.contractorName) parts.push(s.contractorName);
  return parts.join(' — ');
};
