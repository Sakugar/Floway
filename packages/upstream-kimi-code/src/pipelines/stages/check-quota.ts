import { kimiCodeQuotaExhaustedUntil } from '../../quota-restriction.ts';
import { readKimiCodeUpstreamState } from '../../state.ts';
import {
  defineStep,
  required,
  service,
  type Err,
} from '@floway-dev/pipeline';
import {
  abortedError,
  rawError,
  type OperationError,
  type UpstreamServices,
  type UpstreamSnapshot,
} from '@floway-dev/upstream';

const kimiCodeQuotaExhausted429 = (until: number, now: number): Err<OperationError<never>> => rawError(
  {
    status: 429,
    headers: [
      ['content-type', 'application/json'],
      ['retry-after', String(Math.max(1, Math.ceil((until - now) / 1000)))],
    ],
  },
  {
    kind: 'json',
    value: {
      error: {
        type: 'kimi_code_quota_exhausted',
        message: `This Kimi Code account has used its allowance until ${new Date(until).toISOString()}.`,
      },
    },
  },
);

export const kimiCodeCheckQuotaStage = defineStep({
  name: 'kimi-code:check-quota',
  services: service<UpstreamServices>(),
  request: {
    needs: {
      upstream: required<UpstreamSnapshot>(),
    },
  },
  shortCircuit: {
    response: required<Err<OperationError<never>>>(),
  },
  execute: async (req, scope) => {
    if (scope.signal.aborted) {
      return { response: abortedError(scope.signal) };
    }

    const fresh = await scope.services.repo.upstreams.getById(req.upstream.id);
    if (fresh !== null) {
      const now = Date.now();
      const exhaustedUntil = kimiCodeQuotaExhaustedUntil(
        readKimiCodeUpstreamState(fresh.state),
        now,
      );
      if (exhaustedUntil !== undefined) {
        return { response: kimiCodeQuotaExhausted429(exhaustedUntil, now) };
      }
    }

    return await scope.next(req);
  },
});
