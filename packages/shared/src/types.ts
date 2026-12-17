import type { Permission, Role } from './roles.js';

export interface Me {
  user: { id: string; name: string; email: string };
  company: { id: string; name: string; kind: string };
  role: Role;
  /** Resolved for this company: defaults for the role plus any company adjustments. */
  permissions: Permission[];
  /** Key that locks this person's not-yet-uploaded captures on the device (see offline/vault). */
  deviceKey?: string;
  /** Id of the server secret deviceKey comes from; changes when the secret is rotated. */
  deviceKeyId?: string;
  /** Keys from earlier secrets still accepted, so captures sealed before a rotation can be re-sealed. */
  deviceKeysPrevious?: { id: string; key: string }[];
}
export interface Project {
  id: string; name: string; address: string; client: string; type: string; phase: string;
  status: 'pre' | 'active' | 'archived'; startDate: string | null;
  createdAt: string; updatedAt: string; archivedAt: string | null; version: number;
  photoCount: number; lastPhotoAt: string | null;
}
export interface Photo {
  id: string; projectId: string; caption: string; tag: string; takenAt: string | null; createdAt: string;
  createdBy: { id: string; name: string }; width: number | null; height: number | null; bytes: number;
  sha256: string;
  /** Compressed preview for browsing. */
  url: string;
  thumbUrl: string;
  /** The file exactly as it came from the camera, kept unchanged. */
  originalUrl: string;
  originalType: string;
}
export interface Member { userId: string; name: string; email: string; role: Role; joinedAt: string; permissionChanges?: PermissionChangeSet; customised?: boolean }
export interface Invite { id: string; email: string; role: Role; createdAt: string; expiresAt: string; link?: string }
export interface AuditEntry { id: number; at: string; actor: string | null; entity: string; entityId: string; action: string; summary: string }

export interface Receipt {
  id: string; projectId: string | null; projectName: string | null;
  vendor: string; receiptDate: string | null; amountCents: number | null; taxCents: number | null;
  category: string; paymentMethod: string; notes: string;
  status: 'needs_review' | 'reviewed';
  createdAt: string; createdBy: { id: string; name: string };
  reviewedAt: string | null; reviewedBy: { id: string; name: string } | null;
  version: number;
  url: string; thumbUrl: string; originalUrl: string; originalType: string; bytes: number;
}

export interface Invoice {
  id: string; projectId: string | null; projectName: string | null;
  vendor: string; invoiceNumber: string; invoiceDate: string | null; dueDate: string | null;
  amountCents: number; status: 'received' | 'approved' | 'paid' | 'disputed' | 'void';
  paidDate: string | null; notes: string;
  createdAt: string; createdBy: { id: string; name: string }; version: number;
  file: { url: string; name: string; type: string; bytes: number } | null;
}

export interface ScheduleItem {
  id: string; projectId: string; projectName: string; projectColorKey: string;
  title: string; startDate: string; endDate: string; crew: string;
  assignee: { id: string; name: string } | null;
  status: 'planned' | 'in_progress' | 'done';
  notes: string; version: number;
}

export interface ProjectDocument {
  id: string; projectId: string; title: string; category: string; fileName: string;
  contentType: string; bytes: number; createdAt: string; createdBy: { id: string; name: string };
  url: string; previewUrl: string | null;
}

// ---------- Milestone 4 ----------
export interface CompanyPlan {
  plan: { id: string; name: string; priceCents: number; maxUsers: number; storageBytes: number };
  storageAddons: { id: string; bytes: number; priceCents: number; quantity: number }[];
  featureAddons: string[];
  allowanceBytes: number;
  monthlyCents: number;
  users: number;
  pendingInvites: number;
}
export interface PlanCatalog {
  plans: { id: string; name: string; priceCents: number; maxUsers: number; storageBytes: number }[];
  storageAddons: { id: string; bytes: number; priceCents: number }[];
  featureAddons: { id: string; name: string; description: string; priceNote: string; available: boolean }[];
}
export type StorageCategory = 'photos' | 'receipts' | 'invoices' | 'documents' | 'inspections';
export interface StorageUsage {
  usedBytes: number; allowanceBytes: number; percent: number;
  categories: { category: StorageCategory; bytes: number; files: number }[];
  projects: { id: string; name: string; status: string; bytes: number; files: number }[];
  unassigned: { bytes: number; files: number };
  plan: CompanyPlan;
}
export interface AppNotification { id: string; kind: string; title: string; body: string; createdAt: string }

export interface PermissionChangeSet { grant?: string[]; revoke?: string[] }
export interface MemberPermissions { userId: string; role: Role; changes: PermissionChangeSet; resolved: Permission[] }

export type InspectionKind = 'required' | 'special' | 'qc';
export type InspectionStatus = 'not_scheduled' | 'scheduled' | 'passed' | 'failed' | 'partial' | 'not_applicable';
export interface Correction { id: string; text: string; done: boolean }
export interface InspectionResult {
  id: string; attempt: number; inspectedOn: string; result: 'pass' | 'fail' | 'partial' | 'cancelled';
  inspectorName: string; notes: string; corrections: Correction[]; createdBy: { id: string; name: string }; createdAt: string; version: number;
}
export interface InspectionFile {
  id: string; kind: 'photo' | 'report'; fileName: string; contentType: string; bytes: number;
  url: string; previewUrl: string | null; createdAt: string; createdBy: { id: string; name: string };
}
export interface Inspection {
  id: string; projectId: string; projectName?: string; position: number; name: string; kind: InspectionKind; status: InspectionStatus;
  scheduledDate: string | null; scheduledWindow: string; responsible: { id: string; name: string } | null;
  inspectorName: string; inspectorOrg: string; inspectorContact: string; reference: string; notes: string;
  version: number; results: InspectionResult[]; files: InspectionFile[]; openCorrections: number;
}
/** What the calendar and lookahead need. */
export interface CalendarInspection {
  id: string; projectId: string; projectName: string; name: string; kind: InspectionKind; status: InspectionStatus;
  date: string; window: string; responsible: { id: string; name: string } | null; reinspection: boolean;
}
export interface InspectionTemplateItem { name: string; kind: InspectionKind; notes?: string }
export interface InspectionTemplate {
  id: string; name: string; description: string; items: InspectionTemplateItem[];
  /** 'starter' templates come with the app; 'company' templates were saved by this company. */
  source: 'starter' | 'company'; group?: string; version?: number; updatedAt?: string;
}
