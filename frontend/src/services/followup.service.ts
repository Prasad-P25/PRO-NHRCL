import api from './api';
import type { ApiResponse } from '@/types';
import type { CorrectionPhoto } from './capa.service';

export type FollowupOutcome = 'Closed' | 'Partial' | 'Still Open';

export interface FollowupRoundSummary {
  id: number;
  roundNo: number;
  status: 'In Progress' | 'Completed';
  conductedDate?: string;
  conductedByName?: string;
  notes?: string;
  closed: number;
  partial: number;
  stillOpen: number;
}

// One audit (period) of a package that raised corrections — follow-ups run per audit.
export interface FollowupAudit {
  auditId: number;
  auditNumber: string;
  checklistType: string;
  status: string;
  createdAt: string;
  periodLabel: string | null;
  totalCorrections: number;
  openCorrections: number;
  roundsDone: number;
}

export interface FollowupsOverview {
  auditId: number;
  auditNumber: string;
  checklistType: string;
  periodLabel: string | null;
  rounds: FollowupRoundSummary[];
  openCorrections: number;
  totalCorrections: number;
  maxRounds: number;
  canStartNewRound: boolean;
}

export interface FollowupCorrection {
  capaId: number;
  capaNumber: string;
  findingDescription: string;
  capaStatus: 'Open' | 'In Progress' | 'Closed';
  auditPoint: string;
  srNo: number;
  standardReference?: string;
  sectionName: string;
  originalObservation?: string;
  riskRating?: string;
  followupId?: number;
  outcome?: FollowupOutcome | null;
  followupObservation?: string;
  verifiedAt?: string;
  clientFixPhotos: CorrectionPhoto[];
  followupPhotos: CorrectionPhoto[];
}

export interface FollowupRoundDetail {
  id: number;
  roundNo: number;
  status: 'In Progress' | 'Completed';
  conductedDate?: string;
  notes?: string;
  packageCode: string;
  packageName: string;
  auditId: number;
  auditNumber: string;
  checklistType: string;
  periodLabel: string | null;
  corrections: FollowupCorrection[];
}

export const followupService = {
  // The package's audits (one per period) that raised corrections.
  listFollowupAudits: async (packageId: number): Promise<ApiResponse<FollowupAudit[]>> => {
    const response = await api.get<ApiResponse<FollowupAudit[]>>(`/packages/${packageId}/followup-audits`);
    return response.data;
  },

  // Rounds + progress for ONE audit (per period, migration 021).
  listRounds: async (auditId: number): Promise<ApiResponse<FollowupsOverview>> => {
    const response = await api.get<ApiResponse<FollowupsOverview>>(`/audits/${auditId}/followups`);
    return response.data;
  },

  startRound: async (
    auditId: number,
    body: { conductedDate?: string; notes?: string } = {}
  ): Promise<ApiResponse<{ id: number; roundNo: number; resumed?: boolean }>> => {
    const response = await api.post<ApiResponse<{ id: number; roundNo: number; resumed?: boolean }>>(
      `/audits/${auditId}/followups`,
      body
    );
    return response.data;
  },

  getRound: async (roundId: number): Promise<ApiResponse<FollowupRoundDetail>> => {
    const response = await api.get<ApiResponse<FollowupRoundDetail>>(`/followups/${roundId}`);
    return response.data;
  },

  recordOutcome: async (
    roundId: number,
    capaId: number,
    outcome: FollowupOutcome,
    observation?: string
  ): Promise<ApiResponse<{ followupId: number }>> => {
    const response = await api.post<ApiResponse<{ followupId: number }>>(
      `/followups/${roundId}/corrections/${capaId}`,
      { outcome, observation }
    );
    return response.data;
  },

  uploadPhoto: async (
    roundId: number,
    capaId: number,
    file: File
  ): Promise<ApiResponse<{ fileId: number; filePath: string; followupId: number }>> => {
    const form = new FormData();
    form.append('file', file);
    const response = await api.post<ApiResponse<{ fileId: number; filePath: string; followupId: number }>>(
      `/followups/${roundId}/corrections/${capaId}/photo`,
      form,
      { headers: { 'Content-Type': 'multipart/form-data' } }
    );
    return response.data;
  },

  completeRound: async (roundId: number): Promise<ApiResponse<{ closedCount: number }>> => {
    const response = await api.post<ApiResponse<{ closedCount: number }>>(`/followups/${roundId}/complete`);
    return response.data;
  },

  // Phase 3 — download the NC Close-Out Report (.docx) for one audit / period.
  downloadCloseOutReport: async (auditId: number, fallbackName: string): Promise<void> => {
    const response = await api.get(`/audits/${auditId}/close-out-report`, { responseType: 'blob' });
    if (!response.data || (response.data as Blob).size === 0) throw new Error('Empty report');
    const blob = new Blob([response.data as BlobPart], {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const cd = (response.headers as any)['content-disposition'];
    let filename = `Close-Out-${fallbackName}.docx`;
    const m = cd && String(cd).match(/filename="(.+)"/);
    if (m) filename = m[1];
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.URL.revokeObjectURL(url);
  },
};
