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

    it('allows clean retry after a definite pre-upload failure (e.g. unconfigured Drive) without duplicate row', async () => {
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
            id: 'drive-file-retried-123',
            name: 'LectureNotes.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 1024,
            webViewLink: 'https://drive.google.com/file/d/drive-file-retried-123/view',
            isFolder: false,
          },
        }),
      } as unknown as GoogleDriveService;

      const submissionRepo = new ResourceSubmissionRepository(fakePool);

      const contentBuf = Buffer.from('lecture notes data');
      const contentSha = crypto.createHash('sha256').update(contentBuf).digest('hex');

      // 1. Existing submission in 'upload_failed' without Drive file ID
      vi.spyOn(submissionRepo, 'createSubmissionIntent').mockResolvedValueOnce({
        created: false,
        submission: {
          id: 'sub-failed-prev-1',
          idempotencyKey: `${sampleGuildId}:${sampleStudentId}:${contentSha}`,
          guildId: sampleGuildId,
          contributorId: sampleStudentId,
          subjectId: sampleSubjectId,
          title: 'Lecture Notes',
          description: null,
          category: 'Notes',
          categories: ['Notes'],
          filename: 'LectureNotes.pdf',
          mimeType: 'application/pdf',
          fileSizeBytes: contentBuf.length,
          contentSha256: contentSha,
          status: 'upload_failed',
          driveFileId: null,
          resourceId: null,
          isStaffVerified: false,
          failureReason: 'Google Drive integration is not available or unconfigured on this bot.',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });

      // 2. Reset failed submission spy
      const resetSpy = vi.spyOn(submissionRepo, 'resetFailedSubmissionForRetry').mockResolvedValueOnce({
        id: 'sub-failed-prev-1',
        idempotencyKey: `${sampleGuildId}:${sampleStudentId}:${contentSha}`,
        guildId: sampleGuildId,
        contributorId: sampleStudentId,
        subjectId: sampleSubjectId,
        title: 'Lecture Notes',
        description: null,
        category: 'Notes',
        categories: ['Notes'],
        filename: 'LectureNotes.pdf',
        mimeType: 'application/pdf',
        fileSizeBytes: contentBuf.length,
        contentSha256: contentSha,
        status: 'pending_upload',
        driveFileId: null,
        resourceId: null,
        isStaffVerified: false,
        failureReason: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // 3. Claim for upload spy
      const claimSpy = vi.spyOn(submissionRepo, 'claimForUpload').mockResolvedValueOnce({
        id: 'sub-failed-prev-1',
        idempotencyKey: `${sampleGuildId}:${sampleStudentId}:${contentSha}`,
        guildId: sampleGuildId,
        contributorId: sampleStudentId,
        subjectId: sampleSubjectId,
        title: 'Lecture Notes',
        description: null,
        category: 'Notes',
        categories: ['Notes'],
        filename: 'LectureNotes.pdf',
        mimeType: 'application/pdf',
        fileSizeBytes: contentBuf.length,
        contentSha256: contentSha,
        status: 'uploading',
        driveFileId: null,
        resourceId: null,
        isStaffVerified: false,
        failureReason: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      vi.spyOn(submissionRepo, 'recordConfirmedUpload').mockResolvedValueOnce(null);
      vi.spyOn(submissionRepo, 'linkResourceId').mockResolvedValueOnce(null);

      vi.spyOn(resourceRepo, 'createResource').mockResolvedValueOnce({
        id: 'res-retried-catalog-1',
        guildId: sampleGuildId,
        subjectId: sampleSubjectId,
        title: 'Lecture Notes',
        url: 'https://drive.google.com/file/d/drive-file-retried-123/view',
        category: 'Notes',
        contributorId: sampleStudentId,
        isPublished: false,
        isActive: true,
        submitterRole: 'student',
        reviewStatus: 'pending',
        syncStatus: 'synced',
        driveFileId: 'drive-file-retried-123',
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
        title: 'Lecture Notes',
        category: 'Notes',
        contributorId: sampleStudentId,
        filename: 'LectureNotes.pdf',
        mimeType: 'application/pdf',
        fileBuffer: contentBuf,
        isStaffVerified: false,
      });

      expect(result.status).toBe('pending_review');
      if (result.status === 'pending_review') {
        expect(result.submissionId).toBe('sub-failed-prev-1');
        expect(result.driveFileId).toBe('drive-file-retried-123');
        expect(result.resource.reviewStatus).toBe('pending');
      }

      expect(resetSpy).toHaveBeenCalledWith(sampleGuildId, 'sub-failed-prev-1');
      expect(claimSpy).toHaveBeenCalledWith(sampleGuildId, 'sub-failed-prev-1', 300);
      expect(mockDriveService.uploadFile).toHaveBeenCalledTimes(1);
    });

    it('does not blindly retry upload_failed submission if drive_file_id is already populated', async () => {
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

      const contentBuf = Buffer.from('failed after drive bytes');
      const contentSha = crypto.createHash('sha256').update(contentBuf).digest('hex');

      // Submission marked upload_failed BUT already has a confirmed drive_file_id
      vi.spyOn(submissionRepo, 'createSubmissionIntent').mockResolvedValueOnce({
        created: false,
        submission: {
          id: 'sub-orphan-drive-1',
          idempotencyKey: `${sampleGuildId}:${sampleStudentId}:${contentSha}`,
          guildId: sampleGuildId,
          contributorId: sampleStudentId,
          subjectId: sampleSubjectId,
          title: 'Orphaned Drive File',
          description: null,
          category: 'Notes',
          categories: ['Notes'],
          filename: 'Orphan.pdf',
          mimeType: 'application/pdf',
          fileSizeBytes: contentBuf.length,
          contentSha256: contentSha,
          status: 'upload_failed',
          driveFileId: 'drive-existing-file-999',
          resourceId: null,
          isStaffVerified: false,
          failureReason: 'Database crashed during catalog record insertion',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });

      const resetSpy = vi.spyOn(submissionRepo, 'resetFailedSubmissionForRetry');
      const updateStatusSpy = vi.spyOn(submissionRepo, 'updateStatus').mockResolvedValueOnce({
        id: 'sub-orphan-drive-1',
        idempotencyKey: `${sampleGuildId}:${sampleStudentId}:${contentSha}`,
        guildId: sampleGuildId,
        contributorId: sampleStudentId,
        subjectId: sampleSubjectId,
        title: 'Orphaned Drive File',
        description: null,
        category: 'Notes',
        categories: ['Notes'],
        filename: 'Orphan.pdf',
        mimeType: 'application/pdf',
        fileSizeBytes: contentBuf.length,
        contentSha256: contentSha,
        status: 'pending_verification',
        driveFileId: 'drive-existing-file-999',
        resourceId: null,
        isStaffVerified: false,
        failureReason: 'Database crashed during catalog record insertion',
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
        title: 'Orphaned Drive File',
        category: 'Notes',
        contributorId: sampleStudentId,
        filename: 'Orphan.pdf',
        mimeType: 'application/pdf',
        fileBuffer: contentBuf,
      });

      expect(result.status).toBe('pending_verification');
      if (result.status === 'pending_verification') {
        expect(result.submissionId).toBe('sub-orphan-drive-1');
        expect(result.message).toContain('Staged for staff reconciliation');
      }

      // Invariant: Never reset or blind retry when a Drive file exists!
      expect(resetSpy).not.toHaveBeenCalled();
      expect(mockDriveService.uploadFile).not.toHaveBeenCalled();
      expect(updateStatusSpy).toHaveBeenCalledWith({
        guildId: sampleGuildId,
        submissionId: 'sub-orphan-drive-1',
        fromStatus: 'upload_failed',
        toStatus: 'pending_verification',
        failureReason: 'Database crashed during catalog record insertion',
      });
    });

    it('safely handles a concurrent status change when attempting to stage upload_failed submission for verification', async () => {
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

      const contentBuf = Buffer.from('failed concurrent bytes');
      const contentSha = crypto.createHash('sha256').update(contentBuf).digest('hex');

      vi.spyOn(submissionRepo, 'createSubmissionIntent').mockResolvedValueOnce({
        created: false,
        submission: {
          id: 'sub-orphan-race-1',
          idempotencyKey: `${sampleGuildId}:${sampleStudentId}:${contentSha}`,
          guildId: sampleGuildId,
          contributorId: sampleStudentId,
          subjectId: sampleSubjectId,
          title: 'Concurrent Orphan File',
          description: null,
          category: 'Notes',
          categories: ['Notes'],
          filename: 'ConcurrentOrphan.pdf',
          mimeType: 'application/pdf',
          fileSizeBytes: contentBuf.length,
          contentSha256: contentSha,
          status: 'upload_failed',
          driveFileId: 'drive-existing-file-999',
          resourceId: null,
          isStaffVerified: false,
          failureReason: 'Database crashed during catalog record insertion',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });

      // updateStatus returns null due to concurrent transition by another worker
      vi.spyOn(submissionRepo, 'updateStatus').mockResolvedValueOnce(null);

      // Re-read reveals the other worker already moved it to pending_verification
      vi.spyOn(submissionRepo, 'getById').mockResolvedValueOnce({
        id: 'sub-orphan-race-1',
        idempotencyKey: `${sampleGuildId}:${sampleStudentId}:${contentSha}`,
        guildId: sampleGuildId,
        contributorId: sampleStudentId,
        subjectId: sampleSubjectId,
        title: 'Concurrent Orphan File',
        description: null,
        category: 'Notes',
        categories: ['Notes'],
        filename: 'ConcurrentOrphan.pdf',
        mimeType: 'application/pdf',
        fileSizeBytes: contentBuf.length,
        contentSha256: contentSha,
        status: 'pending_verification',
        driveFileId: 'drive-existing-file-999',
        resourceId: null,
        isStaffVerified: false,
        failureReason: 'Database crashed during catalog record insertion',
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
        title: 'Concurrent Orphan File',
        category: 'Notes',
        contributorId: sampleStudentId,
        filename: 'ConcurrentOrphan.pdf',
        mimeType: 'application/pdf',
        fileBuffer: contentBuf,
      });

      expect(result.status).toBe('pending_verification');
      if (result.status === 'pending_verification') {
        expect(result.submissionId).toBe('sub-orphan-race-1');
        expect(result.message).toContain('pending verification');
      }
      expect(mockDriveService.uploadFile).not.toHaveBeenCalled();
    });

    it('discovers upload_failed submissions with non-null drive_file_id in listSubmissionsForRecovery', async () => {
      const submissionRepo = new ResourceSubmissionRepository(fakePool);

      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'sub-failed-with-drive',
            idempotency_key: 'key-1',
            guild_id: sampleGuildId,
            contributor_id: sampleStudentId,
            subject_id: sampleSubjectId,
            title: 'Failed with Drive File',
            description: null,
            category: 'Notes',
            categories: ['Notes'],
            filename: 'Notes.pdf',
            mime_type: 'application/pdf',
            file_size_bytes: '1234',
            content_sha256: 'sha-val',
            status: 'upload_failed',
            drive_file_id: 'drive-recovered-123',
            resource_id: null,
            is_staff_verified: false,
            failure_reason: 'Post-upload failure',
            created_at: new Date(),
            updated_at: new Date(),
          },
        ],
      });

      const results = await submissionRepo.listSubmissionsForRecovery(sampleGuildId, 10);
      expect(results).toHaveLength(1);
      expect(results[0]!.id).toBe('sub-failed-with-drive');
      expect(results[0]!.status).toBe('upload_failed');
      expect(results[0]!.driveFileId).toBe('drive-recovered-123');

      // Verify the executed query checks status IN ('pending_review', 'approved', 'upload_failed')
      expect(queryMock).toHaveBeenCalledTimes(1);
      const executedSql = queryMock.mock.calls[0]![0] as string;
      expect(executedSql).toContain("'upload_failed'");
    });

    it('rejects concurrent retry if resetFailedSubmissionForRetry fails to claim the row', async () => {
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

      const contentBuf = Buffer.from('retry concurrent bytes');
      const contentSha = crypto.createHash('sha256').update(contentBuf).digest('hex');

      vi.spyOn(submissionRepo, 'createSubmissionIntent').mockResolvedValueOnce({
        created: false,
        submission: {
          id: 'sub-failed-race-1',
          idempotencyKey: `${sampleGuildId}:${sampleStudentId}:${contentSha}`,
          guildId: sampleGuildId,
          contributorId: sampleStudentId,
          subjectId: sampleSubjectId,
          title: 'Racing Notes',
          description: null,
          category: 'Notes',
          categories: ['Notes'],
          filename: 'Racing.pdf',
          mimeType: 'application/pdf',
          fileSizeBytes: contentBuf.length,
          contentSha256: contentSha,
          status: 'upload_failed',
          driveFileId: null,
          resourceId: null,
          isStaffVerified: false,
          failureReason: 'Previous error',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });

      // Another concurrent worker claimed/reset it first, returning null
      vi.spyOn(submissionRepo, 'resetFailedSubmissionForRetry').mockResolvedValueOnce(null);

      const serviceWithStaging = new AcademicService(
        subjectRepo,
        resourceRepo,
        mockDriveService,
        submissionRepo,
      );

      const result = await serviceWithStaging.submitFileResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Racing Notes',
        category: 'Notes',
        contributorId: sampleStudentId,
        filename: 'Racing.pdf',
        mimeType: 'application/pdf',
        fileBuffer: contentBuf,
      });

      expect(result.status).toBe('upload_failed');
      if (result.status === 'upload_failed') {
        expect(result.errorCode).toBe('CONCURRENT_UPLOAD');
        expect(result.message).toContain('Another process or upload is already handling this submission');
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
        expect(result.message).toContain('File was uploaded and verified in Drive (drive-orphaned-1)');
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

    describe('Student Submissions Ownership & Privacy', () => {
      it('scopes listSubmissionsByContributor strictly to guildId and contributorId', async () => {
        const repo = new ResourceSubmissionRepository(fakePool);

        queryMock
          .mockResolvedValueOnce({ rows: [{ total: 2 }] }) // Count query
          .mockResolvedValueOnce({
            rows: [
              {
                id: 'sub-user-1',
                idempotency_key: 'key-1',
                guild_id: sampleGuildId,
                contributor_id: sampleStudentId,
                subject_id: sampleSubjectId,
                title: 'Math Notes',
                description: null,
                category: 'Notes',
                categories: ['Notes'],
                filename: 'notes.pdf',
                mime_type: 'application/pdf',
                file_size_bytes: '1024',
                content_sha256: 'sha-1',
                status: 'pending_review',
                drive_file_id: 'secret-drive-id',
                resource_id: null,
                is_staff_verified: false,
                failure_reason: null,
                created_at: new Date(),
                updated_at: new Date(),
              },
            ],
          }); // Items query

        const result = await repo.listSubmissionsByContributor(sampleGuildId, sampleStudentId, 5, 0);

        expect(result.total).toBe(2);
        expect(result.items).toHaveLength(1);
        expect(result.items[0]!.contributorId).toBe(sampleStudentId);

        // Verify SQL parameters strictly isolate guildId and contributorId
        expect(queryMock).toHaveBeenCalledTimes(2);
        expect(queryMock.mock.calls[0]![1]).toEqual([sampleGuildId, sampleStudentId]);
        expect(queryMock.mock.calls[1]![1]).toEqual([sampleGuildId, sampleStudentId, 5, 0]);
      });

      it('delegates listUserSubmissions via AcademicService safely', async () => {
        const repo = new ResourceSubmissionRepository(fakePool);
        const academicService = new AcademicService(subjectRepo, resourceRepo, undefined, repo);

        vi.spyOn(repo, 'listSubmissionsByContributor').mockResolvedValueOnce({
          items: [],
          total: 0,
        });

        const result = await academicService.listUserSubmissions(sampleGuildId, sampleStudentId, 10, 0);
        expect(result).toEqual({ items: [], total: 0 });
      });

      it('aggregates published resource counts grouped by subject code via getSubjectResourceCounts', async () => {
        const resRepo = new ResourceRepository(fakePool);
        queryMock.mockResolvedValueOnce({
          rows: [
            { subject_code: 'BDA', count: 7 },
            { subject_code: 'LANA', count: 3 },
          ],
        });

        const counts = await resRepo.getSubjectResourceCounts(sampleGuildId);
        expect(counts['BDA']).toBe(7);
        expect(counts['LANA']).toBe(3);
        expect(queryMock).toHaveBeenCalledTimes(1);
        expect(queryMock.mock.calls[0]![1]).toEqual([sampleGuildId]);
      });

      it('aggregates published resource counts grouped by category via getSubjectCategoryResourceCounts', async () => {
        const resRepo = new ResourceRepository(fakePool);
        queryMock.mockResolvedValueOnce({
          rows: [
            { category: 'Notes', count: 5 },
            { category: 'Books', count: 2 },
            { category: 'PYQs', count: 4 },
          ],
        });

        const counts = await resRepo.getSubjectCategoryResourceCounts(sampleGuildId, sampleSubjectId);
        expect(counts['Notes']).toBe(5);
        expect(counts['Books']).toBe(2);
        expect(counts['PYQs']).toBe(4);
        expect(queryMock).toHaveBeenCalledTimes(1);
        expect(queryMock.mock.calls[0]![1]).toEqual([sampleGuildId, sampleSubjectId]);
      });
    });
  });

  describe('End-to-End Google Drive Pipeline & Stale Lease Recovery (12 Scenarios)', () => {
    let mockDrive: GoogleDriveService;
    let submissionRepo: ResourceSubmissionRepository;

    beforeEach(() => {
      mockDrive = {
        getStatus: vi.fn().mockReturnValue({
          status: 'ready',
          rootFolderId: 'root-hub-folder-1Y3p',
          source: 'environment',
        }),
        getRootFolderId: vi.fn().mockReturnValue('root-hub-folder-1Y3p'),
        resolveOrCreateSubjectFolder: vi.fn().mockResolvedValue({
          success: true,
          data: {
            id: 'folder-bda-subfolder-123',
            name: 'BDA',
            mimeType: 'application/vnd.google-apps.folder',
            modifiedTime: null,
            webViewLink: null,
          },
        }),
        uploadFile: vi.fn().mockResolvedValue({
          success: true,
          data: {
            id: 'drive-file-success-1',
            name: 'VerifiedNotes.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 2048,
            webViewLink: 'https://drive.google.com/file/d/drive-file-success-1/view',
            isFolder: false,
            parents: ['folder-bda-subfolder-123'],
          },
        }),
        verifyUploadedFile: vi.fn().mockResolvedValue({
          success: true,
          data: {
            verified: true,
            file: {
              id: 'drive-file-success-1',
              name: 'VerifiedNotes.pdf',
              mimeType: 'application/pdf',
              sizeBytes: 2048,
              webViewLink: 'https://drive.google.com/file/d/drive-file-success-1/view',
              isFolder: false,
              parents: ['folder-bda-subfolder-123'],
            },
          },
        }),
      } as unknown as GoogleDriveService;

      submissionRepo = new ResourceSubmissionRepository(fakePool);
      service = new AcademicService(subjectRepo, resourceRepo, mockDrive, submissionRepo);

      vi.spyOn(subjectRepo, 'getSubjectByCodeOrId').mockResolvedValue({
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
    });

    // Scenario 1: Normal staff upload with verification
    it('Scenario 1: Normal staff upload with verification creates approved published catalog resource', async () => {
      vi.spyOn(submissionRepo, 'createSubmissionIntent').mockResolvedValueOnce({
        created: true,
        submission: {
          id: 'sub-staff-scen1',
          idempotencyKey: 'key-staff-1',
          guildId: sampleGuildId,
          contributorId: sampleStaffId,
          subjectId: sampleSubjectId,
          title: 'Staff Lecture Slides',
          description: null,
          category: 'Slides',
          categories: ['Slides'],
          filename: 'VerifiedNotes.pdf',
          mimeType: 'application/pdf',
          fileSizeBytes: 2048,
          contentSha256: 'sha-scen-1',
          status: 'pending_upload',
          driveFileId: null,
          resourceId: null,
          isStaffVerified: true,
          failureReason: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });

      vi.spyOn(submissionRepo, 'claimForUpload').mockResolvedValueOnce({} as any);
      const recordConfirmedSpy = vi.spyOn(submissionRepo, 'recordConfirmedUpload').mockResolvedValueOnce({} as any);
      const linkResourceSpy = vi.spyOn(submissionRepo, 'linkResourceId').mockResolvedValueOnce({} as any);

      const createResourceSpy = vi.spyOn(resourceRepo, 'createResource').mockResolvedValueOnce({
        id: 'res-staff-published-1',
        guildId: sampleGuildId,
        subjectId: sampleSubjectId,
        title: 'Staff Lecture Slides',
        url: 'https://drive.google.com/file/d/drive-file-success-1/view',
        category: 'Slides',
        contributorId: sampleStaffId,
        isPublished: true,
        isActive: true,
        submitterRole: 'staff',
        reviewStatus: 'approved',
        syncStatus: 'synced',
        driveFileId: 'drive-file-success-1',
        isPotentialDuplicate: false,
        replacementStatus: 'none',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const result = await service.submitFileResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Staff Lecture Slides',
        category: 'Slides',
        contributorId: sampleStaffId,
        filename: 'VerifiedNotes.pdf',
        mimeType: 'application/pdf',
        fileBuffer: Buffer.from('%PDF-1.4 mock content'),
        isStaffVerified: true,
      });

      expect(result.status).toBe('approved');
      if (result.status === 'approved') {
        expect(result.resource.isPublished).toBe(true);
        expect(result.resource.reviewStatus).toBe('approved');
        expect(result.driveFileId).toBe('drive-file-success-1');
      }

      // Assert post-upload verification was executed before recording confirmed upload
      expect(mockDrive.verifyUploadedFile).toHaveBeenCalledTimes(1);
      expect(recordConfirmedSpy).toHaveBeenCalledWith({
        guildId: sampleGuildId,
        submissionId: 'sub-staff-scen1',
        driveFileId: 'drive-file-success-1',
        nextStatus: 'approved',
      });
      expect(createResourceSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          reviewStatus: 'approved',
          isPublished: true,
          submitterRole: 'staff',
        }),
      );
      expect(linkResourceSpy).toHaveBeenCalledWith(
        sampleGuildId,
        'sub-staff-scen1',
        'res-staff-published-1',
      );
    });

    // Scenario 2: Normal student upload with verification
    it('Scenario 2: Normal student upload with verification enters pending_review and unpublished', async () => {
      vi.spyOn(submissionRepo, 'createSubmissionIntent').mockResolvedValueOnce({
        created: true,
        submission: {
          id: 'sub-student-scen2',
          idempotencyKey: 'key-student-2',
          guildId: sampleGuildId,
          contributorId: sampleStudentId,
          subjectId: sampleSubjectId,
          title: 'Student Homework Notes',
          description: null,
          category: 'Notes',
          categories: ['Notes'],
          filename: 'VerifiedNotes.pdf',
          mimeType: 'application/pdf',
          fileSizeBytes: 2048,
          contentSha256: 'sha-scen-2',
          status: 'pending_upload',
          driveFileId: null,
          resourceId: null,
          isStaffVerified: false,
          failureReason: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });

      vi.spyOn(submissionRepo, 'claimForUpload').mockResolvedValueOnce({} as any);
      vi.spyOn(submissionRepo, 'recordConfirmedUpload').mockResolvedValueOnce({} as any);
      const linkResourceSpy = vi.spyOn(submissionRepo, 'linkResourceId').mockResolvedValueOnce({} as any);

      vi.spyOn(resourceRepo, 'createResource').mockResolvedValueOnce({
        id: 'res-student-pending-2',
        guildId: sampleGuildId,
        subjectId: sampleSubjectId,
        title: 'Student Homework Notes',
        url: 'https://drive.google.com/file/d/drive-file-success-1/view',
        category: 'Notes',
        contributorId: sampleStudentId,
        isPublished: false,
        isActive: true,
        submitterRole: 'student',
        reviewStatus: 'pending',
        syncStatus: 'synced',
        driveFileId: 'drive-file-success-1',
        isPotentialDuplicate: false,
        replacementStatus: 'none',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const result = await service.submitFileResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Student Homework Notes',
        category: 'Notes',
        contributorId: sampleStudentId,
        filename: 'VerifiedNotes.pdf',
        mimeType: 'application/pdf',
        fileBuffer: Buffer.from('%PDF-1.4 mock content'),
        isStaffVerified: false,
      });

      expect(result.status).toBe('pending_review');
      if (result.status === 'pending_review') {
        expect(result.resource.isPublished).toBe(false);
        expect(result.resource.reviewStatus).toBe('pending');
        expect(result.driveFileId).toBe('drive-file-success-1');
      }

      expect(mockDrive.verifyUploadedFile).toHaveBeenCalledTimes(1);
      expect(linkResourceSpy).toHaveBeenCalledWith(
        sampleGuildId,
        'sub-student-scen2',
        'res-student-pending-2',
      );
    });

    // Scenario 3: Destination folder resolution (subfolder vs root fallback)
    it('Scenario 3: Resolves dedicated subject subfolder and falls back to root if subfolder fails', async () => {
      // 3a. Successfully resolved subfolder
      vi.spyOn(submissionRepo, 'createSubmissionIntent').mockResolvedValueOnce({
        created: true,
        submission: {
          id: 'sub-folder-3a',
          idempotencyKey: 'key-3a',
          guildId: sampleGuildId,
          contributorId: sampleStaffId,
          subjectId: sampleSubjectId,
          title: 'Notes',
          description: null,
          category: 'Notes',
          categories: ['Notes'],
          filename: 'VerifiedNotes.pdf',
          mimeType: 'application/pdf',
          fileSizeBytes: 2048,
          contentSha256: 'sha-3a',
          status: 'pending_upload',
          driveFileId: null,
          resourceId: null,
          isStaffVerified: true,
          failureReason: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      vi.spyOn(submissionRepo, 'claimForUpload').mockResolvedValueOnce({} as any);
      vi.spyOn(submissionRepo, 'recordConfirmedUpload').mockResolvedValueOnce({} as any);
      vi.spyOn(submissionRepo, 'linkResourceId').mockResolvedValueOnce({} as any);
      vi.spyOn(resourceRepo, 'createResource').mockResolvedValueOnce({} as any);

      await service.submitFileResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Notes',
        category: 'Notes',
        contributorId: sampleStaffId,
        filename: 'VerifiedNotes.pdf',
        mimeType: 'application/pdf',
        fileBuffer: Buffer.from('%PDF-1.4 mock content'),
        isStaffVerified: true,
      });

      expect(mockDrive.resolveOrCreateSubjectFolder).toHaveBeenCalledWith('BDA');
      expect(mockDrive.uploadFile).toHaveBeenCalledWith(
        expect.objectContaining({
          parentFolderId: 'folder-bda-subfolder-123',
          subjectCode: 'BDA',
        }),
      );

      // 3b. Subfolder resolution fails -> falls back to root folder ID
      (mockDrive.resolveOrCreateSubjectFolder as any).mockResolvedValueOnce({
        success: false,
        error: { code: 'API_ERROR', message: 'Folder lookup error' },
      });

      vi.spyOn(submissionRepo, 'createSubmissionIntent').mockResolvedValueOnce({
        created: true,
        submission: {
          id: 'sub-folder-3b',
          idempotencyKey: 'key-3b',
          guildId: sampleGuildId,
          contributorId: sampleStaffId,
          subjectId: sampleSubjectId,
          title: 'Notes Root Fallback',
          description: null,
          category: 'Notes',
          categories: ['Notes'],
          filename: 'VerifiedNotes.pdf',
          mimeType: 'application/pdf',
          fileSizeBytes: 2048,
          contentSha256: 'sha-3b',
          status: 'pending_upload',
          driveFileId: null,
          resourceId: null,
          isStaffVerified: true,
          failureReason: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      vi.spyOn(submissionRepo, 'claimForUpload').mockResolvedValueOnce({} as any);
      vi.spyOn(submissionRepo, 'recordConfirmedUpload').mockResolvedValueOnce({} as any);
      vi.spyOn(submissionRepo, 'linkResourceId').mockResolvedValueOnce({} as any);
      vi.spyOn(resourceRepo, 'createResource').mockResolvedValueOnce({} as any);

      await service.submitFileResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Notes Root Fallback',
        category: 'Notes',
        contributorId: sampleStaffId,
        filename: 'VerifiedNotes.pdf',
        mimeType: 'application/pdf',
        fileBuffer: Buffer.from('%PDF-1.4 mock content'),
        isStaffVerified: true,
      });

      expect(mockDrive.uploadFile).toHaveBeenCalledWith(
        expect.objectContaining({
          parentFolderId: 'root-hub-folder-1Y3p',
        }),
      );
    });

    // Scenario 4: Upload verification before success (rejects false success)
    it('Scenario 4: Rejects reporting success if post-upload Drive verification fails', async () => {
      vi.spyOn(submissionRepo, 'createSubmissionIntent').mockResolvedValueOnce({
        created: true,
        submission: {
          id: 'sub-verify-fail-4',
          idempotencyKey: 'key-4',
          guildId: sampleGuildId,
          contributorId: sampleStudentId,
          subjectId: sampleSubjectId,
          title: 'Missing File',
          description: null,
          category: 'Notes',
          categories: ['Notes'],
          filename: 'Missing.pdf',
          mimeType: 'application/pdf',
          fileSizeBytes: 2048,
          contentSha256: 'sha-4',
          status: 'pending_upload',
          driveFileId: null,
          resourceId: null,
          isStaffVerified: false,
          failureReason: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });

      vi.spyOn(submissionRepo, 'claimForUpload').mockResolvedValueOnce({} as any);

      // Drive upload returns an ID, but verifyUploadedFile reports verified: false!
      (mockDrive.verifyUploadedFile as any).mockResolvedValueOnce({
        success: true,
        data: {
          verified: false,
          reason: 'File "drive-file-success-1" was not found in Google Drive (may have been deleted or trashed).',
        },
      });

      const updateStatusSpy = vi.spyOn(submissionRepo, 'updateStatus').mockResolvedValueOnce({} as any);
      const createResourceSpy = vi.spyOn(resourceRepo, 'createResource');

      const result = await service.submitFileResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Missing File',
        category: 'Notes',
        contributorId: sampleStudentId,
        filename: 'Missing.pdf',
        mimeType: 'application/pdf',
        fileBuffer: Buffer.from('%PDF-1.4 mock content'),
        isStaffVerified: false,
      });

      // Must NOT report success or pending_review
      expect(result.status).toBe('pending_verification');
      if (result.status === 'pending_verification') {
        expect(result.message).toContain('verification in destination folder failed');
      }

      // Catalog resource must NEVER have been created!
      expect(createResourceSpy).not.toHaveBeenCalled();

      // Submission status must be transitioned to pending_verification
      expect(updateStatusSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          fromStatus: 'uploading',
          toStatus: 'pending_verification',
          driveFileId: 'drive-file-success-1',
        }),
      );
    });

    // Scenario 5: Verification failure handling
    it('Scenario 5: Handles verification API network error by staging to pending_verification', async () => {
      vi.spyOn(submissionRepo, 'createSubmissionIntent').mockResolvedValueOnce({
        created: true,
        submission: {
          id: 'sub-verify-err-5',
          idempotencyKey: 'key-5',
          guildId: sampleGuildId,
          contributorId: sampleStudentId,
          subjectId: sampleSubjectId,
          title: 'Network Timeout On Verify',
          description: null,
          category: 'Notes',
          categories: ['Notes'],
          filename: 'Notes.pdf',
          mimeType: 'application/pdf',
          fileSizeBytes: 2048,
          contentSha256: 'sha-5',
          status: 'pending_upload',
          driveFileId: null,
          resourceId: null,
          isStaffVerified: false,
          failureReason: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });

      vi.spyOn(submissionRepo, 'claimForUpload').mockResolvedValueOnce({} as any);

      (mockDrive.verifyUploadedFile as any).mockResolvedValueOnce({
        success: false,
        error: { code: 'UNCERTAIN_OUTCOME', message: 'Verification network timeout' },
      });

      const updateStatusSpy = vi.spyOn(submissionRepo, 'updateStatus').mockResolvedValueOnce({} as any);

      const result = await service.submitFileResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Network Timeout On Verify',
        category: 'Notes',
        contributorId: sampleStudentId,
        filename: 'Notes.pdf',
        mimeType: 'application/pdf',
        fileBuffer: Buffer.from('%PDF-1.4 mock content'),
        isStaffVerified: false,
      });

      expect(result.status).toBe('pending_verification');
      expect(updateStatusSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          fromStatus: 'uploading',
          toStatus: 'pending_verification',
          failureReason: expect.stringContaining('Verification network timeout'),
        }),
      );
    });

    // Scenario 6: Atomic claim and stale lease recovery (>5 min reclaims, <5 min rejects)
    it('Scenario 6: Reclaims stale upload lease (>5m) and rejects active lease (<5m)', async () => {
      const contentBuf = Buffer.from('%PDF-1.4 lease test content');
      const contentSha = crypto.createHash('sha256').update(contentBuf).digest('hex');

      // 6a. Fresh lease (2 minutes ago) -> CONCURRENT_UPLOAD
      vi.spyOn(submissionRepo, 'createSubmissionIntent').mockResolvedValueOnce({
        created: false,
        submission: {
          id: 'sub-active-lease',
          idempotencyKey: `${sampleGuildId}:${sampleStudentId}:${contentSha}`,
          guildId: sampleGuildId,
          contributorId: sampleStudentId,
          subjectId: sampleSubjectId,
          title: 'Active Lease',
          description: null,
          category: 'Notes',
          categories: ['Notes'],
          filename: 'Lease.pdf',
          mimeType: 'application/pdf',
          fileSizeBytes: contentBuf.length,
          contentSha256: contentSha,
          status: 'uploading',
          driveFileId: null,
          resourceId: null,
          isStaffVerified: false,
          failureReason: null,
          createdAt: new Date(Date.now() - 2 * 60 * 1000),
          updatedAt: new Date(Date.now() - 2 * 60 * 1000), // 2 min ago
        },
      });

      const resultActive = await service.submitFileResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Active Lease',
        category: 'Notes',
        contributorId: sampleStudentId,
        filename: 'Lease.pdf',
        mimeType: 'application/pdf',
        fileBuffer: contentBuf,
      });

      expect(resultActive.status).toBe('upload_failed');
      if (resultActive.status === 'upload_failed') {
        expect(resultActive.errorCode).toBe('CONCURRENT_UPLOAD');
        expect(resultActive.message).toContain('already in progress');
      }

      // 6b. Stale lease (10 minutes ago) -> reclaims and succeeds
      vi.spyOn(submissionRepo, 'createSubmissionIntent').mockResolvedValueOnce({
        created: false,
        submission: {
          id: 'sub-stale-lease',
          idempotencyKey: `${sampleGuildId}:${sampleStudentId}:${contentSha}`,
          guildId: sampleGuildId,
          contributorId: sampleStudentId,
          subjectId: sampleSubjectId,
          title: 'Stale Lease Reclaimed',
          description: null,
          category: 'Notes',
          categories: ['Notes'],
          filename: 'Lease.pdf',
          mimeType: 'application/pdf',
          fileSizeBytes: contentBuf.length,
          contentSha256: contentSha,
          status: 'uploading',
          driveFileId: null,
          resourceId: null,
          isStaffVerified: false,
          failureReason: null,
          createdAt: new Date(Date.now() - 10 * 60 * 1000),
          updatedAt: new Date(Date.now() - 10 * 60 * 1000), // 10 min ago
        },
      });

      const claimSpy = vi.spyOn(submissionRepo, 'claimForUpload').mockResolvedValueOnce({} as any);
      vi.spyOn(submissionRepo, 'recordConfirmedUpload').mockResolvedValueOnce({} as any);
      vi.spyOn(submissionRepo, 'linkResourceId').mockResolvedValueOnce({} as any);
      vi.spyOn(resourceRepo, 'createResource').mockResolvedValueOnce({
        id: 'res-stale-reclaimed',
        guildId: sampleGuildId,
        subjectId: sampleSubjectId,
        title: 'Stale Lease Reclaimed',
        url: 'https://drive.google.com/file/d/drive-file-success-1/view',
        category: 'Notes',
        contributorId: sampleStudentId,
        isPublished: false,
        isActive: true,
        submitterRole: 'student',
        reviewStatus: 'pending',
        syncStatus: 'synced',
        driveFileId: 'drive-file-success-1',
        isPotentialDuplicate: false,
        replacementStatus: 'none',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const resultStale = await service.submitFileResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Stale Lease Reclaimed',
        category: 'Notes',
        contributorId: sampleStudentId,
        filename: 'Lease.pdf',
        mimeType: 'application/pdf',
        fileBuffer: contentBuf,
      });

      expect(resultStale.status).toBe('pending_review');
      expect(claimSpy).toHaveBeenCalledWith(sampleGuildId, 'sub-stale-lease', 300);
    });

    // Scenario 7: Concurrent claim rejection
    it('Scenario 7: Rejects submission when atomic claimForUpload fails to claim row', async () => {
      vi.spyOn(submissionRepo, 'createSubmissionIntent').mockResolvedValueOnce({
        created: true,
        submission: {
          id: 'sub-claim-lost',
          idempotencyKey: 'key-lost',
          guildId: sampleGuildId,
          contributorId: sampleStudentId,
          subjectId: sampleSubjectId,
          title: 'Lost Race',
          description: null,
          category: 'Notes',
          categories: ['Notes'],
          filename: 'Race.pdf',
          mimeType: 'application/pdf',
          fileSizeBytes: 1024,
          contentSha256: 'sha-lost',
          status: 'pending_upload',
          driveFileId: null,
          resourceId: null,
          isStaffVerified: false,
          failureReason: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });

      // Another worker claimed it first
      vi.spyOn(submissionRepo, 'claimForUpload').mockResolvedValueOnce(null);

      const result = await service.submitFileResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Lost Race',
        category: 'Notes',
        contributorId: sampleStudentId,
        filename: 'Race.pdf',
        mimeType: 'application/pdf',
        fileBuffer: Buffer.from('%PDF-1.4 race content'),
        isStaffVerified: false,
      });

      expect(result.status).toBe('upload_failed');
      if (result.status === 'upload_failed') {
        expect(result.errorCode).toBe('CLAIM_FAILED');
      }
      expect(mockDrive.uploadFile).not.toHaveBeenCalled();
    });

    // Scenario 8: Idempotent re-submission (reuses verified existing Drive file)
    it('Scenario 8: Reuses existing verified Google Drive file without re-uploading', async () => {
      const contentBuf = Buffer.from('%PDF-1.4 idempotent content');
      const contentSha = crypto.createHash('sha256').update(contentBuf).digest('hex');

      vi.spyOn(submissionRepo, 'createSubmissionIntent').mockResolvedValueOnce({
        created: false,
        submission: {
          id: 'sub-idempotent-reuse',
          idempotencyKey: `${sampleGuildId}:${sampleStudentId}:${contentSha}`,
          guildId: sampleGuildId,
          contributorId: sampleStudentId,
          subjectId: sampleSubjectId,
          title: 'Idempotent File',
          description: null,
          category: 'Notes',
          categories: ['Notes'],
          filename: 'Idempotent.pdf',
          mimeType: 'application/pdf',
          fileSizeBytes: contentBuf.length,
          contentSha256: contentSha,
          status: 'upload_failed',
          driveFileId: 'existing-drive-file-888',
          resourceId: null,
          isStaffVerified: false,
          failureReason: 'Previous catalog insert had a glitch',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });

      (mockDrive.verifyUploadedFile as any).mockResolvedValueOnce({
        success: true,
        data: {
          verified: true,
          file: {
            id: 'existing-drive-file-888',
            name: 'Idempotent.pdf',
            mimeType: 'application/pdf',
            sizeBytes: contentBuf.length,
            webViewLink: 'https://drive.google.com/file/d/existing-drive-file-888/view',
            isFolder: false,
            parents: ['folder-bda-subfolder-123'],
          },
        },
      });

      vi.spyOn(submissionRepo, 'resetFailedSubmissionForRetry').mockResolvedValueOnce({} as any);
      vi.spyOn(submissionRepo, 'claimForUpload').mockResolvedValueOnce({} as any);
      vi.spyOn(submissionRepo, 'recordConfirmedUpload').mockResolvedValueOnce({} as any);
      vi.spyOn(submissionRepo, 'linkResourceId').mockResolvedValueOnce({} as any);

      vi.spyOn(resourceRepo, 'createResource').mockResolvedValueOnce({
        id: 'res-reused-catalog',
        guildId: sampleGuildId,
        subjectId: sampleSubjectId,
        title: 'Idempotent File',
        url: 'https://drive.google.com/file/d/existing-drive-file-888/view',
        category: 'Notes',
        contributorId: sampleStudentId,
        isPublished: false,
        isActive: true,
        submitterRole: 'student',
        reviewStatus: 'pending',
        syncStatus: 'synced',
        driveFileId: 'existing-drive-file-888',
        isPotentialDuplicate: false,
        replacementStatus: 'none',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const result = await service.submitFileResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Idempotent File',
        category: 'Notes',
        contributorId: sampleStudentId,
        filename: 'Idempotent.pdf',
        mimeType: 'application/pdf',
        fileBuffer: contentBuf,
      });

      expect(result.status).toBe('pending_review');
      if (result.status === 'pending_review') {
        expect(result.driveFileId).toBe('existing-drive-file-888');
      }

      // Invariant: verifyUploadedFile was called to verify existence, but uploadFile was NOT called!
      expect(mockDrive.verifyUploadedFile).toHaveBeenCalledWith(
        expect.objectContaining({ fileId: 'existing-drive-file-888' }),
      );
      expect(mockDrive.uploadFile).not.toHaveBeenCalled();
    });

    // Scenario 9: Drive API failure modes
    it('Scenario 9: Handles timeout as pending_verification and quota/auth as upload_failed', async () => {
      // 9a: Timeout
      vi.spyOn(submissionRepo, 'createSubmissionIntent').mockResolvedValueOnce({
        created: true,
        submission: { id: 'sub-timeout', status: 'pending_upload' } as any,
      });
      vi.spyOn(submissionRepo, 'claimForUpload').mockResolvedValueOnce({} as any);
      (mockDrive.uploadFile as any).mockResolvedValueOnce({
        success: false,
        error: { code: 'UNCERTAIN_OUTCOME', message: 'Upload connection timed out' },
      });
      const updateTimeoutSpy = vi.spyOn(submissionRepo, 'updateStatus').mockResolvedValueOnce({} as any);

      const resTimeout = await service.submitFileResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Timeout Test',
        category: 'Notes',
        contributorId: sampleStudentId,
        filename: 'Timeout.pdf',
        mimeType: 'application/pdf',
        fileBuffer: Buffer.from('%PDF-1.4 content'),
      });

      expect(resTimeout.status).toBe('pending_verification');
      expect(updateTimeoutSpy).toHaveBeenCalledWith(
        expect.objectContaining({ toStatus: 'pending_verification' }),
      );

      // 9b: Quota exceeded (403)
      vi.spyOn(submissionRepo, 'createSubmissionIntent').mockResolvedValueOnce({
        created: true,
        submission: { id: 'sub-quota', status: 'pending_upload' } as any,
      });
      vi.spyOn(submissionRepo, 'claimForUpload').mockResolvedValueOnce({} as any);
      (mockDrive.uploadFile as any).mockResolvedValueOnce({
        success: false,
        error: {
          code: 'QUOTA_EXCEEDED',
          statusCode: 403,
          reason: 'storageQuotaExceeded',
          message: 'Drive storage quota exceeded',
        },
      });
      const updateQuotaSpy = vi.spyOn(submissionRepo, 'updateStatus').mockResolvedValueOnce({} as any);

      const resQuota = await service.submitFileResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Quota Test',
        category: 'Notes',
        contributorId: sampleStudentId,
        filename: 'Quota.pdf',
        mimeType: 'application/pdf',
        fileBuffer: Buffer.from('%PDF-1.4 content'),
      });

      expect(resQuota.status).toBe('upload_failed');
      if (resQuota.status === 'upload_failed') {
        expect(resQuota.errorCode).toBe('QUOTA_EXCEEDED');
      }
      expect(updateQuotaSpy).toHaveBeenCalledWith(
        expect.objectContaining({ toStatus: 'upload_failed' }),
      );
    });

    // Scenario 10: Moderation queue visibility explanation
    it('Scenario 10: Explains empty review queue by verifying getPendingResources queries resources only', async () => {
      // /resource-review queue queries resourceRepo.getPendingResources
      // Staged submissions that fail upload or verification NEVER reach resources catalog,
      // which is why the staff review queue was empty despite user upload failures!
      queryMock.mockResolvedValueOnce({ rows: [] });

      const pendingItems = await resourceRepo.getPendingResources(sampleGuildId, 10, 0);
      expect(pendingItems).toEqual([]);

      // Verify the query targeted the resources catalog table
      expect(queryMock).toHaveBeenCalledTimes(1);
      const sqlCall = queryMock.mock.calls[0]![0];
      expect(sqlCall).toContain('FROM resources');
      expect(sqlCall).toContain("review_status = 'pending'");
    });

    // Scenario 11: Recovery queue visibility
    it('Scenario 11: listSubmissionsForRecovery discovers pending_verification and stale uploading items', async () => {
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'sub-rec-1',
            idempotency_key: 'key-rec-1',
            guild_id: sampleGuildId,
            contributor_id: sampleStudentId,
            subject_id: sampleSubjectId,
            title: 'Stuck in Verification',
            description: null,
            category: 'Notes',
            categories: ['Notes'],
            filename: 'Notes.pdf',
            mime_type: 'application/pdf',
            file_size_bytes: '1024',
            content_sha256: 'sha-rec-1',
            status: 'pending_verification',
            drive_file_id: 'drive-rec-1',
            resource_id: null,
            is_staff_verified: false,
            failure_reason: 'Destination folder mismatch',
            created_at: new Date(),
            updated_at: new Date(),
          },
          {
            id: 'sub-rec-2',
            idempotency_key: 'key-rec-2',
            guild_id: sampleGuildId,
            contributor_id: sampleStudentId,
            subject_id: sampleSubjectId,
            title: 'Stale Abandoned Lease',
            description: null,
            category: 'Notes',
            categories: ['Notes'],
            filename: 'Notes2.pdf',
            mime_type: 'application/pdf',
            file_size_bytes: '1024',
            content_sha256: 'sha-rec-2',
            status: 'uploading',
            drive_file_id: null,
            resource_id: null,
            is_staff_verified: false,
            failure_reason: null,
            created_at: new Date(Date.now() - 600000),
            updated_at: new Date(Date.now() - 600000),
          },
        ],
      });

      const recoveryItems = await submissionRepo.listSubmissionsForRecovery(sampleGuildId, 10);
      expect(recoveryItems).toHaveLength(2);
      expect(recoveryItems[0]!.status).toBe('pending_verification');
      expect(recoveryItems[1]!.status).toBe('uploading');

      // Verify SQL contains the 5-minute stale uploading condition
      const sqlCall = queryMock.mock.calls[0]![0];
      expect(sqlCall).toContain("status = 'pending_verification'");
      expect(sqlCall).toContain("status = 'uploading'");
      expect(sqlCall).toContain("($3 || ' seconds')::INTERVAL");
    });

    // Scenario 12: Security validations
    it('Scenario 12: Rejects path traversal filenames, disallowed MIME types, and oversized files', async () => {
      // 12a: Path traversal filename
      const resTraversal = await service.submitFileResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Traversal',
        category: 'Notes',
        contributorId: sampleStudentId,
        filename: '../../etc/passwd',
        mimeType: 'application/pdf',
        fileBuffer: Buffer.from('%PDF-1.4 safe content'),
      });
      expect(resTraversal.status).toBe('upload_failed');
      if (resTraversal.status === 'upload_failed') {
        expect(resTraversal.errorCode).toBe('INVALID_FILENAME');
      }

      // 12b: Disallowed MIME type (executable)
      const resMime = await service.submitFileResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Malware',
        category: 'Notes',
        contributorId: sampleStudentId,
        filename: 'malicious.exe',
        mimeType: 'application/x-msdownload',
        fileBuffer: Buffer.from('MZ binary executable content'),
      });
      expect(resMime.status).toBe('upload_failed');
      if (resMime.status === 'upload_failed') {
        expect(resMime.errorCode).toBe('INVALID_MIME_TYPE');
      }

      // 12c: File too large (>25 MB)
      const oversizedBuf = Buffer.alloc(26 * 1024 * 1024);
      const resOversized = await service.submitFileResource({
        guildId: sampleGuildId,
        subjectCodeOrId: 'BDA',
        title: 'Huge File',
        category: 'Notes',
        contributorId: sampleStudentId,
        filename: 'Huge.pdf',
        mimeType: 'application/pdf',
        fileBuffer: oversizedBuf,
      });
      expect(resOversized.status).toBe('upload_failed');
      if (resOversized.status === 'upload_failed') {
        expect(resOversized.errorCode).toBe('FILE_TOO_LARGE');
      }

      // None of these reached Drive
      expect(mockDrive.uploadFile).not.toHaveBeenCalled();
    });
  });
});
