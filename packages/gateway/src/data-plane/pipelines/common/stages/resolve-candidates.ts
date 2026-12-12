import {
  enumerateModelCandidates,
  type GatewayModelCandidate,
} from '../../../upstreams/resolution.ts';
import type { GatewayServices } from '../space.ts';
import {
  defineStep,
  required,
  service,
  type Err,
  type HttpHeaders,
  type Result,
  type StageScope,
} from '@floway-dev/pipeline';
import type { ModelKind } from '@floway-dev/protocols/common';
import type { OperationError } from '@floway-dev/upstream';

interface ResolveCandidatesOptions<TError> {
  readonly name?: string;
  readonly kind: ModelKind;
  readonly supports?: (candidate: GatewayModelCandidate) => boolean;
  readonly missingModelError: (modelId: string) => Err<OperationError<TError>>;
  readonly unsupportedModelError: (modelId: string) => Err<OperationError<TError>>;
}

const resolveViableCandidates = async <TError>(
  modelId: string,
  sessionKey: string | undefined,
  options: ResolveCandidatesOptions<TError>,
  scope: Pick<StageScope<GatewayServices>, 'services'>,
): Promise<
  | { readonly ok: true; readonly candidates: readonly GatewayModelCandidate[] }
  | { readonly ok: false; readonly response: Err<OperationError<TError>> }
> => {
  scope.services.dump?.requestedModel(modelId);

  const { candidates, sawModel } = await enumerateModelCandidates({
    subject: scope.services.auth.user,
    upstreamIds: scope.services.auth.upstreamIds,
    model: modelId,
    kind: options.kind,
    ...(sessionKey !== undefined ? { sessionKey } : {}),
    repo: scope.services.gatewayRepo,
  });

  const viable = options.supports === undefined
    ? candidates
    : candidates.filter(options.supports);

  if (viable.length === 0) {
    scope.services.dump?.error('gateway');
    return {
      ok: false,
      response: sawModel
        ? options.unsupportedModelError(modelId)
        : options.missingModelError(modelId),
    };
  }

  return { ok: true, candidates: viable };
};

export const createResolveCandidatesStage = <TError>(
  options: ResolveCandidatesOptions<TError>,
) => {
  const stageName = options.name ?? 'gateway:resolve-candidates';

  return defineStep({
    name: stageName,
    services: service<GatewayServices>(),
    request: {
      needs: { modelId: required<string>() },
      consumes: ['modelId'],
      provides: { candidates: required<readonly GatewayModelCandidate[]>() },
    },
    shortCircuit: {
      response: required<Result<never, OperationError<TError>>>(),
    },
    execute: async (req, scope) => {
      const { modelId, ...rest } = req;
      const resolved = await resolveViableCandidates(modelId, undefined, options, scope);
      if (!resolved.ok) return { response: resolved.response };
      return await scope.next({
        ...rest,
        candidates: resolved.candidates,
      });
    },
  });
};

export const createResolveSessionCandidatesStage = <TError, TPayload>(
  options: ResolveCandidatesOptions<TError> & {
    readonly sessionKey: (payload: TPayload, headers: HttpHeaders) => string | undefined;
  },
) => {
  const stageName = options.name ?? 'gateway:resolve-candidates';

  return defineStep({
    name: stageName,
    services: service<GatewayServices>(),
    request: {
      needs: {
        modelId: required<string>(),
        payload: required<TPayload>(),
        'inbound.http.headers': required<HttpHeaders>(),
      },
      consumes: ['modelId'],
      provides: { candidates: required<readonly GatewayModelCandidate[]>() },
    },
    shortCircuit: {
      response: required<Result<never, OperationError<TError>>>(),
    },
    execute: async (req, scope) => {
      const { modelId, ...rest } = req;
      const sessionKey = options.sessionKey(req.payload, req['inbound.http.headers']);
      const resolved = await resolveViableCandidates(modelId, sessionKey, options, scope);
      if (!resolved.ok) return { response: resolved.response };
      return await scope.next({
        ...rest,
        candidates: resolved.candidates,
      });
    },
  });
};
