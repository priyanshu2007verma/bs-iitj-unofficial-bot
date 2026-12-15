import { z } from 'zod';

export type LearningRequirementType = 'mandatory' | 'optional';
export type LearningAttemptStatus = 'in_progress' | 'passed' | 'failed' | 'expired';

export interface LearningQuestion {
  prompt: string;
  choices: [string, string, string, string] | string[];
  correctIndex: number;
}

export interface LearningModule {
  id: number;
  guildId: string;
  channelId: string;
  messageId: string | null;
  title: string;
  description: string;
  videoUrl: string;
  thumbnailUrl: string | null;
  trackTag: string;
  requirementType: LearningRequirementType;
  targetRoleId: string | null;
  xpReward: number;
  bucksReward: number;
  timeLimitSeconds: number;
  questions: LearningQuestion[];
  createdBy: string;
  createdAt: Date;
}

export interface LearningModuleAttempt {
  id: number;
  guildId: string;
  moduleId: number;
  userId: string;
  status: LearningAttemptStatus;
  score: number;
  totalQuestions: number;
  startedAt: Date;
  expiresAt: Date;
  completedAt: Date | null;
  rewardsGranted: boolean;
}

export interface LearningModuleWithStats extends LearningModule {
  totalAttempts: number;
  passedCount: number;
  failedCount: number;
}

export const LearningQuestionSchema = z.object({
  prompt: z.string().trim().min(3).max(300),
  choices: z.array(z.string().trim().min(1).max(100)).min(2).max(4),
  correctIndex: z.number().int().min(0).max(3),
});

export const LearningModuleCreateSchema = z.object({
  channelId: z.string().regex(/^\d{17,20}$/),
  title: z.string().trim().min(3).max(200),
  description: z.string().trim().max(1500).default(''),
  videoUrl: z.string().trim().url(),
  thumbnailUrl: z.string().trim().url().nullable().optional(),
  trackTag: z.string().trim().min(1).max(64).default('general'),
  requirementType: z.enum(['mandatory', 'optional']).default('optional'),
  targetRoleId: z.string().regex(/^\d{17,20}$/).nullable().optional(),
  xpReward: z.number().int().min(0).max(5000).default(50),
  bucksReward: z.number().int().min(0).max(5000).default(25),
  timeLimitSeconds: z.number().int().min(15).max(600).default(60),
  questions: z.array(LearningQuestionSchema).min(1).max(5),
});

export type LearningCustomId =
  | { kind: 'start'; moduleId: number }
  | { kind: 'progress' }
  | { kind: 'ans'; moduleId: number; qIndex: number; choiceIndex: number };

export function parseLearningCustomId(customId: string): LearningCustomId | null {
  if (customId === 'learn:progress') return { kind: 'progress' };
  const parts = customId.split(':');
  if (parts[0] !== 'learn') return null;

  if (parts[1] === 'start' && parts.length === 3) {
    const moduleId = Number.parseInt(parts[2] ?? '', 10);
    if (Number.isFinite(moduleId) && moduleId > 0) return { kind: 'start', moduleId };
  }

  if (parts[1] === 'ans' && parts.length === 5) {
    const moduleId = Number.parseInt(parts[2] ?? '', 10);
    const qIndex = Number.parseInt(parts[3] ?? '', 10);
    const choiceIndex = Number.parseInt(parts[4] ?? '', 10);
    if (
      Number.isFinite(moduleId) &&
      moduleId > 0 &&
      Number.isFinite(qIndex) &&
      qIndex >= 0 &&
      Number.isFinite(choiceIndex) &&
      choiceIndex >= 0
    ) {
      return { kind: 'ans', moduleId, qIndex, choiceIndex };
    }
  }

  return null;
}
