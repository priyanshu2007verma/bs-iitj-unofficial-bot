import { describe, it, expect, vi, beforeEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type pg from 'pg';
import { AcademicService } from '../src/academic/services/academic.service.js';
import { SubjectRepository } from '../src/academic/repositories/subject.repository.js';
import { ResourceRepository } from '../src/academic/repositories/resource.repository.js';
import { ResourceSubmissionRepository } from '../src/academic/repositories/resource-submission.repository.js';
import { GoogleDriveService } from '../src/academic/services/google-drive.service.js';
import { isValidSubmissionTransition } from '../src/academic/types.js';

describe('Resource Review Workflow & Multi-Category Integration (Mocked Unit Tests)', () => {
  let fakePool: pg.Pool;
  let queryMock: ReturnType<typeof vi.fn>;
  let subjectRepo: SubjectRepository;
  let resourceRepo: ResourceRepository;
  let service: AcademicService;

  const sampleGuildId = '123456789012345678';
  const sampleSubjectId = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';
  const sampleStaffId = '111111111111111111';
  const sampleStudentId = '222222222222222222';

  beforeEach(() => {
    queryMock = vi.fn();
    fakePool = { query: queryMock } as unknown as pg.Pool;
    subjectRepo = new SubjectRepository(fakePool);
    resourceRepo = new ResourceRepository(fakePool);
    service = new AcademicService(subjectRepo, resourceRepo);
  });

  describe('Student Submissions vs. Staff Submissions', () => {
    it('creates student submission as pending, unpublished, and submitter_role = student', async () => {
      // 1. Subject lookup
      vi.spyOn(subjectRepo, 'getSubjectByCodeOrId').mockResolvedValueOnce({
        id: sampleSubjectId,
        guildId: sampleGuildId,
        semester: 1,
        code: 'BDA',
        name: 'Big Data Analytics',
        description: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // 2. Duplicate check
      vi.spyOn(resourceRepo, 'getActiveResourceBySubjectAndUrl').mockResolvedValueOnce(null);

      // 3. createResource spy
      const createSpy = vi.spyOn(resourceRepo, 'createResource').mockResolvedValueOnce({
        id: 'res-student-1',
        guildId: sampleGuildId,
        subjectId: sampleSubjectId,
        title: 'Student Upload Notes',
        description: 'Notes from lecture',
        url: 'https://example.com/student-notes',
        category: 'Notes',
        contributorId: sampleStudentId,
        isPublished: false,
        isActive: true,
        submitterRole: 'student',
        reviewStatus: 'pending',
        syncStatus: 'not_applicable',
        isPotentialDuplicate: false,
        replacementStatus: 'none',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const result = await service.addResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Student Upload Notes',
        description: 'Notes from lecture',
        url: 'https://example.com/student-notes',
        category: 'Notes',
        contributorId: sampleStudentId,
        submitterRole: 'student',
        isStaffVerified: false,
      });

      expect(result.submitterRole).toBe('student');
      expect(result.reviewStatus).toBe('pending');
      expect(result.isPublished).toBe(false);

      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          submitterRole: 'student',
          reviewStatus: 'pending',
          isPublished: false,
        }),
      );
    });

    it('creates staff submission as approved, published, and submitter_role = staff when isStaffVerified is true', async () => {
      vi.spyOn(subjectRepo, 'getSubjectByCodeOrId').mockResolvedValueOnce({
        id: sampleSubjectId,
        guildId: sampleGuildId,
        semester: 1,
        code: 'BDA',
        name: 'Big Data Analytics',
        description: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      vi.spyOn(resourceRepo, 'getActiveResourceBySubjectAndUrl').mockResolvedValueOnce(null);

      const createSpy = vi.spyOn(resourceRepo, 'createResource').mockResolvedValueOnce({
        id: 'res-staff-1',
        guildId: sampleGuildId,
        subjectId: sampleSubjectId,
        title: 'Official Slides',
        description: null,
        url: 'https://example.com/slides',
        category: 'Slides',
        contributorId: sampleStaffId,
        isPublished: true,
        isActive: true,
        submitterRole: 'staff',
        reviewStatus: 'approved',
        syncStatus: 'not_applicable',
        isPotentialDuplicate: false,
        replacementStatus: 'none',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const result = await service.addResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Official Slides',
        url: 'https://example.com/slides',
        category: 'Slides',
        contributorId: sampleStaffId,
        isStaffVerified: true,
      });

      expect(result.submitterRole).toBe('staff');
      expect(result.reviewStatus).toBe('approved');
      expect(result.isPublished).toBe(true);

      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          submitterRole: 'staff',
          reviewStatus: 'approved',
          isPublished: true,
        }),
      );
    });

    it('defaults to student pending submission when both isStaffVerified and submitterRole are omitted', async () => {
      vi.spyOn(subjectRepo, 'getSubjectByCodeOrId').mockResolvedValueOnce({
        id: sampleSubjectId,
        guildId: sampleGuildId,
        semester: 1,
        code: 'BDA',
        name: 'Big Data Analytics',
        description: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      vi.spyOn(resourceRepo, 'getActiveResourceBySubjectAndUrl').mockResolvedValueOnce(null);

      const createSpy = vi.spyOn(resourceRepo, 'createResource').mockResolvedValueOnce({
        id: 'res-default-1',
        guildId: sampleGuildId,
        subjectId: sampleSubjectId,
        title: 'Unspecified Submitter Resource',
        description: null,
        url: 'https://example.com/unspecified',
        category: 'Notes',
        contributorId: sampleStudentId,
        isPublished: false,
        isActive: true,
        submitterRole: 'student',
        reviewStatus: 'pending',
        syncStatus: 'not_applicable',
        isPotentialDuplicate: false,
        replacementStatus: 'none',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const result = await service.addResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Unspecified Submitter Resource',
        url: 'https://example.com/unspecified',
        category: 'Notes',
        contributorId: sampleStudentId,
        // Neither isStaffVerified nor submitterRole provided
      });

      expect(result.submitterRole).toBe('student');
      expect(result.reviewStatus).toBe('pending');
      expect(result.isPublished).toBe(false);

      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          submitterRole: 'student',
          reviewStatus: 'pending',
          isPublished: false,
        }),
      );
    });

    it('treats submitterRole = staff without verified authorization as a student pending submission', async () => {
      vi.spyOn(subjectRepo, 'getSubjectByCodeOrId').mockResolvedValueOnce({
        id: sampleSubjectId,
        guildId: sampleGuildId,
        semester: 1,
        code: 'BDA',
        name: 'Big Data Analytics',
        description: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      vi.spyOn(resourceRepo, 'getActiveResourceBySubjectAndUrl').mockResolvedValueOnce(null);

      const createSpy = vi.spyOn(resourceRepo, 'createResource').mockResolvedValueOnce({
        id: 'res-unverified-staff-claim',
        guildId: sampleGuildId,
        subjectId: sampleSubjectId,
        title: 'Claimed Staff Resource',
        description: null,
        url: 'https://example.com/claim',
        category: 'Notes',
        contributorId: sampleStudentId,
        isPublished: false,
        isActive: true,
        submitterRole: 'student',
        reviewStatus: 'pending',
        syncStatus: 'not_applicable',
        isPotentialDuplicate: false,
        replacementStatus: 'none',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const result = await service.addResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Claimed Staff Resource',
        url: 'https://example.com/claim',
        category: 'Notes',
        contributorId: sampleStudentId,
        submitterRole: 'staff', // Claims to be staff
        isStaffVerified: false, // But not positively verified
      });

      expect(result.submitterRole).toBe('student');
      expect(result.reviewStatus).toBe('pending');
      expect(result.isPublished).toBe(false);

      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          submitterRole: 'student',
          reviewStatus: 'pending',
          isPublished: false,
        }),
      );
    });

    it('treats explicit isStaffVerified = false as a student pending submission even if submitterRole is omitted', async () => {
      vi.spyOn(subjectRepo, 'getSubjectByCodeOrId').mockResolvedValueOnce({
        id: sampleSubjectId,
        guildId: sampleGuildId,
        semester: 1,
        code: 'BDA',
        name: 'Big Data Analytics',
        description: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      vi.spyOn(resourceRepo, 'getActiveResourceBySubjectAndUrl').mockResolvedValueOnce(null);

      const createSpy = vi.spyOn(resourceRepo, 'createResource').mockResolvedValueOnce({
        id: 'res-explicit-false',
        guildId: sampleGuildId,
        subjectId: sampleSubjectId,
        title: 'Explicit False Resource',
        description: null,
        url: 'https://example.com/false',
        category: 'Notes',
        contributorId: sampleStudentId,
        isPublished: false,
        isActive: true,
        submitterRole: 'student',
        reviewStatus: 'pending',
        syncStatus: 'not_applicable',
        isPotentialDuplicate: false,
        replacementStatus: 'none',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const result = await service.addResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Explicit False Resource',
        url: 'https://example.com/false',
        category: 'Notes',
        contributorId: sampleStudentId,
        isStaffVerified: false,
      });

      expect(result.submitterRole).toBe('student');
      expect(result.reviewStatus).toBe('pending');
      expect(result.isPublished).toBe(false);

      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          submitterRole: 'student',
          reviewStatus: 'pending',
          isPublished: false,
        }),
      );
    });
  });

  describe('Staff Review Actions & Moderation Invariants', () => {
    it('approves a pending submission when invoked by authorized staff', async () => {
      // getResourceById returns pending resource with contributor != reviewer
      vi.spyOn(resourceRepo, 'getResourceById').mockResolvedValueOnce({
        id: 'res-student-1',
        guildId: sampleGuildId,
        subjectId: sampleSubjectId,
        title: 'Student Upload Notes',
        description: null,
        url: 'https://example.com/notes',
        category: 'Notes',
        contributorId: sampleStudentId,
        isPublished: false,
        isActive: true,
        submitterRole: 'student',
        reviewStatus: 'pending',
        syncStatus: 'not_applicable',
        isPotentialDuplicate: false,
        replacementStatus: 'none',
        createdAt: new Date(),
        updatedAt: new Date(),
        subjectCode: 'BDA',
        subjectName: 'Big Data Analytics',
      });

      const updateSpy = vi.spyOn(resourceRepo, 'updateReviewStatus').mockResolvedValueOnce({
        id: 'res-student-1',
        guildId: sampleGuildId,
        subjectId: sampleSubjectId,
        title: 'Student Upload Notes',
        description: null,
        url: 'https://example.com/notes',
        category: 'Notes',
        contributorId: sampleStudentId,
        isPublished: true,
        isActive: true,
        submitterRole: 'student',
        reviewStatus: 'approved',
        reviewerId: sampleStaffId,
        reviewedAt: new Date(),
        syncStatus: 'not_applicable',
        isPotentialDuplicate: false,
        replacementStatus: 'none',
        createdAt: new Date(),
        updatedAt: new Date(),
        subjectCode: 'BDA',
        subjectName: 'Big Data Analytics',
      });

      const approved = await service.approveSubmission(
        sampleGuildId,
        'res-student-1',
        sampleStaffId,
        true, // isStaffVerified
      );

      expect(approved.reviewStatus).toBe('approved');
      expect(approved.isPublished).toBe(true);
      expect(approved.reviewerId).toBe(sampleStaffId);
      expect(updateSpy).toHaveBeenCalledWith({
        guildId: sampleGuildId,
        resourceId: 'res-student-1',
        status: 'approved',
        reviewerId: sampleStaffId,
      });
    });

    it('rejects self-approval when reviewer is the contributor', async () => {
      vi.spyOn(resourceRepo, 'getResourceById').mockResolvedValueOnce({
        id: 'res-self-1',
        guildId: sampleGuildId,
        subjectId: sampleSubjectId,
        title: 'Self Note',
        description: null,
        url: 'https://example.com/self',
        category: 'Notes',
        contributorId: sampleStaffId, // same as reviewer
        isPublished: false,
        isActive: true,
        submitterRole: 'student',
        reviewStatus: 'pending',
        syncStatus: 'not_applicable',
        isPotentialDuplicate: false,
        replacementStatus: 'none',
        createdAt: new Date(),
        updatedAt: new Date(),
        subjectCode: 'BDA',
        subjectName: 'BDA',
      });

      await expect(
        service.approveSubmission(sampleGuildId, 'res-self-1', sampleStaffId, true),
      ).rejects.toThrowError(/Staff members cannot approve their own resource submissions/);
    });

    it('rejects approval attempts by unauthorized non-staff users', async () => {
      await expect(
        service.approveSubmission(sampleGuildId, 'res-1', sampleStudentId, false),
      ).rejects.toThrowError(/Only authorized staff can approve/);
    });

    it('rejects a submission with reason and keeps is_published as false', async () => {
      vi.spyOn(resourceRepo, 'getResourceById').mockResolvedValueOnce({
        id: 'res-student-2',
        guildId: sampleGuildId,
        subjectId: sampleSubjectId,
        title: 'Broken Resource',
        description: null,
        url: 'https://example.com/broken',
        category: 'Notes',
        contributorId: sampleStudentId,
        isPublished: false,
        isActive: true,
        submitterRole: 'student',
        reviewStatus: 'pending',
        syncStatus: 'not_applicable',
        isPotentialDuplicate: false,
        replacementStatus: 'none',
        createdAt: new Date(),
        updatedAt: new Date(),
        subjectCode: 'BDA',
        subjectName: 'BDA',
      });

      const updateSpy = vi.spyOn(resourceRepo, 'updateReviewStatus').mockResolvedValueOnce({
        id: 'res-student-2',
        guildId: sampleGuildId,
        subjectId: sampleSubjectId,
        title: 'Broken Resource',
        description: null,
        url: 'https://example.com/broken',
        category: 'Notes',
        contributorId: sampleStudentId,
        isPublished: false,
        isActive: true,
        submitterRole: 'student',
        reviewStatus: 'rejected',
        reviewerId: sampleStaffId,
        rejectionReason: 'Invalid link / 404',
        syncStatus: 'not_applicable',
        isPotentialDuplicate: false,
        replacementStatus: 'none',
        createdAt: new Date(),
        updatedAt: new Date(),
        subjectCode: 'BDA',
        subjectName: 'BDA',
      });

      const rejected = await service.rejectSubmission(
        sampleGuildId,
        'res-student-2',
        sampleStaffId,
        'Invalid link / 404',
        true,
      );

      expect(rejected.reviewStatus).toBe('rejected');
      expect(rejected.isPublished).toBe(false);
      expect(rejected.rejectionReason).toBe('Invalid link / 404');
      expect(updateSpy).toHaveBeenCalledWith({
        guildId: sampleGuildId,
        resourceId: 'res-student-2',
        status: 'rejected',
        reviewerId: sampleStaffId,
        rejectionReason: 'Invalid link / 404',
      });
    });

    it('requires a non-empty rejection reason when rejecting', async () => {
      await expect(
        service.rejectSubmission(sampleGuildId, 'res-student-2', sampleStaffId, '   ', true),
      ).rejects.toThrowError(/rejection reason must be provided/);
    });

    it('rejects review actions on resources that are not pending', async () => {
      vi.spyOn(resourceRepo, 'getResourceById').mockResolvedValueOnce({
        id: 'res-already-approved',
        guildId: sampleGuildId,
        subjectId: sampleSubjectId,
        title: 'Already Approved',
        description: null,
        url: 'https://example.com/approved',
        category: 'Notes',
        contributorId: sampleStudentId,
        isPublished: true,
        isActive: true,
        submitterRole: 'student',
        reviewStatus: 'approved',
        syncStatus: 'not_applicable',
        isPotentialDuplicate: false,
        replacementStatus: 'none',
        createdAt: new Date(),
        updatedAt: new Date(),
        subjectCode: 'BDA',
        subjectName: 'BDA',
      });

      await expect(
        service.approveSubmission(sampleGuildId, 'res-already-approved', sampleStaffId, true),
      ).rejects.toThrowError(
        /Cannot approve resource "Already Approved": it is currently in status "approved"/,
      );
    });
  });

  describe('Multi-Category Management', () => {
    it('allows staff to attach and remove categories', async () => {
      vi.spyOn(resourceRepo, 'getResourceById').mockResolvedValueOnce({
        id: 'res-1',
        guildId: sampleGuildId,
        subjectId: sampleSubjectId,
        title: 'Notes',
        description: null,
        url: 'https://example.com/notes',
        category: 'Notes',
        contributorId: sampleStaffId,
        isPublished: true,
        isActive: true,
        submitterRole: 'staff',
        reviewStatus: 'approved',
        syncStatus: 'not_applicable',
        isPotentialDuplicate: false,
        replacementStatus: 'none',
        createdAt: new Date(),
        updatedAt: new Date(),
        subjectCode: 'BDA',
        subjectName: 'BDA',
      });

      const attachSpy = vi.spyOn(resourceRepo, 'attachCategory').mockResolvedValueOnce();
      const removeSpy = vi.spyOn(resourceRepo, 'removeCategory').mockResolvedValueOnce(true);

      await service.addResourceCategory(sampleGuildId, 'res-1', 'Practice', true);
      expect(attachSpy).toHaveBeenCalledWith(sampleGuildId, 'res-1', 'Practice');

      const removed = await service.removeResourceCategory(
        sampleGuildId,
        'res-1',
        'Practice',
        true,
      );
      expect(removed).toBe(true);
      expect(removeSpy).toHaveBeenCalledWith(sampleGuildId, 'res-1', 'Practice');
    });

    it('rejects category modifications by non-staff users', async () => {
      await expect(
        service.addResourceCategory(sampleGuildId, 'res-1', 'Practice', false),
      ).rejects.toThrowError(/Only authorized staff can modify resource categories/);

      await expect(
        service.removeResourceCategory(sampleGuildId, 'res-1', 'Practice', false),
      ).rejects.toThrowError(/Only authorized staff can modify resource categories/);
    });
  });

  describe('Phase 4A: Resource Submission Workflow & Lifecycle', () => {
    it('validates state transitions accurately according to the lifecycle model', () => {
      // Valid transitions
      expect(isValidSubmissionTransition('pending_upload', 'uploading')).toBe(true);
      expect(isValidSubmissionTransition('pending_upload', 'upload_failed')).toBe(true);
      expect(isValidSubmissionTransition('uploading', 'pending_review')).toBe(true);
      expect(isValidSubmissionTransition('uploading', 'approved')).toBe(true);
      expect(isValidSubmissionTransition('uploading', 'pending_verification')).toBe(true);
      expect(isValidSubmissionTransition('uploading', 'upload_failed')).toBe(true);
      expect(isValidSubmissionTransition('pending_verification', 'pending_review')).toBe(true);
      expect(isValidSubmissionTransition('pending_verification', 'approved')).toBe(true);
      expect(isValidSubmissionTransition('pending_verification', 'upload_failed')).toBe(true);
      expect(isValidSubmissionTransition('pending_review', 'approved')).toBe(true);
      expect(isValidSubmissionTransition('pending_review', 'rejected')).toBe(true);

      // Invalid transitions
      expect(isValidSubmissionTransition('approved', 'pending_review')).toBe(false);
      expect(isValidSubmissionTransition('rejected', 'approved')).toBe(false);
      expect(isValidSubmissionTransition('upload_failed', 'uploading')).toBe(false);
      expect(isValidSubmissionTransition('pending_upload', 'approved')).toBe(false);
    });

    it('rejects submission early if subject is not found before attempting Drive upload', async () => {
      const mockDriveService = {
        getStatus: vi
          .fn()
          .mockReturnValue({ status: 'ready', rootFolderId: 'root-1', source: 'environment' }),
        uploadFile: vi.fn(),
      } as unknown as GoogleDriveService;

      vi.spyOn(subjectRepo, 'getSubjectByCodeOrId').mockResolvedValueOnce(null);

      const serviceWithDrive = new AcademicService(subjectRepo, resourceRepo, mockDriveService);

      await expect(
        serviceWithDrive.submitFileResource({
          guildId: sampleGuildId,
          subjectCodeOrId: 'NONEXISTENT',
          title: 'Notes',
          category: 'Notes',
          contributorId: sampleStudentId,
          filename: 'Notes.pdf',
          mimeType: 'application/pdf',
          fileBuffer: Buffer.from('test content'),
        }),
      ).rejects.toThrowError(/Subject "NONEXISTENT" not found/);

      expect(mockDriveService.uploadFile).not.toHaveBeenCalled();
    });

    it('returns upload_failed when GoogleDriveService is not configured or unavailable', async () => {
      vi.spyOn(subjectRepo, 'getSubjectByCodeOrId').mockResolvedValueOnce({
        id: sampleSubjectId,
        guildId: sampleGuildId,
        semester: 1,
        code: 'BDA',
        name: 'Big Data Analytics',
        description: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // No drive service provided
      const serviceNoDrive = new AcademicService(subjectRepo, resourceRepo, undefined);

      const result = await serviceNoDrive.submitFileResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Notes',
        category: 'Notes',
        contributorId: sampleStudentId,
        filename: 'Notes.pdf',
        mimeType: 'application/pdf',
        fileBuffer: Buffer.from('test content'),
      });

      expect(result.status).toBe('upload_failed');
      if (result.status === 'upload_failed') {
        expect(result.errorCode).toBe('UNAVAILABLE');
      }
    });

    it('creates student file submission as pending_review, unpublished, with Drive metadata', async () => {
      vi.spyOn(subjectRepo, 'getSubjectByCodeOrId').mockResolvedValueOnce({
        id: sampleSubjectId,
        guildId: sampleGuildId,
        semester: 1,
        code: 'BDA',
        name: 'Big Data Analytics',
        description: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const mockDriveService = {
        getStatus: vi
          .fn()
          .mockReturnValue({ status: 'ready', rootFolderId: 'root-1', source: 'environment' }),
        uploadFile: vi.fn().mockResolvedValueOnce({
          success: true,
          data: {
            id: 'drive-file-abc123',
            name: 'LectureNotes.pdf',
            mimeType: 'application/pdf',
            modifiedTime: '2026-10-13T12:00:00Z',
            sizeBytes: 1024,
            webViewLink: 'https://drive.google.com/file/d/drive-file-abc123/view',
            isFolder: false,
          },
        }),
      } as unknown as GoogleDriveService;

      const createSpy = vi.spyOn(resourceRepo, 'createResource').mockResolvedValueOnce({
        id: 'res-student-upload-1',
        guildId: sampleGuildId,
        subjectId: sampleSubjectId,
        title: 'Student Uploaded Notes',
        description: 'Lecture 1',
        url: 'https://drive.google.com/file/d/drive-file-abc123/view',
        category: 'Notes',
        contributorId: sampleStudentId,
        isPublished: false,
        isActive: true,
        submitterRole: 'student',
        reviewStatus: 'pending',
        syncStatus: 'synced',
        driveFileId: 'drive-file-abc123',
        isPotentialDuplicate: false,
        replacementStatus: 'none',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const serviceWithDrive = new AcademicService(subjectRepo, resourceRepo, mockDriveService);

      const result = await serviceWithDrive.submitFileResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Student Uploaded Notes',
        description: 'Lecture 1',
        category: 'Notes',
        contributorId: sampleStudentId,
        filename: 'LectureNotes.pdf',
        mimeType: 'application/pdf',
        fileBuffer: Buffer.from('pdf data'),
        isStaffVerified: false,
      });

      expect(result.status).toBe('pending_review');
      if (result.status === 'pending_review') {
        expect(result.driveFileId).toBe('drive-file-abc123');
        expect(result.resource.isPublished).toBe(false);
        expect(result.resource.reviewStatus).toBe('pending');
      }

      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          driveFileId: 'drive-file-abc123',
          url: 'https://drive.google.com/file/d/drive-file-abc123/view',
          submitterRole: 'student',
          reviewStatus: 'pending',
          isPublished: false,
        }),
      );
    });

    it('creates staff file submission as approved, published, with Drive metadata', async () => {
      vi.spyOn(subjectRepo, 'getSubjectByCodeOrId').mockResolvedValueOnce({
        id: sampleSubjectId,
        guildId: sampleGuildId,
        semester: 1,
        code: 'BDA',
        name: 'Big Data Analytics',
        description: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const mockDriveService = {
        getStatus: vi
          .fn()
          .mockReturnValue({ status: 'ready', rootFolderId: 'root-1', source: 'environment' }),
        uploadFile: vi.fn().mockResolvedValueOnce({
          success: true,
          data: {
            id: 'drive-file-staff999',
            name: 'OfficialSyllabus.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 2048,
            webViewLink: 'https://drive.google.com/file/d/drive-file-staff999/view',
            isFolder: false,
          },
        }),
      } as unknown as GoogleDriveService;

      const createSpy = vi.spyOn(resourceRepo, 'createResource').mockResolvedValueOnce({
        id: 'res-staff-upload-1',
        guildId: sampleGuildId,
        subjectId: sampleSubjectId,
        title: 'Official Syllabus',
        url: 'https://drive.google.com/file/d/drive-file-staff999/view',
        category: 'Notes',
        contributorId: sampleStaffId,
        isPublished: true,
        isActive: true,
        submitterRole: 'staff',
        reviewStatus: 'approved',
        syncStatus: 'synced',
        driveFileId: 'drive-file-staff999',
        isPotentialDuplicate: false,
        replacementStatus: 'none',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const serviceWithDrive = new AcademicService(subjectRepo, resourceRepo, mockDriveService);

      const result = await serviceWithDrive.submitFileResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Official Syllabus',
        category: 'Notes',
        contributorId: sampleStaffId,
        filename: 'OfficialSyllabus.pdf',
        mimeType: 'application/pdf',
        fileBuffer: Buffer.from('pdf syllabus data'),
        isStaffVerified: true,
      });

      expect(result.status).toBe('approved');
      if (result.status === 'approved') {
        expect(result.driveFileId).toBe('drive-file-staff999');
        expect(result.resource.isPublished).toBe(true);
        expect(result.resource.reviewStatus).toBe('approved');
      }

      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          driveFileId: 'drive-file-staff999',
          submitterRole: 'staff',
          reviewStatus: 'approved',
          isPublished: true,
        }),
      );
    });

    it('enters pending_verification on UNCERTAIN_OUTCOME without creating a false resource record or retrying', async () => {
      vi.spyOn(subjectRepo, 'getSubjectByCodeOrId').mockResolvedValueOnce({
        id: sampleSubjectId,
        guildId: sampleGuildId,
        semester: 1,
        code: 'BDA',
        name: 'Big Data Analytics',
        description: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const mockDriveService = {
        getStatus: vi
          .fn()
          .mockReturnValue({ status: 'ready', rootFolderId: 'root-1', source: 'environment' }),
        uploadFile: vi.fn().mockResolvedValueOnce({
          success: false,
          error: {
            code: 'UNCERTAIN_OUTCOME',
            message: 'Upload connection was interrupted or timed out. Do not retry blindly.',
          },
        }),
      } as unknown as GoogleDriveService;

      const createSpy = vi.spyOn(resourceRepo, 'createResource');

      const serviceWithDrive = new AcademicService(subjectRepo, resourceRepo, mockDriveService);

      const result = await serviceWithDrive.submitFileResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Uncertain Notes',
        category: 'Notes',
        contributorId: sampleStudentId,
        filename: 'Uncertain.pdf',
        mimeType: 'application/pdf',
        fileBuffer: Buffer.from('uncertain data'),
      });

      expect(result.status).toBe('pending_verification');
      if (result.status === 'pending_verification') {
        expect(result.filename).toBe('Uncertain.pdf');
        expect(result.message).toContain('pending verification');
      }

      // Crucial invariant: Never create resource record when upload outcome is uncertain!
      expect(createSpy).not.toHaveBeenCalled();
      // Crucial invariant: Never blind retry!
      expect(mockDriveService.uploadFile).toHaveBeenCalledTimes(1);
    });

    it('returns upload_failed on definite Drive failure (e.g. quota, file too large)', async () => {
      vi.spyOn(subjectRepo, 'getSubjectByCodeOrId').mockResolvedValueOnce({
        id: sampleSubjectId,
        guildId: sampleGuildId,
        semester: 1,
        code: 'BDA',
        name: 'Big Data Analytics',
        description: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const mockDriveService = {
        getStatus: vi
          .fn()
          .mockReturnValue({ status: 'ready', rootFolderId: 'root-1', source: 'environment' }),
        uploadFile: vi.fn().mockResolvedValueOnce({
          success: false,
          error: {
            code: 'QUOTA_EXCEEDED',
            statusCode: 403,
            reason: 'storageQuotaExceeded',
            message: 'The user has exceeded their Drive storage quota.',
          },
        }),
      } as unknown as GoogleDriveService;

      const createSpy = vi.spyOn(resourceRepo, 'createResource');

      const serviceWithDrive = new AcademicService(subjectRepo, resourceRepo, mockDriveService);

      const result = await serviceWithDrive.submitFileResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Quota Exceeded Notes',
        category: 'Notes',
        contributorId: sampleStudentId,
        filename: 'BigNotes.pdf',
        mimeType: 'application/pdf',
        fileBuffer: Buffer.from('content'),
      });

      expect(result.status).toBe('upload_failed');
      if (result.status === 'upload_failed') {
        expect(result.errorCode).toBe('QUOTA_EXCEEDED');
        expect(result.statusCode).toBe(403);
        expect(result.reason).toBe('storageQuotaExceeded');
      }

      expect(createSpy).not.toHaveBeenCalled();
    });

    it('generates a stable submissionId and assigns idempotency key based on content SHA-256', async () => {
      vi.spyOn(subjectRepo, 'getSubjectByCodeOrId').mockResolvedValueOnce({
        id: sampleSubjectId,
        guildId: sampleGuildId,
        semester: 1,
        code: 'BDA',
        name: 'Big Data Analytics',
        description: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const mockDriveService = {
        getStatus: vi
          .fn()
          .mockReturnValue({ status: 'ready', rootFolderId: 'root-1', source: 'environment' }),
        uploadFile: vi.fn().mockResolvedValueOnce({
          success: true,
          data: {
            id: 'drive-file-hash123',
            name: 'Notes.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 100,
            webViewLink: 'https://drive.google.com/file/d/drive-file-hash123/view',
            isFolder: false,
          },
        }),
      } as unknown as GoogleDriveService;

      vi.spyOn(resourceRepo, 'createResource').mockResolvedValueOnce({
        id: 'res-hash-1',
        guildId: sampleGuildId,
        subjectId: sampleSubjectId,
        title: 'Hashed Notes',
        url: 'https://drive.google.com/file/d/drive-file-hash123/view',
        category: 'Notes',
        contributorId: sampleStudentId,
        isPublished: false,
        isActive: true,
        submitterRole: 'student',
        reviewStatus: 'pending',
        syncStatus: 'synced',
        driveFileId: 'drive-file-hash123',
        isPotentialDuplicate: false,
        replacementStatus: 'none',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const serviceWithDrive = new AcademicService(subjectRepo, resourceRepo, mockDriveService);

      const customKey = 'idem-key-user-1234';
      const result = await serviceWithDrive.submitFileResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Hashed Notes',
        category: 'Notes',
        contributorId: sampleStudentId,
        filename: 'Notes.pdf',
        mimeType: 'application/pdf',
        fileBuffer: Buffer.from('fixed content for sha-256 testing'),
        idempotencyKey: customKey,
      });

      expect(result.status).toBe('pending_review');
      if (result.status === 'pending_review') {
        expect(result.submissionId).toBeDefined();
        // Assert submissionId is valid UUID format
        expect(result.submissionId).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
        );
      }
    });

    it('retains confirmed Drive file ID when database resource insertion fails after successful upload', async () => {
      vi.spyOn(subjectRepo, 'getSubjectByCodeOrId').mockResolvedValueOnce({
        id: sampleSubjectId,
        guildId: sampleGuildId,
        semester: 1,
        code: 'BDA',
        name: 'Big Data Analytics',
        description: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const mockDriveService = {
        getStatus: vi
          .fn()
          .mockReturnValue({ status: 'ready', rootFolderId: 'root-1', source: 'environment' }),
        uploadFile: vi.fn().mockResolvedValueOnce({
          success: true,
          data: {
            id: 'drive-persisted-orphan-file-999',
            name: 'Orphan.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 100,
            webViewLink: 'https://drive.google.com/file/d/drive-persisted-orphan-file-999/view',
            isFolder: false,
          },
        }),
      } as unknown as GoogleDriveService;

      // Simulate database crash on insert
      vi.spyOn(resourceRepo, 'createResource').mockRejectedValueOnce(
        new Error('PostgreSQL connection terminated during transaction'),
      );

      const serviceWithDrive = new AcademicService(subjectRepo, resourceRepo, mockDriveService);

      await expect(
        serviceWithDrive.submitFileResource({
          guildId: sampleGuildId,
          subjectCodeOrId: 'BDA',
          title: 'Orphan Notes',
          category: 'Notes',
          contributorId: sampleStudentId,
          filename: 'Orphan.pdf',
          mimeType: 'application/pdf',
          fileBuffer: Buffer.from('data'),
        }),
      ).rejects.toThrowError(/PostgreSQL connection terminated/);

      // Verify that uploadFile was called exactly once and succeeded
      expect(mockDriveService.uploadFile).toHaveBeenCalledTimes(1);
    });

    it('persists intent before upload and records confirmed Drive ID before resource insert when submissionRepo is provided', async () => {
      vi.spyOn(subjectRepo, 'getSubjectByCodeOrId').mockResolvedValueOnce({
        id: sampleSubjectId,
        guildId: sampleGuildId,
        semester: 1,
        code: 'BDA',
        name: 'Big Data Analytics',
        description: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const mockDriveService = {
        getStatus: vi
          .fn()
          .mockReturnValue({ status: 'ready', rootFolderId: 'root-1', source: 'environment' }),
        uploadFile: vi.fn().mockResolvedValueOnce({
          success: true,
          data: {
            id: 'drive-file-staged-777',
            name: 'StagedNotes.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 500,
            webViewLink: 'https://drive.google.com/file/d/drive-file-staged-777/view',
            isFolder: false,
          },
        }),
      } as unknown as GoogleDriveService;

      const submissionRepo = new ResourceSubmissionRepository(fakePool);

      const intentSpy = vi.spyOn(submissionRepo, 'createSubmissionIntent').mockResolvedValueOnce({
        created: true,
        submission: {
          id: 'sub-staged-1',
          idempotencyKey: 'key-1',
          guildId: sampleGuildId,
          contributorId: sampleStudentId,
          subjectId: sampleSubjectId,
          title: 'Staged Notes',
          description: null,
          category: 'Notes',
          categories: ['Notes'],
          filename: 'StagedNotes.pdf',
          mimeType: 'application/pdf',
          fileSizeBytes: 500,
          contentSha256: 'abc',
          status: 'pending_upload',
          driveFileId: null,
          resourceId: null,
          isStaffVerified: false,
          failureReason: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });

      const claimSpy = vi.spyOn(submissionRepo, 'claimForUpload').mockResolvedValueOnce({
        id: 'sub-staged-1',
        idempotencyKey: 'key-1',
        guildId: sampleGuildId,
        contributorId: sampleStudentId,
        subjectId: sampleSubjectId,
        title: 'Staged Notes',
        description: null,
        category: 'Notes',
        categories: ['Notes'],
        filename: 'StagedNotes.pdf',
        mimeType: 'application/pdf',
        fileSizeBytes: 500,
        contentSha256: 'abc',
        status: 'uploading',
        driveFileId: null,
        resourceId: null,
        isStaffVerified: false,
        failureReason: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const recordConfirmedSpy = vi
        .spyOn(submissionRepo, 'recordConfirmedUpload')
        .mockResolvedValueOnce({
          id: 'sub-staged-1',
          idempotencyKey: 'key-1',
          guildId: sampleGuildId,
          contributorId: sampleStudentId,
          subjectId: sampleSubjectId,
          title: 'Staged Notes',
          description: null,
          category: 'Notes',
          categories: ['Notes'],
          filename: 'StagedNotes.pdf',
          mimeType: 'application/pdf',
          fileSizeBytes: 500,
          contentSha256: 'abc',
          status: 'pending_review',
          driveFileId: 'drive-file-staged-777',
          resourceId: null,
          isStaffVerified: false,
          failureReason: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        });

      const linkSpy = vi.spyOn(submissionRepo, 'linkResourceId').mockResolvedValueOnce(null);

      vi.spyOn(resourceRepo, 'createResource').mockResolvedValueOnce({
        id: 'res-staged-final-1',
        guildId: sampleGuildId,
        subjectId: sampleSubjectId,
        title: 'Staged Notes',
        url: 'https://drive.google.com/file/d/drive-file-staged-777/view',
        category: 'Notes',
        contributorId: sampleStudentId,
        isPublished: false,
        isActive: true,
        submitterRole: 'student',
        reviewStatus: 'pending',
        syncStatus: 'synced',
        driveFileId: 'drive-file-staged-777',
        isPotentialDuplicate: false,
        replacementStatus: 'none',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const serviceWithStaging = new AcademicService(
        subjectRepo,
        resourceRepo,
        mockDriveService,
        submissionRepo,
      );

      const result = await serviceWithStaging.submitFileResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Staged Notes',
        category: 'Notes',
        contributorId: sampleStudentId,
        filename: 'StagedNotes.pdf',
        mimeType: 'application/pdf',
        fileBuffer: Buffer.from('staged bytes'),
      });

      expect(result.status).toBe('pending_review');
      expect(intentSpy).toHaveBeenCalledTimes(1);
      expect(claimSpy).toHaveBeenCalledTimes(1);
      expect(recordConfirmedSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          driveFileId: 'drive-file-staged-777',
          nextStatus: 'pending_review',
        }),
      );
      expect(linkSpy).toHaveBeenCalledWith(sampleGuildId, 'sub-staged-1', 'res-staged-final-1');
    });

    it('rejects concurrent duplicate upload when submission is already in uploading status', async () => {
      vi.spyOn(subjectRepo, 'getSubjectByCodeOrId').mockResolvedValueOnce({
        id: sampleSubjectId,
        guildId: sampleGuildId,
        semester: 1,
        code: 'BDA',
        name: 'Big Data Analytics',
        description: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const mockDriveService = {
        getStatus: vi
          .fn()
          .mockReturnValue({ status: 'ready', rootFolderId: 'root-1', source: 'environment' }),
        uploadFile: vi.fn(),
      } as unknown as GoogleDriveService;

      const submissionRepo = new ResourceSubmissionRepository(fakePool);

      // Existing record in 'uploading' state
      vi.spyOn(submissionRepo, 'createSubmissionIntent').mockResolvedValueOnce({
        created: false,
        submission: {
          id: 'sub-existing-inflight',
          idempotencyKey: 'key-concurrent',
          guildId: sampleGuildId,
          contributorId: sampleStudentId,
          subjectId: sampleSubjectId,
          title: 'Concurrent Notes',
          description: null,
          category: 'Notes',
          categories: ['Notes'],
          filename: 'Concurrent.pdf',
          mimeType: 'application/pdf',
          fileSizeBytes: 200,
          contentSha256: crypto.createHash('sha256').update(Buffer.from('data')).digest('hex'),
          status: 'uploading',
          driveFileId: null,
          resourceId: null,
          isStaffVerified: false,
          failureReason: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });

      const serviceWithStaging = new AcademicService(
        subjectRepo,
        resourceRepo,
        mockDriveService,
        submissionRepo,
      );

      const result = await serviceWithStaging.submitFileResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Concurrent Notes',
        category: 'Notes',
        contributorId: sampleStudentId,
        filename: 'Concurrent.pdf',
        mimeType: 'application/pdf',
        fileBuffer: Buffer.from('data'),
      });

      expect(result.status).toBe('upload_failed');
      if (result.status === 'upload_failed') {
        expect(result.errorCode).toBe('CONCURRENT_UPLOAD');
      }
      expect(mockDriveService.uploadFile).not.toHaveBeenCalled();
    });

    it('returns STAGING_UNAVAILABLE safely if submission staging database table is missing', async () => {
      vi.spyOn(subjectRepo, 'getSubjectByCodeOrId').mockResolvedValueOnce({
        id: sampleSubjectId,
        guildId: sampleGuildId,
        semester: 1,
        code: 'BDA',
        name: 'Big Data Analytics',
        description: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const mockDriveService = {
        getStatus: vi
          .fn()
          .mockReturnValue({ status: 'ready', rootFolderId: 'root-1', source: 'environment' }),
        uploadFile: vi.fn(),
      } as unknown as GoogleDriveService;

      const submissionRepo = new ResourceSubmissionRepository(fakePool);

      // Simulate table missing error (e.g. migration 011 unapplied)
      vi.spyOn(submissionRepo, 'createSubmissionIntent').mockRejectedValueOnce(
        new Error('relation "resource_submissions" does not exist'),
      );

      const serviceWithStaging = new AcademicService(
        subjectRepo,
        resourceRepo,
        mockDriveService,
        submissionRepo,
      );

      const result = await serviceWithStaging.submitFileResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Missing Table Notes',
        category: 'Notes',
        contributorId: sampleStudentId,
        filename: 'MissingTable.pdf',
        mimeType: 'application/pdf',
        fileBuffer: Buffer.from('bytes'),
      });

      expect(result.status).toBe('upload_failed');
      if (result.status === 'upload_failed') {
        expect(result.errorCode).toBe('STAGING_UNAVAILABLE');
        expect(result.message).toContain('database table is missing');
      }
      expect(mockDriveService.uploadFile).not.toHaveBeenCalled();
    });

    it('returns IDEMPOTENCY_CONFLICT when an existing submission with same idempotency key has different content hash', async () => {
      vi.spyOn(subjectRepo, 'getSubjectByCodeOrId').mockResolvedValueOnce({
        id: sampleSubjectId,
        guildId: sampleGuildId,
        semester: 1,
        code: 'BDA',
        name: 'Big Data Analytics',
        description: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const mockDriveService = {
        getStatus: vi
          .fn()
          .mockReturnValue({ status: 'ready', rootFolderId: 'root-1', source: 'environment' }),
        uploadFile: vi.fn(),
      } as unknown as GoogleDriveService;

      const submissionRepo = new ResourceSubmissionRepository(fakePool);

      // Existing submission with different content hash under the same idempotency key
      vi.spyOn(submissionRepo, 'createSubmissionIntent').mockResolvedValueOnce({
        created: false,
        submission: {
          id: 'sub-existing-conflict',
          idempotencyKey: 'key-conflict',
          guildId: sampleGuildId,
          contributorId: sampleStudentId,
          subjectId: sampleSubjectId,
          title: 'Initial Title',
          description: null,
          category: 'Notes',
          categories: ['Notes'],
          filename: 'Original.pdf',
          mimeType: 'application/pdf',
          fileSizeBytes: 100,
          contentSha256: 'original-sha-hash-aaa',
          status: 'pending_upload',
          driveFileId: null,
          resourceId: null,
          isStaffVerified: false,
          failureReason: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });

      const serviceWithStaging = new AcademicService(
        subjectRepo,
        resourceRepo,
        mockDriveService,
        submissionRepo,
      );

      const result = await serviceWithStaging.submitFileResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Conflicting File',
        category: 'Notes',
        contributorId: sampleStudentId,
        filename: 'Different.pdf',
        mimeType: 'application/pdf',
        fileBuffer: Buffer.from('different content that hashes to a different sha256'),
        idempotencyKey: 'key-conflict',
      });

      expect(result.status).toBe('upload_failed');
      if (result.status === 'upload_failed') {
        expect(result.errorCode).toBe('IDEMPOTENCY_CONFLICT');
        expect(result.message).toContain('Idempotency key conflict');
        expect(result.submissionId).toBe('sub-existing-conflict');
      }
      expect(mockDriveService.uploadFile).not.toHaveBeenCalled();
    });

    it('returns DATABASE_ERROR instead of STAGING_UNAVAILABLE for true database connection or pool errors', async () => {
      vi.spyOn(subjectRepo, 'getSubjectByCodeOrId').mockResolvedValueOnce({
        id: sampleSubjectId,
        guildId: sampleGuildId,
        semester: 1,
        code: 'BDA',
        name: 'Big Data Analytics',
        description: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const mockDriveService = {
        getStatus: vi
          .fn()
          .mockReturnValue({ status: 'ready', rootFolderId: 'root-1', source: 'environment' }),
        uploadFile: vi.fn(),
      } as unknown as GoogleDriveService;

      const submissionRepo = new ResourceSubmissionRepository(fakePool);

      // Simulate network / pool error rather than missing table
      vi.spyOn(submissionRepo, 'createSubmissionIntent').mockRejectedValueOnce(
        new Error('connection to server at "db.example.supabase.co" failed: connection refused'),
      );

      const serviceWithStaging = new AcademicService(
        subjectRepo,
        resourceRepo,
        mockDriveService,
        submissionRepo,
      );

      const result = await serviceWithStaging.submitFileResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Connection Down Notes',
        category: 'Notes',
        contributorId: sampleStudentId,
        filename: 'ConnectionDown.pdf',
        mimeType: 'application/pdf',
        fileBuffer: Buffer.from('bytes'),
      });

      expect(result.status).toBe('upload_failed');
      if (result.status === 'upload_failed') {
        expect(result.errorCode).toBe('DATABASE_ERROR');
        expect(result.message).toContain('Database error during submission staging');
        expect(result.message).not.toContain('table is missing');
      }
      expect(mockDriveService.uploadFile).not.toHaveBeenCalled();
    });

    it('returns RESOURCE_CREATION_FAILED with activeSubmissionId for recovery if resource catalog insertion fails after confirmed Drive upload', async () => {
      vi.spyOn(subjectRepo, 'getSubjectByCodeOrId').mockResolvedValueOnce({
        id: sampleSubjectId,
        guildId: sampleGuildId,
        semester: 1,
        code: 'BDA',
        name: 'Big Data Analytics',
        description: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const mockDriveService = {
        getStatus: vi
          .fn()
          .mockReturnValue({ status: 'ready', rootFolderId: 'root-1', source: 'environment' }),
        uploadFile: vi.fn().mockResolvedValueOnce({
          success: true,
          data: {
            id: 'drive-orphaned-1',
            name: 'OrphanTest.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 150,
            webViewLink: 'https://drive.google.com/file/d/drive-orphaned-1/view',
            parents: ['root-1'],
          },
        }),
      } as unknown as GoogleDriveService;

      const submissionRepo = new ResourceSubmissionRepository(fakePool);

      vi.spyOn(submissionRepo, 'createSubmissionIntent').mockResolvedValueOnce({
        created: true,
        submission: {
          id: 'sub-orphan-recovery',
          idempotencyKey: 'key-orphan-recovery',
          guildId: sampleGuildId,
          contributorId: sampleStudentId,
          subjectId: sampleSubjectId,
          title: 'Orphan Test Notes',
          description: null,
          category: 'Notes',
          categories: ['Notes'],
          filename: 'OrphanTest.pdf',
          mimeType: 'application/pdf',
          fileSizeBytes: 150,
          contentSha256: 'hash-orphan-test',
          status: 'pending_upload',
          driveFileId: null,
          resourceId: null,
          isStaffVerified: false,
          failureReason: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });

      vi.spyOn(submissionRepo, 'claimForUpload').mockResolvedValueOnce(true);
      const recordConfirmedSpy = vi
        .spyOn(submissionRepo, 'recordConfirmedUpload')
        .mockResolvedValueOnce(null);

      // Simulate failure on resource catalog creation (e.g. migration 010 unapplied or DB crash)
      vi.spyOn(resourceRepo, 'createResource').mockRejectedValueOnce(
        new Error('column "drive_file_id" does not exist'),
      );

      const serviceWithStaging = new AcademicService(
        subjectRepo,
        resourceRepo,
        mockDriveService,
        submissionRepo,
      );

      const result = await serviceWithStaging.submitFileResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Orphan Test Notes',
        category: 'Notes',
        contributorId: sampleStudentId,
        filename: 'OrphanTest.pdf',
        mimeType: 'application/pdf',
        fileBuffer: Buffer.from('bytes for orphan test'),
      });

      expect(recordConfirmedSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          driveFileId: 'drive-orphaned-1',
        }),
      );

      expect(result.status).toBe('upload_failed');
      if (result.status === 'upload_failed') {
        expect(result.errorCode).toBe('RESOURCE_CREATION_FAILED');
        expect(result.submissionId).toBe('sub-orphan-recovery');
        expect(result.message).toContain('File was uploaded to Drive (drive-orphaned-1)');
        expect(result.message).toContain('Staged for recovery');
      }
    });

    it('enforces multi-tenant composite foreign keys and recovery index in migration 011 schema draft', () => {
      const migrationPath = path.resolve(
        process.cwd(),
        'database',
        'migrations',
        '011_resource_submission_staging.sql',
      );
      const sqlContent = fs.readFileSync(migrationPath, 'utf8');

      // 1. Composite foreign key to subjects (guild_id, subject_id) -> subjects(guild_id, id)
      expect(sqlContent).toMatch(
        /CONSTRAINT\s+fk_resource_submissions_subject_guild\s+FOREIGN\s+KEY\s*\(\s*guild_id\s*,\s*subject_id\s*\)\s*REFERENCES\s+subjects\s*\(\s*guild_id\s*,\s*id\s*\)/i,
      );

      // 2. Resource foreign key to resources(id) ON DELETE SET NULL
      expect(sqlContent).toMatch(
        /CONSTRAINT\s+fk_resource_submissions_resource\s+FOREIGN\s+KEY\s*\(\s*resource_id\s*\)\s*REFERENCES\s+resources\s*\(\s*id\s*\)\s*ON\s+DELETE\s+SET\s+NULL/i,
      );

      // 3. Composite uniqueness on (guild_id, id)
      expect(sqlContent).toMatch(
        /CONSTRAINT\s+uq_resource_submissions_guild_id_id\s+UNIQUE\s*\(\s*guild_id\s*,\s*id\s*\)/i,
      );

      // 4. Dedicated recovery index matching listSubmissionsForRecovery query
      expect(sqlContent).toMatch(
        /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+idx_resource_submissions_recovery_needed/i,
      );
    });
  });

  describe('Phase 7B: Staff Recovery Delegation & Queue Rendering', () => {
    let mockSubmissionRepo: ResourceSubmissionRepository;

    beforeEach(() => {
      mockSubmissionRepo = new ResourceSubmissionRepository(fakePool);
    });

    describe('Recovery Delegation', () => {
      it('rejects listSubmissionsForRecovery if isStaffVerified is false', async () => {
        const serviceWithStaging = new AcademicService(
          subjectRepo,
          resourceRepo,
          undefined,
          mockSubmissionRepo,
        );
        await expect(
          serviceWithStaging.listSubmissionsForRecovery(sampleGuildId, false),
        ).rejects.toThrow('Only authorized staff can view the submission recovery queue.');
      });

      it('delegates listSubmissionsForRecovery with bounded limits when isStaffVerified is true', async () => {
        const listSpy = vi
          .spyOn(mockSubmissionRepo, 'listSubmissionsForRecovery')
          .mockResolvedValueOnce([
            {
              id: 'sub-rec-1',
              idempotencyKey: 'key-1',
              guildId: sampleGuildId,
              contributorId: sampleStudentId,
              subjectId: sampleSubjectId,
              title: 'Interrupted Upload Notes',
              description: null,
              category: 'Notes',
              categories: ['Notes'],
              filename: 'test.pdf',
              mimeType: 'application/pdf',
              fileSizeBytes: 1024,
              contentSha256: 'abc123sha',
              status: 'pending_verification',
              driveFileId: null,
              resourceId: null,
              isStaffVerified: false,
              failureReason: 'Connection timed out',
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ]);

        const serviceWithStaging = new AcademicService(
          subjectRepo,
          resourceRepo,
          undefined,
          mockSubmissionRepo,
        );

        const items = await serviceWithStaging.listSubmissionsForRecovery(sampleGuildId, true, 100);
        expect(items).toHaveLength(1);
        expect(items[0]!.id).toBe('sub-rec-1');
        // Max limit capped at 50
        expect(listSpy).toHaveBeenCalledWith(sampleGuildId, 50);
      });

      it('returns empty array when submissionRepo is not provided', async () => {
        const serviceNoStaging = new AcademicService(subjectRepo, resourceRepo);
        const items = await serviceNoStaging.listSubmissionsForRecovery(sampleGuildId, true);
        expect(items).toEqual([]);
      });

      it('rejects getSubmissionById if isStaffVerified is false', async () => {
        const serviceWithStaging = new AcademicService(
          subjectRepo,
          resourceRepo,
          undefined,
          mockSubmissionRepo,
        );
        await expect(
          serviceWithStaging.getSubmissionById(sampleGuildId, 'sub-1', false),
        ).rejects.toThrow('Only authorized staff can inspect staged submission records.');
      });

      it('delegates getSubmissionById safely when isStaffVerified is true', async () => {
        const getSpy = vi
          .spyOn(mockSubmissionRepo, 'getById')
          .mockResolvedValueOnce({
            id: 'sub-1',
            idempotencyKey: 'key-1',
            guildId: sampleGuildId,
            contributorId: sampleStudentId,
            subjectId: sampleSubjectId,
            title: 'Sample Staged Item',
            description: null,
            category: 'Notes',
            categories: ['Notes'],
            filename: 'notes.pdf',
            mimeType: 'application/pdf',
            fileSizeBytes: 2048,
            contentSha256: 'deadbeef',
            status: 'pending_review',
            driveFileId: 'drive-123',
            resourceId: null,
            isStaffVerified: false,
            failureReason: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          });

        const serviceWithStaging = new AcademicService(
          subjectRepo,
          resourceRepo,
          undefined,
          mockSubmissionRepo,
        );

        const item = await serviceWithStaging.getSubmissionById(sampleGuildId, 'sub-1', true);
        expect(item).not.toBeNull();
        expect(item!.id).toBe('sub-1');
        expect(getSpy).toHaveBeenCalledWith(sampleGuildId, 'sub-1');
      });

      it('returns null for getSubmissionById when submissionRepo is not provided', async () => {
        const serviceNoStaging = new AcademicService(subjectRepo, resourceRepo);
        const item = await serviceNoStaging.getSubmissionById(sampleGuildId, 'sub-1', true);
        expect(item).toBeNull();
      });
    });

    describe('Pending Queue Rendering', () => {
      it('renders empty queue with clear message and no components', () => {
        const result = service.renderPendingQueuePage([], 1, 1, 0, sampleStaffId);
        expect(result.embed.data.title).toContain('Resource Moderation Queue');
        expect(result.embed.data.description).toContain('The pending review queue is empty');
        expect(result.components).toHaveLength(0);
      });

      it('renders populated queue items with at most 5 items and safe fields', () => {
        const sampleItems = Array.from({ length: 7 }, (_, i) => ({
          id: `res-id-${i + 1}`,
          guildId: sampleGuildId,
          subjectId: sampleSubjectId,
          title: `Resource Title ${i + 1} with a relatively long descriptive name for testing bounds`,
          description: `Detailed description ${i + 1} that should be rendered cleanly`,
          url: `https://drive.google.com/file/d/test-${i + 1}/view`,
          category: 'Notes',
          contributorId: `user-${i + 1}`,
          isPublished: false,
          isActive: true,
          submitterRole: 'student' as const,
          reviewStatus: 'pending' as const,
          syncStatus: 'synced' as const,
          isPotentialDuplicate: false,
          replacementStatus: 'none' as const,
          createdAt: new Date('2026-10-13T12:00:00Z'),
          updatedAt: new Date('2026-10-13T12:00:00Z'),
          subjectCode: 'BDA',
          subjectName: 'Basics of Data Analytics',
        }));

        const result = service.renderPendingQueuePage(sampleItems, 1, 2, 7, sampleStaffId);

        // Max 5 fields for the 5 rendered items
        expect(result.embed.data.fields).toBeDefined();
        expect(result.embed.data.fields).toHaveLength(5);

        // Field content checks
        const firstField = result.embed.data.fields![0]!;
        expect(firstField.name).toContain('1. [BDA]');
        expect(firstField.value).toContain('**Category:** Notes');
        expect(firstField.value).toContain('**Contributor:** <@user-1>');
        expect(firstField.value).toContain('https://drive.google.com/file/d/test-1/view');
        expect(firstField.value).toContain('ID: res-id-1');
        expect(firstField.value).not.toContain('password');
        expect(firstField.value).not.toContain('secret');

        // Pagination buttons
        expect(result.components).toHaveLength(1);
        const row = result.components[0]!;
        expect(row.components).toHaveLength(2);

        // Previous button disabled on page 1
        expect(row.components[0]!.data).toMatchObject({
          disabled: true,
        });

        // Next button enabled on page 1 of 2
        expect(row.components[1]!.data).toMatchObject({
          disabled: false,
        });

        // Compact custom ID length checks (<= 100 chars)
        const prevId = (row.components[0]!.data as { custom_id: string }).custom_id;
        const nextId = (row.components[1]!.data as { custom_id: string }).custom_id;
        expect(prevId.length).toBeLessThanOrEqual(100);
        expect(nextId.length).toBeLessThanOrEqual(100);
        expect(prevId).toContain(`rhub_rev:q:1:${sampleStaffId}`);
        expect(nextId).toContain(`rhub_rev:q:2:${sampleStaffId}`);
      });

      it('truncates long title and description within Discord limits', () => {
        const veryLongTitle = 'A'.repeat(200);
        const veryLongDesc = 'D'.repeat(500);

        const items = [
          {
            id: 'res-long-1',
            guildId: sampleGuildId,
            subjectId: sampleSubjectId,
            title: veryLongTitle,
            description: veryLongDesc,
            url: 'https://drive.google.com/test',
            category: 'Notes',
            contributorId: sampleStudentId,
            isPublished: false,
            isActive: true,
            submitterRole: 'student' as const,
            reviewStatus: 'pending' as const,
            syncStatus: 'synced' as const,
            isPotentialDuplicate: false,
            replacementStatus: 'none' as const,
            createdAt: new Date(),
            updatedAt: new Date(),
            subjectCode: 'LANA',
            subjectName: 'Linear Algebra',
          },
        ];

        const result = service.renderPendingQueuePage(items, 1, 1, 1);
        const field = result.embed.data.fields![0]!;
        expect(field.name.length).toBeLessThanOrEqual(256);
        expect(field.value.length).toBeLessThanOrEqual(1024);
        expect(field.name).toContain('...');
        expect(field.value).toContain('...');
      });
    });
  });
});
