import type { AuditEntry, Invite, Me, Member, Photo, Project } from '@jobsite/shared';
import type { OutboxPhoto } from './offline/db';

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
  logout: () => call<{ ok: true }>('POST', '/api/auth/logout', {}),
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
};

/** Used by the upload queue. Returns a status instead of throwing, so the queue can decide what to do. */
export async function uploadQueuedPhoto(it: OutboxPhoto): Promise<{ status: number; message?: string }> {
  const form = new FormData();
  form.append('meta', JSON.stringify(it.meta));
  form.append('image', it.image, `${it.id}.jpg`);
  form.append('thumb', it.thumb, `${it.id}_t.jpg`);
  const res = await fetch(`/api/projects/${it.projectId}/photos/${it.id}`, {
    method: 'PUT', body: form, credentials: 'same-origin', headers: { 'x-requested-with': 'jobsite' },
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, message: data.message };
}
