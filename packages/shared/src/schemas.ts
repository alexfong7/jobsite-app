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
  plan: z.string().max(40).optional(),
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

// ---------- Milestone 3 ----------
const money = z.number().int().min(0).max(1_000_000_000); // cents, up to $10M
const optDate = z.iso.date().optional().nullable();

export const RECEIPT_CATEGORIES = ['Materials', 'Tools & equipment', 'Equipment rental', 'Fuel', 'Permits & fees', 'Disposal', 'Subcontractor', 'Meals', 'Office', 'Other'] as const;
export const PAYMENT_METHODS = ['Company card', 'Company account', 'Cash', 'Personal (reimburse)', 'Other'] as const;

/** Sent with the receipt picture. Everything is optional: the office can fill it in at review. */
export const receiptMetaSchema = z.object({
  projectId: uuid.optional().nullable(),
  vendor: text(140).optional().default(''),
  receiptDate: optDate,
  amountCents: money.optional().nullable(),
  category: z.enum(RECEIPT_CATEGORIES).default('Materials'),
  paymentMethod: z.enum(PAYMENT_METHODS).default('Company card'),
  notes: text(1000).optional().default(''),
  takenAt: z.iso.datetime({ offset: true }).optional().nullable(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export const receiptUpdateSchema = z.object({
  projectId: uuid.optional().nullable(),
  vendor: text(140).optional(),
  receiptDate: optDate,
  amountCents: money.optional().nullable(),
  taxCents: money.optional().nullable(),
  category: z.enum(RECEIPT_CATEGORIES).optional(),
  paymentMethod: z.enum(PAYMENT_METHODS).optional(),
  notes: text(1000).optional(),
  status: z.enum(['needs_review', 'reviewed']).optional(),
  version: z.number().int().positive(),
});

export const INVOICE_STATUSES = ['received', 'approved', 'paid', 'disputed', 'void'] as const;
export const invoiceCreateSchema = z.object({
  id: uuid,
  projectId: uuid.optional().nullable(),
  vendor: text(140).min(1),
  invoiceNumber: text(60).optional().default(''),
  invoiceDate: optDate,
  dueDate: optDate,
  amountCents: money,
  notes: text(1000).optional().default(''),
});
export const invoiceUpdateSchema = z.object({
  projectId: uuid.optional().nullable(),
  vendor: text(140).min(1).optional(),
  invoiceNumber: text(60).optional(),
  invoiceDate: optDate,
  dueDate: optDate,
  amountCents: money.optional(),
  notes: text(1000).optional(),
  status: z.enum(INVOICE_STATUSES).optional(),
  paidDate: optDate,
  version: z.number().int().positive(),
});

export const SCHEDULE_STATUSES = ['planned', 'in_progress', 'done'] as const;
const scheduleBase = {
  projectId: uuid,
  title: text(140).min(1),
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  crew: text(120).optional().default(''),
  assigneeId: uuid.optional().nullable(),
  status: z.enum(SCHEDULE_STATUSES).default('planned'),
  notes: text(1000).optional().default(''),
};
const datesInOrder = (v: { startDate?: string; endDate?: string }) => !v.startDate || !v.endDate || v.endDate >= v.startDate;
export const scheduleCreateSchema = z.object({ id: uuid, ...scheduleBase })
  .refine(datesInOrder, { message: 'End date must be on or after the start date', path: ['endDate'] });
export const scheduleUpdateSchema = z.object({
  projectId: uuid.optional(), title: text(140).min(1).optional(), startDate: z.iso.date().optional(), endDate: z.iso.date().optional(),
  crew: text(120).optional(), assigneeId: uuid.optional().nullable(), status: z.enum(SCHEDULE_STATUSES).optional(), notes: text(1000).optional(),
  version: z.number().int().positive(),
}).refine(datesInOrder, { message: 'End date must be on or after the start date', path: ['endDate'] });

export const DOC_CATEGORIES = ['Plans', 'Permits', 'Contracts', 'Change orders', 'Specs & selections', 'Inspections', 'Warranties', 'Other'] as const;
export const documentMetaSchema = z.object({
  title: text(160).min(1),
  category: z.enum(DOC_CATEGORIES).default('Other'),
  fileName: text(200).min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});

/** Wording that fits the kind of company using the app. */
export const COMPANY_KINDS = ['general_contractor', 'builder', 'subcontractor'] as const;
export type CompanyKind = (typeof COMPANY_KINDS)[number];
export function companyTerms(kind: string) {
  const sub = kind === 'subcontractor';
  return {
    client: sub ? 'Client or general contractor' : 'Client',
    clientShort: sub ? 'Client / GC' : 'Client',
    kindLabel: kind === 'subcontractor' ? 'Specialty subcontractor' : kind === 'builder' ? 'Builder' : 'General contractor',
  };
}

// ---------- Milestone 4 ----------
export const INSPECTION_KINDS = ['required', 'special', 'qc'] as const;
export const INSPECTION_KIND_LABEL = { required: 'Required', special: 'Special inspection', qc: 'Internal QC' } as const;
export const INSPECTION_RESULTS = ['pass', 'fail', 'partial', 'cancelled'] as const;
export const INSPECTION_STATUS_LABEL = {
  not_scheduled: 'Not scheduled', scheduled: 'Scheduled', passed: 'Passed', failed: 'Failed: corrections', partial: 'Partial pass', not_applicable: 'Not needed',
} as const;

const inspectionFields = {
  name: text(140).min(1),
  kind: z.enum(INSPECTION_KINDS).default('required'),
  scheduledDate: optDate,
  scheduledWindow: text(40).optional().default(''),
  responsibleId: uuid.optional().nullable(),
  inspectorName: text(120).optional().default(''),
  inspectorOrg: text(140).optional().default(''),
  inspectorContact: text(140).optional().default(''),
  reference: text(80).optional().default(''),
  notes: text(2000).optional().default(''),
};
export const inspectionCreateSchema = z.object({ id: uuid, ...inspectionFields });
export const inspectionUpdateSchema = z.object({
  name: text(140).min(1).optional(),
  kind: z.enum(INSPECTION_KINDS).optional(),
  scheduledDate: optDate,
  scheduledWindow: text(40).optional(),
  responsibleId: uuid.optional().nullable(),
  inspectorName: text(120).optional(),
  inspectorOrg: text(140).optional(),
  inspectorContact: text(140).optional(),
  reference: text(80).optional(),
  notes: text(2000).optional(),
  notApplicable: z.boolean().optional(),
  version: z.number().int().positive(),
});
export const correctionSchema = z.object({ id: z.string().min(1).max(40), text: text(500).min(1), done: z.boolean().default(false) });
export const inspectionResultSchema = z.object({
  id: uuid,
  inspectedOn: z.iso.date(),
  result: z.enum(INSPECTION_RESULTS),
  inspectorName: text(120).optional().default(''),
  notes: text(2000).optional().default(''),
  corrections: z.array(correctionSchema).max(100).default([]),
});
export const inspectionResultUpdateSchema = z.object({
  notes: text(2000).optional(),
  corrections: z.array(correctionSchema).max(100).optional(),
  version: z.number().int().positive(),
});
export const templateItemSchema = z.object({ name: text(140).min(1), kind: z.enum(INSPECTION_KINDS).default('required'), notes: text(500).optional() });
export const inspectionTemplateSchema = z.object({
  id: uuid,
  name: text(120).min(1),
  description: text(500).optional().default(''),
  items: z.array(templateItemSchema).min(1).max(200),
});
export const inspectionTemplateUpdateSchema = z.object({
  name: text(120).min(1).optional(),
  description: text(500).optional(),
  items: z.array(templateItemSchema).min(1).max(200).optional(),
  version: z.number().int().positive(),
});
export const applyTemplateSchema = z.object({
  templateId: z.string().min(1).max(60),             // a starter id or a company template uuid
  /** Ids generated in the browser, one per item, so applying twice by accident does not duplicate. */
  ids: z.array(uuid).min(1).max(200),
});
export const reorderSchema = z.object({ ids: z.array(uuid).min(1).max(500) });
export const inspectionFileMetaSchema = z.object({
  kind: z.enum(['photo', 'report']),
  fileName: text(200).min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

const permList = z.array(z.string().max(60)).max(60).optional();
export const permissionChangeSchema = z.object({ grant: permList, revoke: permList }).strict();
export const planChangeSchema = z.object({
  planId: z.string().min(1).max(40),
  storageAddons: z.record(z.string().max(40), z.number().int().min(0).max(100)).default({}),
}).strict();
export const exportOptionsSchema = z.object({
  location: z.enum(['remove', 'keep']).default('remove'),
});
