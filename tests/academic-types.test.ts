import { describe, it, expect } from 'vitest';
import {
  resourceUrlSchema,
  createResourceSchema,
  createSubjectSchema,
} from '../src/academic/types.js';

describe('Academic Domain Validation (Zod Schemas)', () => {
  describe('Resource URL Validation', () => {
    it('accepts valid HTTP and HTTPS URLs including Google Drive links', () => {
      const validUrls = [
        'https://drive.google.com/file/d/12345/view?usp=sharing',
        'https://docs.google.com/document/d/12345/edit',
        'https://iitj.ac.in/academics/syllabus.pdf',
        'http://example.com/notes.html',
      ];

      for (const url of validUrls) {
        const result = resourceUrlSchema.safeParse(url);
        expect(result.success).toBe(true);
      }
    });

    it('rejects unsafe URL protocols and non-URLs', () => {
      const invalidUrls = [
        'javascript:alert(1)',
        'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
        'file:///C:/Users/Admin/secret.txt',
        'ftp://ftp.example.com/files',
        'not-a-url-at-all',
        '',
      ];

      for (const url of invalidUrls) {
        const result = resourceUrlSchema.safeParse(url);
        expect(result.success).toBe(false);
      }
    });
  });

  describe('Create Resource Schema Validation', () => {
    const validResource = {
      guildId: '123456789012345678',
      subjectCodeOrId: 'BDA',
      title: 'Lecture 1 - Introduction to Big Data',
      url: 'https://drive.google.com/file/d/12345',
      category: 'Slides',
      description: 'Introductory slides covering data velocity and volume',
      contributorId: '987654321098765432',
    };

    it('validates a complete and correct resource input', () => {
      const result = createResourceSchema.safeParse(validResource);
      expect(result.success).toBe(true);
    });

    it('rejects short or empty titles', () => {
      const result = createResourceSchema.safeParse({
        ...validResource,
        title: 'AB', // < 3 characters
      });
      expect(result.success).toBe(false);
    });

    it('rejects invalid Discord snowflakes for guildId or contributorId', () => {
      const invalidGuild = createResourceSchema.safeParse({
        ...validResource,
        guildId: 'not-a-snowflake',
      });
      expect(invalidGuild.success).toBe(false);

      const invalidUser = createResourceSchema.safeParse({
        ...validResource,
        contributorId: '1234',
      });
      expect(invalidUser.success).toBe(false);
    });
  });

  describe('Create Subject Schema Validation', () => {
    it('validates semester numbers between 1 and 12', () => {
      const valid = createSubjectSchema.safeParse({
        guildId: '123456789012345678',
        semester: 1,
        code: 'BDA',
        name: 'BDA',
      });
      expect(valid.success).toBe(true);

      const invalidZero = createSubjectSchema.safeParse({
        guildId: '123456789012345678',
        semester: 0,
        code: 'BDA',
        name: 'BDA',
      });
      expect(invalidZero.success).toBe(false);

      const invalidThirteen = createSubjectSchema.safeParse({
        guildId: '123456789012345678',
        semester: 13,
        code: 'BDA',
        name: 'BDA',
      });
      expect(invalidThirteen.success).toBe(false);
    });
  });
});
