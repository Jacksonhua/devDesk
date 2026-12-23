import { describe, expect, it } from 'vitest';

import type { ActivityEvent } from '../api';
import { describeActivityEvent } from '../pages/activityFormat';
import {
  activityTimeSourceLabel,
  describeActivityChange,
  getActivityVisual,
} from './activityPresentation';

function agentEvent(overrides: Partial<ActivityEvent> = {}): ActivityEvent {
  return {
    id: 'event-agent',
    projectId: null,
    sourceType: 'AGENT',
    sourceId: 'session-internal',
    eventType: 'AGENT_SESSION_COMPLETED',
    title: 'Agent 会话已完成',
    description: 'session 从 ACTIVE 变为 COMPLETED。',
    payloadJson:
      '{"fromStatus":"ACTIVE","toStatus":"COMPLETED","nativeStatus":"task_complete"}',
    occurredAt: 1_798_016_403_000,
    collectedAt: 1_798_016_410_000,
    timeSource: 'codex_turn_completed_at',
    isBackfilled: false,
    dedupeKey: 'agent_session:session-internal:turn:task_complete:ACTIVE>COMPLETED',
    ...overrides,
  };
}

describe('0019 Agent status Activity presentation', () => {
  it('labels all trusted transition events while leaving unknown AGENT events generic', () => {
    expect(getActivityVisual(agentEvent({ eventType: 'AGENT_SESSION_STARTED' }))).toEqual({
      kindLabel: 'Agent · 会话开始',
      icon: 'circle-dot',
      tone: 'indigo',
    });
    expect(getActivityVisual(agentEvent())).toEqual({
      kindLabel: 'Agent · 会话完成',
      icon: 'check-circle',
      tone: 'sage',
    });
    expect(getActivityVisual(agentEvent({ eventType: 'AGENT_SESSION_FAILED' }))).toEqual({
      kindLabel: 'Agent · 会话失败',
      icon: 'circle-x',
      tone: 'neutral',
    });
    expect(
      getActivityVisual(agentEvent({ eventType: 'AGENT_SESSION_INTERRUPTED' })),
    ).toEqual({
      kindLabel: 'Agent · 会话中断（状态未知）',
      icon: 'circle-help',
      tone: 'neutral',
    });
    expect(getActivityVisual(agentEvent({ eventType: 'AGENT_FUTURE' }))).toEqual({
      kindLabel: 'Agent',
      icon: 'bot',
      tone: 'neutral',
    });
  });

  it('shows the evidence-backed status change and its source time label', () => {
    const event = agentEvent();
    const description = describeActivityEvent(event);
    expect(description.headline).toBe('Agent 会话已完成');
    expect(description.detail).toBe('ACTIVE · 运行中 → COMPLETED · 已完成');
    expect(description.payloadIncomplete).toBe(false);
    expect(describeActivityChange(event, description)).toBe(
      'ACTIVE · 运行中 → COMPLETED · 已完成',
    );
    expect(activityTimeSourceLabel('codex_turn_completed_at')).toBe('Codex 回合结束时间');
    expect(activityTimeSourceLabel('codex_turn_started_at')).toBe('Codex 回合开始时间');
    expect(activityTimeSourceLabel('opencode_time_busy')).toBe('OpenCode 忙碌开始时间');
    expect(activityTimeSourceLabel('opencode_time_idle')).toBe('OpenCode 空闲时间');
    const incomplete = agentEvent({ payloadJson: '{broken' });
    expect(describeActivityEvent(incomplete).payloadIncomplete).toBe(true);
    expect(describeActivityEvent(incomplete).detail).toBe('状态转换数据不完整。');
  });
});
