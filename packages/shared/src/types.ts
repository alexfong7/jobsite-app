import type { Role } from './roles.js';

export interface Me {
  user: { id: string; name: string; email: string };
  company: { id: string; name: string; kind: string };
  role: Role;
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
  sha256: string; url: string; thumbUrl: string;
}
export interface Member { userId: string; name: string; email: string; role: Role; joinedAt: string }
export interface Invite { id: string; email: string; role: Role; createdAt: string; expiresAt: string; link?: string }
export interface AuditEntry { id: number; at: string; actor: string | null; entity: string; entityId: string; action: string; summary: string }
