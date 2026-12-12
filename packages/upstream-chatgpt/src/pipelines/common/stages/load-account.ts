import { isChatGPTAccessTokenUsable } from '../../../access-token.ts';
import { chatgptQuotaExhaustedUntil } from '../../../quota-restriction.ts';
import type { ChatGPTAccountCredential } from '../../../state.ts';
import {
  chatgptSynthetic503,
  readChatGPTActiveAccount,
  type ChatGPTActiveAccount,
} from '../lib/codex-request.ts';
import {
  defineStep,
  required,
  service,
  type Err,
} from '@floway-dev/pipeline';
import type { OpenAIErrorBodyEx } from '@floway-dev/protocols/common';
import {
  abortedError,
  rawError,
  type OperationError,
  type UpstreamServices,
  type UpstreamSnapshot,
} from '@floway-dev/upstream';

const chatgptQuotaExhausted429 = (until: number, now: number): Err<OperationError<never>> => rawError(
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
        type: 'usage_limit_reached',
        message: `The ChatGPT usage limit has been reached until ${new Date(until).toISOString()}.`,
        resets_at: String(Math.ceil(until / 1000)),
      },
    },
  },
);

const unusableAccessOnlyReason = (account: ChatGPTAccountCredential): string | null => {
  if (account.refresh_token !== null) return null;
  if (account.accessToken !== null && isChatGPTAccessTokenUsable(account.accessToken, false)) {
    return null;
  }
  if (account.accessToken !== null && account.accessToken.expiresAt !== null && account.accessToken.expiresAt <= Date.now()) {
    return 'ChatGPT access token has expired and cannot be refreshed; re-import the credential';
  }
  return 'ChatGPT access-only credential has no usable access token; re-import the credential';
};

// Reads fresh credential state once per request and enforces active-state and
// access-only usability gates ahead of payload shaping and OAuth acquisition.
export const chatgptLoadAccountStage = defineStep({
  name: 'chatgpt:load-account',
  services: service<UpstreamServices>(),
  request: {
    needs: {
      upstream: required<UpstreamSnapshot>(),
    },
    provides: {
      'chatgpt.account': required<ChatGPTActiveAccount>(),
    },
  },
  shortCircuit: {
    response: required<Err<OperationError<OpenAIErrorBodyEx>>>(),
  },
  execute: async (req, scope) => {
    if (scope.signal.aborted) {
      return { response: abortedError(scope.signal) };
    }

    const activeAccount = await readChatGPTActiveAccount(scope.services.repo.upstreams, req.upstream);
    const { account } = activeAccount;

    if (account.state !== 'active') {
      return { response: chatgptSynthetic503(`ChatGPT upstream is ${account.state}`) };
    }

    const now = Date.now();
    const exhaustedUntil = chatgptQuotaExhaustedUntil(account, now);
    if (exhaustedUntil !== undefined) {
      return { response: chatgptQuotaExhausted429(exhaustedUntil, now) };
    }

    const accessOnlyFailure = unusableAccessOnlyReason(account);
    if (accessOnlyFailure !== null) {
      return { response: chatgptSynthetic503(accessOnlyFailure) };
    }

    return await scope.next({
      ...req,
      'chatgpt.account': activeAccount,
    });
  },
});
