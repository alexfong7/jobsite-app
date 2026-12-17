import type { Permission, Role } from './roles.js';

export interface Me {
  user: { id: string; name: string; email: string };
  company: { id: string; name: string; kind: string };
  role: Role;
  /** Resolved for this company: defaults for the role plus any company adjustments. */
  permissions: Permission[];
  /** Key that locks this person's not-yet-uploaded captures on the device (see offline/vault). */
  deviceKey?: string;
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
export interface Member { userId: string; name: string; email: string; role: Role; joinedAt: string }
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
