import { z } from 'zod';

export const scopeInfoSchema = z.object({
  includePrivate: z.boolean(),
  needsWorkflow: z.boolean()
});

export const startDeviceFlowSchema = z.object({
  includePrivate: z.boolean(),
  needsWorkflow: z.boolean()
});

export const loginPatSchema = z.object({
  token: z.string().min(1, 'Token boş olamaz.').max(512)
});

export const checkRepoSchema = z.object({
  owner: z.string().min(1).max(100),
  repo: z.string().max(150)
});

export const pagesStrategyEnum = z.enum(['branch', 'workflow', 'copy-to-docs', 'none']);

export const analyzeProjectSchema = z.object({
  folderPath: z.string().min(1).max(1024),
  owner: z.string().min(1).max(100).optional(),
  repo: z.string().min(1).max(150).optional(),
  preferredStrategy: pagesStrategyEnum.optional()
});

export const simulateLocalSchema = z.object({
  folderPath: z.string().min(1).max(1024),
  owner: z.string().min(1).max(100),
  repo: z.string().min(1).max(150)
});

export const startUploadSchema = z.object({
  jobId: z.string().min(1).max(100),
  folderPath: z.string().min(1).max(1024),
  owner: z.string().min(1).max(100),
  isOrgOwner: z.boolean(),
  repoName: z.string().min(1).max(100),
  description: z.string().max(350).optional(),
  visibility: z.enum(['public', 'private']),
  commitMessage: z.string().max(250).optional(),
  writeSuggestedGitignore: z.boolean().optional(),
  allowSecretsOverride: z.boolean().optional(),
  preferredPagesStrategy: pagesStrategyEnum.optional(),
  applyConfigPatch: z.boolean().optional(),
  addSpa404Fallback: z.boolean().optional(),
  addReadmeDemoLink: z.boolean().optional().default(false),
  runLocalSimulation: z.boolean().optional(),
  overrideSimulationFailure: z.boolean().optional()
});

export const cancelUploadSchema = z.object({
  jobId: z.string().min(1).max(100)
});

export const reverifyProjectSchema = z.object({
  projectId: z.string().min(1).max(200),
  commitToReadme: z.boolean().optional().default(true)
});

export const openExternalSchema = z.object({
  url: z.string().min(1).max(2048),
  approveCustomDomain: z.boolean().optional()
});
