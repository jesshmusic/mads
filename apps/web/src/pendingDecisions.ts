/** A pending message has two entry points, the session desk and project Activity.
 * Keep the broker's assignment identity so two questions in one session stay distinct. */
type Target = { conversationId: string; projectId: string; agent: string; seq: number };
type Question = Target & { messageId: string; question: string; at: string };
type Approval = Target & { id: string; runId?: string; path?: string };
export type Decision = Target & {
  assignment: string; action: 'Review' | 'Answer'; runId?: string; description: string; at?: string;
};

export function pendingDecisions(state: { pendingQuestions?: Question[]; pendingApprovals?: Approval[] }): Decision[] {
  return [
    ...(state.pendingApprovals ?? []).map(a => ({
      ...a, assignment: 'as_approval_' + a.id, action: 'Review' as const,
      description: 'requests access to ' + (a.path?.split(/[\\/]/).filter(Boolean).at(-1) || 'a file or folder'),
    })),
    ...(state.pendingQuestions ?? []).map(q => ({
      ...q, assignment: 'as_question_' + q.messageId, action: 'Answer' as const,
      description: q.question ? 'asks “' + q.question + '”' : 'has a question',
    })),
  ];
}

/** A question comes from a completed message. Only the matching access request
 * suspends a live turn. Never infer a blocked turn from the sender alone. */
export function waitingOnRun(decisions: Decision[], runId?: string | null) {
  return !!runId && decisions.some(d => d.action === 'Review' && d.runId === runId);
}

export function decisionCount(n: number) {
  return n + (n === 1 ? ' decision pending' : ' decisions pending');
}
