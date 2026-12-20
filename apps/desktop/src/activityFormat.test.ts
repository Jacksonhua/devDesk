import { describe, expect, it } from 'vitest';

import type { ActivityEvent } from './api';
import {
  COMMIT_SHORT_OID_CHARS,
  describeActivityEvent,
  describeTaskStatus,
} from './pages/activityFormat';

const T0 = 1_797_610_000_000;

function makeEvent(overrides: Partial<ActivityEvent> = {}): ActivityEvent {
  return {
    id: 'event-1',
    projectId: null,
    sourceType: 'TASK',
    sourceId: 'task-1',
    eventType: 'TASK_CREATED',
    title: '发布说明',
    description: null,
    payloadJson: '{"status":"BACKLOG"}',
    occurredAt: T0,
    collectedAt: T0,
    timeSource: 'user_operation',
    isBackfilled: false,
    dedupeKey: 'task:task-1:created',
    ...overrides,
  };
}

describe('describeTaskStatus', () => {
  it('localizes only the six controlled Task statuses', () => {
    expect(describeTaskStatus('BACKLOG')).toBe('BACKLOG · 待整理');
    expect(describeTaskStatus('TODO')).toBe('TODO · 待办');
    expect(describeTaskStatus('IN_PROGRESS')).toBe('IN_PROGRESS · 进行中');
    expect(describeTaskStatus('REVIEW')).toBe('REVIEW · 待评审');
    expect(describeTaskStatus('DONE')).toBe('DONE · 已完成');
    expect(describeTaskStatus('CANCELLED')).toBe('CANCELLED · 已取消');
    for (const invalid of ['ARCHIVED', 'done', 'TODO ', '', 42, null, undefined, {}, []]) {
      expect(describeTaskStatus(invalid)).toBeNull();
    }
  });
});

describe('describeActivityEvent — observed Git checkout / worktree changes', () => {
  it('maps coarse checkout payloads (branch and detached) to a neutral transition detail', () => {
    const branchToBranch = describeActivityEvent(
      makeEvent({
        sourceType: 'GIT',
        eventType: 'GIT_CHECKOUT_CHANGED',
        sourceId: 'path-1',
        title: '当前检出变化',
        payloadJson:
          '{"kind":"checkout","from":{"kind":"branch","name":"main"},"to":{"kind":"branch","name":"feature/x"}}',
        occurredAt: null,
        timeSource: null,
      }),
    );
    expect(branchToBranch).toEqual({
      headline: '当前检出变化',
      detail: 'main → feature/x',
      payloadIncomplete: false,
    });
    const toDetached = describeActivityEvent(
      makeEvent({
        sourceType: 'GIT',
        eventType: 'GIT_CHECKOUT_CHANGED',
        title: '当前检出变化',
        payloadJson: '{"kind":"checkout","from":{"kind":"branch","name":"main"},"to":{"kind":"detached"}}',
      }),
    );
    expect(toDetached.detail).toBe('main → 分离 HEAD');
    expect(toDetached.payloadIncomplete).toBe(false);
  });

  it('maps only the three coarse worktree classes and degrades malformed payloads honestly', () => {
    const changed = describeActivityEvent(
      makeEvent({
        sourceType: 'GIT',
        eventType: 'GIT_WORKTREE_CHANGED',
        title: '工作区变化',
        payloadJson: '{"kind":"worktree","from":"CLEAN","to":"CHANGES"}',
      }),
    );
    expect(changed).toEqual({
      headline: '工作区变化',
      detail: '干净 → 有未提交变更',
      payloadIncomplete: false,
    });
    const conflicted = describeActivityEvent(
      makeEvent({
        sourceType: 'GIT',
        eventType: 'GIT_WORKTREE_CHANGED',
        title: '工作区变化',
        payloadJson: '{"kind":"worktree","from":"CHANGES","to":"CONFLICTED"}',
      }),
    );
    expect(conflicted.detail).toBe('有未提交变更 → 有冲突');
    for (const payloadJson of [
      null,
      'not json',
      '{"kind":"worktree","from":"CLEAN","to":"DIRTY_FUTURE"}',
      '{"kind":"checkout","from":{"kind":"branch","name":"main"},"to":{"kind":"detached"}}',
      '{"kind":"worktree","from":"CLEAN","to":"CHANGES","files":["secret.txt"]}',
    ]) {
      const result = describeActivityEvent(
        makeEvent({
          sourceType: 'GIT',
          eventType: 'GIT_WORKTREE_CHANGED',
          title: '工作区变化',
          payloadJson,
        }),
      );
      expect(result.headline).toBe('工作区变化');
      if (payloadJson !== '{"kind":"worktree","from":"CLEAN","to":"CHANGES","files":["secret.txt"]}') {
        expect(result.payloadIncomplete).toBe(true);
        expect(result.detail).toContain('未知');
      } else {
        // Extra payload fields are ignored; only the controlled coarse pair is displayed.
        expect(result.detail).toBe('干净 → 有未提交变更');
        expect(result.detail).not.toContain('secret');
      }
    }
  });
});

describe('describeActivityEvent — controlled Task event mapping', () => {
  it('maps TASK_CREATED to a created-task action with the validated initial status', () => {
    const result = describeActivityEvent(makeEvent({ payloadJson: '{"status":"BACKLOG"}' }));
    expect(result.headline).toBe('创建 Task「发布说明」');
    expect(result.detail).toBe('初始状态：BACKLOG · 待整理');
    expect(result.payloadIncomplete).toBe(false);
  });

  it('maps TASK_STATUS_CHANGED to localized from → to labels for both sides', () => {
    const result = describeActivityEvent(
      makeEvent({
        eventType: 'TASK_STATUS_CHANGED',
        payloadJson: '{"fromStatus":"TODO","toStatus":"REVIEW"}',
      }),
    );
    expect(result.headline).toBe('状态变更「发布说明」');
    expect(result.detail).toContain('TODO · 待办');
    expect(result.detail).toContain('→');
    expect(result.detail).toContain('REVIEW · 待评审');
    expect(result.payloadIncomplete).toBe(false);

    // Leaving DONE / CANCELLED and jumping to CANCELLED are all plain status changes.
    const leavingDone = describeActivityEvent(
      makeEvent({
        eventType: 'TASK_STATUS_CHANGED',
        payloadJson: '{"fromStatus":"DONE","toStatus":"CANCELLED"}',
      }),
    );
    expect(leavingDone.detail).toBe('DONE · 已完成 → CANCELLED · 已取消');
  });

  it('maps TASK_COMPLETED to a completed action with from → DONE labels', () => {
    const result = describeActivityEvent(
      makeEvent({
        eventType: 'TASK_COMPLETED',
        payloadJson: '{"fromStatus":"REVIEW","toStatus":"DONE"}',
      }),
    );
    expect(result.headline).toBe('完成 Task「发布说明」');
    expect(result.detail).toBe('REVIEW · 待评审 → DONE · 已完成');
    expect(result.payloadIncomplete).toBe(false);
  });

  it('maps TASK_DELETED / TASK_RESTORED to reversible lifecycle actions with the current status', () => {
    const deleted = describeActivityEvent(
      makeEvent({ eventType: 'TASK_DELETED', payloadJson: '{"status":"IN_PROGRESS"}' }),
    );
    expect(deleted.headline).toBe('删除 Task「发布说明」（可恢复）');
    expect(deleted.detail).toBe('删除时状态：IN_PROGRESS · 进行中');
    expect(deleted.payloadIncomplete).toBe(false);

    const restored = describeActivityEvent(
      makeEvent({ eventType: 'TASK_RESTORED', payloadJson: '{"status":"DONE"}' }),
    );
    expect(restored.headline).toBe('恢复 Task「发布说明」');
    expect(restored.detail).toBe('恢复时状态：DONE · 已完成');
    expect(restored.payloadIncomplete).toBe(false);
  });

  it('degrades to the title / event type without inventing statuses when Task payloads are malformed', () => {
    const title = '损坏的事件';
    const badPayloads: (string | null)[] = [null, '', 'not-json', '[]', '"BACKLOG"', '42', '{}'];

    for (const payloadJson of badPayloads) {
      const created = describeActivityEvent(
        makeEvent({ title, payloadJson: payloadJson }),
      );
      expect(created.headline).toBe('创建 Task「损坏的事件」');
      expect(created.payloadIncomplete).toBe(true);
      expect(created.detail).toContain('初始状态未知');
      expect(created.detail).not.toContain('BACKLOG');
      expect(created.detail).not.toContain('待整理');
    }

    const inventedStatus = describeActivityEvent(
      makeEvent({ title, eventType: 'TASK_CREATED', payloadJson: '{"status":"ARCHIVED"}' }),
    );
    expect(inventedStatus.payloadIncomplete).toBe(true);
    expect(inventedStatus.detail).toContain('初始状态未知');
    expect(inventedStatus.detail).not.toContain('ARCHIVED');

    const changedOneSide = describeActivityEvent(
      makeEvent({
        title,
        eventType: 'TASK_STATUS_CHANGED',
        payloadJson: '{"fromStatus":"TODO"}',
      }),
    );
    expect(changedOneSide.headline).toBe('状态变更「损坏的事件」');
    expect(changedOneSide.detail).toContain('TODO · 待办');
    expect(changedOneSide.detail).toContain('变更后状态未知');
    expect(changedOneSide.payloadIncomplete).toBe(true);

    const changedBogus = describeActivityEvent(
      makeEvent({
        title,
        eventType: 'TASK_STATUS_CHANGED',
        payloadJson: '{"fromStatus":"BOGUS","toStatus":42}',
      }),
    );
    expect(changedBogus.headline).toBe('状态变更「损坏的事件」');
    expect(changedBogus.detail).toContain('变更前后的状态未知');
    expect(changedBogus.detail).not.toContain('BOGUS');
    expect(changedBogus.detail).not.toContain('42');
    expect(changedBogus.payloadIncomplete).toBe(true);

    const completedMissing = describeActivityEvent(
      makeEvent({ title, eventType: 'TASK_COMPLETED', payloadJson: '{"fromStatus":"REVIEW","toStatus":"NOPE"}' }),
    );
    expect(completedMissing.headline).toBe('完成 Task「损坏的事件」');
    expect(completedMissing.detail).toContain('REVIEW · 待评审');
    expect(completedMissing.detail).toContain('变更后状态未知');
    expect(completedMissing.detail).not.toContain('NOPE');
    expect(completedMissing.payloadIncomplete).toBe(true);

    const deletedMissing = describeActivityEvent(
      makeEvent({ title, eventType: 'TASK_DELETED', payloadJson: '{"status":"DONE-ish"}' }),
    );
    expect(deletedMissing.headline).toBe('删除 Task「损坏的事件」（可恢复）');
    expect(deletedMissing.detail).toBe('删除时状态未知（事件数据不完整）。');
    expect(deletedMissing.payloadIncomplete).toBe(true);

    const restoredMissing = describeActivityEvent(
      makeEvent({ title, eventType: 'TASK_RESTORED', payloadJson: null }),
    );
    expect(restoredMissing.headline).toBe('恢复 Task「损坏的事件」');
    expect(restoredMissing.detail).toBe('恢复时状态未知（事件数据不完整）。');
    expect(restoredMissing.payloadIncomplete).toBe(true);
  });

  it('never fabricates meaning for unknown/future Task event types, even with controlled-looking payloads', () => {
    for (const eventType of ['TASK_ARCHIVED', 'TASK_LINKED', 'SOMETHING_NEW', 'task_created']) {
      const result = describeActivityEvent(
        makeEvent({ eventType, title: '未来事件', payloadJson: '{"fromStatus":"TODO","toStatus":"DONE"}' }),
      );
      expect(result.headline, eventType).toBe('未来事件');
      expect(result.detail, eventType).toBeNull();
      expect(result.payloadIncomplete, eventType).toBe(false);
    }
  });
});

describe('describeActivityEvent — generic non-TASK sources', () => {
  it('maps only GIT_COMMIT_CREATED from Git to the stored subject plus validated short commit hash', () => {
    const sha1 = 'a1b2c3d4'.repeat(5);
    const sha256 = 'FEDCBA98'.repeat(8);
    for (const oid of [sha1, sha256]) {
      const result = describeActivityEvent(
        makeEvent({
          sourceType: 'GIT',
          eventType: 'GIT_COMMIT_CREATED',
          sourceId: oid,
          title: 'Fix the parser crash',
          payloadJson: '{"fromStatus":"TODO","toStatus":"DONE","status":"BACKLOG"}',
        }),
      );
      expect(result.headline).toBe('提交「Fix the parser crash」');
      expect(result.detail).toBe(`提交哈希 ${oid.slice(0, COMMIT_SHORT_OID_CHARS).toLowerCase()}`);
      expect(result.payloadIncomplete).toBe(false);
    }
    expect(COMMIT_SHORT_OID_CHARS).toBe(8);
  });

  it('never invents a short hash for malformed Git source ids and keeps stored subject text verbatim', () => {
    for (const sourceId of ['', 'abc123', 'a'.repeat(39), 'a'.repeat(41), 'g'.repeat(40), 'a'.repeat(40) + '00']) {
      const result = describeActivityEvent(
        makeEvent({
          sourceType: 'GIT',
          eventType: 'GIT_COMMIT_CREATED',
          sourceId,
          title: 'Subject from storage',
        }),
      );
      expect(result.headline).toBe('提交「Subject from storage」');
      expect(result.detail).toBeNull();
    }
    const emptySubject = describeActivityEvent(
      makeEvent({
        sourceType: 'GIT',
        eventType: 'GIT_COMMIT_CREATED',
        sourceId: 'b'.repeat(40),
        title: '',
      }),
    );
    expect(emptySubject.headline).toBe('提交「（无标题）」');
    expect(emptySubject.detail).toBe('提交哈希 bbbbbbbb');
  });

  it('renders only the stored title for other non-TASK sources and other Git event types, without Task payload semantics', () => {
    for (const sourceType of ['GITHUB', 'AGENT', 'SYSTEM', 'FUTURE_SOURCE']) {
      const result = describeActivityEvent(
        makeEvent({
          sourceType,
          eventType: 'GIT_COMMIT_CREATED',
          sourceId: 'a'.repeat(40),
          title: 'Fix the parser crash',
          payloadJson: '{"fromStatus":"TODO","toStatus":"DONE","status":"BACKLOG"}',
        }),
      );
      expect(result.headline, sourceType).toBe('Fix the parser crash');
      expect(result.detail, sourceType).toBeNull();
      expect(result.payloadIncomplete, sourceType).toBe(false);
    }
    const otherGitEvent = describeActivityEvent(
      makeEvent({
        sourceType: 'GIT',
        eventType: 'GIT_BRANCH_SWITCHED_FUTURE',
        sourceId: 'a'.repeat(40),
        title: 'Future Git action',
        payloadJson: '{"status":"BACKLOG"}',
      }),
    );
    expect(otherGitEvent).toEqual({
      headline: 'Future Git action',
      detail: null,
      payloadIncomplete: false,
    });
  });

  it('uses a safe stand-in title when the stored title is empty and keeps arbitrary text verbatim', () => {
    expect(describeActivityEvent(makeEvent({ sourceType: 'GIT', title: '' })).headline).toBe('（无标题）');
    const markup = '<script>alert(1)</script> & "quoted"';
    expect(describeActivityEvent(makeEvent({ title: markup })).headline).toBe(`创建 Task「${markup}」`);
  });
});
