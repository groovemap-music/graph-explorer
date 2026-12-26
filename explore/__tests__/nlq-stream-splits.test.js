/**
 * A fetch reader may split a stream at any byte: inside an event name, inside a data
 * line, between the two newlines of a frame terminator, or inside a multi-byte UTF-8
 * character. The reader in api-client.js must deliver the same frames wherever it splits.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

import '../static/js/api-transport.js';
import '../static/js/api-client.js';

const ACTIONS = [{ type: 'seed_graph', name: 'Björk 音楽 🎶' }];
const SUMMARY = 'Café Tacvba — 音楽 🎶';
const STREAM = new TextEncoder().encode(
    `event: actions\ndata: ${JSON.stringify({ actions: ACTIONS })}\n\n` +
        `event: progress\ndata: {}\n\n` +
        `event: result\ndata: ${JSON.stringify({ summary: SUMMARY, actions: ACTIONS })}\n\n`,
);

function stubBytes(chunks) {
    let index = 0;
    vi.stubGlobal('fetch', async () => ({
        ok: true,
        body: {
            getReader: () => ({
                read: () =>
                    Promise.resolve(
                        index < chunks.length ? { done: false, value: chunks[index++] } : { done: true, value: undefined },
                    ),
            }),
        },
    }));
}

async function run(chunks) {
    stubBytes(chunks);
    const onActions = vi.fn();
    const onResult = vi.fn();
    const onError = vi.fn();
    window.apiClient.askNlqStream('q', null, vi.fn(), onResult, onError, onActions);
    for (let i = 0; i < 500 && !onResult.mock.calls.length && !onError.mock.calls.length; i++) {
        await new Promise(r => setTimeout(r, 0));
    }
    return { onActions, onResult, onError };
}

describe('askNlqStream reader splits', () => {
    beforeEach(() => {
        vi.unstubAllGlobals();
    });

    it('delivers the same frames for a split at every byte offset', async () => {
        for (let at = 1; at < STREAM.length; at++) {
            const { onActions, onResult, onError } = await run([STREAM.slice(0, at), STREAM.slice(at)]);
            expect(onActions, `split at ${at}`).toHaveBeenCalledTimes(1);
            expect(onActions.mock.calls[0][0], `split at ${at}`).toEqual(ACTIONS);
            expect(onResult.mock.calls[0]?.[0].summary, `split at ${at}`).toBe(SUMMARY);
            expect(onError, `split at ${at}`).not.toHaveBeenCalled();
        }
    });

    it('delivers the frames when every byte arrives alone', async () => {
        const bytes = Array.from(STREAM, b => new Uint8Array([b]));
        const { onActions, onResult } = await run(bytes);
        expect(onActions.mock.calls[0][0]).toEqual(ACTIONS);
        expect(onResult.mock.calls[0][0].summary).toBe(SUMMARY);
    });
});
