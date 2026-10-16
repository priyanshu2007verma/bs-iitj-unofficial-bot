import { z } from 'zod';
import { snowflakeSchema } from '../database/repositories/guild-config.repository.js';

export const resourceIdSchema = z
  .string()
  .uuid('Invalid resource ID format. Please provide a valid resource UUID.');

/**
 * Validates URLs ensuring only safe http/https schemes.
 * Rejects javascript:, file:, data:, and empty links.
 * Explicitly accommodates Google Drive links and external educational URLs.
 */
export const resourceUrlSchema = z
  .string()
  .min(1, 'Resource URL must not be empty')
  .max(2048, 'URL must not exceed 2048 characters')
  .refine(
    (val) => {
      try {
        const parsed = new URL(val);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'URL must use HTTP or HTTPS protocol (e.g. https://drive.google.com/...)' },
  );

/**
 * Normalizes a URL string for consistent comparison and storage.
 * Trims whitespace, lowercases protocol and hostname, removes default ports,
 * strips trailing slashes for path-only URLs, and preserves queries and fragments.
 */
export function normalizeResourceUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    // Normalize protocol & host to lowercase
    parsed.protocol = parsed.protocol.toLowerCase();
    parsed.hostname = parsed.hostname.toLowerCase();

    // Remove default ports if present
    if (
      (parsed.protocol === 'http:' && parsed.port === '80') ||
      (parsed.protocol === 'https:' && parsed.port === '443')
    ) {
      parsed.port = '';
    }

    // Remove trailing slash from pathname if path is more than just '/'
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
      parsed.pathname = parsed.pathname.slice(0, -1);
    }

    return parsed.toString();
  } catch {
    return trimmed;
  }
}

export const createSubjectSchema = z.object({
  guildId: snowflakeSchema,
  semester: z.number().int().min(1).max(12),
  code: z
    .string()
    .min(2, 'Subject code must be at least 2 characters')
    .max(20, 'Subject code must not exceed 20 characters')
    .toUpperCase(),
  name: z.string().min(1, 'Subject name must not be empty').max(100),
  description: z.string().max(500).nullable().optional(),
});

export const createResourceSchema = z.object({
  guildId: snowflakeSchema,
  subjectCodeOrId: z.string().min(1, 'Subject is required'),
  title: z.string().min(3, 'Title must be at least 3 characters').max(150),
  description: z.string().max(1000).nullable().optional(),
  url: resourceUrlSchema,
  category: z
    .string()
    .min(2, 'Category must be at least 2 characters')
    .max(50, 'Category must not exceed 50 characters'),
  contributorId: snowflakeSchema,
});

export const searchResourcesFilterSchema = z.object({
  guildId: snowflakeSchema,
  query: z.string().max(100).optional(),
  subjectCode: z.string().max(20).optional(),
  category: z.string().max(50).optional(),
  page: z.number().int().min(1).default(1),
  limit: z.number().int().min(1).max(25).default(5),
});

export type ResourceSubmitterRole = 'staff' | 'student';
export type ResourceReviewStatus = 'pending' | 'approved' | 'rejected';
export type ResourceSyncStatus =
  'not_applicable' | 'discovered' | 'synced' | 'pending_sync' | 'sync_error';
export type ResourceReplacementStatus = 'none' | 'pending_replacement' | 'replaced';

/**
 * Phase 4A Submission Lifecycle States:
 * - pending_upload: Initial submission intent created, file buffer provided, awaiting upload
 * - uploading: Upload in progress to Google Drive
 * - pending_verification: Uncertain outcome from Drive; awaiting out-of-band verification/reconciliation
 * - pending_review: Upload confirmed; awaiting staff moderation approval
 * - approved: Staff approved; published and accessible in student catalog
 * - rejected: Staff rejected with mandatory rejection reason
 * - upload_failed: Definite upload failure (size, mime, auth, permission, quota)
 */
export type SubmissionLifecycleState =
  | 'pending_upload'
  | 'uploading'
  | 'pending_verification'
  | 'pending_review'
  | 'approved'
  | 'rejected'
  | 'upload_failed';

/**
 * Valid transitions between submission lifecycle states.
 */
export const VALID_SUBMISSION_TRANSITIONS: Record<
  SubmissionLifecycleState,
  readonly SubmissionLifecycleState[]
> = {
  pending_upload: ['uploading', 'upload_failed'],
  uploading: [
    'pending_review',
    'approved',
    'pending_verification',
    'upload_failed',
    'uploading', // allows reclaiming stale lease
  ],
  pending_verification: ['pending_review', 'approved', 'upload_failed', 'pending_upload'],
  pending_review: ['approved', 'rejected'],
  approved: [], // Terminal published state
  rejected: [], // Terminal rejected state
  upload_failed: ['pending_upload', 'pending_verification'], // Definite failure state: eligible for fresh retry claim or reconciliation staging
} as const;

export function isValidSubmissionTransition(
  from: SubmissionLifecycleState,
  to: SubmissionLifecycleState,
): boolean {
  return (VALID_SUBMISSION_TRANSITIONS[from] as readonly string[]).includes(to);
}

export const submitFileResourceSchema = z.object({
  guildId: snowflakeSchema,
  subjectCodeOrId: z.string().min(1, 'Subject is required'),
  title: z.string().min(3, 'Title must be at least 3 characters').max(150),
  description: z.string().max(1000).nullable().optional(),
  category: z
    .string()
    .min(2, 'Category must be at least 2 characters')
    .max(50, 'Category must not exceed 50 characters'),
  categories: z.array(z.string().min(2).max(50)).optional(),
  contributorId: snowflakeSchema,
  filename: z.string().min(1, 'Filename is required').max(255),
  mimeType: z.string().min(1, 'MIME type is required'),
  idempotencyKey: z
    .string()
    .min(1, 'Idempotency key must not be empty')
    .max(128, 'Idempotency key must not exceed 128 characters')
    .optional(),
});

export type SubmitFileResourceInput = z.infer<typeof submitFileResourceSchema> & {
  fileBuffer: Buffer;
  isStaffVerified?: boolean;
};

export interface StagedSubmission {
  id: string;
  idempotencyKey: string;
  guildId: string;
  contributorId: string;
  subjectId: string;
  title: string;
  description: string | null;
  category: string;
  categories: string[];
  filename: string;
  mimeType: string;
  fileSizeBytes: number;
  contentSha256: string;
  status: SubmissionLifecycleState;
  driveFileId: string | null;
  resourceId: string | null;
  isStaffVerified: boolean;
  failureReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type SubmissionResult =
  | {
      status: 'pending_review';
      submissionId: string;
      resource: Resource;
      driveFileId: string;
      message: string;
    }
  | {
      status: 'approved';
      submissionId: string;
      resource: Resource;
      driveFileId: string;
      message: string;
    }
  | {
      status: 'pending_verification';
      submissionId: string;
      message: string;
      error: string;
      filename: string;
      driveFileId?: string | null;
    }
  | {
      status: 'upload_failed';
      submissionId?: string;
      message: string;
      errorCode: string;
      statusCode?: number;
      reason?: string;
    };

export type CreateSubjectInput = z.infer<typeof createSubjectSchema>;
export type CreateResourceInput = z.infer<typeof createResourceSchema> & {
  submitterRole?: ResourceSubmitterRole;
  isStaffVerified?: boolean;
  driveFileId?: string | null;
  categories?: string[];
};
export type SearchResourcesFilter = z.infer<typeof searchResourcesFilterSchema>;

export interface Subject {
  id: string;
  guildId: string;
  semester: number;
  code: string;
  name: string;
  description: string | null;
  defaultRoleId?: string | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface Resource {
  id: string;
  guildId: string;
  subjectId: string;
  title: string;
  description: string | null;
  url: string;
  category: string;
  contributorId: string;
  isPublished: boolean;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;

  // Google Drive, Review & Sync extensions
  driveFileId?: string | null;
  submitterRole: ResourceSubmitterRole;
  reviewStatus: ResourceReviewStatus;
  reviewerId?: string | null;
  reviewedAt?: Date | null;
  rejectionReason?: string | null;
  syncStatus: ResourceSyncStatus;
  lastSyncedAt?: Date | null;
  driveModifiedAt?: Date | null;
  fileSizeBytes?: number | null;
  mimeType?: string | null;
  isPotentialDuplicate: boolean;
  duplicateOfResourceId?: string | null;
  replacedByResourceId?: string | null;
  replacementStatus: ResourceReplacementStatus;
  categories?: string[];
}

export interface ResourceWithSubject extends Resource {
  subjectCode: string;
  subjectName: string;
}

export interface PaginatedResult<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/**
 * State representation for the interactive Resource Hub dashboard.
 */
export interface ResourceDashboardState {
  action:
    | 'nav'
    | 'sub'
    | 'cat'
    | 'search'
    | 'reset'
    | 'view_subs'
    | 'panel_sub'
    | 'panel_all'
    | 'panel_search'
    | 'sub_landing'
    | 'my_sub'
    | 'home';
  subject?: string;
  category?: string;
  page: number;
  userId?: string;
}

/**
 * Supported categories in the Resource Hub
 */
export const RESOURCE_CATEGORIES = [
  'All',
  'Notes',
  'Slides',
  'Assignments',
  'Books',
  'PYQs',
  'Practicals',
  'Videos',
] as const;
export type ResourceCategory = (typeof RESOURCE_CATEGORIES)[number];

/**
 * Official Semester 1 subject mapping for BS IIT Jodhpur
 */
export const OFFICIAL_SUBJECTS = {
  BDA: 'Basics of Data Analytics',
  FSP: 'Foundation of Statistics and Probability',
  LANA: 'Linear Algebra and Numerical Analysis',
  ATA: 'Algorithmic Thinking and its Applications',
} as const;

export type SubjectCode = keyof typeof OFFICIAL_SUBJECTS;

/**
 * Resolves the official subject name from a subject code or returns the fallback string.
 */
export function getOfficialSubjectName(code?: string): string | undefined {
  if (!code) return undefined;
  const upper = code.trim().toUpperCase() as SubjectCode;
  return OFFICIAL_SUBJECTS[upper] ?? code;
}

const RHUB_PREFIX = 'rhub';

/**
 * Serializes state into a compact customId string under Discord's 100-character limit.
 * Format: rhub:<action>:<subj>:<cat>:<page>:<userId>
 */
export function serializeDashboardCustomId(state: ResourceDashboardState): string {
  const action = state.action;
  const subj =
    state.subject && state.subject.trim().length > 0 ? state.subject.trim().toUpperCase() : '_';
  const cat = state.category && state.category.trim().length > 0 ? state.category.trim() : '_';
  const page = Math.max(1, state.page || 1);
  const userId = state.userId && state.userId.trim().length > 0 ? state.userId.trim() : '_';

  const id = `${RHUB_PREFIX}:${action}:${subj}:${cat}:${page}:${userId}`;
  if (id.length > 100) {
    throw new Error(
      `Generated customId exceeds Discord 100-char limit (${id.length} chars): ${id}`,
    );
  }
  return id;
}

/**
 * Parses and validates a customId generated by serializeDashboardCustomId.
 * Returns null if the customId does not conform to the Resource Hub format.
 */
export function parseDashboardCustomId(customId: string): ResourceDashboardState | null {
  if (!customId.startsWith(`${RHUB_PREFIX}:`)) {
    return null;
  }

  const parts = customId.split(':');
  if (parts.length < 6) {
    return null;
  }

  const [, actionStr, subjStr, catStr, pageStr, userIdStr] = parts;
  const validActions = [
    'nav',
    'sub',
    'cat',
    'search',
    'reset',
    'view_subs',
    'panel_sub',
    'panel_all',
    'panel_search',
    'sub_landing',
    'my_sub',
    'home',
  ] as const;
  if (!validActions.includes(actionStr as (typeof validActions)[number])) {
    return null;
  }

  const parsedPage = parseInt(pageStr ?? '1', 10);
  const page = Number.isFinite(parsedPage) && parsedPage >= 1 ? parsedPage : 1;

  return {
    action: actionStr as ResourceDashboardState['action'],
    subject: subjStr === '_' ? undefined : subjStr,
    category: catStr === '_' || catStr?.toLowerCase() === 'all' ? undefined : catStr,
    page,
    userId: userIdStr === '_' ? undefined : userIdStr,
  };
}
