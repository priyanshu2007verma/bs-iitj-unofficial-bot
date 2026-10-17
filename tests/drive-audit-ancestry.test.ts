import { describe, it, expect } from 'vitest';
import {
  validateAncestryPath,
  validateParentArray,
  detectAncestryCycles,
  DEFAULT_ANCESTRY_LIMITS,
  type AncestryScanLimits,
  type FolderNode,
  type SharedTraversalState,
} from '../src/academic/services/drive-audit.service.js';

describe('validateAncestryPath & Graph Traversal Suite', () => {
  const ROOT_ID = 'root_test_id';

  describe('Parent Array Validation', () => {
    it('rejects non-array parent values', () => {
      expect(validateParentArray(null).isValid).toBe(false);
      expect(validateParentArray(undefined).isValid).toBe(false);
      expect(validateParentArray('string_instead_of_array').isValid).toBe(false);
      expect(validateParentArray(12345).isValid).toBe(false);
    });

    it('rejects empty parent array', () => {
      const res = validateParentArray([]);
      expect(res.isValid).toBe(false);
      expect(res.failureReason).toBe('EMPTY_ARRAY');
    });

    it('rejects parent array containing non-string items', () => {
      const res = validateParentArray([ROOT_ID, 123]);
      expect(res.isValid).toBe(false);
      expect(res.failureReason).toBe('NON_STRING_ID');
    });

    it('rejects parent array containing empty or whitespace-only strings', () => {
      const res1 = validateParentArray(['']);
      expect(res1.isValid).toBe(false);
      expect(res1.failureReason).toBe('EMPTY_OR_WHITESPACE_ID');

      const res2 = validateParentArray([ROOT_ID, '   ']);
      expect(res2.isValid).toBe(false);
      expect(res2.failureReason).toBe('EMPTY_OR_WHITESPACE_ID');
    });

    it('rejects parent array containing duplicate parent IDs', () => {
      const res = validateParentArray([ROOT_ID, ROOT_ID]);
      expect(res.isValid).toBe(false);
      expect(res.failureReason).toBe('DUPLICATE_PARENT_ID');
    });

    it('flags anyBranchUnknownOrBroken when a node in the hierarchy has malformed parents', () => {
      const folderMap = new Map<string, FolderNode>([
        ['MalformedFolder', { id: 'MalformedFolder', name: 'M', parents: [ROOT_ID, ROOT_ID], isTrashed: false }],
      ]);

      const result = validateAncestryPath(['MalformedFolder'], ROOT_ID, folderMap);
      expect(result.allBranchesReachRoot).toBe(false);
      expect(result.anyBranchUnknownOrBroken).toBe(true);
    });
  });

  describe('Cycle Detection vs. Limit Exhaustion', () => {
    it('identifies a proven cycle and provides cycle path details', () => {
      const folderMap = new Map<string, FolderNode>([
        ['A', { id: 'A', name: 'A', parents: ['B'], isTrashed: false }],
        ['B', { id: 'B', name: 'B', parents: ['C'], isTrashed: false }],
        ['C', { id: 'C', name: 'C', parents: ['A'], isTrashed: false }],
      ]);

      const result = validateAncestryPath(['A'], ROOT_ID, folderMap);
      expect(result.hasCycle).toBe(true);
      expect(result.cycleNodeId).toBe('A');
      expect(result.cyclePath).toBeDefined();
      expect(result.limitExceeded).toBe(false);
      expect(result.allBranchesReachRoot).toBe(false);
    });

    it('never reports a cycle solely because a depth limit was hit', () => {
      const folderMap = new Map<string, FolderNode>([
        ['A', { id: 'A', name: 'A', parents: ['B'], isTrashed: false }],
        ['B', { id: 'B', name: 'B', parents: ['C'], isTrashed: false }],
        ['C', { id: 'C', name: 'C', parents: [ROOT_ID], isTrashed: false }],
      ]);

      const strictLimits: AncestryScanLimits = {
        ...DEFAULT_ANCESTRY_LIMITS,
        maxDepth: 2,
      };

      const result = validateAncestryPath(['A'], ROOT_ID, folderMap, strictLimits);
      expect(result.hasCycle).toBe(false);
      expect(result.limitExceeded).toBe(true);
      expect(result.limitExceededReason).toBe('MAX_DEPTH');
      expect(result.allBranchesReachRoot).toBe(false);
    });

    it('never reports a cycle solely because cumulative edge limit was hit', () => {
      const folderMap = new Map<string, FolderNode>([
        ['A', { id: 'A', name: 'A', parents: ['B'], isTrashed: false }],
        ['B', { id: 'B', name: 'B', parents: ['C'], isTrashed: false }],
        ['C', { id: 'C', name: 'C', parents: [ROOT_ID], isTrashed: false }],
      ]);

      const strictLimits: AncestryScanLimits = {
        ...DEFAULT_ANCESTRY_LIMITS,
        maxCumulativeEdges: 2,
      };

      const result = validateAncestryPath(['A'], ROOT_ID, folderMap, strictLimits);
      expect(result.hasCycle).toBe(false);
      expect(result.limitExceeded).toBe(true);
      expect(result.limitExceededReason).toBe('CUMULATIVE_EDGE_LIMIT');
      expect(result.allBranchesReachRoot).toBe(false);
    });

    it('never reports a cycle solely because timeout occurred (using injectable clock)', () => {
      const folderMap = new Map<string, FolderNode>([
        ['A', { id: 'A', name: 'A', parents: ['B'], isTrashed: false }],
        ['B', { id: 'B', name: 'B', parents: [ROOT_ID], isTrashed: false }],
      ]);

      let simulatedTime = 1000;
      const mockClock = () => {
        simulatedTime += 300;
        return simulatedTime;
      };

      const timeoutLimits: AncestryScanLimits = {
        ...DEFAULT_ANCESTRY_LIMITS,
        maxExecutionTimeMs: 500,
        clock: mockClock,
      };

      const result = validateAncestryPath(['A'], ROOT_ID, folderMap, timeoutLimits);
      expect(result.hasCycle).toBe(false);
      expect(result.limitExceeded).toBe(true);
      expect(result.limitExceededReason).toBe('TIMEOUT');
      expect(result.allBranchesReachRoot).toBe(false);
    });

    it('detectAncestryCycles helper returns structured result', () => {
      const folderMap = new Map<string, FolderNode>([
        ['A', { id: 'A', name: 'A', parents: ['B'], isTrashed: false }],
        ['B', { id: 'B', name: 'B', parents: ['A'], isTrashed: false }],
      ]);

      const sharedState: SharedTraversalState = {
        cumulativeEdgesExplored: 0,
        startTimeMs: 1000,
        now: () => 1000,
      };

      const res = detectAncestryCycles(['A'], ROOT_ID, folderMap, DEFAULT_ANCESTRY_LIMITS, sharedState);
      expect(res.outcome).toBe('CYCLE_DETECTED');
      if (res.outcome === 'CYCLE_DETECTED') {
        expect(res.cycleNodeId).toBe('A');
      }
    });
  });

  describe('Universal Branch Safety Invariants', () => {
    it('fails allBranchesReachRoot if one parent reaches root cleanly but alternate parent is missing from folderMap', () => {
      const folderMap = new Map<string, FolderNode>([
        ['ValidParent', { id: 'ValidParent', name: 'V', parents: [ROOT_ID], isTrashed: false }],
      ]);

      const result = validateAncestryPath(['ValidParent', 'BrokenParent'], ROOT_ID, folderMap);
      expect(result.allBranchesReachRoot).toBe(false);
      expect(result.anyBranchUnknownOrBroken).toBe(true);
    });

    it('fails if one parent reaches root cleanly but alternate parent passes through trash', () => {
      const folderMap = new Map<string, FolderNode>([
        ['CleanParent', { id: 'CleanParent', name: 'C', parents: [ROOT_ID], isTrashed: false }],
        ['TrashedParent', { id: 'TrashedParent', name: 'T', parents: [ROOT_ID], isTrashed: true }],
      ]);

      const result = validateAncestryPath(['CleanParent', 'TrashedParent'], ROOT_ID, folderMap);
      expect(result.allBranchesReachRoot).toBe(false);
      expect(result.anyBranchTrashed).toBe(true);
    });

    it('handles shared descendant in multi-parent DAG without active path shadowing trash', () => {
      // Leaf -> [A, B]
      // A -> Shared (active)
      // B (trashed) -> Shared
      // Shared -> Root
      const folderMap = new Map<string, FolderNode>([
        ['Shared', { id: 'Shared', name: 'Shared', parents: [ROOT_ID], isTrashed: false }],
        ['A', { id: 'A', name: 'A', parents: ['Shared'], isTrashed: false }],
        ['B', { id: 'B', name: 'B', parents: ['Shared'], isTrashed: true }],
      ]);

      const result = validateAncestryPath(['A', 'B'], ROOT_ID, folderMap);
      expect(result.allBranchesReachRoot).toBe(false);
      expect(result.anyBranchTrashed).toBe(true);
    });
  });

  describe('DP Path Counting and Diagnostic Sampling', () => {
    it('accurately counts distinct paths on a diamond DAG and records valid unmemoized sample paths up to cap', () => {
      //           ROOT
      //          /    \
      //        P1      P2
      //         \     /
      //          Mid
      //         /    \
      //       StartA StartB
      const folderMap = new Map<string, FolderNode>([
        ['P1', { id: 'P1', name: 'P1', parents: [ROOT_ID], isTrashed: false }],
        ['P2', { id: 'P2', name: 'P2', parents: [ROOT_ID], isTrashed: false }],
        ['Mid', { id: 'Mid', name: 'Mid', parents: ['P1', 'P2'], isTrashed: false }],
        ['StartA', { id: 'StartA', name: 'StartA', parents: ['Mid'], isTrashed: false }],
        ['StartB', { id: 'StartB', name: 'StartB', parents: ['Mid'], isTrashed: false }],
      ]);

      const limits: AncestryScanLimits = {
        ...DEFAULT_ANCESTRY_LIMITS,
        maxDiagnosticPaths: 5,
      };

      const result = validateAncestryPath(['StartA', 'StartB'], ROOT_ID, folderMap, limits);

      expect(result.allBranchesReachRoot).toBe(true);
      expect(result.totalDistinctPathsToRoot).toBe(4);
      expect(result.pathCountCapped).toBe(false);

      expect(result.diagnosticRootPaths.length).toBeGreaterThan(0);
      expect(result.diagnosticRootPaths.length).toBeLessThanOrEqual(limits.maxDiagnosticPaths);

      for (const path of result.diagnosticRootPaths) {
        expect(['StartA', 'StartB']).toContain(path[0]);
        expect(path[path.length - 1]).toBe(ROOT_ID);
        for (let i = 0; i < path.length - 1; i++) {
          const current = folderMap.get(path[i])!;
          expect(current.parents).toContain(path[i + 1]);
        }
      }
    });

    it('distinguishes exact count equal to cap from count exceeding cap', () => {
      const folderMap = new Map<string, FolderNode>([
        ['P1', { id: 'P1', name: 'P1', parents: [ROOT_ID], isTrashed: false }],
        ['P2', { id: 'P2', name: 'P2', parents: [ROOT_ID], isTrashed: false }],
      ]);

      // Exact equality: sum === 2, cap === 2 -> NOT capped
      const exactLimits: AncestryScanLimits = { ...DEFAULT_ANCESTRY_LIMITS, maxPathCountCap: 2 };
      const exactResult = validateAncestryPath(['P1', 'P2'], ROOT_ID, folderMap, exactLimits);
      expect(exactResult.totalDistinctPathsToRoot).toBe(2);
      expect(exactResult.pathCountCapped).toBe(false);

      // Exceeded: sum === 2, cap === 1 -> CAPPED
      const exceededLimits: AncestryScanLimits = { ...DEFAULT_ANCESTRY_LIMITS, maxPathCountCap: 1 };
      const exceededResult = validateAncestryPath(['P1', 'P2'], ROOT_ID, folderMap, exceededLimits);
      expect(exceededResult.totalDistinctPathsToRoot).toBe(1);
      expect(exceededResult.pathCountCapped).toBe(true);
    });

    it('propagates pathCountCapped upward from child nodes', () => {
      const folderMap = new Map<string, FolderNode>([
        ['P1', { id: 'P1', name: 'P1', parents: [ROOT_ID], isTrashed: false }],
        ['P2', { id: 'P2', name: 'P2', parents: [ROOT_ID], isTrashed: false }],
        ['Child', { id: 'Child', name: 'Child', parents: ['P1', 'P2'], isTrashed: false }],
        ['Top', { id: 'Top', name: 'Top', parents: ['Child'], isTrashed: false }],
      ]);

      const limits: AncestryScanLimits = { ...DEFAULT_ANCESTRY_LIMITS, maxPathCountCap: 1 };
      const result = validateAncestryPath(['Top'], ROOT_ID, folderMap, limits);
      expect(result.pathCountCapped).toBe(true);
    });
  });
});
