/**
 * Roles and permissions.
 *
 * Code never asks "is this person Office?". It asks "may this person do X?" (a permission).
 * Each role starts from the defaults below; a company can grant or revoke individual
 * permissions per role (stored in companies.role_permissions), and new roles can be added
 * later without touching the checks spread through the app.
 */
export const ROLES = ['owner', 'office', 'field'] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  'project.view',
  'project.view.archived',
  'project.create',
  'project.edit',
  'project.archive',
  'photo.view',
  'photo.add',
  'photo.edit.own',
  'photo.edit.any',
  'photo.delete.own',
  'photo.delete.any',
  'receipt.add',
  'receipt.view.own',
  'receipt.view.any',
  'receipt.review',
  'invoice.view',
  'invoice.manage',
  'schedule.view',
  'schedule.manage',
  'doc.view',
  'doc.manage',
  'member.view',
  'member.manage',
  'audit.view',
  'company.settings',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const DEFAULT_PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: PERMISSIONS,
  office: [
    'project.view', 'project.view.archived', 'project.create', 'project.edit', 'project.archive',
    'photo.view', 'photo.add', 'photo.edit.own', 'photo.edit.any', 'photo.delete.own', 'photo.delete.any',
    'receipt.add', 'receipt.view.own', 'receipt.view.any', 'receipt.review',
    'invoice.view', 'invoice.manage',
    'schedule.view', 'schedule.manage',
    'doc.view', 'doc.manage',
    'member.view', 'audit.view',
  ],
  field: [
    'project.view', 'photo.view', 'photo.add', 'photo.edit.own', 'photo.delete.own',
    'receipt.add', 'receipt.view.own',
    'schedule.view', 'doc.view', 'member.view',
  ],
};

/** Per-company adjustments, e.g. { field: { grant: ['project.view.archived'] } }. */
export type RoleOverrides = Partial<Record<Role, { grant?: string[]; revoke?: string[] }>>;

/** Owners can never lose these, so a company cannot lock itself out. */
const OWNER_LOCKED: Permission[] = ['member.view', 'member.manage', 'company.settings'];
const isPermission = (p: string): p is Permission => (PERMISSIONS as readonly string[]).includes(p);

export function resolvePermissions(role: Role, overrides?: RoleOverrides | null): Permission[] {
  const set = new Set<Permission>(DEFAULT_PERMISSIONS[role] ?? []);
  const o = overrides?.[role];
  for (const p of o?.grant ?? []) if (isPermission(p)) set.add(p);
  for (const p of o?.revoke ?? []) if (isPermission(p) && !(role === 'owner' && OWNER_LOCKED.includes(p))) set.delete(p);
  return PERMISSIONS.filter((p) => set.has(p));
}

/** Default check by role only. Inside the app, use the signed-in person's resolved permissions. */
export const can = (role: Role, p: Permission): boolean => DEFAULT_PERMISSIONS[role].includes(p);

export const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', office: 'Office', field: 'Field' };
export const ROLE_HELP: Record<Role, string> = {
  owner: 'Everything, including team members and company settings.',
  office: 'Projects, all photos and receipts, incoming invoices, the schedule, documents and the activity log.',
  field: 'Current projects: add photos and receipts, view the schedule and documents. Edits only their own photos and receipts.',
};
