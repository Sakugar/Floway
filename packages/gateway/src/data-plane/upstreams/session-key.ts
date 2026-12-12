import { getHeader, type HttpHeaders } from '@floway-dev/pipeline';

const nonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
};

type HeaderSource = Headers | HttpHeaders | undefined;

const firstHeader = (headers: HeaderSource, names: readonly string[]): string | undefined => {
  if (headers === undefined) return undefined;
  for (const name of names) {
    const raw = headers instanceof Headers ? headers.get(name) : getHeader(headers, name);
    const value = nonEmptyString(raw);
    if (value !== undefined) return value;
  }
  return undefined;
};

const RESPONSES_SESSION_HEADERS = [
  'session_id',
  'session-id',
  'conversation_id',
  'conversation-id',
  'x-session-id',
  'x-conversation-id',
] as const;

const ANTHROPIC_SESSION_HEADERS = [
  'session_id',
  'session-id',
  'x-session-id',
  'claude-code-session-id',
  'x-claude-code-session-id',
] as const;

export const extractResponsesSessionKey = (
  payload: { readonly prompt_cache_key?: unknown },
  headers?: HeaderSource,
): string | undefined =>
  nonEmptyString(payload.prompt_cache_key) ?? firstHeader(headers, RESPONSES_SESSION_HEADERS);

export const extractChatCompletionsSessionKey = (
  payload: { readonly prompt_cache_key?: unknown; readonly user?: unknown },
): string | undefined =>
  nonEmptyString(payload.prompt_cache_key) ?? nonEmptyString(payload.user);

export const extractAnthropicMessagesSessionKey = (
  payload: { readonly metadata?: { readonly user_id?: unknown } | null },
  headers?: HeaderSource,
): string | undefined =>
  nonEmptyString(payload.metadata?.user_id) ?? firstHeader(headers, ANTHROPIC_SESSION_HEADERS);
