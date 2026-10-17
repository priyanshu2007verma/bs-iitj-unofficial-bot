import { OAuth2Client } from 'google-auth-library';
import { logger } from '../../shared/logger.js';

export enum DfsColor {
  WHITE = 0, // Unvisited
  GRAY = 1,  // On current active DFS branch (recursion stack)
  BLACK = 2, // Fully evaluated and verified acyclic
}

export type CycleDetectionResult =
  | { outcome: 'NO_CYCLE' }
  | { outcome: 'CYCLE_DETECTED'; cycleNodeId: string; cyclePath: string[] }
  | { outcome: 'LIMIT_EXCEEDED'; reason: 'MAX_DEPTH' | 'CUMULATIVE_EDGE_LIMIT' | 'TIMEOUT' };

export interface AncestryScanLimits {
  maxFolders: number;           // Max unique folder nodes in folderMap (default: 500)
  maxCumulativeEdges: number;   // Hard cap on total edge traversals across ALL phases (default: 4,000)
  maxDepth: number;             // Max hierarchy depth (default: 20)
  maxDiagnosticPaths: number;   // Max diagnostic root paths recorded (default: 5)
  maxPathCountCap: number;      // Exact ceiling before clamping (default: 10,000)
  maxExecutionTimeMs: number;   // Execution budget ceiling (default: 500ms)
  clock?: () => number;         // Injectable clock seam for deterministic testing (defaults to Date.now)
}

export const DEFAULT_ANCESTRY_LIMITS: AncestryScanLimits = {
  maxFolders: 500,
  maxCumulativeEdges: 4000,
  maxDepth: 20,
  maxDiagnosticPaths: 5,
  maxPathCountCap: 10000,
  maxExecutionTimeMs: 500,
};

export interface FolderNode {
  id: string;
  name: string;
  parents: string[];
  isTrashed: boolean;
}

export interface SharedTraversalState {
  cumulativeEdgesExplored: number;
  readonly startTimeMs: number;
  readonly now: () => number;
}

export interface ParentValidationResult {
  isValid: boolean;
  sanitizedParents: string[];
  failureReason?:
    | 'EMPTY_ARRAY'
    | 'NOT_AN_ARRAY'
    | 'NON_STRING_ID'
    | 'EMPTY_OR_WHITESPACE_ID'
    | 'DUPLICATE_PARENT_ID';
}

export interface BranchValidationSummary {
  allBranchesReachRoot: boolean;
  anyBranchTrashed: boolean;
  anyBranchUnknownOrBroken: boolean;
  hasCycle: boolean;
  cycleNodeId?: string;
  cyclePath?: string[];
  limitExceeded: boolean;
  limitExceededReason?: 'MAX_FOLDERS' | 'CUMULATIVE_EDGE_LIMIT' | 'MAX_DEPTH' | 'TIMEOUT';
  totalDistinctPathsToRoot: number;
  pathCountCapped: boolean;
  diagnosticRootPaths: string[][];
}

interface MemoizedResolution {
  reachesRoot: boolean;
  hasTrash: boolean;
  hasBroken: boolean;
  distinctPathCount: number;
  pathCountCapped: boolean;
}

/**
 * Validates that a parent array is strictly well-formed:
 * 1. Must be a non-empty array of strings.
 * 2. Every ID must be a non-empty, non-whitespace string.
 * 3. Every ID must be unique within the array (no duplicate parents).
 */
export function validateParentArray(parents: unknown): ParentValidationResult {
  if (!parents || !Array.isArray(parents)) {
    return { isValid: false, sanitizedParents: [], failureReason: 'NOT_AN_ARRAY' };
  }
  if (parents.length === 0) {
    return { isValid: false, sanitizedParents: [], failureReason: 'EMPTY_ARRAY' };
  }

  const seen = new Set<string>();
  const sanitized: string[] = [];

  for (const item of parents) {
    if (typeof item !== 'string') {
      return { isValid: false, sanitizedParents: [], failureReason: 'NON_STRING_ID' };
    }
    const trimmed = item.trim();
    if (trimmed.length === 0) {
      return { isValid: false, sanitizedParents: [], failureReason: 'EMPTY_OR_WHITESPACE_ID' };
    }
    if (seen.has(trimmed)) {
      return { isValid: false, sanitizedParents: [], failureReason: 'DUPLICATE_PARENT_ID' };
    }
    seen.add(trimmed);
    sanitized.push(trimmed);
  }

  return { isValid: true, sanitizedParents: sanitized };
}

/**
 * Phase 1: Canonical 3-Color DFS Cycle Detection over folder parent relationships.
 */
export function detectAncestryCycles(
  initialParents: string[],
  rootFolderId: string,
  folderMap: ReadonlyMap<string, FolderNode>,
  limits: AncestryScanLimits,
  sharedState: SharedTraversalState,
): CycleDetectionResult {
  const colorMap = new Map<string, DfsColor>();
  const activeBranch: string[] = [];

  function dfsColor(nodeId: string, depth: number): CycleDetectionResult {
    if (sharedState.now() - sharedState.startTimeMs > limits.maxExecutionTimeMs) {
      return { outcome: 'LIMIT_EXCEEDED', reason: 'TIMEOUT' };
    }
    if (depth > limits.maxDepth) {
      return { outcome: 'LIMIT_EXCEEDED', reason: 'MAX_DEPTH' };
    }
    if (nodeId === rootFolderId) {
      return { outcome: 'NO_CYCLE' };
    }

    const currentColor = colorMap.get(nodeId) ?? DfsColor.WHITE;
    if (currentColor === DfsColor.GRAY) {
      const cycleStartIndex = activeBranch.indexOf(nodeId);
      const cyclePath = [...activeBranch.slice(cycleStartIndex), nodeId];
      return { outcome: 'CYCLE_DETECTED', cycleNodeId: nodeId, cyclePath };
    }
    if (currentColor === DfsColor.BLACK) {
      return { outcome: 'NO_CYCLE' };
    }

    colorMap.set(nodeId, DfsColor.GRAY);
    activeBranch.push(nodeId);

    const node = folderMap.get(nodeId);
    if (node && Array.isArray(node.parents)) {
      for (const parentId of node.parents) {
        sharedState.cumulativeEdgesExplored++;
        if (sharedState.cumulativeEdgesExplored > limits.maxCumulativeEdges) {
          return { outcome: 'LIMIT_EXCEEDED', reason: 'CUMULATIVE_EDGE_LIMIT' };
        }

        const subResult = dfsColor(parentId, depth + 1);
        if (subResult.outcome !== 'NO_CYCLE') {
          return subResult;
        }
      }
    }

    activeBranch.pop();
    colorMap.set(nodeId, DfsColor.BLACK);
    return { outcome: 'NO_CYCLE' };
  }

  for (const parentId of initialParents) {
    const res = dfsColor(parentId, 1);
    if (res.outcome !== 'NO_CYCLE') {
      return res;
    }
  }

  return { outcome: 'NO_CYCLE' };
}

/**
 * Validates the complete ancestry DAG of an item to the configured root folder.
 */
export function validateAncestryPath(
  initialParents: unknown,
  rootFolderId: string,
  folderMap: ReadonlyMap<string, FolderNode>,
  limits: AncestryScanLimits = DEFAULT_ANCESTRY_LIMITS,
): BranchValidationSummary {
  const clockFn = limits.clock ?? Date.now;
  const sharedState: SharedTraversalState = {
    cumulativeEdgesExplored: 0,
    startTimeMs: clockFn(),
    now: clockFn,
  };

  const summary: BranchValidationSummary = {
    allBranchesReachRoot: false,
    anyBranchTrashed: false,
    anyBranchUnknownOrBroken: false,
    hasCycle: false,
    limitExceeded: false,
    totalDistinctPathsToRoot: 0,
    pathCountCapped: false,
    diagnosticRootPaths: [],
  };

  const initialValidation = validateParentArray(initialParents);
  if (!initialValidation.isValid) {
    summary.anyBranchUnknownOrBroken = true;
    return summary;
  }
  const validatedInitialParents = initialValidation.sanitizedParents;

  if (folderMap.size > limits.maxFolders) {
    summary.limitExceeded = true;
    summary.limitExceededReason = 'MAX_FOLDERS';
    return summary;
  }

  // Phase 1: 3-Color Cycle Detection
  const cycleResult = detectAncestryCycles(
    validatedInitialParents,
    rootFolderId,
    folderMap,
    limits,
    sharedState,
  );
  if (cycleResult.outcome === 'CYCLE_DETECTED') {
    summary.hasCycle = true;
    summary.cycleNodeId = cycleResult.cycleNodeId;
    summary.cyclePath = cycleResult.cyclePath;
    return summary;
  }
  if (cycleResult.outcome === 'LIMIT_EXCEEDED') {
    summary.limitExceeded = true;
    summary.limitExceededReason = cycleResult.reason;
    return summary;
  }

  // Phase 2: Memoized Universal Branch Resolution & Bounded DP Path Counting
  const memo = new Map<string, MemoizedResolution>();

  function resolveFolder(
    folderId: string,
    depth: number,
    currentPath: string[],
  ): MemoizedResolution {
    if (sharedState.now() - sharedState.startTimeMs > limits.maxExecutionTimeMs) {
      summary.limitExceeded = true;
      summary.limitExceededReason = 'TIMEOUT';
      return {
        reachesRoot: false,
        hasTrash: false,
        hasBroken: true,
        distinctPathCount: 0,
        pathCountCapped: false,
      };
    }
    if (depth > limits.maxDepth) {
      summary.limitExceeded = true;
      summary.limitExceededReason = 'MAX_DEPTH';
      return {
        reachesRoot: false,
        hasTrash: false,
        hasBroken: true,
        distinctPathCount: 0,
        pathCountCapped: false,
      };
    }

    if (folderId === rootFolderId) {
      if (summary.diagnosticRootPaths.length < limits.maxDiagnosticPaths) {
        summary.diagnosticRootPaths.push([...currentPath, rootFolderId]);
      }
      return {
        reachesRoot: true,
        hasTrash: false,
        hasBroken: false,
        distinctPathCount: 1,
        pathCountCapped: false,
      };
    }

    if (memo.has(folderId)) {
      return memo.get(folderId)!;
    }

    const node = folderMap.get(folderId);
    if (!node) {
      const res = {
        reachesRoot: false,
        hasTrash: false,
        hasBroken: true,
        distinctPathCount: 0,
        pathCountCapped: false,
      };
      memo.set(folderId, res);
      return res;
    }

    const parentValidation = validateParentArray(node.parents);
    if (!parentValidation.isValid) {
      const res = {
        reachesRoot: false,
        hasTrash: Boolean(node.isTrashed),
        hasBroken: true,
        distinctPathCount: 0,
        pathCountCapped: false,
      };
      memo.set(folderId, res);
      return res;
    }

    const isThisNodeTrashed = Boolean(node.isTrashed);
    let allParentsReach = !isThisNodeTrashed;
    let anyParentTrash = isThisNodeTrashed;
    let anyParentBroken = false;
    let anyParentCapped = false;
    let rawPathSum = 0;

    currentPath.push(folderId);
    for (const parentId of parentValidation.sanitizedParents) {
      sharedState.cumulativeEdgesExplored++;
      if (sharedState.cumulativeEdgesExplored > limits.maxCumulativeEdges) {
        summary.limitExceeded = true;
        summary.limitExceededReason = 'CUMULATIVE_EDGE_LIMIT';
        allParentsReach = false;
        anyParentBroken = true;
        break;
      }

      const parentRes = resolveFolder(parentId, depth + 1, currentPath);
      if (!parentRes.reachesRoot || parentRes.hasTrash) allParentsReach = false;
      if (parentRes.hasTrash) anyParentTrash = true;
      if (parentRes.hasBroken) anyParentBroken = true;
      if (parentRes.pathCountCapped) anyParentCapped = true;

      rawPathSum += parentRes.distinctPathCount;
    }
    currentPath.pop();

    let finalPathCount = rawPathSum;
    let isCapped = anyParentCapped;
    if (rawPathSum > limits.maxPathCountCap) {
      finalPathCount = limits.maxPathCountCap;
      isCapped = true;
    }

    const result: MemoizedResolution = {
      reachesRoot: allParentsReach,
      hasTrash: anyParentTrash,
      hasBroken: anyParentBroken,
      distinctPathCount: allParentsReach ? finalPathCount : 0,
      pathCountCapped: allParentsReach ? isCapped : false,
    };
    memo.set(folderId, result);
    return result;
  }

  let allInitialReach = true;
  let totalRawPaths = 0;
  let totalCapped = false;

  for (const parentId of validatedInitialParents) {
    const branchRes = resolveFolder(parentId, 1, []);
    if (!branchRes.reachesRoot || branchRes.hasTrash) allInitialReach = false;
    if (branchRes.hasTrash) summary.anyBranchTrashed = true;
    if (branchRes.hasBroken) summary.anyBranchUnknownOrBroken = true;
    if (branchRes.pathCountCapped) totalCapped = true;

    totalRawPaths += branchRes.distinctPathCount;
  }

  if (totalRawPaths > limits.maxPathCountCap) {
    totalRawPaths = limits.maxPathCountCap;
    totalCapped = true;
  }

  summary.allBranchesReachRoot =
    allInitialReach &&
    !summary.anyBranchUnknownOrBroken &&
    !summary.anyBranchTrashed &&
    !summary.limitExceeded;
  summary.totalDistinctPathsToRoot = summary.allBranchesReachRoot ? totalRawPaths : 0;
  summary.pathCountCapped = summary.allBranchesReachRoot ? totalCapped : false;

  return summary;
}

export const APPROVED_DB_FILE_IDS = new Set<string>([
  '1oTyBGJPSWNqPPjMWd2or2IM4JJ_Bo4rY', // Cartoon Guide (FSP)
  '1zj-6feUoBlc6OA_EIUbSYrD7_36CLOX-', // Linear Algebra (LANA)
  '1R8rHNYbgNJ0pNtHwi_vwcYviBrGXsV62', // Probability & Statistics (FSP)
  '1ZTZpDcVXdM3ojC2iAV52CUy6Qqk_zZ2g', // Probability for Engineers (FSP)
]);

export interface DriveAuditFailure {
  step: string;
  error: string;
  fileId?: string;
}

export interface ReconciledDriveItem {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number | null;
  trashed: boolean;
  status:
    | 'VERIFIED_INVENTORY_MATCH'
    | 'UNEXPECTED_PARENT'
    | 'TRASHED_HIERARCHY'
    | 'METADATA_MISMATCH'
    | 'UNKNOWN_EXTRA_FILE';
  directLookupStatus?: 'FOUND' | 'NOT_FOUND' | 'PERMISSION_DENIED' | 'RATE_LIMITED' | 'TIMEOUT' | 'UNKNOWN_API_ERROR';
  ancestrySummary?: BranchValidationSummary;
  reconciliationNotes?: string;
}

export interface DriveAuditReport {
  timestamp: string;
  isComplete: boolean;
  isSafeForReview: boolean;
  paginationExhausted: boolean;
  unprocessedFilesCount: number;
  rootValidation: {
    status: 'VALID_ACTIVE_ROOT' | 'NOT_FOUND' | 'TRASHED' | 'INVALID_TYPE' | 'LOOKUP_FAILED';
    id: string;
    trashed: boolean;
  };
  limitsExceeded: boolean;
  limitExceededReason?: string;
  totalFoldersDiscovered: number;
  totalFilesDiscovered: number;
  failures: DriveAuditFailure[];
  inaccessibleFolders: string[];
  conflictingObservations: Array<{ fileId: string; conflictType: string; details: string }>;
  metadataDisagreements: Array<{ fileId: string; field: string; expected: unknown; actual: unknown }>;
  discoveredNonFolderFileIds: string[];
  reconciledFiles: ReconciledDriveItem[];
}

/**
 * Centralized, fail-closed safety predicate.
 * Returns true if and only if:
 * 1. The scan completed with 100% pagination exhausted and zero unprocessed items.
 * 2. Root folder is independently validated as an active, non-trashed folder.
 * 3. Zero failures, zero inaccessible folders, zero limit exhaustions, zero conflicts, zero metadata disagreements.
 * 4. Exact bi-directional set equality between discovered non-folder files and the 4 approved DB IDs.
 * 5. Exact bi-directional set equality between reconciled files and the 4 approved DB IDs, all VERIFIED_INVENTORY_MATCH.
 */
export function computeIsSafeForReview(report: DriveAuditReport): boolean {
  if (
    !report.isComplete ||
    !report.paginationExhausted ||
    report.unprocessedFilesCount !== 0 ||
    report.limitsExceeded ||
    report.failures.length > 0 ||
    report.inaccessibleFolders.length > 0 ||
    report.conflictingObservations.length > 0 ||
    report.metadataDisagreements.length > 0
  ) {
    return false;
  }

  if (
    report.rootValidation.status !== 'VALID_ACTIVE_ROOT' ||
    report.rootValidation.trashed !== false
  ) {
    return false;
  }

  const discoveredSet = new Set(report.discoveredNonFolderFileIds);
  if (discoveredSet.size !== 4 || report.discoveredNonFolderFileIds.length !== 4) {
    return false;
  }
  for (const id of APPROVED_DB_FILE_IDS) {
    if (!discoveredSet.has(id)) return false;
  }

  if (report.reconciledFiles.length !== 4) {
    return false;
  }
  const reconciledIdSet = new Set<string>();
  for (const item of report.reconciledFiles) {
    if (reconciledIdSet.has(item.id)) {
      return false;
    }
    reconciledIdSet.add(item.id);

    if (!APPROVED_DB_FILE_IDS.has(item.id) || item.status !== 'VERIFIED_INVENTORY_MATCH') {
      return false;
    }
  }

  if (reconciledIdSet.size !== APPROVED_DB_FILE_IDS.size) {
    return false;
  }
  for (const id of APPROVED_DB_FILE_IDS) {
    if (!reconciledIdSet.has(id)) return false;
  }

  return true;
}

interface RawDriveFile {
  id?: string;
  name?: string;
  mimeType?: string;
  modifiedTime?: string;
  size?: string | number;
  parents?: string[];
  trashed?: boolean;
}

interface RawDriveListResponse {
  nextPageToken?: string;
  files?: RawDriveFile[];
}

const FOLDER_MIME_TYPE = 'application/vnd.google-apps.folder';
const PAGE_SIZE_BOUND = 100;
const MAX_PAGES_SAFETY_CAP = 50;

function sanitizeErrorMessage(msg: unknown): string {
  const str = msg instanceof Error ? msg.message : String(msg ?? 'Unknown error');
  return str
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/key=[A-Za-z0-9\-._~+/]+/gi, 'key=[REDACTED]');
}

export class DriveAuditService {
  /**
   * Orchestrates the read-only Drive inventory audit.
   * Root validation is an enforced precondition: if root metadata is missing,
   * trashed, non-folder, or lookup fails, the audit aborts immediately
   * BEFORE any file scan or direct lookups occur.
   */
  public static async runAudit(
    client: OAuth2Client,
    configuredRootId: string,
    limits: AncestryScanLimits = DEFAULT_ANCESTRY_LIMITS,
  ): Promise<DriveAuditReport> {
    const report: DriveAuditReport = {
      timestamp: new Date().toISOString(),
      isComplete: false,
      isSafeForReview: false,
      paginationExhausted: true,
      unprocessedFilesCount: 0,
      rootValidation: {
        status: 'LOOKUP_FAILED',
        id: configuredRootId,
        trashed: false,
      },
      limitsExceeded: false,
      totalFoldersDiscovered: 0,
      totalFilesDiscovered: 0,
      failures: [],
      inaccessibleFolders: [],
      conflictingObservations: [],
      metadataDisagreements: [],
      discoveredNonFolderFileIds: [],
      reconciledFiles: [],
    };

    // STEP 1: Enforced Root Validation Gate
    try {
      const rootUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
        configuredRootId,
      )}?fields=${encodeURIComponent('id,name,mimeType,trashed')}&supportsAllDrives=true`;

      const rootRes = await client.request<RawDriveFile>({
        url: rootUrl,
        method: 'GET',
      });

      const rootData = rootRes.data;
      if (!rootData || !rootData.id) {
        report.rootValidation.status = 'NOT_FOUND';
        report.failures.push({ step: 'ROOT_VALIDATION', error: 'Root file metadata missing or empty' });
        report.isSafeForReview = computeIsSafeForReview(report);
        return report;
      }

      if (rootData.trashed) {
        report.rootValidation.status = 'TRASHED';
        report.rootValidation.trashed = true;
        report.failures.push({ step: 'ROOT_VALIDATION', error: 'Root folder is marked as trashed in Google Drive' });
        report.isSafeForReview = computeIsSafeForReview(report);
        return report;
      }

      if (rootData.mimeType !== FOLDER_MIME_TYPE) {
        report.rootValidation.status = 'INVALID_TYPE';
        report.failures.push({
          step: 'ROOT_VALIDATION',
          error: `Root MIME type is '${rootData.mimeType}', expected '${FOLDER_MIME_TYPE}'`,
        });
        report.isSafeForReview = computeIsSafeForReview(report);
        return report;
      }

      report.rootValidation.status = 'VALID_ACTIVE_ROOT';
      report.rootValidation.trashed = false;
    } catch (err: unknown) {
      const errObj = err as { code?: number; response?: { status?: number } };
      const status = errObj.response?.status ?? errObj.code;
      report.rootValidation.status = status === 404 ? 'NOT_FOUND' : 'LOOKUP_FAILED';
      report.failures.push({
        step: 'ROOT_VALIDATION',
        error: sanitizeErrorMessage(err),
      });
      report.isSafeForReview = computeIsSafeForReview(report);
      return report;
    }

    // STEP 2: Breadth-First Hierarchy Enumeration (Folders & Non-Folder Files)
    const folderMap = new Map<string, FolderNode>();
    const discoveredFilesMap = new Map<string, RawDriveFile>();
    const observedItems = new Map<string, RawDriveFile>();

    const folderQueue: string[] = [configuredRootId];
    const visitedFolders = new Set<string>();

    while (folderQueue.length > 0) {
      const currentFolderId = folderQueue.shift()!;
      if (visitedFolders.has(currentFolderId)) {
        continue;
      }
      visitedFolders.add(currentFolderId);

      if (folderMap.size > limits.maxFolders) {
        report.limitsExceeded = true;
        report.limitExceededReason = 'MAX_FOLDERS';
        report.failures.push({
          step: 'FOLDER_SCAN',
          error: `Discovered folder count exceeded limit of ${limits.maxFolders}`,
        });
        break;
      }

      // Query sub-items inside current folder
      const escapedFolderId = currentFolderId.replace(/'/g, "\\'");
      const query = `'${escapedFolderId}' in parents`;
      const fields = 'nextPageToken,files(id,name,mimeType,modifiedTime,size,parents,trashed)';

      let pageToken: string | undefined = undefined;
      const seenPageTokens = new Set<string>();
      let pageCount = 0;

      do {
        pageCount++;
        if (pageCount > MAX_PAGES_SAFETY_CAP) {
          report.paginationExhausted = false;
          report.failures.push({
            step: 'FOLDER_SCAN',
            error: `Folder '${currentFolderId}' pagination reached safety cap of ${MAX_PAGES_SAFETY_CAP} pages with next token remaining`,
          });
          break;
        }

        let url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
          query,
        )}&fields=${encodeURIComponent(fields)}&pageSize=${PAGE_SIZE_BOUND}&supportsAllDrives=true`;
        if (pageToken) {
          url += `&pageToken=${encodeURIComponent(pageToken)}`;
        }

        try {
          const listRes = await client.request<RawDriveListResponse>({ url, method: 'GET' });
          const files = listRes.data?.files ?? [];

          for (const item of files) {
            if (!item || !item.id || !item.name || !item.mimeType) {
              report.failures.push({
                step: 'SCAN_ITEM_VALIDATION',
                error: 'Discovered item is missing required fields (id, name, mimeType)',
                fileId: item?.id,
              });
              continue;
            }

            // Conflict detection: duplicate observation check
            const prevObs = observedItems.get(item.id);
            if (prevObs) {
              const prevParents = (prevObs.parents ?? []).sort().join(',');
              const currParents = (item.parents ?? []).sort().join(',');
              if (
                prevObs.name !== item.name ||
                prevObs.mimeType !== item.mimeType ||
                prevObs.trashed !== item.trashed ||
                prevParents !== currParents
              ) {
                report.conflictingObservations.push({
                  fileId: item.id,
                  conflictType: 'METADATA_OBSERVATION_CONFLICT',
                  details: `Conflicting metadata observed between listings for item '${item.id}'`,
                });
              }
            } else {
              observedItems.set(item.id, item);
            }

            if (item.mimeType === FOLDER_MIME_TYPE) {
              const node: FolderNode = {
                id: item.id,
                name: item.name,
                parents: Array.isArray(item.parents) ? item.parents : [],
                isTrashed: Boolean(item.trashed),
              };
              folderMap.set(item.id, node);
              if (!visitedFolders.has(item.id)) {
                folderQueue.push(item.id);
              }
            } else {
              discoveredFilesMap.set(item.id, item);
            }
          }

          const nextToken = listRes.data?.nextPageToken;
          if (!nextToken || typeof nextToken !== 'string') {
            break;
          }
          if (seenPageTokens.has(nextToken)) {
            report.failures.push({
              step: 'FOLDER_SCAN',
              error: `Repeated nextPageToken encountered for folder '${currentFolderId}'`,
            });
            report.paginationExhausted = false;
            break;
          }
          seenPageTokens.add(nextToken);
          pageToken = nextToken;
        } catch (err: unknown) {
          report.inaccessibleFolders.push(currentFolderId);
          report.failures.push({
            step: 'FOLDER_SCAN',
            error: `Failed to list contents of folder '${currentFolderId}': ${sanitizeErrorMessage(err)}`,
          });
          break;
        }
      } while (pageToken);
    }

    report.totalFoldersDiscovered = folderMap.size;
    report.totalFilesDiscovered = discoveredFilesMap.size;
    report.discoveredNonFolderFileIds = Array.from(discoveredFilesMap.keys());

    // STEP 3: Direct Lookups for Approved Database IDs
    const directLookupMap = new Map<
      string,
      {
        status: 'FOUND' | 'NOT_FOUND' | 'PERMISSION_DENIED' | 'RATE_LIMITED' | 'TIMEOUT' | 'UNKNOWN_API_ERROR';
        data?: RawDriveFile;
        error?: string;
      }
    >();

    for (const approvedId of APPROVED_DB_FILE_IDS) {
      try {
        const fileUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
          approvedId,
        )}?fields=${encodeURIComponent(
          'id,name,mimeType,modifiedTime,size,parents,trashed',
        )}&supportsAllDrives=true`;

        const fileRes = await client.request<RawDriveFile>({ url: fileUrl, method: 'GET' });
        if (fileRes.data && fileRes.data.id) {
          directLookupMap.set(approvedId, {
            status: 'FOUND',
            data: fileRes.data,
          });
        } else {
          directLookupMap.set(approvedId, {
            status: 'NOT_FOUND',
            error: 'Empty response returned for direct file lookup',
          });
        }
      } catch (err: unknown) {
        const errObj = err as { code?: number | string; response?: { status?: number }; message?: string };
        const status = errObj.response?.status ?? (typeof errObj.code === 'number' ? errObj.code : undefined);

        let mappedStatus: 'NOT_FOUND' | 'PERMISSION_DENIED' | 'RATE_LIMITED' | 'TIMEOUT' | 'UNKNOWN_API_ERROR' = 'UNKNOWN_API_ERROR';
        if (status === 404) mappedStatus = 'NOT_FOUND';
        else if (status === 403) mappedStatus = 'PERMISSION_DENIED';
        else if (status === 429) mappedStatus = 'RATE_LIMITED';
        else if (errObj.code === 'ETIMEDOUT' || /timeout/i.test(errObj.message ?? '')) mappedStatus = 'TIMEOUT';

        directLookupMap.set(approvedId, {
          status: mappedStatus,
          error: sanitizeErrorMessage(err),
        });
      }
    }

    // STEP 4: Reconciliation & Ancestry Evaluation
    const allFileIdsToReconcile = new Set<string>([
      ...discoveredFilesMap.keys(),
      ...APPROVED_DB_FILE_IDS,
    ]);

    for (const fileId of allFileIdsToReconcile) {
      const discovered = discoveredFilesMap.get(fileId);
      const direct = directLookupMap.get(fileId);

      const isApproved = APPROVED_DB_FILE_IDS.has(fileId);
      const effectiveRaw = discovered ?? direct?.data;

      if (!effectiveRaw) {
        // Approved file missing from both scan and direct lookup
        report.reconciledFiles.push({
          id: fileId,
          name: 'UNKNOWN',
          mimeType: 'UNKNOWN',
          sizeBytes: null,
          trashed: false,
          status: 'UNEXPECTED_PARENT',
          directLookupStatus: direct?.status ?? 'NOT_FOUND',
          reconciliationNotes: `File '${fileId}' was not found in scanned hierarchy and direct lookup failed (${direct?.status ?? 'NOT_FOUND'})`,
        });
        continue;
      }

      let parsedSize: number | null = null;
      if (effectiveRaw.size !== undefined && effectiveRaw.size !== null) {
        const n = Number(effectiveRaw.size);
        if (!Number.isNaN(n)) parsedSize = n;
      }

      const ancestry = validateAncestryPath(
        effectiveRaw.parents,
        configuredRootId,
        folderMap,
        limits,
      );

      let itemStatus: ReconciledDriveItem['status'] = 'UNEXPECTED_PARENT';
      let notes = '';

      if (ancestry.hasCycle) {
        itemStatus = 'UNEXPECTED_PARENT';
        notes = `Ancestry contains a cycle involving folder '${ancestry.cycleNodeId}'`;
      } else if (ancestry.limitExceeded) {
        itemStatus = 'UNEXPECTED_PARENT';
        notes = `Ancestry validation hit limit '${ancestry.limitExceededReason}'`;
      } else if (ancestry.anyBranchUnknownOrBroken) {
        itemStatus = 'UNEXPECTED_PARENT';
        notes = 'Ancestry has missing, empty, or unresolvable parent folder nodes';
      } else if (ancestry.anyBranchTrashed) {
        itemStatus = 'TRASHED_HIERARCHY';
        notes = 'Ancestry path passes through a trashed folder';
      } else if (!ancestry.allBranchesReachRoot) {
        itemStatus = 'UNEXPECTED_PARENT';
        notes = 'Not all parent branches reach the configured root folder';
      } else if (effectiveRaw.trashed) {
        itemStatus = 'TRASHED_HIERARCHY';
        notes = 'File itself is marked as trashed in Google Drive';
      } else if (!isApproved) {
        itemStatus = 'UNKNOWN_EXTRA_FILE';
        notes = 'Active file exists in hierarchy but is not present in the approved database catalog';
      } else {
        // It is an approved file with clean ancestry to root. Cross-check direct lookup vs discovered
        if (!direct || direct.status !== 'FOUND' || !direct.data) {
          itemStatus = 'METADATA_MISMATCH';
          notes = `Direct lookup for approved file failed or returned status '${direct?.status ?? 'NOT_FOUND'}'`;
        } else {
          // Compare fields
          let match = true;
          if (discovered && direct.data.name !== discovered.name) {
            report.metadataDisagreements.push({
              fileId,
              field: 'name',
              expected: discovered.name,
              actual: direct.data.name,
            });
            match = false;
          }
          if (discovered && direct.data.mimeType !== discovered.mimeType) {
            report.metadataDisagreements.push({
              fileId,
              field: 'mimeType',
              expected: discovered.mimeType,
              actual: direct.data.mimeType,
            });
            match = false;
          }
          if (discovered && direct.data.trashed !== discovered.trashed) {
            report.metadataDisagreements.push({
              fileId,
              field: 'trashed',
              expected: discovered.trashed,
              actual: direct.data.trashed,
            });
            match = false;
          }

          if (match) {
            itemStatus = 'VERIFIED_INVENTORY_MATCH';
            notes = 'Fully verified: clean hierarchy path to root, active, matching direct metadata';
          } else {
            itemStatus = 'METADATA_MISMATCH';
            notes = 'Disagreement between direct lookup metadata and scanned hierarchy metadata';
          }
        }
      }

      report.reconciledFiles.push({
        id: fileId,
        name: effectiveRaw.name ?? 'UNKNOWN',
        mimeType: effectiveRaw.mimeType ?? 'UNKNOWN',
        sizeBytes: parsedSize,
        trashed: Boolean(effectiveRaw.trashed),
        status: itemStatus,
        directLookupStatus: direct?.status,
        ancestrySummary: ancestry,
        reconciliationNotes: notes,
      });
    }

    // Step 5: Final Completeness & Safety
    report.unprocessedFilesCount = allFileIdsToReconcile.size - report.reconciledFiles.length;
    report.isComplete =
      report.failures.length === 0 &&
      report.inaccessibleFolders.length === 0 &&
      report.paginationExhausted &&
      !report.limitsExceeded &&
      report.unprocessedFilesCount === 0;

    report.isSafeForReview = computeIsSafeForReview(report);

    logger.info('Google Drive inventory audit completed', {
      isComplete: report.isComplete,
      isSafeForReview: report.isSafeForReview,
      totalFolders: report.totalFoldersDiscovered,
      totalFiles: report.totalFilesDiscovered,
      reconciledCount: report.reconciledFiles.length,
    });

    return report;
  }
}
