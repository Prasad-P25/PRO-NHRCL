import api from './api';
import type {
  Audit,
  AuditCategory,
  AuditItem,
  AuditResponse,
  AuditResponseForm,
  CreateAuditForm,
  ApiResponse,
  PaginatedResponse,
  Package,
  ChecklistTypeInfo,
} from '@/types';

export const auditService = {
  // Packages
  getPackages: async (): Promise<ApiResponse<Package[]>> => {
    const response = await api.get<ApiResponse<Package[]>>('/packages');
    return response.data;
  },

  getPackage: async (id: number): Promise<ApiResponse<Package>> => {
    const response = await api.get<ApiResponse<Package>>(`/packages/${id}`);
    return response.data;
  },

  // Audits for a package (used to detect an existing OPEN audit before creating one)
  getPackageAudits: async (
    packageId: number
  ): Promise<ApiResponse<{ id: number; auditNumber: string; auditType: string; checklistType?: string; auditorName?: string; status: string; createdAt: string }[]>> => {
    const response = await api.get<ApiResponse<any[]>>(`/packages/${packageId}/audits`);
    return response.data;
  },

  // Categories
  getCategories: async (includeSections?: boolean, forAuditId?: number, type?: string): Promise<ApiResponse<AuditCategory[]>> => {
    const params: Record<string, string> = {};
    if (includeSections) params.includeSections = 'true';
    // Scope the checklist to an audit's date so only its effective checkpoints show.
    if (forAuditId) params.forAuditId = String(forAuditId);
    // Scope to a checklist standard (EHS / ISO9001 / …).
    if (type) params.type = type;
    const response = await api.get<ApiResponse<AuditCategory[]>>('/audit-categories', { params });
    return response.data;
  },

  // The checklist standards available to audit against (EHS, ISO 9001, …).
  getChecklistTypes: async (): Promise<ApiResponse<ChecklistTypeInfo[]>> => {
    const response = await api.get<ApiResponse<ChecklistTypeInfo[]>>('/audit-categories/types');
    return response.data;
  },

  getCategory: async (id: number): Promise<ApiResponse<AuditCategory>> => {
    const response = await api.get<ApiResponse<AuditCategory>>(`/audit-categories/${id}`);
    return response.data;
  },

  // Per-package preset checklist (category ids). Empty = no template set.
  getPackageCategories: async (packageId: number): Promise<ApiResponse<{ categoryIds: number[] }>> => {
    const response = await api.get<ApiResponse<{ categoryIds: number[] }>>(
      `/packages/${packageId}/categories`
    );
    return response.data;
  },

  setPackageCategories: async (
    packageId: number,
    categoryIds: number[]
  ): Promise<ApiResponse<{ categoryIds: number[] }>> => {
    const response = await api.put<ApiResponse<{ categoryIds: number[] }>>(
      `/packages/${packageId}/categories`,
      { categoryIds }
    );
    return response.data;
  },

  // Audits
  getAudits: async (params?: {
    page?: number;
    pageSize?: number;
    packageId?: number;
    status?: string;
    auditorId?: number;
    type?: string;
  }): Promise<PaginatedResponse<Audit>> => {
    const response = await api.get<PaginatedResponse<Audit>>('/audits', { params });
    return response.data;
  },

  getAudit: async (id: number): Promise<ApiResponse<Audit>> => {
    const response = await api.get<ApiResponse<Audit>>(`/audits/${id}`);
    return response.data;
  },

  createAudit: async (data: CreateAuditForm): Promise<ApiResponse<Audit>> => {
    const response = await api.post<ApiResponse<Audit>>('/audits', data);
    return response.data;
  },

  updateAudit: async (id: number, data: Partial<Audit>): Promise<ApiResponse<Audit>> => {
    const response = await api.put<ApiResponse<Audit>>(`/audits/${id}`, data);
    return response.data;
  },

  deleteAudit: async (id: number): Promise<ApiResponse<{ message: string }>> => {
    const response = await api.delete<ApiResponse<{ message: string }>>(`/audits/${id}`);
    return response.data;
  },

  submitAudit: async (id: number): Promise<ApiResponse<Audit>> => {
    const response = await api.post<ApiResponse<Audit>>(`/audits/${id}/submit`);
    return response.data;
  },

  approveAudit: async (id: number, comments?: string): Promise<ApiResponse<Audit>> => {
    const response = await api.post<ApiResponse<Audit>>(`/audits/${id}/approve`, { comments });
    return response.data;
  },

  rejectAudit: async (id: number, reason: string): Promise<ApiResponse<Audit>> => {
    const response = await api.post<ApiResponse<Audit>>(`/audits/${id}/reject`, { reason });
    return response.data;
  },

  // Audit Responses
  getAuditResponses: async (auditId: number): Promise<ApiResponse<AuditResponse[]>> => {
    const response = await api.get<ApiResponse<AuditResponse[]>>(`/audits/${auditId}/responses`);
    return response.data;
  },

  saveAuditResponses: async (
    auditId: number,
    responses: AuditResponseForm[]
  ): Promise<ApiResponse<{ savedCount: number }>> => {
    const response = await api.post<ApiResponse<{ savedCount: number }>>(
      `/audits/${auditId}/responses`,
      { responses }
    );
    return response.data;
  },

  // Remove / restore a whole sub-section (bulk RM + restore-to-prior-status)
  removeSection: async (auditId: number, sectionId: number): Promise<ApiResponse<{ sectionId: number; removed: boolean }>> => {
    const response = await api.post<ApiResponse<{ sectionId: number; removed: boolean }>>(
      `/audits/${auditId}/sections/${sectionId}/remove`
    );
    return response.data;
  },

  restoreSection: async (auditId: number, sectionId: number): Promise<ApiResponse<{ sectionId: number; restored: boolean }>> => {
    const response = await api.post<ApiResponse<{ sectionId: number; restored: boolean }>>(
      `/audits/${auditId}/sections/${sectionId}/restore`
    );
    return response.data;
  },

  // Ad-hoc (custom) checkpoints added by an auditor during an audit
  addCustomItem: async (
    auditId: number,
    data: { sectionId: number; auditPoint: string; standardReference?: string; evidenceRequired?: string; priority?: string }
  ): Promise<ApiResponse<AuditItem>> => {
    const response = await api.post<ApiResponse<AuditItem>>(`/audits/${auditId}/custom-items`, data);
    return response.data;
  },

  updateCustomItem: async (
    auditId: number,
    itemId: number,
    data: { auditPoint?: string; standardReference?: string; evidenceRequired?: string; priority?: string }
  ): Promise<ApiResponse<AuditItem>> => {
    const response = await api.put<ApiResponse<AuditItem>>(`/audits/${auditId}/custom-items/${itemId}`, data);
    return response.data;
  },

  deleteCustomItem: async (auditId: number, itemId: number): Promise<ApiResponse<void>> => {
    const response = await api.delete<ApiResponse<void>>(`/audits/${auditId}/custom-items/${itemId}`);
    return response.data;
  },

  updateAuditResponse: async (
    responseId: number,
    data: Partial<AuditResponseForm>
  ): Promise<ApiResponse<AuditResponse>> => {
    const response = await api.put<ApiResponse<AuditResponse>>(`/audits/responses/${responseId}`, data);
    return response.data;
  },

  // Evidence
  uploadEvidence: async (responseId: number, file: File): Promise<ApiResponse<{ fileId: number; filePath: string }>> => {
    const formData = new FormData();
    formData.append('file', file);
    const response = await api.post<ApiResponse<{ fileId: number; filePath: string }>>(
      `/audits/responses/${responseId}/evidence`,
      formData,
      {
        headers: {
          'Content-Type': 'multipart/form-data',
        },
      }
    );
    return response.data;
  },

  deleteEvidence: async (responseId: number, evidenceId: number): Promise<ApiResponse<{ message: string }>> => {
    const response = await api.delete<ApiResponse<{ message: string }>>(
      `/audits/responses/${responseId}/evidence/${evidenceId}`
    );
    return response.data;
  },

  // Export audit to Word document
  exportToWord: async (auditId: number): Promise<void> => {
    try {
      const response = await api.get(`/audits/${auditId}/export-word`, {
        responseType: 'blob',
      });

      // Check if we got a valid response
      if (!response.data || response.data.size === 0) {
        throw new Error('Empty response received');
      }

      // Create download link
      const blob = new Blob([response.data], {
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;

      // Extract filename from Content-Disposition header or use default
      const contentDisposition = response.headers['content-disposition'];
      let filename = `audit-${auditId}-report.docx`;
      if (contentDisposition) {
        const match = contentDisposition.match(/filename="(.+)"/);
        if (match) {
          filename = match[1];
        }
      }

      link.setAttribute('download', filename);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (error) {
      console.error('Export error:', error);
      throw error;
    }
  },

  // Export NC / Audit Findings as an .xlsx with embedded evidence photos.
  exportNCExcel: async (auditId: number): Promise<void> => {
    const response = await api.get(`/audits/${auditId}/export-nc-excel`, { responseType: 'blob' });
    if (!response.data || response.data.size === 0) throw new Error('Empty response received');
    const blob = new Blob([response.data], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const cd = response.headers['content-disposition'];
    let filename = `Audit-Findings-${auditId}.xlsx`;
    const m = cd && cd.match(/filename="(.+)"/);
    if (m) filename = m[1];
    link.setAttribute('download', filename);
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.URL.revokeObjectURL(url);
  },

  // Export Compliance Report — only the Compliant items (counterpart of the NC report)
  exportComplianceReport: async (auditId: number): Promise<void> => {
    const response = await api.get(`/audits/${auditId}/export-compliance-report`, { responseType: 'blob' });
    if (!response.data || response.data.size === 0) throw new Error('Empty response received');
    const blob = new Blob([response.data], {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const match = String(response.headers['content-disposition'] || '').match(/filename="(.+)"/);
    link.setAttribute('download', match ? match[1] : `Compliance-Report-${auditId}.docx`);
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.URL.revokeObjectURL(url);
  },

  // Export NC Observations Report (Professional format with photos)
  exportNCReport: async (auditId: number): Promise<void> => {
    try {
      const response = await api.get(`/audits/${auditId}/export-nc-report`, {
        responseType: 'blob',
      });

      // Check if we got a valid response
      if (!response.data || response.data.size === 0) {
        throw new Error('Empty response received');
      }

      // Create download link
      const blob = new Blob([response.data], {
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;

      // Extract filename from Content-Disposition header or use default
      const contentDisposition = response.headers['content-disposition'];
      let filename = `NC-Observations-${auditId}.docx`;
      if (contentDisposition) {
        const match = contentDisposition.match(/filename="(.+)"/);
        if (match) {
          filename = match[1];
        }
      }

      link.setAttribute('download', filename);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (error) {
      console.error('NC Report export error:', error);
      throw error;
    }
  },
};
