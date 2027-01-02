import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { loadScript, createMockFetch } from './helpers.js';

// ---------------------------------------------------------------------------
// api-client.js — NLQ methods
// ---------------------------------------------------------------------------

describe('ApiClient NLQ', () => {
    beforeEach(() => {
        delete globalThis.window;
        globalThis.window = globalThis;
        loadScript('api-transport.js');
        loadScript('api-client.js');
    });

    describe('checkNlqStatus', () => {
        it('should return enabled status', async () => {
            const mockFetch = createMockFetch({
                '/api/nlq/status': { data: { enabled: true } },
            });
            vi.stubGlobal('fetch', mockFetch);
            const result = await window.apiClient.checkNlqStatus();
            expect(result).toEqual({ enabled: true });
        });

        it('should return disabled on error', async () => {
            const mockFetch = createMockFetch({
                '/api/nlq/status': { status: 500, data: {} },
            });
            vi.stubGlobal('fetch', mockFetch);
            const result = await window.apiClient.checkNlqStatus();
            expect(result).toEqual({ enabled: false });
        });

        it('should return disabled when fetch throws', async () => {
            vi.stubGlobal('fetch', async () => { throw new Error('network error'); });
            const result = await window.apiClient.checkNlqStatus();
            expect(result).toEqual({ enabled: false });
        });
    });

    describe('askNlq', () => {
        it('should POST query and return result', async () => {
            const mockResult = {
                summary: 'Found Miles Davis.',
                entities: [{ id: '123', name: 'Miles Davis', type: 'artist' }],
                tools_used: ['search'],
                cached: false,
            };
            let capturedBody;
            vi.stubGlobal('fetch', async (url, options) => {
                capturedBody = JSON.parse(options.body);
                return { ok: true, json: async () => mockResult };
            });
            const result = await window.apiClient.askNlq('Find Miles Davis');
            expect(result.summary).toBe('Found Miles Davis.');
            expect(capturedBody.query).toBe('Find Miles Davis');
        });

        it('should pass context when provided', async () => {
            let capturedBody;
            vi.stubGlobal('fetch', async (url, options) => {
                capturedBody = JSON.parse(options.body);
                return { ok: true, json: async () => ({ summary: 'ok', entities: [], tools_used: [] }) };
            });
            await window.apiClient.askNlq('Tell me more', {
                current_entity_id: '123',
                current_entity_type: 'artist',
            });
            expect(capturedBody.context.current_entity_id).toBe('123');
        });

        it('should not include context key when context is null', async () => {
            let capturedBody;
            vi.stubGlobal('fetch', async (url, options) => {
                capturedBody = JSON.parse(options.body);
                return { ok: true, json: async () => ({ summary: 'ok', entities: [], tools_used: [] }) };
            });
            await window.apiClient.askNlq('test query', null);
            expect(capturedBody.context).toBeUndefined();
        });

        it('should return null on failure', async () => {
            vi.stubGlobal('fetch', async () => ({ ok: false, status: 503 }));
            const result = await window.apiClient.askNlq('test');
            expect(result).toBeNull();
        });

        it('should return null when fetch throws', async () => {
            vi.stubGlobal('fetch', async () => { throw new Error('network error'); });
            const result = await window.apiClient.askNlq('test');
            expect(result).toBeNull();
        });
    });

    describe('askNlqStream', () => {
        it('should call onError with status when response is not ok', async () => {
            vi.stubGlobal('fetch', async () => ({ ok: false, status: 503 }));
            const onError = vi.fn();
            window.apiClient.askNlqStream('test', null, vi.fn(), vi.fn(), onError);
            // Wait for async fetch to complete
            await new Promise(resolve => setTimeout(resolve, 10));
            expect(onError).toHaveBeenCalledTimes(1);
            expect(onError.mock.calls[0][0]).toMatchObject({ name: 'ApiError', status: 503, retryAfter: null });
        });

        describe('refusals', () => {
            const ask = async (response, auth) => {
                window.authManager = auth;
                let sent;
                vi.stubGlobal('fetch', async (_url, options) => {
                    sent = options.headers;
                    return { ok: false, headers: new Headers(response.headers), json: async () => response.body, status: response.status };
                });
                const onError = vi.fn();
                window.apiClient.askNlqStream('test', null, vi.fn(), vi.fn(), onError);
                await new Promise(resolve => setTimeout(resolve, 10));
                expect(onError).toHaveBeenCalledTimes(1);
                return { err: onError.mock.calls[0][0], sent, onError };
            };
            const session = (token) => ({
                isLoggedIn: () => Boolean(token), getToken: () => token, clear: vi.fn(), notify: vi.fn(),
            });
            const refused401 = {
                status: 401, headers: { 'WWW-Authenticate': 'Bearer', 'Retry-After': '60' }, body: { error: 'Log in to ask a new question' },
            };
            afterEach(() => { delete window.authManager; });

            it('sends the token of a signed-in visitor, and none for an anonymous one', async () => {
                expect((await ask(refused401, session('tok'))).sent.Authorization).toBe('Bearer tok');
                expect((await ask(refused401, session(null))).sent).not.toHaveProperty('Authorization');
            });

            it('reports a 401 before it ends the stale session', async () => {
                const auth = session('tok');
                const { err, onError } = await ask(refused401, auth);
                expect(err).toMatchObject({ status: 401, retryAfter: null });
                expect(auth.clear).toHaveBeenCalledTimes(1);
                expect(auth.notify).toHaveBeenCalledTimes(1);
                expect(onError.mock.invocationCallOrder[0]).toBeLessThan(auth.clear.mock.invocationCallOrder[0]);
            });

            it('carries the text and the wait of a 429, and keeps the session', async () => {
                const auth = session('tok');
                const { err } = await ask({ status: 429, headers: { 'Retry-After': '7200' }, body: { error: 'which limit' } }, auth);
                expect(err).toMatchObject({ status: 429, message: 'which limit', retryAfter: 7200 });
                expect(auth.clear).not.toHaveBeenCalled();
            });

            it('invents no wait when a 429 gives none it can read', async () => {
                for (const headers of [{}, { 'Retry-After': '0' }, { 'Retry-After': 'soon' }]) {
                    expect((await ask({ status: 429, headers, body: null }, session(null))).err.retryAfter).toBeNull();
                }
            });
        });

        it('should call onError when fetch throws', async () => {
            const networkErr = new Error('network error');
            vi.stubGlobal('fetch', async () => { throw networkErr; });
            const onError = vi.fn();
            window.apiClient.askNlqStream('test', null, vi.fn(), vi.fn(), onError);
            await new Promise(resolve => setTimeout(resolve, 10));
            expect(onError).toHaveBeenCalledWith(networkErr);
        });

        it('should POST to /api/nlq/query with Accept: text/event-stream', async () => {
            let capturedUrl;
            let capturedOptions;
            // Minimal streaming response: immediate done
            const readerMock = {
                read: vi.fn().mockResolvedValue({ done: true, value: undefined }),
            };
            vi.stubGlobal('fetch', async (url, options) => {
                capturedUrl = url;
                capturedOptions = options;
                return {
                    ok: true,
                    body: { getReader: () => readerMock },
                };
            });
            window.apiClient.askNlqStream('Who is Miles Davis?', null, vi.fn(), vi.fn(), vi.fn());
            await new Promise(resolve => setTimeout(resolve, 10));
            expect(capturedUrl).toBe('/api/nlq/query');
            expect(capturedOptions.headers['Accept']).toBe('text/event-stream');
            expect(JSON.parse(capturedOptions.body).query).toBe('Who is Miles Davis?');
        });

        it('should pass context in POST body when provided', async () => {
            let capturedBody;
            const readerMock = {
                read: vi.fn().mockResolvedValue({ done: true, value: undefined }),
            };
            vi.stubGlobal('fetch', async (url, options) => {
                capturedBody = JSON.parse(options.body);
                return { ok: true, body: { getReader: () => readerMock } };
            });
            window.apiClient.askNlqStream(
                'Tell me more',
                { current_entity_id: 'abc', current_entity_type: 'artist' },
                vi.fn(), vi.fn(), vi.fn(),
            );
            await new Promise(resolve => setTimeout(resolve, 10));
            expect(capturedBody.context.current_entity_id).toBe('abc');
        });

        it('should call onStatus for status SSE events', async () => {
            const sseChunk = 'event: status\ndata: {"step":"searching","message":"Looking..."}\n\n';
            const encoder = new TextEncoder();
            const encoded = encoder.encode(sseChunk);
            let callCount = 0;
            const readerMock = {
                read: vi.fn().mockImplementation(() => {
                    callCount++;
                    if (callCount === 1) return Promise.resolve({ done: false, value: encoded });
                    return Promise.resolve({ done: true, value: undefined });
                }),
            };
            vi.stubGlobal('fetch', async () => ({
                ok: true,
                body: { getReader: () => readerMock },
            }));
            const onStatus = vi.fn();
            window.apiClient.askNlqStream('test', null, onStatus, vi.fn(), vi.fn());
            await new Promise(resolve => setTimeout(resolve, 30));
            expect(onStatus).toHaveBeenCalledWith({ step: 'searching', message: 'Looking...' });
        });

        it('should call onResult for result SSE events', async () => {
            const resultData = { summary: 'Found it.', entities: [], tools_used: ['search'] };
            const sseChunk = `event: result\ndata: ${JSON.stringify(resultData)}\n\n`;
            const encoder = new TextEncoder();
            const encoded = encoder.encode(sseChunk);
            let callCount = 0;
            const readerMock = {
                read: vi.fn().mockImplementation(() => {
                    callCount++;
                    if (callCount === 1) return Promise.resolve({ done: false, value: encoded });
                    return Promise.resolve({ done: true, value: undefined });
                }),
            };
            vi.stubGlobal('fetch', async () => ({
                ok: true,
                body: { getReader: () => readerMock },
            }));
            const onResult = vi.fn();
            window.apiClient.askNlqStream('test', null, vi.fn(), onResult, vi.fn());
            await new Promise(resolve => setTimeout(resolve, 30));
            expect(onResult).toHaveBeenCalledWith(resultData);
        });

        it('should handle malformed JSON in SSE data lines gracefully', async () => {
            const sseChunk = 'event: result\ndata: {not valid json}\n\n';
            const encoder = new TextEncoder();
            const encoded = encoder.encode(sseChunk);
            let callCount = 0;
            const readerMock = {
                read: vi.fn().mockImplementation(() => {
                    callCount++;
                    if (callCount === 1) return Promise.resolve({ done: false, value: encoded });
                    return Promise.resolve({ done: true, value: undefined });
                }),
            };
            vi.stubGlobal('fetch', async () => ({
                ok: true,
                body: { getReader: () => readerMock },
            }));
            const onResult = vi.fn();
            const onError = vi.fn();
            // Should not throw — parse errors are silently ignored
            expect(() => {
                window.apiClient.askNlqStream('test', null, vi.fn(), onResult, onError);
            }).not.toThrow();
            await new Promise(resolve => setTimeout(resolve, 30));
            expect(onResult).not.toHaveBeenCalled();
            // ...but the caller must not be stranded either: an unusable result
            // frame ends the stream with no result, which now settles as an
            // error rather than leaving the pill spinning (migration-regression-ebgz).
            expect(onError).toHaveBeenCalledTimes(1);
            expect(onError.mock.calls[0][0].message).toBe('stream closed without a result');
        });
    });
});
