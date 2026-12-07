import type { GatewayCtx } from './gateway-ctx.ts';
import type { DumpRouting } from '../../dump/types.ts';
import type { ModelCandidate } from '@floway-dev/upstream';

const MAX_TRACED_CANDIDATES = 20;

export type RoutingAttemptOutcome = DumpRouting['attempts'][number]['outcome'];

export class RoutingTrace {
  private readonly candidates: DumpRouting['candidates'];
  private readonly attempts: DumpRouting['attempts'] = [];

  constructor(
    candidates: readonly ModelCandidate[],
    private readonly ctx: GatewayCtx,
  ) {
    this.candidates = candidates.slice(0, MAX_TRACED_CANDIDATES).map(candidate => ({
      upstreamId: candidate.upstream.upstreamId,
      upstreamName: candidate.upstream.name,
      ...(candidate.cluster !== undefined ? { cluster: { id: candidate.cluster.id, name: candidate.cluster.name } } : {}),
      modelId: candidate.model.id,
    }));
  }

  record(
    candidate: ModelCandidate,
    outcome: RoutingAttemptOutcome,
    status: number | undefined,
    startedAt: number,
    dialed: boolean,
  ): void {
    this.attempts.push({
      upstreamId: candidate.upstream.upstreamId,
      modelId: candidate.model.id,
      outcome,
      ...(status !== undefined ? { status } : {}),
      local: !dialed,
      durationMs: Math.round(performance.now() - startedAt),
    });
  }

  finish(): void {
    if (this.attempts.length === 1 && this.attempts[0]!.outcome === 'ok' && !this.attempts[0]!.local) {
      return;
    }
    this.ctx.dump?.recordRouting({ candidates: this.candidates, attempts: this.attempts });
    const lastAttempt = this.attempts.at(-1);
    console.log(JSON.stringify({
      floway: 'routing',
      at: new Date().toISOString(),
      model: this.candidates[0]?.modelId ?? null,
      keyId: this.ctx.apiKeyId,
      status: lastAttempt?.status ?? null,
      attempts: this.attempts.map(attempt => ({
        upstream: attempt.upstreamId,
        model: attempt.modelId,
        outcome: attempt.outcome,
        ...(attempt.status !== undefined ? { status: attempt.status } : {}),
        ...(attempt.local ? { local: true } : {}),
        ms: attempt.durationMs,
      })),
    }));
  }
}
