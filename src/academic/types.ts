import { z } from 'zod';
import { snowflakeSchema } from '../database/repositories/guild-config.repository.js';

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

export type CreateSubjectInput = z.infer<typeof createSubjectSchema>;
export type CreateResourceInput = z.infer<typeof createResourceSchema>;
export type SearchResourcesFilter = z.infer<typeof searchResourcesFilterSchema>;

export interface Subject {
  id: string;
  guildId: string;
  semester: number;
  code: string;
  name: string;
  description: string | null;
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
