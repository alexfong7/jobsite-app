import { z } from 'zod';
import { ROLES } from './roles.js';

const uuid = z.uuid();
const text = (max: number) => z.string().trim().max(max);

export const PROJECT_TYPES = ['Remodel', 'ADU', 'New home', 'Addition', 'Conversion', 'Tenant improvement', 'Repair / service', 'Other'] as const;
export const PROJECT_STATUSES = ['pre', 'active', 'archived'] as const;
export const PHOTO_TAGS = ['Site', 'Foundation', 'Framing', 'Electrical', 'Plumbing', 'Mechanical', 'Roofing', 'Drywall', 'Tile', 'Cabinets', 'Exterior', 'Finish', 'Damage', 'Other'] as const;

export const signupSchema = z.object({
  companyName: text(120).min(2),
  companyKind: z.enum(['general_contractor', 'builder', 'subcontractor']),
  name: text(120).min(1),
  email: z.email().max(254).transform((e) => e.toLowerCase()),
  password: z.string().min(10).max(200),
});
export const loginSchema = z.object({
  email: z.email().max(254).transform((e) => e.toLowerCase()),
  password: z.string().min(1).max(200),
});
export const acceptInviteSchema = z.object({
  token: z.string().min(20).max(200),
  name: text(120).min(1),
  password: z.string().min(10).max(200),
});
export const inviteSchema = z.object({
  email: z.email().max(254).transform((e) => e.toLowerCase()),
  role: z.enum(ROLES),
});
export const memberRoleSchema = z.object({ role: z.enum(ROLES) });

export const projectCreateSchema = z.object({
  id: uuid, // client-generated so retries never duplicate
  name: text(140).min(1),
  address: text(240).optional().default(''),
  client: text(140).optional().default(''),
  type: z.enum(PROJECT_TYPES).default('Remodel'),
  status: z.enum(['pre', 'active']).default('active'),
  startDate: z.iso.date().optional().nullable(),
});
export const projectUpdateSchema = z.object({
  name: text(140).min(1).optional(),
  address: text(240).optional(),
  client: text(140).optional(),
  type: z.enum(PROJECT_TYPES).optional(),
  phase: text(80).optional(),
  status: z.enum(['pre', 'active']).optional(),
  startDate: z.iso.date().optional().nullable(),
  version: z.number().int().positive(), // optimistic concurrency
});

export const photoMetaSchema = z.object({
  caption: text(500).optional().default(''),
  tag: z.enum(PHOTO_TAGS).default('Other'),
  takenAt: z.iso.datetime({ offset: true }).optional().nullable(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  width: z.coerce.number().int().positive().max(20000).optional(),
  height: z.coerce.number().int().positive().max(20000).optional(),
});
export const photoUpdateSchema = z.object({
  caption: text(500).optional(),
  tag: z.enum(PHOTO_TAGS).optional(),
});

export type SignupInput = z.infer<typeof signupSchema>;
export type ProjectCreateInput = z.infer<typeof projectCreateSchema>;
export type PhotoMeta = z.infer<typeof photoMetaSchema>;
