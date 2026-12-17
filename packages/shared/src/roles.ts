/** Company roles for v1 (founder decision 5). Guest-company sharing comes later. */
export const ROLES = ['owner', 'office', 'field'] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  'project.view',
  'project.create',
  'project.edit',
  'project.archive',
  'photo.view',
  'photo.add',
  'photo.edit.own',
  'photo.edit.any',
  'photo.delete.own',
  'photo.delete.any',
  'member.view',
  'member.manage',
  'audit.view',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const MATRIX: Record<Role, readonly Permission[]> = {
  owner: PERMISSIONS,
  office: [
    'project.view', 'project.create', 'project.edit', 'project.archive',
    'photo.view', 'photo.add', 'photo.edit.own', 'photo.edit.any', 'photo.delete.own', 'photo.delete.any',
    'member.view', 'audit.view',
  ],
  field: ['project.view', 'photo.view', 'photo.add', 'photo.edit.own', 'photo.delete.own', 'member.view'],
};

export const can = (role: Role, p: Permission): boolean => MATRIX[role].includes(p);

export const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', office: 'Office', field: 'Field' };
export const ROLE_HELP: Record<Role, string> = {
  owner: 'Everything, including team members and company settings.',
  office: 'Create, edit and archive projects; manage all photos; view the audit log.',
  field: 'View active projects and add photos. Can edit or remove only their own photos.',
};
