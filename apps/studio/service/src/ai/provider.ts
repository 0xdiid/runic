// The model behind "Describe it": one call = one assistant turn. `AnthropicProvider` streams a Messages API
// request through the official SDK (`client.beta.messages.stream` + `finalMessage()`), with adaptive thinking
// (it cannot be turned off on Opus 5.5 / Sonnet 5.5; effort is the dial), plain (non-strict:
// tools.ts) tools with `tool_choice: auto` (forced tool choice returns 400 on these models), the server-side refusal fallback
// (`fallbacks: "default"`, beta server-side-fallback-2026-07-01), a cache breakpoint at the end of the
// system prefix and an automatic one at the end of the conversation (repair rounds and refinements re-read
// it). `FakeProvider` (fake.ts) implements the same interface with scripted replies.
//
// eager_input_streaming is left off on purpose: the service never shows partial tool input.

import Anthropic from "@anthropic-ai/sdk";

import type { Effort } from "./config.ts";
import type { TokenUsage } from "./usage.ts";

export type ProviderRequest = {
    model: string;
    effort: Effort;
    maxTokens: number;
    system: Anthropic.Beta.BetaTextBlockParam[];
    tools: Anthropic.Beta.BetaTool[];
    messages: Anthropic.Beta.BetaMessageParam[];
};

export type ProviderReply = {
    id: string;
    /** the model that answered (a fallback may have) */
    model: string;
    content: Anthropic.Beta.BetaContentBlock[];
    stopReason: Anthropic.Beta.BetaStopReason | null;
    usage: TokenUsage;
    /** refusal details when stopReason is "refusal" */
    refusal: string | null;
};

export interface Provider {
    readonly name: "anthropic" | "fake";
    send(req: ProviderRequest, signal?: AbortSignal): Promise<ProviderReply>;
}

export const FALLBACK_BETA = "server-side-fallback-2026-07-01";

export class AnthropicProvider implements Provider {
    readonly name = "anthropic" as const;
    private readonly client: Anthropic;

    constructor(apiKey: string) {
        this.client = new Anthropic({ apiKey, maxRetries: 2, timeout: 10 * 60_000 });
    }

    async send(req: ProviderRequest, signal?: AbortSignal): Promise<ProviderReply> {
        const stream = this.client.beta.messages.stream(
            {
                model: req.model,
                max_tokens: req.maxTokens,
                system: req.system,
                tools: req.tools,
                tool_choice: { type: "auto" },
                messages: req.messages,
                thinking: { type: "adaptive" },
                output_config: { effort: req.effort },
                cache_control: { type: "ephemeral" },
                betas: [FALLBACK_BETA],
                fallbacks: "default",
            },
            { signal },
        );
        const msg = await stream.finalMessage();
        const u = msg.usage;
        return {
            id: msg.id,
            model: msg.model,
            content: msg.content,
            stopReason: msg.stop_reason,
            usage: { input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0 },
            refusal: msg.stop_reason === "refusal" ? (msg.stop_details?.category ?? "declined") : null,
        };
    }
}

/** A friendly message for an SDK error (never the request, never the key); `keyFile` is where the key came from. */
export function describeProviderError(e: unknown, keyFile: string): { code: string; message: string; retryable: boolean } {
    if (e instanceof Anthropic.AuthenticationError) return { code: "auth", message: `The Anthropic key was rejected. Check ${keyFile}.`, retryable: false };
    if (e instanceof Anthropic.PermissionDeniedError) return { code: "auth", message: "The Anthropic key may not use this model.", retryable: false };
    if (e instanceof Anthropic.RateLimitError) return { code: "rate_limit", message: "Claude is busy (rate limited). Try again in a minute.", retryable: true };
    if (e instanceof Anthropic.BadRequestError) return { code: "bad_request", message: `The request was refused: ${e.message.slice(0, 200)}`, retryable: false };
    if (e instanceof Anthropic.APIConnectionError) return { code: "network", message: "Could not reach Claude. Check the connection and try again.", retryable: true };
    if (e instanceof Anthropic.APIError) return { code: "api", message: `Claude returned an error (${e.status ?? "?"}). Try again.`, retryable: true };
    if ((e as Error)?.name === "AbortError" || (e as Error)?.message === "cancelled") return { code: "cancelled", message: "Cancelled.", retryable: false };
    return { code: "internal", message: (e as Error)?.message ?? String(e), retryable: false };
}
