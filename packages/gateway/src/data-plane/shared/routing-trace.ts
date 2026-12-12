import type { DumpAccumulator } from '../../dump/accumulator.ts';
import type { DumpRouting } from '../../dump/types.ts';
import type { GatewayModelCandidate } from '../upstreams/resolution.ts';

const MAX_TRACED_CANDIDATES = 20;

export type RoutingAttemptOutcome = DumpRouting['attempts'][number]['outcome'];

export interface RoutingTraceContext {
  readonly apiKeyId: string;
  readonly dump: Pick<DumpAccumulator, 'recordRouting'> | null;
}

export class RoutingTrace {
  private readonly candidates: DumpRouting['candidates'];
  private readonly attempts: DumpRouting['attempts'] = [];

  constructor(
    candidates: readonly GatewayModelCandidate[],
    private readonly ctx: RoutingTraceContext,
  ) {
    this.candidates = candidates.slice(0, MAX_TRACED_CANDIDATES).map(candidate => ({
      upstreamId: candidate.upstream.id,
      upstreamName: candidate.upstream.name ?? candidate.upstream.id,
      ...(candidate.cluster !== undefined ? { cluster: { id: candidate.cluster.id, name: candidate.cluster.name } } : {}),
      modelId: candidate.model.id,
    }));
  }

  record(
    candidate: GatewayModelCandidate,
    outcome: RoutingAttemptOutcome,
    status: number | undefined,
    startedAt: number,
    dialed: boolean,
  ): void {
    this.attempts.push({
      upstreamId: candidate.upstream.id,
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
