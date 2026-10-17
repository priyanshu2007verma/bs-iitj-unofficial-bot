import { describe, it, expect } from 'vitest';
import {
  computeIsSafeForReview,
  APPROVED_DB_FILE_IDS,
  type DriveAuditReport,
} from '../src/academic/services/drive-audit.service.js';

describe('computeIsSafeForReview Master Safety Predicate', () => {
  const validReport: DriveAuditReport = {
    timestamp: '2026-10-17T09:00:00.000Z',
    isComplete: true,
    isSafeForReview: false,
    paginationExhausted: true,
    unprocessedFilesCount: 0,
    rootValidation: {
      status: 'VALID_ACTIVE_ROOT',
      id: 'root_folder_id',
      trashed: false,
    },
    limitsExceeded: false,
    totalFoldersDiscovered: 5,
    totalFilesDiscovered: 4,
    failures: [],
    inaccessibleFolders: [],
    conflictingObservations: [],
    metadataDisagreements: [],
    discoveredNonFolderFileIds: Array.from(APPROVED_DB_FILE_IDS),
    reconciledFiles: Array.from(APPROVED_DB_FILE_IDS).map((id) => ({
      id,
      name: `Resource_${id}`,
      mimeType: 'application/pdf',
      sizeBytes: 1024,
      trashed: false,
      status: 'VERIFIED_INVENTORY_MATCH',
    })),
  };

  it('evaluates to true for an idealized, fully verified audit report', () => {
    expect(computeIsSafeForReview(validReport)).toBe(true);
  });

  describe('Root Validation Enforcement', () => {
    it('fails if root status is NOT_FOUND', () => {
      const report: DriveAuditReport = {
        ...validReport,
        rootValidation: { status: 'NOT_FOUND', id: 'root_id', trashed: false },
      };
      expect(computeIsSafeForReview(report)).toBe(false);
    });

    it('fails if root status is TRASHED', () => {
      const report: DriveAuditReport = {
        ...validReport,
        rootValidation: { status: 'TRASHED', id: 'root_id', trashed: true },
      };
      expect(computeIsSafeForReview(report)).toBe(false);
    });

    it('fails if root has trashed === true even if status string is VALID_ACTIVE_ROOT', () => {
      const report: DriveAuditReport = {
        ...validReport,
        rootValidation: { status: 'VALID_ACTIVE_ROOT', id: 'root_id', trashed: true },
      };
      expect(computeIsSafeForReview(report)).toBe(false);
    });

    it('fails if root status is INVALID_TYPE (e.g. non-folder)', () => {
      const report: DriveAuditReport = {
        ...validReport,
        rootValidation: { status: 'INVALID_TYPE', id: 'root_id', trashed: false },
      };
      expect(computeIsSafeForReview(report)).toBe(false);
    });

    it('fails if root status is LOOKUP_FAILED', () => {
      const report: DriveAuditReport = {
        ...validReport,
        rootValidation: { status: 'LOOKUP_FAILED', id: 'root_id', trashed: false },
      };
      expect(computeIsSafeForReview(report)).toBe(false);
    });
  });

  describe('Completeness & Pagination Gates', () => {
    it('fails if isComplete is false', () => {
      const report: DriveAuditReport = { ...validReport, isComplete: false };
      expect(computeIsSafeForReview(report)).toBe(false);
    });

    it('fails if paginationExhausted is false', () => {
      const report: DriveAuditReport = { ...validReport, paginationExhausted: false };
      expect(computeIsSafeForReview(report)).toBe(false);
    });

    it('fails if unprocessedFilesCount > 0', () => {
      const report: DriveAuditReport = { ...validReport, unprocessedFilesCount: 1 };
      expect(computeIsSafeForReview(report)).toBe(false);
    });

    it('fails if limitsExceeded is true', () => {
      const report: DriveAuditReport = {
        ...validReport,
        limitsExceeded: true,
        limitExceededReason: 'MAX_FOLDERS',
      };
      expect(computeIsSafeForReview(report)).toBe(false);
    });

    it('fails if failures array is non-empty', () => {
      const report: DriveAuditReport = {
        ...validReport,
        failures: [{ step: 'SCAN', error: 'Transient network failure' }],
      };
      expect(computeIsSafeForReview(report)).toBe(false);
    });

    it('fails if inaccessibleFolders is non-empty', () => {
      const report: DriveAuditReport = {
        ...validReport,
        inaccessibleFolders: ['folder_123'],
      };
      expect(computeIsSafeForReview(report)).toBe(false);
    });

    it('fails if conflictingObservations is non-empty', () => {
      const report: DriveAuditReport = {
        ...validReport,
        conflictingObservations: [
          { fileId: 'f1', conflictType: 'NAME_CONFLICT', details: 'Different names observed' },
        ],
      };
      expect(computeIsSafeForReview(report)).toBe(false);
    });

    it('fails if metadataDisagreements is non-empty', () => {
      const report: DriveAuditReport = {
        ...validReport,
        metadataDisagreements: [
          { fileId: 'f1', field: 'mimeType', expected: 'pdf', actual: 'text' },
        ],
      };
      expect(computeIsSafeForReview(report)).toBe(false);
    });
  });

  describe('Bi-Directional Exact Set Cardinality & Reconciled Items', () => {
    it('fails if discovered files has fewer than 4 items', () => {
      const report: DriveAuditReport = {
        ...validReport,
        discoveredNonFolderFileIds: ['1oTyBGJPSWNqPPjMWd2or2IM4JJ_Bo4rY', '1zj-6feUoBlc6OA_EIUbSYrD7_36CLOX-'],
      };
      expect(computeIsSafeForReview(report)).toBe(false);
    });

    it('fails if discovered files has duplicate IDs', () => {
      const report: DriveAuditReport = {
        ...validReport,
        discoveredNonFolderFileIds: [
          '1oTyBGJPSWNqPPjMWd2or2IM4JJ_Bo4rY',
          '1oTyBGJPSWNqPPjMWd2or2IM4JJ_Bo4rY',
          '1zj-6feUoBlc6OA_EIUbSYrD7_36CLOX-',
          '1R8rHNYbgNJ0pNtHwi_vwcYviBrGXsV62',
        ],
      };
      expect(computeIsSafeForReview(report)).toBe(false);
    });

    it('fails if discovered files contains an extra unapproved ID', () => {
      const report: DriveAuditReport = {
        ...validReport,
        discoveredNonFolderFileIds: [...Array.from(APPROVED_DB_FILE_IDS), 'extra_unknown_file_id'],
      };
      expect(computeIsSafeForReview(report)).toBe(false);
    });

    it('fails if reconciled files contains duplicate records', () => {
      const report: DriveAuditReport = {
        ...validReport,
        reconciledFiles: [
          validReport.reconciledFiles[0],
          validReport.reconciledFiles[0], // Duplicate!
          validReport.reconciledFiles[1],
          validReport.reconciledFiles[2],
        ],
      };
      expect(computeIsSafeForReview(report)).toBe(false);
    });

    it('fails if any reconciled file has status other than VERIFIED_INVENTORY_MATCH', () => {
      const nonMatchStatuses: Array<DriveAuditReport['reconciledFiles'][0]['status']> = [
        'UNEXPECTED_PARENT',
        'TRASHED_HIERARCHY',
        'METADATA_MISMATCH',
        'UNKNOWN_EXTRA_FILE',
      ];

      for (const badStatus of nonMatchStatuses) {
        const report: DriveAuditReport = {
          ...validReport,
          reconciledFiles: validReport.reconciledFiles.map((item, idx) =>
            idx === 0 ? { ...item, status: badStatus } : item,
          ),
        };
        expect(computeIsSafeForReview(report)).toBe(false);
      }
    });

    it('fails if reconciled files count is not exactly 4', () => {
      const report: DriveAuditReport = {
        ...validReport,
        reconciledFiles: validReport.reconciledFiles.slice(0, 3),
      };
      expect(computeIsSafeForReview(report)).toBe(false);
    });
  });
});
