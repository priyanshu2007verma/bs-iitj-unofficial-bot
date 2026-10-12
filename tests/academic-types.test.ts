import { describe, it, expect } from 'vitest';
import {
  resourceUrlSchema,
  createResourceSchema,
  createSubjectSchema,
  serializeDashboardCustomId,
  parseDashboardCustomId,
  resourceIdSchema,
  normalizeResourceUrl,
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

  describe('Resource Dashboard State and Component ID Encoding', () => {
    it('serializes and parses state accurately within 100 character limits', () => {
      const state = {
        action: 'nav' as const,
        subject: 'LANA',
        category: 'Notes',
        page: 2,
        userId: '1538571109430075432',
      };

      const customId = serializeDashboardCustomId(state);
      expect(customId.length).toBeLessThanOrEqual(100);
      expect(customId.startsWith('rhub:')).toBe(true);

      const parsed = parseDashboardCustomId(customId);
      expect(parsed).not.toBeNull();
      expect(parsed?.action).toBe('nav');
      expect(parsed?.subject).toBe('LANA');
      expect(parsed?.category).toBe('Notes');
      expect(parsed?.page).toBe(2);
      expect(parsed?.userId).toBe('1538571109430075432');
    });

    it('handles omitted optional filters and formats defaults cleanly', () => {
      const state = {
        action: 'reset' as const,
        page: 1,
      };

      const customId = serializeDashboardCustomId(state);
      expect(customId).toBe('rhub:reset:_:_:1:_');

      const parsed = parseDashboardCustomId(customId);
      expect(parsed).toEqual({
        action: 'reset',
        subject: undefined,
        category: undefined,
        page: 1,
        userId: undefined,
      });
    });

    it('validates and parses newly supported Phase 5B actions (panel_sub, panel_all, panel_search, home)', () => {
      const actions = ['panel_sub', 'panel_all', 'panel_search', 'home'] as const;
      for (const act of actions) {
        const id = serializeDashboardCustomId({
          action: act,
          subject: act === 'panel_sub' ? 'BDA' : undefined,
          page: 1,
        });
        const parsed = parseDashboardCustomId(id);
        expect(parsed).not.toBeNull();
        expect(parsed?.action).toBe(act);
      }
    });

    it('rejects malformed or invalid customIds', () => {
      expect(parseDashboardCustomId('unknown_id')).toBeNull();
      expect(parseDashboardCustomId('rhub:invalid_action:_:_:1:_')).toBeNull();
      expect(parseDashboardCustomId('rhub:nav:short')).toBeNull();
      expect(parseDashboardCustomId('rhub:nav:_:_:notanumber:_')?.page).toBe(1);
    });
  });

  describe('Official Semester 1 Subject Mapping', () => {
    it('maps all four official subject names correctly', async () => {
      const { OFFICIAL_SUBJECTS, getOfficialSubjectName } =
        await import('../src/academic/types.js');
      expect(OFFICIAL_SUBJECTS.BDA).toBe('Basics of Data Analytics');
      expect(OFFICIAL_SUBJECTS.FSP).toBe('Foundation of Statistics and Probability');
      expect(OFFICIAL_SUBJECTS.LANA).toBe('Linear Algebra and Numerical Analysis');
      expect(OFFICIAL_SUBJECTS.ATA).toBe('Algorithmic Thinking and its Applications');

      expect(getOfficialSubjectName('BDA')).toBe('Basics of Data Analytics');
      expect(getOfficialSubjectName('fsp')).toBe('Foundation of Statistics and Probability');
      expect(getOfficialSubjectName('LANA')).toBe('Linear Algebra and Numerical Analysis');
      expect(getOfficialSubjectName('ata')).toBe('Algorithmic Thinking and its Applications');
      expect(getOfficialSubjectName('UNKNOWN')).toBe('UNKNOWN');
      expect(getOfficialSubjectName(undefined)).toBeUndefined();
    });
  });

  describe('Resource UUID Validation', () => {
    it('accepts valid RFC 4122 UUID strings', () => {
      const validUuids = [
        '123e4567-e89b-12d3-a456-426614174000',
        'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
        '00000000-0000-0000-0000-000000000000',
      ];
      for (const id of validUuids) {
        expect(resourceIdSchema.safeParse(id).success).toBe(true);
      }
    });

    it('rejects non-UUID and malformed inputs', () => {
      const invalid = ['123', 'bda', 'not-a-uuid', '123e4567-e89b-12d3-a456', ''];
      for (const id of invalid) {
        expect(resourceIdSchema.safeParse(id).success).toBe(false);
      }
    });
  });

  describe('Resource URL Normalization', () => {
    it('lowercases protocol and hostname', () => {
      expect(normalizeResourceUrl('HTTPS://Drive.Google.Com/file/d/123')).toBe(
        'https://drive.google.com/file/d/123',
      );
    });

    it('strips default HTTP and HTTPS ports', () => {
      expect(normalizeResourceUrl('https://example.com:443/notes')).toBe(
        'https://example.com/notes',
      );
      expect(normalizeResourceUrl('http://example.com:80/notes')).toBe('http://example.com/notes');
      expect(normalizeResourceUrl('https://example.com:8443/notes')).toBe(
        'https://example.com:8443/notes',
      );
    });

    it('strips trailing slashes on non-root paths while preserving root path slash', () => {
      expect(normalizeResourceUrl('https://example.com/notes/')).toBe('https://example.com/notes');
      expect(normalizeResourceUrl('https://example.com/')).toBe('https://example.com/');
    });

    it('preserves query parameters and hashes', () => {
      expect(
        normalizeResourceUrl('https://drive.google.com/file/d/123/view?usp=sharing#heading1'),
      ).toBe('https://drive.google.com/file/d/123/view?usp=sharing#heading1');
    });

    it('trims leading and trailing whitespace', () => {
      expect(normalizeResourceUrl('  https://example.com/notes  ')).toBe(
        'https://example.com/notes',
      );
    });

    it('returns trimmed string if URL parsing fails', () => {
      expect(normalizeResourceUrl('  not-a-url  ')).toBe('not-a-url');
    });
  });
});
