// Project Types
export interface Project {
  id: number;
  code: string;
  name: string;
  description?: string;
  clientName?: string;
  location?: string;
  startDate?: string;
  endDate?: string;
  status: 'Active' | 'Inactive' | 'Completed' | 'Deleted';
  settings?: Record<string, any>;
  fyStartMonth?: number; // month the client's year starts (1 = Jan, 4 = Apr) — audit periods
  isDefault?: boolean;
  packageCount?: number;
  userCount?: number;
  createdAt: string;
  updatedAt?: string;
}

// User Types
export interface User {
  id: number;
  email: string;
  name: string;
  role: Role;
  packageId?: number;
  package?: Package;
  phone?: string;
  isActive: boolean;
  lastLogin?: string;
  createdAt: string;
}

export interface Role {
  id: number;
  name: string;
  permissions: Record<string, string[]>;
}

export type RoleName =
  | 'Super Admin'
  | 'PMC Head'
  | 'Package Manager'
  | 'Auditor'
  | 'Contractor'
  | 'Viewer';

// Project Section — optional grouping level between a project and its packages.
export interface ProjectSection {
  id: number;
  projectId: number;
  code: string;
  name: string;
  description?: string;
  displayOrder?: number;
  status?: string;
  contractorName?: string | null; // the ONE contractor that owns this section
  checklistTypes?: string[];      // default standards required; empty = all
  packageCount?: number;
}

// Package Types
export interface Package {
  id: number;
  projectId?: number;
  sectionId?: number | null; // optional section grouping (Project → Section → Package)
  sectionCode?: string | null;
  sectionName?: string | null;
  sectionContractor?: string | null;
  code: string;
  name: string;
  location?: string;
  description?: string;
  contractorName?: string;
  contractorDisplay?: string | null;          // package contractor, else the section's
  checklistTypes?: string[] | null;           // package override (null = follows section)
  sectionChecklistTypes?: string[] | null;    // section default
  effectiveChecklistTypes?: string[] | null;  // what may be audited (null = all standards)
  frequencies?: Record<string, 'Quarterly' | 'Half-yearly' | 'Yearly'>; // per standard (migration 021)
  fyStartMonth?: number;                      // project's year start month (1–12)
  status: 'Active' | 'Inactive';
  createdAt: string;
}

// Audit Master Data Types
export interface AuditCategory {
  id: number;
  code: string;
  name: string;
  fullTitle?: string;
  description?: string;
  type: CategoryType;
  applicableStandards?: string;
  displayOrder: number;
  isActive: boolean;
  itemCount?: number;
  sections?: AuditSection[];
}

export type CategoryType =
  | 'Compliance'
  | 'System'
  | 'Process'
  | 'Technical'
  | 'KPI'
  | 'Assessment'
  | 'Oversight';

export interface AuditSection {
  id: number;
  categoryId: number;
  code: string;
  name: string;
  displayOrder: number;
  items?: AuditItem[];
}

export interface AuditItem {
  id: number;
  sectionId: number;
  srNo: number;
  auditPoint: string;
  standardReference?: string;
  evidenceRequired?: string;
  priority: 'P1' | 'P2' | 'P3';
  isActive: boolean;
  isCustom?: boolean; // auditor-added ad-hoc checkpoint (this audit only)
}

// Audit Types
export interface Audit {
  id: number;
  auditNumber: string;
  packageId: number;
  package?: Package;
  auditType: AuditType;
  checklistType?: string; // which checklist standard (EHS / ISO9001 / …); defaults to EHS
  period?: { frequency: 'Quarterly' | 'Half-yearly' | 'Yearly'; index: number; year: number } | null;
  periodLabel?: string | null; // e.g. "Q2 FY 2026-27" (migration 021); null = one-off audit
  auditorId: number;
  auditor?: User;
  reviewerId?: number;
  reviewer?: User;
  contractorRep?: string;
  objective?: string;       // ISO 19011 audit-plan fields
  auditCriteria?: string;
  auditee?: string;
  department?: string;
  scheduledDate?: string;
  auditDate?: string;
  status: AuditStatus;
  totalItems: number;
  compliantCount: number;
  nonCompliantCount: number;
  naCount: number;
  nvCount: number;
  compliancePercentage?: number;
  categories?: AuditCategory[];
  createdAt: string;
  completedAt?: string;
  approvedAt?: string;
  approvedBy?: number;
}

export type AuditType = 'Full' | 'Partial' | 'Focused';

export type AuditStatus =
  | 'Draft'
  | 'In Progress'
  | 'Pending Review'
  | 'Approved'
  | 'Closed'
  | 'On Hold'
  | 'Rejected';

// Audit Response Types
export interface AuditResponse {
  id: number;
  auditId: number;
  auditItemId: number;
  auditItem?: AuditItem;
  status: ResponseStatus;
  observation?: string;
  riskRating?: RiskRating;
  capaRequired: boolean;
  remarks?: string;
  evidences?: AuditEvidence[];
  createdAt: string;
  updatedAt: string;
  updatedBy?: number;
}

// 'RM' = Removed: auditor excluded this checkpoint from the audit (reversible).
// Removed items are hidden from all reports and dropped from compliance totals.
// 'OFI' = Opportunity for Improvement (ISO/Quality audits only): a suggestion, not a
// failure — excluded from the conformance score, listed separately in the report.
export type ResponseStatus = 'C' | 'NC' | 'NA' | 'NV' | 'RM' | 'OFI';

// A checklist standard the app can audit against (EHS or an ISO management system).
export type ChecklistFamily = 'EHS' | 'ISO';
export interface ChecklistTypeInfo {
  code: string;      // 'EHS' | 'ISO9001' | 'ISO45001' | 'ISO14001'
  name: string;      // display name
  family: ChecklistFamily;
  displayOrder: number;
}

// Risk rating is now picked directly as P1/P2. Legacy values (Critical/Major/
// Minor/Observation) are kept in the union so existing responses still type-check;
// the report maps both to P1/P2.
export type RiskRating = 'P1' | 'P2' | 'Critical' | 'Major' | 'Minor' | 'Observation';

export interface AuditEvidence {
  id: number;
  responseId: number;
  fileName: string;
  filePath: string;
  fileType: string;
  fileSize: number;
  uploadedBy: number;
  uploadedAt: string;
}

// CAPA Types
export interface CAPA {
  id: number;
  capaNumber: string;
  responseId: number;
  response?: AuditResponse;
  audit?: Audit;
  findingDescription: string;
  rootCause?: string;
  correctiveAction?: string;
  preventiveAction?: string;
  responsiblePerson?: string;
  responsibleDept?: string;
  targetDate?: string;
  status: CAPAStatus;
  closedDate?: string;
  verifiedBy?: number;
  verificationRemarks?: string;
  createdAt: string;
}

export type CAPAStatus = 'Open' | 'In Progress' | 'Pending Verification' | 'Closed';

// KPI Types
export interface KPIIndicator {
  id: number;
  type: 'Leading' | 'Lagging';
  category?: string;
  name: string;
  definition?: string;
  formula?: string;
  unit?: string;
  benchmarkValue?: number;
  displayOrder: number;
}

export interface KPIEntry {
  id: number;
  packageId: number;
  package?: Package;
  indicatorId: number;
  indicator?: KPIIndicator;
  periodMonth: number;
  periodYear: number;
  targetValue?: number;
  actualValue?: number;
  manHoursWorked?: number;
  incidentsCount?: number;
  remarks?: string;
  enteredBy?: number;
  createdAt: string;
}

// Maturity Assessment Types
export interface MaturityAssessment {
  id: number;
  packageId: number;
  package?: Package;
  assessmentDate: string;
  assessorId: number;
  assessor?: User;
  overallScore?: number;
  status: string;
  responses?: MaturityResponse[];
  createdAt: string;
}

export interface MaturityResponse {
  id: number;
  assessmentId: number;
  dimension: string;
  question: string;
  score?: number;
  evidence?: string;
  gapIdentified?: string;
  recommendations?: string;
}

// Dashboard Types
export interface DashboardStats {
  overallCompliance: number;
  openNCs: number;
  capaOverdue: number;
  daysWithoutLTI: number;
  complianceChange: number;
  ncChange: number;
}

export interface PackageCompliance {
  packageId: number;
  packageCode: string;
  packageName: string;
  compliancePercentage: number;
}

export interface ComplianceTrend {
  month: string;
  compliance: number;
}

// API Response Types
export interface ApiResponse<T> {
  success: boolean;
  data: T;
  message?: string;
}

export interface PaginatedResponse<T> {
  success: boolean;
  data: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

// Form Types
export interface CreateAuditForm {
  packageId: number;
  auditType: AuditType;
  checklistType?: string; // EHS (default) / ISO9001 / …
  categoryIds: number[];
  scheduledDate: string;
  contractorRep?: string;
  objective?: string;      // ISO 19011 audit-plan fields (optional)
  auditCriteria?: string;
  auditee?: string;
  department?: string;
  programmeId?: number;    // set when started from a scheduled programme entry
  // The period this audit covers (migration 021); omitted/null = one-off audit
  period?: { frequency: 'Quarterly' | 'Half-yearly' | 'Yearly'; index: number; year: number } | null;
}

export interface AuditResponseForm {
  auditItemId: number;
  status: ResponseStatus;
  observation?: string;
  riskRating?: RiskRating;
  capaRequired: boolean;
  remarks?: string;
}

export interface LoginForm {
  email: string;
  password: string;
}
