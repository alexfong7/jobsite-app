import type {
  AppNotification, AuditEntry, CalendarInspection, CompanyPlan, Inspection, InspectionTemplate, Invite, Invoice, Me, Member, Permission,
  PermissionChangeSet, Photo, PlanCatalog, Project, ProjectDocument, Receipt, Role, ScheduleItem, StorageUsage,
} from '@jobsite/shared';
import type { CapturePayload, OutboxItem } from './offline/db';
import { sha256Hex } from './offline/image';

export interface AuthConfig { mode: 'local' | 'workos'; deployEnv: 'local' | 'staging' | 'production'; openSignup: boolean }

export class ApiError extends Error {
  constructor(public status: number, message: string, public code: string) { super(message); }
}

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: { 'x-requested-with': 'jobsite', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'No connection. Check your signal and try again.', 'offline');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.message || `Request failed (${res.status})`, data.error || 'error');
  return data as T;
}

export const api = {
  me: () => call<Me>('GET', '/api/me'),
  signup: (b: unknown) => call<{ ok: true }>('POST', '/api/auth/signup', b),
  login: (b: unknown) => call<{ ok: true }>('POST', '/api/auth/login', b),
  logout: () => call<{ ok: true; redirect?: string | null }>('POST', '/api/auth/logout', {}),
  authConfig: () => call<AuthConfig>('GET', '/api/auth/config'),
  /** Managed sign-in: the server keeps state + PKCE in a cookie and returns the provider's page to go to. */
  workosStart: (b: { intent?: 'sign-in' | 'sign-up'; invite?: string }) => call<{ url: string }>('POST', '/api/auth/workos/start', b),
  onboarding: () => call<{ email: string; name: string; canCreateCompany: boolean }>('GET', '/api/auth/onboarding'),
  onboardCompany: (b: unknown) => call<{ ok: true }>('POST', '/api/auth/onboarding/company', b),
  cancelOnboarding: () => call<{ ok: true; redirect: string | null }>('POST', '/api/auth/onboarding/cancel', {}),
  lookupInvite: (token: string) => call<{ email: string; role: string; company: string; hasAccount: boolean }>('GET', `/api/invites/lookup?token=${encodeURIComponent(token)}`),
  acceptInvite: (b: unknown) => call<{ ok: true }>('POST', '/api/auth/accept-invite', b),

  projects: (status = 'current', q = '') => call<{ projects: Project[] }>('GET', `/api/projects?status=${status}${q ? `&q=${encodeURIComponent(q)}` : ''}`),
  project: (id: string) => call<{ project: Project }>('GET', `/api/projects/${id}`),
  createProject: (b: unknown) => call<{ project: Project }>('POST', '/api/projects', b),
  updateProject: (id: string, b: unknown) => call<{ project: Project }>('PATCH', `/api/projects/${id}`, b),
  archiveProject: (id: string) => call<{ project: Project }>('POST', `/api/projects/${id}/archive`, {}),
  restoreProject: (id: string) => call<{ project: Project }>('POST', `/api/projects/${id}/restore`, {}),

  photos: (pid: string, q = '', tag = '', before = '') => {
    const p = new URLSearchParams(); if (q) p.set('q', q); if (tag) p.set('tag', tag); if (before) p.set('before', before);
    return call<{ photos: Photo[]; nextBefore: string | null }>('GET', `/api/projects/${pid}/photos?${p}`);
  },
  updatePhoto: (id: string, b: unknown) => call<{ photo: Photo }>('PATCH', `/api/photos/${id}`, b),
  deletePhoto: (id: string) => call<{ ok: true }>('DELETE', `/api/photos/${id}`),
  restorePhoto: (id: string) => call<{ photo: Photo }>('POST', `/api/photos/${id}/restore`, {}),

  members: () => call<{ members: Member[] }>('GET', '/api/members'),
  invites: () => call<{ invites: Invite[] }>('GET', '/api/invites'),
  invite: (b: unknown) => call<{ invite: Invite }>('POST', '/api/invites', b),
  revokeInvite: (id: string) => call<{ ok: true }>('DELETE', `/api/invites/${id}`),
  setRole: (uid: string, role: string) => call<{ ok: true }>('PATCH', `/api/members/${uid}`, { role }),
  removeMember: (uid: string) => call<{ ok: true }>('POST', `/api/members/${uid}/remove`, {}),
  audit: () => call<{ entries: AuditEntry[] }>('GET', '/api/audit'),
  companyPermissions: () => call<{ permissions: string[]; overrides: Partial<Record<Role, PermissionChangeSet>>; resolved: Record<string, string[]> }>('GET', '/api/company/permissions'),
  setCompanyPermissions: (b: Partial<Record<Role, PermissionChangeSet>>) => call<{ resolved: Record<string, string[]> }>('PUT', '/api/company/permissions', b),
  memberPermissions: (uid: string) => call<{ role: Role; changes: PermissionChangeSet; roleResolved: Permission[]; resolved: Permission[] }>('GET', `/api/members/${uid}/permissions`),
  setMemberPermissions: (uid: string, b: PermissionChangeSet) => call<{ role: Role; changes: PermissionChangeSet; roleResolved: Permission[]; resolved: Permission[] }>('PUT', `/api/members/${uid}/permissions`, b),

  publicPlans: () => call<{ plans: PlanCatalog['plans'] }>('GET', '/api/plans'),
  plan: () => call<{ current: CompanyPlan; catalog: PlanCatalog; simulated: true }>('GET', '/api/plan'),
  setPlan: (b: { planId: string; storageAddons: Record<string, number> }) => call<{ current: CompanyPlan; usage: StorageUsage }>('PUT', '/api/plan', b),
  storage: () => call<{ usage: StorageUsage }>('GET', '/api/storage'),
  notifications: () => call<{ notifications: AppNotification[] }>('GET', '/api/notifications'),
  dismissNotification: (id: string) => call<{ ok: true }>('POST', `/api/notifications/${id}/dismiss`, {}),
  exportUrl: (pid: string, location: 'remove' | 'keep') => `/api/projects/${pid}/export?location=${location}`,
  shareCopyUrl: (photoId: string) => `/api/photos/${photoId}/share-copy`,

  inspections: (pid: string) => call<{ inspections: Inspection[] }>('GET', `/api/projects/${pid}/inspections`),
  createInspection: (pid: string, b: unknown) => call<{ inspection: Inspection }>('POST', `/api/projects/${pid}/inspections`, b),
  applyTemplate: (pid: string, templateId: string, ids: string[]) => call<{ added: number; inspections: Inspection[] }>('POST', `/api/projects/${pid}/inspections/apply-template`, { templateId, ids }),
  reorderInspections: (pid: string, ids: string[]) => call<{ inspections: Inspection[] }>('PUT', `/api/projects/${pid}/inspections/order`, { ids }),
  updateInspection: (id: string, b: unknown) => call<{ inspection: Inspection }>('PATCH', `/api/inspections/${id}`, b),
  deleteInspection: (id: string) => call<{ ok: true }>('DELETE', `/api/inspections/${id}`),
  restoreInspection: (id: string) => call<{ inspection: Inspection }>('POST', `/api/inspections/${id}/restore`, {}),
  recordResult: (id: string, b: unknown) => call<{ inspection: Inspection }>('POST', `/api/inspections/${id}/results`, b),
  updateResult: (id: string, b: unknown) => call<{ inspection: Inspection }>('PATCH', `/api/inspection-results/${id}`, b),
  attachInspectionFile: async (id: string, fid: string, kind: 'photo' | 'report', file: File, preview?: Blob) =>
    upload<{ inspection: Inspection }>(`/api/inspections/${id}/files/${fid}`, { kind, fileName: file.name, sha256: await sha256Hex(file) }, preview ? { file, preview } : { file }),
  deleteInspectionFile: (id: string) => call<{ inspection: Inspection }>('DELETE', `/api/inspection-files/${id}`),
  inspectionTemplates: () => call<{ starter: InspectionTemplate[]; company: InspectionTemplate[] }>('GET', '/api/inspection-templates'),
  createTemplate: (b: unknown) => call<{ template: InspectionTemplate }>('POST', '/api/inspection-templates', b),
  saveAsTemplate: (pid: string, b: unknown) => call<{ template: InspectionTemplate }>('POST', `/api/projects/${pid}/inspections/save-template`, b),
  updateTemplate: (id: string, b: unknown) => call<{ template: InspectionTemplate }>('PATCH', `/api/inspection-templates/${id}`, b),
  deleteTemplate: (id: string) => call<{ ok: true }>('DELETE', `/api/inspection-templates/${id}`),

  receipts: (f: Record<string, string> = {}) => call<{ receipts: Receipt[] }>('GET', `/api/receipts?${qs(f)}`),
  receipt: (id: string) => call<{ receipt: Receipt }>('GET', `/api/receipts/${id}`),
  updateReceipt: (id: string, b: unknown) => call<{ receipt: Receipt }>('PATCH', `/api/receipts/${id}`, b),
  deleteReceipt: (id: string) => call<{ ok: true }>('DELETE', `/api/receipts/${id}`),
  restoreReceipt: (id: string) => call<{ receipt: Receipt }>('POST', `/api/receipts/${id}/restore`, {}),

  invoices: (f: Record<string, string> = {}) => call<{ invoices: Invoice[] }>('GET', `/api/invoices?${qs(f)}`),
  createInvoice: (b: unknown) => call<{ invoice: Invoice }>('POST', '/api/invoices', b),
  updateInvoice: (id: string, b: unknown) => call<{ invoice: Invoice }>('PATCH', `/api/invoices/${id}`, b),
  deleteInvoice: (id: string) => call<{ ok: true }>('DELETE', `/api/invoices/${id}`),
  restoreInvoice: (id: string) => call<{ invoice: Invoice }>('POST', `/api/invoices/${id}/restore`, {}),
  attachInvoiceFile: async (id: string, file: File) =>
    upload<{ invoice: Invoice }>(`/api/invoices/${id}/file`, { fileName: file.name, sha256: await sha256Hex(file) }, { file }),

  schedule: (f: Record<string, string>) => call<{ items: ScheduleItem[]; inspections: CalendarInspection[] }>('GET', `/api/schedule?${qs(f)}`),
  createScheduleItem: (b: unknown) => call<{ item: ScheduleItem }>('POST', '/api/schedule', b),
  updateScheduleItem: (id: string, b: unknown) => call<{ item: ScheduleItem }>('PATCH', `/api/schedule/${id}`, b),
  deleteScheduleItem: (id: string) => call<{ ok: true }>('DELETE', `/api/schedule/${id}`),
  restoreScheduleItem: (id: string) => call<{ item: ScheduleItem }>('POST', `/api/schedule/${id}/restore`, {}),

  documents: (pid: string) => call<{ documents: ProjectDocument[] }>('GET', `/api/projects/${pid}/documents`),
  uploadDocument: async (pid: string, id: string, file: File, title: string, category: string) =>
    upload<{ document: ProjectDocument }>(`/api/projects/${pid}/documents/${id}`, { title, category, fileName: file.name, sha256: await sha256Hex(file) }, { file }),
  updateDocument: (id: string, b: unknown) => call<{ document: ProjectDocument }>('PATCH', `/api/documents/${id}`, b),
  deleteDocument: (id: string) => call<{ ok: true }>('DELETE', `/api/documents/${id}`),
  restoreDocument: (id: string) => call<{ document: ProjectDocument }>('POST', `/api/documents/${id}/restore`, {}),
};

const qs = (f: Record<string, string>) => new URLSearchParams(Object.entries(f).filter(([, v]) => v !== '' && v != null)).toString();

/** Direct (online) multipart upload, used for documents and invoice attachments. */
async function upload<T>(url: string, meta: object, files: Record<string, Blob>): Promise<T> {
  const form = new FormData();
  form.append('meta', JSON.stringify(meta));
  for (const [k, b] of Object.entries(files)) form.append(k, b, (b as File).name || k);
  let res: Response;
  try { res = await fetch(url, { method: 'PUT', body: form, credentials: 'same-origin', headers: { 'x-requested-with': 'jobsite' } }); }
  catch { throw new ApiError(0, 'No connection. Documents need signal to upload.', 'offline'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.message || `Upload failed (${res.status})`, data.error || 'error');
  return data as T;
}

/** Used by the upload queue. Returns a status instead of throwing, so the queue can decide what to do. */
export async function uploadQueued(it: OutboxItem, p: CapturePayload): Promise<{ status: number; message?: string }> {
  const form = new FormData();
  form.append('meta', JSON.stringify(p.meta));
  form.append('image', p.original, 'original');
  form.append('preview', p.preview, 'preview.jpg');
  form.append('thumb', p.thumb, 'thumb.jpg');
  const url = it.kind === 'receipt' ? `/api/receipts/${it.id}` : `/api/projects/${it.projectId}/photos/${it.id}`;
  const res = await fetch(url, { method: 'PUT', body: form, credentials: 'same-origin', headers: { 'x-requested-with': 'jobsite' } });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, message: data.message };
}
