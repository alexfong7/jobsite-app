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
  'inspection.view',
  'inspection.result',
  'inspection.manage',
  'project.export',
  'storage.view',
  'member.view',
  'member.manage',
  'audit.view',
  'company.settings',
  'plan.manage',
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
    'inspection.view', 'inspection.result', 'inspection.manage',
    'project.export', 'storage.view',
    'member.view', 'audit.view',
  ],
  field: [
    'project.view', 'photo.view', 'photo.add', 'photo.edit.own', 'photo.delete.own',
    'receipt.add', 'receipt.view.own',
    'schedule.view', 'doc.view', 'member.view',
    'inspection.view', 'inspection.result',
  ],
};

export interface PermissionChange { grant?: string[]; revoke?: string[] }
/** Per-company adjustments, e.g. { field: { grant: ['project.view.archived'] } }. */
export type RoleOverrides = Partial<Record<Role, PermissionChange>>;

/** Owners can never lose these, so a company cannot lock itself out. */
export const OWNER_LOCKED: readonly Permission[] = ['member.view', 'member.manage', 'company.settings', 'plan.manage'];
/** Only owners ever hold these; they cannot be granted to Office or Field, by role or by person. */
export const OWNER_ONLY: readonly Permission[] = ['member.manage', 'company.settings', 'plan.manage'];
export const isPermission = (p: string): p is Permission => (PERMISSIONS as readonly string[]).includes(p);

function apply(set: Set<Permission>, role: Role, o?: PermissionChange | null) {
  for (const p of o?.grant ?? []) if (isPermission(p) && (role === 'owner' || !OWNER_ONLY.includes(p))) set.add(p);
  for (const p of o?.revoke ?? []) if (isPermission(p) && !(role === 'owner' && OWNER_LOCKED.includes(p))) set.delete(p);
}

/**
 * A person's permissions: role defaults, then the company's changes for that role, then changes
 * for that one person. Owner-only permissions never reach other roles, and owners never lose
 * the permissions that would lock a company out.
 */
export function resolvePermissions(role: Role, overrides?: RoleOverrides | null, person?: PermissionChange | null): Permission[] {
  const set = new Set<Permission>(DEFAULT_PERMISSIONS[role] ?? []);
  apply(set, role, overrides?.[role]);
  apply(set, role, person);
  return PERMISSIONS.filter((p) => set.has(p));
}

/** Human labels for the permissions screen, grouped. */
export const PERMISSION_GROUPS: { title: string; items: [Permission, string][] }[] = [
  { title: 'Projects', items: [['project.view', 'See current projects'], ['project.view.archived', 'See archived projects'], ['project.create', 'Create projects'], ['project.edit', 'Edit projects'], ['project.archive', 'Archive and restore'], ['project.export', 'Export a whole project']] },
  { title: 'Photos', items: [['photo.view', 'See photos'], ['photo.add', 'Add photos'], ['photo.edit.own', 'Edit own photos'], ['photo.edit.any', 'Edit anyone\'s photos'], ['photo.delete.own', 'Remove own photos'], ['photo.delete.any', 'Remove anyone\'s photos']] },
  { title: 'Receipts', items: [['receipt.add', 'Add receipts'], ['receipt.view.own', 'See own receipts'], ['receipt.view.any', 'See everyone\'s receipts'], ['receipt.review', 'Review and edit receipts']] },
  { title: 'Invoices', items: [['invoice.view', 'See incoming invoices'], ['invoice.manage', 'Add, change status and payment dates']] },
  { title: 'Schedule and inspections', items: [['schedule.view', 'See the schedule'], ['schedule.manage', 'Change the schedule'], ['inspection.view', 'See inspections'], ['inspection.result', 'Record results, corrections and attachments'], ['inspection.manage', 'Set up checklists, dates, inspectors and templates']] },
  { title: 'Documents', items: [['doc.view', 'See and download documents'], ['doc.manage', 'Add and remove documents']] },
  { title: 'Company', items: [['member.view', 'See the team'], ['audit.view', 'See the activity log'], ['storage.view', 'See storage use'], ['member.manage', 'Invite and remove people, change permissions'], ['company.settings', 'Company settings'], ['plan.manage', 'Change plan and storage']] },
];

/** Default check by role only. Inside the app, use the signed-in person's resolved permissions. */
export const can = (role: Role, p: Permission): boolean => DEFAULT_PERMISSIONS[role].includes(p);

export const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', office: 'Office', field: 'Field' };
export const ROLE_HELP: Record<Role, string> = {
  owner: 'Everything, including team members and company settings.',
  office: 'Projects, all photos and receipts, incoming invoices, the schedule, inspections, documents, storage and the activity log.',
  field: 'Current projects: add photos and receipts, view the schedule and documents, record inspection results. Edits only their own photos and receipts.',
};
