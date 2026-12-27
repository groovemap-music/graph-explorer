import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { loadScript, createMockFetch } from './helpers.js';

describe('ApiClient', () => {
    beforeEach(() => {
        // Reset the global instance before each test
        delete globalThis.window;
        globalThis.window = globalThis;
        loadScript('api-transport.js');
        loadScript('api-client.js');
    });

    describe('autocomplete', () => {
        it('should build correct URL params and return results', async () => {
            const mockFetch = createMockFetch({
                '/api/autocomplete': {
                    data: { results: [{ name: 'Radiohead', type: 'artist' }] },
                },
            });
            vi.stubGlobal('fetch', mockFetch);

            const results = await window.apiClient.autocomplete('radio', 'artist', 5);
            expect(results).toEqual([{ name: 'Radiohead', type: 'artist' }]);
        });

        it('rejects with the status on an HTTP error, so a failure is not read as "no matches"', async () => {
            const mockFetch = createMockFetch({
                '/api/autocomplete': { status: 502, data: { error: 'upstream unavailable' } },
            });
            vi.stubGlobal('fetch', mockFetch);

            const failure = window.apiClient.autocomplete('test', 'artist');
            await expect(failure).rejects.toBeInstanceOf(window.ApiError);
            await expect(failure).rejects.toMatchObject({ status: 502 });
        });

        it('should return empty array when results field is missing', async () => {
            const mockFetch = createMockFetch({
                '/api/autocomplete': { data: {} },
            });
            vi.stubGlobal('fetch', mockFetch);

            const results = await window.apiClient.autocomplete('test', 'artist');
            expect(results).toEqual([]);
        });
    });

    describe('getStrata', () => {
        it('asks for the overview with the budget, and sends the token for collector state', async () => {
            const calls = [];
            vi.stubGlobal('fetch', async (url, options) => {
                calls.push({ url, options });
                return { ok: true, status: 200, json: async () => ({ planes: [] }) };
            });

            const result = await window.apiClient.getStrata('9001', { budget: '3/12/16' }, 'jwt');
            expect(calls[0].url).toBe('/api/explore/strata?artist_id=9001&budget=3%2F12%2F16');
            expect(calls[0].options.headers.Authorization).toBe('Bearer jwt');
            expect(result).toEqual({ ok: true, status: 200, body: { planes: [] } });

            await window.apiClient.getStrata('9001', { focus: 'ra:m:5', page: 2 });
            expect(calls[1].url).toBe('/api/explore/strata?artist_id=9001&focus=ra%3Am%3A5&page=2');
            expect(calls[1].options.headers).toEqual({});
        });

        it('returns the 422 and 504 bodies so the view can say why', async () => {
            const body = { error: 'too large', releases: 1356055, max_releases: 134051 };
            vi.stubGlobal('fetch', async () => ({ ok: false, status: 422, json: async () => body }));
            expect(await window.apiClient.getStrata('1')).toEqual({ ok: false, status: 422, body });
            vi.stubGlobal('fetch', async () => ({ ok: false, status: 504, json: async () => { throw new Error('not json'); } }));
            expect(await window.apiClient.getStrata('1')).toEqual({ ok: false, status: 504, body: null });
        });
    });

    describe('createObservation', () => {
        it('has no way to scan the collection for a copy: the route names the copy on the release', () => {
            expect(window.apiClient.findOwnedCopy).toBeUndefined();
        });

        it('posts an observation about a copy', async () => {
            let captured;
            vi.stubGlobal('fetch', async (url, options) => {
                captured = { url, options };
                return { ok: true, status: 201, json: async () => ({ id: 'o1' }) };
            });

            const result = await window.apiClient.createObservation('jwt', 'copy/1', { kind: 'grading', value: 'VG+', source: 'user' });
            expect(captured.url).toBe('/api/user/copies/copy%2F1/observations');
            expect(captured.options.method).toBe('POST');
            expect(captured.options.headers.Authorization).toBe('Bearer jwt');
            expect(JSON.parse(captured.options.body)).toEqual({ kind: 'grading', value: 'VG+', source: 'user' });
            expect(result).toEqual({ ok: true, status: 201, body: { id: 'o1' } });
            expect(await window.apiClient.createObservation(null, 'c', {})).toEqual({ ok: false, status: 0, body: null });
        });
    });

    describe('Missing and owned-copy reads', () => {
        it('posts only the provider target and bounded limit, retaining incomplete preview evidence', async () => {
            const preview = {
                preview: { denominator_complete: false, completion_fraction: null, missing: [{ item_id: 'native-1' }] },
                sources: { catalog: { truncated: true }, aliases: { version: null }, ownership: { status: 'partial' } },
            };
            let captured;
            vi.stubGlobal('fetch', async (url, options) => {
                captured = { url, options };
                return { ok: true, status: 200, json: async () => preview };
            });

            const result = await window.apiClient.previewMissing('jwt', 'artist', 9);
            expect(captured.url).toBe('/api/user/missing/preview');
            expect(captured.options.method).toBe('POST');
            expect(captured.options.headers.Authorization).toBe('Bearer jwt');
            expect(JSON.parse(captured.options.body)).toEqual({ target_kind: 'artist', target_id: '9', limit: 100 });
            expect(result).toEqual({ ok: true, status: 200, body: preview });
            expect(result.body.preview.denominator_complete).toBe(false);
            expect(await window.apiClient.previewMissing(null, 'artist', 9)).toEqual({ ok: false, status: 0, body: null });
        });

        it('preserves authenticated unavailable/error responses instead of returning an empty result', async () => {
            const error = { error: 'preview unavailable' };
            vi.stubGlobal('fetch', async () => ({ ok: false, status: 503, json: async () => error }));
            expect(await window.apiClient.previewMissing('jwt', 'label', '27', 1)).toEqual({ ok: false, status: 503, body: error });
            vi.stubGlobal('fetch', async () => ({ ok: false, status: 401, json: async () => ({ error: 'unauthorized' }) }));
            expect(await window.apiClient.previewMissing('expired', 'artist', '9')).toMatchObject({ ok: false, status: 401 });
        });

        it('lists bounded copies by native item id and reads observations by selected copy id', async () => {
            const calls = [];
            const copies = { item_id: 'native/item', copies: [{ id: 'copy/1' }], truncated: true };
            const observations = { observations: [{ id: 'obs-1' }] };
            vi.stubGlobal('fetch', async (url, options) => {
                calls.push({ url, options });
                return { ok: true, status: 200, json: async () => calls.length === 1 ? copies : observations };
            });

            const copyResult = await window.apiClient.getOwnedCopies('jwt', 'native/item');
            const observationResult = await window.apiClient.getCopyObservations('jwt', 'copy/1');
            expect(calls[0].url).toBe('/api/user/items/native%2Fitem/copies?limit=50');
            expect(calls[0].options.headers.Authorization).toBe('Bearer jwt');
            expect(calls[0].options.method).toBeUndefined();
            expect(copyResult).toEqual({ ok: true, status: 200, body: copies });
            expect(copyResult.body.truncated).toBe(true);
            expect(calls[1].url).toBe('/api/user/copies/copy%2F1/observations');
            expect(calls[1].options.headers.Authorization).toBe('Bearer jwt');
            expect(observationResult).toEqual({ ok: true, status: 200, body: observations });
            expect(await window.apiClient.getOwnedCopies(null, 'native')).toEqual({ ok: false, status: 0, body: null });
            expect(await window.apiClient.getCopyObservations('jwt', null)).toEqual({ ok: false, status: 0, body: null });
        });

        it('keeps query parameters within the published copies contract and retains malformed error bodies as null', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async url => {
                capturedUrl = url;
                return { ok: false, status: 404, json: async () => { throw new Error('not json'); } };
            });
            expect(await window.apiClient.getOwnedCopies('jwt', 'native-1', 100)).toEqual({ ok: false, status: 404, body: null });
            expect(capturedUrl).toBe('/api/user/items/native-1/copies?limit=100');
            expect([...new URLSearchParams(capturedUrl.split('?')[1]).keys()]).toEqual(['limit']);
        });

        it('preserves the producer validation response for an out-of-range copy limit', async () => {
            const error = { error: 'limit must be between 1 and 100' };
            vi.stubGlobal('fetch', async () => ({ ok: false, status: 422, json: async () => error }));
            expect(await window.apiClient.getOwnedCopies('jwt', 'native-1', 101)).toEqual({ ok: false, status: 422, body: error });
        });
    });

    describe('explore', () => {
        it('should return explore data on success', async () => {
            const exploreData = { center: { id: 'Radiohead', type: 'artist' }, categories: [] };
            const mockFetch = createMockFetch({
                '/api/explore': { data: exploreData },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.explore('Radiohead', 'artist');
            expect(result).toEqual(exploreData);
        });

        it('resolves a 404 to a failure result carrying the status', async () => {
            const mockFetch = createMockFetch({
                '/api/explore': { status: 404, data: { error: 'Artist not found' } },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.explore('Radiohed', 'artist');
            expect(result).toEqual({ failed: true, status: 404 });
        });

        it('resolves a 5xx to a failure result carrying the status', async () => {
            const mockFetch = createMockFetch({
                '/api/explore': { status: 502 },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.explore('Radiohead', 'artist');
            expect(result).toEqual({ failed: true, status: 502 });
        });
    });

    describe('expand', () => {
        it('should include beforeYear param when provided', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async (url) => {
                capturedUrl = url;
                return { ok: true, json: async () => ({ children: [], total: 0 }) };
            });

            await window.apiClient.expand('Radiohead', 'artist', 'releases', 50, 0, 1995);
            expect(capturedUrl).toContain('before_year=1995');
        });

        it('should omit beforeYear param when null', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async (url) => {
                capturedUrl = url;
                return { ok: true, json: async () => ({ children: [], total: 0 }) };
            });

            await window.apiClient.expand('Radiohead', 'artist', 'releases', 50, 0, null);
            expect(capturedUrl).not.toContain('before_year');
        });

        it('should return fallback object on HTTP error', async () => {
            const mockFetch = createMockFetch({
                '/api/expand': { status: 500 },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.expand('Radiohead', 'artist', 'releases');
            expect(result).toEqual({ children: [], total: 0, offset: 0, limit: 50, has_more: false });
        });
    });

    describe('getNodeDetails', () => {
        it('should URL-encode the node ID', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async (url) => {
                capturedUrl = url;
                return { ok: true, json: async () => ({ name: 'A/B' }) };
            });

            await window.apiClient.getNodeDetails('A/B', 'artist');
            expect(capturedUrl).toContain('/api/node/A%2FB');
        });
    });

    describe('findPath', () => {
        it('should return notFound object on 404', async () => {
            const mockFetch = createMockFetch({
                '/api/path': { status: 404, data: { error: 'Entity not found' } },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.findPath('A', 'artist', 'B', 'artist');
            expect(result).toEqual({ notFound: true, error: 'Entity not found' });
        });

        it('should return null on server error', async () => {
            const mockFetch = createMockFetch({
                '/api/path': { status: 500 },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.findPath('A', 'artist', 'B', 'artist');
            expect(result).toBeNull();
        });
    });

    describe('search', () => {
        it('should include type and genre filters in params', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async (url) => {
                capturedUrl = url;
                return { ok: true, json: async () => ({ results: [], total: 0 }) };
            });

            await window.apiClient.search('test', ['artist', 'label'], ['Rock'], 1990, 2000, 20, 0);
            expect(capturedUrl).toContain('types=artist%2Clabel');
            expect(capturedUrl).toContain('genres=Rock');
            expect(capturedUrl).toContain('year_min=1990');
            expect(capturedUrl).toContain('year_max=2000');
        });

        it('should repeat the media param once per selected family', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async (url) => {
                capturedUrl = url;
                return { ok: true, json: async () => ({ results: [], total: 0 }) };
            });

            await window.apiClient.search('test', [], [], null, null, 20, 0, ['vinyl', 'tape']);
            expect(capturedUrl).toContain('media=vinyl');
            expect(capturedUrl).toContain('media=tape');
        });

        it('should repeat the country param once per selected country', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async (url) => {
                capturedUrl = url;
                return { ok: true, json: async () => ({ results: [], total: 0 }) };
            });

            await window.apiClient.search('test', [], [], null, null, 20, 0, [], ['UK', 'Germany']);
            expect(capturedUrl).toContain('country=UK');
            expect(capturedUrl).toContain('country=Germany');
        });

        it('should send a country exactly as the catalog stores it', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async (url) => {
                capturedUrl = url;
                return { ok: true, json: async () => ({ results: [], total: 0 }) };
            });

            await window.apiClient.search('test', [], [], null, null, 20, 0, [], ['US & Canada']);
            expect(capturedUrl).toContain('country=US+%26+Canada');
        });

        it('should omit optional params when not provided', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async (url) => {
                capturedUrl = url;
                return { ok: true, json: async () => ({ results: [], total: 0 }) };
            });

            await window.apiClient.search('test');
            expect(capturedUrl).not.toContain('types=');
            expect(capturedUrl).not.toContain('genres=');
            expect(capturedUrl).not.toContain('year_min');
            expect(capturedUrl).not.toContain('year_max');
            expect(capturedUrl).not.toContain('media=');
            expect(capturedUrl).not.toContain('country=');
        });
    });

    describe('lookup', () => {
        // The signed-in case below installs a session; every other suite in this
        // file runs against a window with none, and `window` is `globalThis`
        // here, so leaving one behind would change what an unrelated test sees.
        afterEach(() => {
            delete window.authManager;
        });

        const RESOLVED = {
            provider: 'barcode',
            value: '5 012394 144777',
            normalized: '5012394144777',
            gm_id: 'gm:release:249504',
            releases: [{ id: '249504', source: 'discogs', title: 'Never Gonna Give You Up', artist: 'Rick Astley', year: 1987, media_families: ['vinyl'] }],
        };

        it('should address the provider and value as path segments', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async (url) => {
                capturedUrl = url;
                return { ok: true, status: 200, json: async () => RESOLVED };
            });

            const result = await window.apiClient.lookup('barcode', '5 012394 144777');

            expect(capturedUrl).toBe('/api/lookup/barcode/5%20012394%20144777');
            expect(result).toEqual(RESOLVED);
        });

        it('should encode a slash in a matrix inscription', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async (url) => {
                capturedUrl = url;
                return { ok: true, status: 200, json: async () => RESOLVED };
            });

            await window.apiClient.lookup('matrix', 'A/B-1');

            expect(capturedUrl).toBe('/api/lookup/matrix/A%2FB-1');
        });

        it('should send no Authorization header', async () => {
            let capturedOptions = 'untouched';
            vi.stubGlobal('fetch', async (_url, options) => {
                capturedOptions = options;
                return { ok: true, status: 200, json: async () => RESOLVED };
            });
            window.authManager = { getToken: () => 'a-token', isLoggedIn: () => true };

            await window.apiClient.lookup('barcode', '5012394144777');

            expect(capturedOptions).toBeUndefined();
        });

        it('should report a miss as an answer rather than an error', async () => {
            vi.stubGlobal('fetch', async () => ({ ok: false, status: 404, json: async () => ({ error: "No release found for barcode '0'" }) }));

            const result = await window.apiClient.lookup('barcode', '0');

            expect(result).toEqual({ notFound: true, error: "No release found for barcode '0'" });
        });

        it('should report a namespace that mints nothing as an answer', async () => {
            vi.stubGlobal('fetch', async () => ({ ok: false, status: 400, json: async () => ({ error: 'Invalid provider: label_code. Valid: barcode, catalog_number, matrix' }) }));

            const result = await window.apiClient.lookup('label_code', 'LC 0287');

            expect(result.notFound).toBe(true);
            expect(result.error).toContain('Invalid provider');
        });

        it.each([
            [404, { detail: 'Not Found' }],
            [404, {}],
            [400, { detail: 'Bad Request' }],
        ])('should return null, not a miss, for a %i without the catalog\'s error', async (status, body) => {
            // The proxy's own refusal (WARP/123 before slashes were let through) carries no `error`:
            // nobody looked the record up, so it is not reported as "No release found".
            vi.stubGlobal('fetch', async () => ({ ok: false, status, json: async () => body }));

            expect(await window.apiClient.lookup('catalog_number', 'WARP/123')).toBeNull();
        });

        it('should return null when the service does not answer', async () => {
            vi.stubGlobal('fetch', async () => ({ ok: false, status: 503, json: async () => ({ error: 'Service not ready' }) }));

            expect(await window.apiClient.lookup('barcode', '5012394144777')).toBeNull();
        });

        it('should issue no request without both a provider and a value', async () => {
            const fetchSpy = vi.fn();
            vi.stubGlobal('fetch', fetchSpy);

            expect(await window.apiClient.lookup('barcode', '')).toBeNull();
            expect(await window.apiClient.lookup('', '5012394144777')).toBeNull();
            expect(fetchSpy).not.toHaveBeenCalled();
        });
    });

    describe('auth methods', () => {
        it('login should return token data on success', async () => {
            const mockFetch = createMockFetch({
                '/api/auth/login': { data: { token: 'jwt-token' } },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.login('user@test.com', 'pass');
            expect(result).toEqual({ token: 'jwt-token' });
        });

        it('login should return null on failure', async () => {
            const mockFetch = createMockFetch({
                '/api/auth/login': { status: 401 },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.login('user@test.com', 'wrong');
            expect(result).toBeNull();
        });

        it('register should return true on 201', async () => {
            const mockFetch = createMockFetch({
                '/api/auth/register': { status: 201 },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.register('user@test.com', 'pass');
            expect(result).toBe(true);
        });

        it('register should return false on conflict', async () => {
            const mockFetch = createMockFetch({
                '/api/auth/register': { status: 409 },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.register('user@test.com', 'pass');
            expect(result).toBe(false);
        });

        it('logout should not throw when token is null', async () => {
            vi.stubGlobal('fetch', vi.fn());
            await window.apiClient.logout(null);
            expect(fetch).not.toHaveBeenCalled();
        });

        it('getMe should return null when token is null', async () => {
            const result = await window.apiClient.getMe(null);
            expect(result).toBeNull();
        });

        it('getMe should send Authorization header', async () => {
            let capturedOptions;
            vi.stubGlobal('fetch', async (_url, options) => {
                capturedOptions = options;
                return { ok: true, json: async () => ({ id: 1, email: 'user@test.com' }) };
            });

            await window.apiClient.getMe('my-token');
            expect(capturedOptions.headers['Authorization']).toBe('Bearer my-token');
        });
    });

    describe('user data methods', () => {
        it('getUserCollection should return null without token', async () => {
            const result = await window.apiClient.getUserCollection(null);
            expect(result).toBeNull();
        });

        it('getUserStatus should send IDs as comma-separated param', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async (url) => {
                capturedUrl = url;
                return { ok: true, json: async () => ({}) };
            });

            await window.apiClient.getUserStatus([1, 2, 3], 'token');
            expect(capturedUrl).toContain('ids=1%2C2%2C3');
        });
    });

    describe('collection gap analysis', () => {
        it('getCollectionGaps should handle media array and excludeWantlist', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async (url) => {
                capturedUrl = url;
                return { ok: true, json: async () => ({}) };
            });

            await window.apiClient.getCollectionGaps('token', 'artist', 'Radiohead', {
                limit: 10,
                offset: 5,
                excludeWantlist: true,
                media: ['vinyl', 'cd'],
            });

            expect(capturedUrl).toContain('limit=10');
            expect(capturedUrl).toContain('offset=5');
            expect(capturedUrl).toContain('exclude_wantlist=true');
            expect(capturedUrl).toContain('media=vinyl');
            expect(capturedUrl).toContain('media=cd');
            expect(capturedUrl).toContain('/api/collection/gaps/artist/Radiohead');
        });

        it('getCollectionGaps should not send the deprecated formats param', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async (url) => {
                capturedUrl = url;
                return { ok: true, json: async () => ({}) };
            });

            await window.apiClient.getCollectionGaps('token', 'artist', 'Radiohead', {
                media: ['vinyl'],
                formats: ['Vinyl'],
            });

            expect(capturedUrl).toContain('media=vinyl');
            expect(capturedUrl).not.toContain('formats=');
        });
    });

    describe('getCollaborators', () => {
        it('should return collaborator data on success', async () => {
            const collabData = {
                artist_id: '123',
                artist_name: 'Radiohead',
                collaborators: [{ artist_id: '456', artist_name: 'Thom Yorke', release_count: 5 }],
                total: 1,
            };
            const mockFetch = createMockFetch({
                '/api/collaborators/': { data: collabData },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getCollaborators('123');
            expect(result).toEqual(collabData);
        });

        it('should return null on HTTP error', async () => {
            const mockFetch = createMockFetch({
                '/api/collaborators/': { status: 404 },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getCollaborators('999');
            expect(result).toBeNull();
        });

        it('should include limit param and URL-encode artist ID', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async (url) => {
                capturedUrl = url;
                return { ok: true, json: async () => ({}) };
            });

            await window.apiClient.getCollaborators('A/B', 5);
            expect(capturedUrl).toContain('/api/collaborators/A%2FB');
            expect(capturedUrl).toContain('limit=5');
        });
    });

    describe('getStyleAtlas', () => {
        it('returns the status and body, an empty month included, and the body of a failure', async () => {
            const empty = { month: null, computed_at: null, rule: { stages: ['absent'] }, timeline: null, genres: [], styles: [], ghosts: [] };
            vi.stubGlobal('fetch', createMockFetch({ '/api/insights/style-atlas': { data: empty } }));
            expect(await window.apiClient.getStyleAtlas()).toEqual({ ok: true, status: 200, body: empty });

            vi.stubGlobal('fetch', createMockFetch({ '/api/insights/style-atlas': { status: 503, data: { detail: 'down' } } }));
            const failed = await window.apiClient.getStyleAtlas();
            expect(failed.ok).toBe(false);
            expect(failed.status).toBe(503);
        });
    });


    describe('getStyleCotags', () => {
        it('reads the list for one style, with the name encoded as a query parameter', async () => {
            const entries = [{ other: 'Deep House', release_count: 120, rank: 1 }];
            const mockFetch = vi.fn(createMockFetch({ '/api/insights/style-atlas/cotags?style=Drum+%26+Bass': { data: entries } }));
            vi.stubGlobal('fetch', mockFetch);
            expect(await window.apiClient.getStyleCotags('Drum & Bass')).toEqual(entries);
            expect(mockFetch.mock.calls[0][0]).toContain('/api/insights/style-atlas/cotags?style=Drum+%26+Bass');
        });

        it('answers an empty list for a style with no co-tags', async () => {
            vi.stubGlobal('fetch', createMockFetch({ '/api/insights/style-atlas/cotags?style=House': { data: [] } }));
            expect(await window.apiClient.getStyleCotags('House')).toEqual([]);
        });

        it('throws on a failed read and on a body that is not a list, so a failure is not an empty style', async () => {
            vi.stubGlobal('fetch', createMockFetch({ '/api/insights/style-atlas/cotags?style=House': { status: 503, data: { error: 'down' } } }));
            await expect(window.apiClient.getStyleCotags('House')).rejects.toThrow('503');
            vi.stubGlobal('fetch', createMockFetch({ '/api/insights/style-atlas/cotags?style=House': { data: { items: [] } } }));
            await expect(window.apiClient.getStyleCotags('House')).rejects.toThrow('list');
        });
    });
    describe('getTasteProjection', () => {
        it('reads the caller\'s projection with their bearer token, and words a failure by status', async () => {
            const body = { totals: { items: 0, owned: 0, wanted: 0 }, recorded_at: { owned: null, wanted: null }, genres: [], styles: [], masters: [] };
            const mockFetch = vi.fn(createMockFetch({ '/api/user/taste-projection': { data: body } }));
            vi.stubGlobal('fetch', mockFetch);
            expect(await window.apiClient.getTasteProjection('tok')).toEqual({ ok: true, status: 200, body });
            expect(mockFetch.mock.calls[0][1].headers.Authorization).toBe('Bearer tok');

            vi.stubGlobal('fetch', createMockFetch({ '/api/user/taste-projection': { status: 503, data: { detail: 'down' } } }));
            expect(await window.apiClient.getTasteProjection('tok')).toMatchObject({ ok: false, status: 503 });
        });

        it('asks nothing without a token', async () => {
            const mockFetch = vi.fn();
            vi.stubGlobal('fetch', mockFetch);
            expect(await window.apiClient.getTasteProjection(null)).toEqual({ ok: false, status: 401, body: null });
            expect(mockFetch).not.toHaveBeenCalled();
        });
    });

    describe('getGenreTree', () => {
        it('should return genre tree data on success', async () => {
            const treeData = {
                genres: [{ name: 'Rock', release_count: 98000, styles: [] }],
            };
            const mockFetch = createMockFetch({
                '/api/genre-tree': { data: treeData },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getGenreTree();
            expect(result).toEqual(treeData);
        });

        it('should return null on HTTP error', async () => {
            const mockFetch = createMockFetch({
                '/api/genre-tree': { status: 503 },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getGenreTree();
            expect(result).toBeNull();
        });
    });

    describe('insights methods', () => {
        it('getInsightsTopArtists should include limit param', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async (url) => {
                capturedUrl = url;
                return { ok: true, json: async () => ({ items: [] }) };
            });

            await window.apiClient.getInsightsTopArtists(5);
            expect(capturedUrl).toContain('limit=5');
        });

        it('getInsightsLabelLongevity sends include_placeholders only when asked, and never a limit outside 1..200', async () => {
            const urls = [];
            vi.stubGlobal('fetch', async (url) => {
                urls.push(url);
                return { ok: true, json: async () => ({ items: [] }) };
            });

            await window.apiClient.getInsightsLabelLongevity(20, false);
            await window.apiClient.getInsightsLabelLongevity(20, true);
            await window.apiClient.getInsightsLabelLongevity(5000, false);
            await window.apiClient.getInsightsLabelLongevity(0, false);
            await window.apiClient.getInsightsLabelLongevity(Number.NaN, false);

            expect(urls[0]).toContain('/api/insights/label-longevity?limit=20');
            expect(urls[0]).not.toContain('include_placeholders');
            expect(urls[1]).toContain('include_placeholders=true');
            expect(urls[2]).toContain('limit=200');
            expect(urls[3]).toContain('limit=1');
            expect(urls[4]).toContain('limit=20');
        });

        it('getInsightsGenreTrends should include genre param', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async (url) => {
                capturedUrl = url;
                return { ok: true, json: async () => ({ trends: [] }) };
            });

            await window.apiClient.getInsightsGenreTrends('Rock');
            expect(capturedUrl).toContain('genre=Rock');
        });
    });

    describe('snapshot methods', () => {
        it('saveSnapshot should include auth header when token provided', async () => {
            let capturedOptions;
            vi.stubGlobal('fetch', async (_url, options) => {
                capturedOptions = options;
                return { ok: true, json: async () => ({ token: 'snap-123' }) };
            });

            await window.apiClient.saveSnapshot([{ id: 'A', type: 'artist' }], { id: 'A', type: 'artist' }, 'jwt');
            expect(capturedOptions.headers['Authorization']).toBe('Bearer jwt');
            expect(capturedOptions.method).toBe('POST');
        });

        it('saveSnapshot should omit auth header when no token', async () => {
            let capturedOptions;
            vi.stubGlobal('fetch', async (_url, options) => {
                capturedOptions = options;
                return { ok: true, json: async () => ({ token: 'snap-123' }) };
            });

            await window.apiClient.saveSnapshot([], {}, null);
            expect(capturedOptions.headers['Authorization']).toBeUndefined();
        });

        it('saveSnapshot should return null on HTTP error', async () => {
            const mockFetch = createMockFetch({
                '/api/snapshot': { status: 500 },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.saveSnapshot([], {}, null);
            expect(result).toBeNull();
        });

        it('restoreSnapshot should return data on success', async () => {
            const snapshotData = { nodes: [{ id: 'A', type: 'artist' }], center: { id: 'A', type: 'artist' } };
            const mockFetch = createMockFetch({
                '/api/snapshot/': { data: snapshotData },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.restoreSnapshot('snap-123');
            expect(result).toEqual(snapshotData);
        });

        it('restoreSnapshot should URL-encode the token', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async (url) => {
                capturedUrl = url;
                return { ok: true, json: async () => ({}) };
            });

            await window.apiClient.restoreSnapshot('token/with/slashes');
            expect(capturedUrl).toContain('/api/snapshot/token%2Fwith%2Fslashes');
        });

        it('restoreSnapshot should return null on HTTP error', async () => {
            const mockFetch = createMockFetch({
                '/api/snapshot/': { status: 404 },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.restoreSnapshot('bad-token');
            expect(result).toBeNull();
        });
    });

    describe('getTrends', () => {
        it('should return trends data on success', async () => {
            const trendsData = { name: 'Radiohead', years: [1993, 1995], counts: [1, 3] };
            const mockFetch = createMockFetch({
                '/api/trends': { data: trendsData },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getTrends('Radiohead', 'artist');
            expect(result).toEqual(trendsData);
        });

        it('should return null on HTTP error', async () => {
            const mockFetch = createMockFetch({
                '/api/trends': { status: 500 },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getTrends('Radiohead', 'artist');
            expect(result).toBeNull();
        });

        it('should include name and type params', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async (url) => {
                capturedUrl = url;
                return { ok: true, json: async () => ({}) };
            });

            await window.apiClient.getTrends('Radiohead', 'artist');
            expect(capturedUrl).toContain('name=Radiohead');
            expect(capturedUrl).toContain('type=artist');
            expect(capturedUrl).not.toContain('id=');
        });

        it('should send the label id together with the name for type=label', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async (url) => {
                capturedUrl = url;
                return { ok: true, json: async () => ({ name: '808' }) };
            });

            await window.apiClient.getTrends('808', 'label', 'label-42');
            const params = new URL(capturedUrl, 'http://localhost').searchParams;
            expect(params.get('name')).toBe('808');
            expect(params.get('type')).toBe('label');
            expect(params.get('id')).toBe('label-42');
        });

        it('should not send an id for a non-label type even when one is given', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async (url) => {
                capturedUrl = url;
                return { ok: true, json: async () => ({}) };
            });

            await window.apiClient.getTrends('Radiohead', 'artist', 'artist-7');
            expect(capturedUrl).not.toContain('id=');
        });

        it('should omit the id param for a label whose id is not known', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async (url) => {
                capturedUrl = url;
                return { ok: true, json: async () => ({}) };
            });

            await window.apiClient.getTrends('Factory', 'label', null);
            expect(capturedUrl).not.toContain('id=');
            expect(capturedUrl).toContain('name=Factory');
        });

        it('should resolve a 409 to an ambiguity result with the candidates', async () => {
            const candidates = [{ id: 'label-1', name: '808' }, { id: 'label-2', name: '808' }];
            const mockFetch = createMockFetch({
                '/api/trends': { status: 409, data: { error: 'ambiguous', candidates } },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getTrends('808', 'label');
            expect(result).toEqual({ ambiguous: true, name: '808', candidates });
        });

        it('should resolve a 409 with an unreadable body to an empty candidate list', async () => {
            vi.stubGlobal('fetch', async () => ({
                ok: false,
                status: 409,
                json: async () => { throw new SyntaxError('bad json'); },
            }));

            const result = await window.apiClient.getTrends('808', 'label');
            expect(result).toEqual({ ambiguous: true, name: '808', candidates: [] });
        });
    });

    describe('getYearRange', () => {
        it('should return year range on success', async () => {
            const mockFetch = createMockFetch({
                '/api/explore/year-range': { data: { min_year: 1950, max_year: 2023 } },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getYearRange();
            expect(result).toEqual({ min_year: 1950, max_year: 2023 });
        });

        it('should return fallback on HTTP error', async () => {
            const mockFetch = createMockFetch({
                '/api/explore/year-range': { status: 500 },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getYearRange();
            expect(result).toEqual({ min_year: null, max_year: null });
        });
    });

    describe('getGenreEmergence', () => {
        it('should return genre data on success', async () => {
            const data = { genres: [{ name: 'Rock' }], styles: [{ name: 'Punk' }] };
            const mockFetch = createMockFetch({
                '/api/explore/genre-emergence': { data },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getGenreEmergence(1990);
            expect(result).toEqual(data);
        });

        it('should include before_year param', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async (url) => {
                capturedUrl = url;
                return { ok: true, json: async () => ({ genres: [], styles: [] }) };
            });

            await window.apiClient.getGenreEmergence(1985);
            expect(capturedUrl).toContain('before_year=1985');
        });

        it('should return fallback on HTTP error', async () => {
            const mockFetch = createMockFetch({
                '/api/explore/genre-emergence': { status: 500 },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getGenreEmergence(1990);
            expect(result).toEqual({ genres: [], styles: [] });
        });
    });

    describe('getNodeDetails', () => {
        it('should return details on success', async () => {
            const details = { name: 'Radiohead', release_count: 42 };
            const mockFetch = createMockFetch({
                '/api/node/': { data: details },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getNodeDetails('Radiohead', 'artist');
            expect(result).toEqual(details);
        });

        it('should return null on HTTP error', async () => {
            const mockFetch = createMockFetch({
                '/api/node/': { status: 500 },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getNodeDetails('Unknown', 'artist');
            expect(result).toBeNull();
        });

        it('should report a 404 the catalog answered as a miss', async () => {
            vi.stubGlobal('fetch', async () => ({ ok: false, status: 404, json: async () => ({ error: "Artist 'Unknown' not found" }) }));

            const result = await window.apiClient.getNodeDetails('Unknown', 'artist');
            expect(result).toEqual({ notFound: true, error: "Artist 'Unknown' not found" });
        });

        it.each([
            ['the proxy refused the path', { detail: 'Not Found' }],
            ['the body is not JSON', null],
        ])('should return null, not a miss, for a 404 nobody looked behind (%s)', async (_why, body) => {
            vi.stubGlobal('fetch', async () => ({
                ok: false,
                status: 404,
                json: async () => { if (body === null) throw new SyntaxError('not JSON'); return body; },
            }));

            expect(await window.apiClient.getNodeDetails('AC/DC', 'artist')).toBeNull();
        });
    });

    describe('Discogs OAuth methods', () => {
        it('authorizeDiscogs should report a failure without a request when there is no token', async () => {
            const mockFetch = vi.fn();
            vi.stubGlobal('fetch', mockFetch);
            const result = await window.apiClient.authorizeDiscogs(null);
            expect(result).toEqual({ ok: false, status: 0, data: null, detail: null });
            expect(mockFetch).not.toHaveBeenCalled();
        });

        it('authorizeDiscogs should return auth data on success', async () => {
            const authData = { authorize_url: 'https://discogs.com/oauth', state: 'abc' };
            const mockFetch = createMockFetch({
                '/api/oauth/authorize/discogs': { data: authData },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.authorizeDiscogs('my-token');
            expect(result).toEqual({ ok: true, status: 200, data: authData, detail: null });
        });

        it('authorizeDiscogs should send Authorization header', async () => {
            let capturedOptions;
            vi.stubGlobal('fetch', async (_url, options) => {
                capturedOptions = options;
                return { ok: true, json: async () => ({}) };
            });

            await window.apiClient.authorizeDiscogs('my-token');
            expect(capturedOptions.headers['Authorization']).toBe('Bearer my-token');
        });

        it.each([
            ['503 not configured', 503,
                'Discogs app credentials not configured. Ask an admin to run catalog-setup on the API container.'],
            ['503 could not be decrypted', 503,
                'Discogs app credentials could not be decrypted. Ask an admin to re-run catalog-setup on the API container.'],
            ['503 Valkey unavailable', 503, 'Connecting Discogs is temporarily unavailable; please try again shortly'],
            ['502 Discogs unreachable', 502, 'Failed to initiate Discogs OAuth'],
        ])('authorizeDiscogs should surface status and detail for %s', async (_name, status, detail) => {
            vi.stubGlobal('fetch', createMockFetch({
                '/api/oauth/authorize/discogs': { status, data: { detail } },
            }));

            const result = await window.apiClient.authorizeDiscogs('my-token');
            expect(result).toEqual({ ok: false, status, data: null, detail });
        });

        it('authorizeDiscogs should report a null detail when the error body has none', async () => {
            vi.stubGlobal('fetch', createMockFetch({
                '/api/oauth/authorize/discogs': { status: 500 },
            }));

            const result = await window.apiClient.authorizeDiscogs('my-token');
            expect(result).toEqual({ ok: false, status: 500, data: null, detail: null });
        });

        it('authorizeDiscogs should ignore a non-string detail', async () => {
            vi.stubGlobal('fetch', createMockFetch({
                '/api/oauth/authorize/discogs': { status: 422, data: { detail: [{ msg: 'field required' }] } },
            }));

            const result = await window.apiClient.authorizeDiscogs('my-token');
            expect(result).toEqual({ ok: false, status: 422, data: null, detail: null });
        });

        it('authorizeDiscogs should tolerate a non-JSON error body', async () => {
            vi.stubGlobal('fetch', async () => ({
                ok: false, status: 502, json: async () => { throw new SyntaxError('Unexpected token <'); },
            }));

            const result = await window.apiClient.authorizeDiscogs('my-token');
            expect(result).toEqual({ ok: false, status: 502, data: null, detail: null });
        });

        it('authorizeDiscogs should report status 0 when the request fails outright', async () => {
            vi.stubGlobal('fetch', async () => { throw new TypeError('Failed to fetch'); });

            const result = await window.apiClient.authorizeDiscogs('my-token');
            expect(result).toEqual({ ok: false, status: 0, data: null, detail: null });
        });

        it('verifyDiscogs should report a failure without a request when there is no token', async () => {
            const mockFetch = vi.fn();
            vi.stubGlobal('fetch', mockFetch);
            const result = await window.apiClient.verifyDiscogs(null, 'state', 'verifier');
            expect(result).toEqual({ ok: false, status: 0, data: null, detail: null });
            expect(mockFetch).not.toHaveBeenCalled();
        });

        it('verifyDiscogs should return the connection data on success', async () => {
            const data = { connected: true, discogs_username: 'dj_test' };
            vi.stubGlobal('fetch', createMockFetch({ '/api/oauth/verify/discogs': { data } }));

            const result = await window.apiClient.verifyDiscogs('token', 'state', 'verifier');
            expect(result).toEqual({ ok: true, status: 200, data, detail: null });
        });

        it('verifyDiscogs should send state and verifier in body', async () => {
            let capturedOptions;
            vi.stubGlobal('fetch', async (_url, options) => {
                capturedOptions = options;
                return { ok: true, json: async () => ({ connected: true }) };
            });

            await window.apiClient.verifyDiscogs('token', 'my-state', 'my-verifier');
            const body = JSON.parse(capturedOptions.body);
            expect(body.state).toBe('my-state');
            expect(body.oauth_verifier).toBe('my-verifier');
            expect(capturedOptions.method).toBe('POST');
        });

        it.each([
            ['400 state expired', 400, 'OAuth state not found or expired. Please restart the OAuth flow.'],
            ['400 exchange failed', 400, 'OAuth exchange failed. Please restart the OAuth flow.'],
            ['401 invalid session', 401, 'Could not validate credentials'],
        ])('verifyDiscogs should surface status and detail for %s', async (_name, status, detail) => {
            vi.stubGlobal('fetch', createMockFetch({
                '/api/oauth/verify/discogs': { status, data: { detail } },
            }));

            const result = await window.apiClient.verifyDiscogs('token', 'state', 'verifier');
            expect(result).toEqual({ ok: false, status, data: null, detail });
        });

        it('verifyDiscogs should report a null detail on a 400 without one', async () => {
            vi.stubGlobal('fetch', createMockFetch({
                '/api/oauth/verify/discogs': { status: 400 },
            }));

            const result = await window.apiClient.verifyDiscogs('token', 'state', 'verifier');
            expect(result).toEqual({ ok: false, status: 400, data: null, detail: null });
        });

        it('getDiscogsStatus should return null without token', async () => {
            const result = await window.apiClient.getDiscogsStatus(null);
            expect(result).toBeNull();
        });

        it('getDiscogsStatus should return status on success', async () => {
            const mockFetch = createMockFetch({
                '/api/oauth/status/discogs': { data: { connected: true, discogs_username: 'dj_test' } },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getDiscogsStatus('token');
            expect(result).toEqual({ connected: true, discogs_username: 'dj_test' });
        });

        it('revokeDiscogs should return null without token', async () => {
            const result = await window.apiClient.revokeDiscogs(null);
            expect(result).toBeNull();
        });

        it('revokeDiscogs should use DELETE method', async () => {
            let capturedOptions;
            vi.stubGlobal('fetch', async (_url, options) => {
                capturedOptions = options;
                return { ok: true, json: async () => ({ revoked: true }) };
            });

            await window.apiClient.revokeDiscogs('token');
            expect(capturedOptions.method).toBe('DELETE');
            expect(capturedOptions.headers['Authorization']).toBe('Bearer token');
        });

        it('revokeDiscogs should return null on HTTP error', async () => {
            const mockFetch = createMockFetch({
                '/api/oauth/revoke/discogs': { status: 500 },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.revokeDiscogs('token');
            expect(result).toBeNull();
        });
    });

    describe('user data methods - extended', () => {
        it('getUserCollection should include pagination params', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async (url) => {
                capturedUrl = url;
                return { ok: true, json: async () => ({ releases: [], total: 0 }) };
            });

            await window.apiClient.getUserCollection('token', 25, 50);
            expect(capturedUrl).toContain('limit=25');
            expect(capturedUrl).toContain('offset=50');
        });

        it('getUserCollection should return null on HTTP error', async () => {
            const mockFetch = createMockFetch({
                '/api/user/collection': { status: 500 },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getUserCollection('token');
            expect(result).toBeNull();
        });

        it('getUserWantlist should return null without token', async () => {
            const result = await window.apiClient.getUserWantlist(null);
            expect(result).toBeNull();
        });

        it('getUserWantlist should return data on success', async () => {
            const wantlistData = { releases: [{ title: 'Loveless' }], total: 1 };
            const mockFetch = createMockFetch({
                '/api/user/wantlist': { data: wantlistData },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getUserWantlist('token');
            expect(result).toEqual(wantlistData);
        });

        it('getUserWantlist should include pagination params', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async (url) => {
                capturedUrl = url;
                return { ok: true, json: async () => ({}) };
            });

            await window.apiClient.getUserWantlist('token', 10, 20);
            expect(capturedUrl).toContain('limit=10');
            expect(capturedUrl).toContain('offset=20');
        });

        it('getUserRecommendations should return null without token', async () => {
            const result = await window.apiClient.getUserRecommendations(null);
            expect(result).toBeNull();
        });

        it('getUserRecommendations should include limit param', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async (url) => {
                capturedUrl = url;
                return { ok: true, json: async () => ({ recommendations: [] }) };
            });

            await window.apiClient.getUserRecommendations('token', 30);
            expect(capturedUrl).toContain('limit=30');
        });

        it('getUserCollectionStats should return null without token', async () => {
            const result = await window.apiClient.getUserCollectionStats(null);
            expect(result).toBeNull();
        });

        it('getUserCollectionStats should return stats on success', async () => {
            const stats = { total_releases: 100, unique_artists: 50 };
            const mockFetch = createMockFetch({
                '/api/user/collection/stats': { data: stats },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getUserCollectionStats('token');
            expect(result).toEqual(stats);
        });

        it('getUserStatus should return null on HTTP error', async () => {
            const mockFetch = createMockFetch({
                '/api/user/status': { status: 500 },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getUserStatus([1], 'token');
            expect(result).toBeNull();
        });

        it('getUserStatus should work without token', async () => {
            let capturedOptions;
            vi.stubGlobal('fetch', async (_url, options) => {
                capturedOptions = options;
                return { ok: true, json: async () => ({}) };
            });

            await window.apiClient.getUserStatus([1]);
            expect(capturedOptions.headers['Authorization']).toBeUndefined();
        });
    });

    describe('collection formats and gaps', () => {
        it('getCollectionFormats should return null without token', async () => {
            const result = await window.apiClient.getCollectionFormats(null);
            expect(result).toBeNull();
        });

        it('getCollectionFormats should return formats on success', async () => {
            const mockFetch = createMockFetch({
                '/api/collection/formats': { data: { formats: ['Vinyl', 'CD'] } },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getCollectionFormats('token');
            expect(result).toEqual({ formats: ['Vinyl', 'CD'] });
        });

        it('getCollectionMedia should return null without token', async () => {
            const result = await window.apiClient.getCollectionMedia(null);
            expect(result).toBeNull();
        });

        it('getCollectionMedia should return families and mediums on success', async () => {
            const media = {
                families: [{ id: 'vinyl', count: 120 }],
                mediums: [{ id: 'vinyl_12', label: '12" vinyl', family: 'vinyl', count: 80 }],
            };
            const mockFetch = createMockFetch({ '/api/collection/media': { data: media } });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getCollectionMedia('token');
            expect(result).toEqual(media);
        });

        it('getCollectionMedia should return null on HTTP error', async () => {
            const mockFetch = createMockFetch({ '/api/collection/media': { status: 500 } });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getCollectionMedia('token');
            expect(result).toBeNull();
        });

        it('getCollectionGaps should return null without token', async () => {
            const result = await window.apiClient.getCollectionGaps(null, 'artist', 'id');
            expect(result).toBeNull();
        });

        it('getCollectionGaps should return null on HTTP error', async () => {
            const mockFetch = createMockFetch({
                '/api/collection/gaps/': { status: 500 },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getCollectionGaps('token', 'artist', 'Radiohead');
            expect(result).toBeNull();
        });

        it('getCollectionGaps should use default options', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async (url) => {
                capturedUrl = url;
                return { ok: true, json: async () => ({}) };
            });

            await window.apiClient.getCollectionGaps('token', 'artist', 'Radiohead');
            expect(capturedUrl).toContain('limit=50');
            expect(capturedUrl).toContain('offset=0');
        });
    });

    describe('sync methods', () => {
        it('triggerSync should return not-ok envelope without token', async () => {
            const result = await window.apiClient.triggerSync(null);
            expect(result).toEqual({ ok: false, status: 0, body: null });
        });

        it('triggerSync should use POST method', async () => {
            let capturedOptions;
            vi.stubGlobal('fetch', async (_url, options) => {
                capturedOptions = options;
                return { ok: true, status: 202, json: async () => ({ syncing: true }) };
            });

            const result = await window.apiClient.triggerSync('token');
            expect(capturedOptions.method).toBe('POST');
            expect(capturedOptions.headers['Authorization']).toBe('Bearer token');
            expect(result.ok).toBe(true);
            expect(result.status).toBe(202);
            expect(result.body).toEqual({ syncing: true });
        });

        it('triggerSync should surface 429 status and body', async () => {
            vi.stubGlobal('fetch', async () => ({
                ok: false,
                status: 429,
                json: async () => ({ status: 'cooldown', message: 'Sync rate limited.' }),
            }));

            const result = await window.apiClient.triggerSync('token');
            expect(result.ok).toBe(false);
            expect(result.status).toBe(429);
            expect(result.body).toEqual({ status: 'cooldown', message: 'Sync rate limited.' });
        });

        it('triggerSync should surface 500 status with null body', async () => {
            vi.stubGlobal('fetch', async () => ({
                ok: false,
                status: 500,
                json: async () => { throw new Error('not json'); },
            }));

            const result = await window.apiClient.triggerSync('token');
            expect(result.ok).toBe(false);
            expect(result.status).toBe(500);
            expect(result.body).toBeNull();
        });

        it('getSyncStatus should return null without token', async () => {
            const result = await window.apiClient.getSyncStatus(null);
            expect(result).toBeNull();
        });

        it('getSyncStatus should return status on success', async () => {
            const mockFetch = createMockFetch({
                '/api/sync/status': { data: { status: 'idle', last_sync: '2024-01-01' } },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getSyncStatus('token');
            expect(result).toEqual({ status: 'idle', last_sync: '2024-01-01' });
        });
    });

    describe('taste fingerprint methods', () => {
        it('getTasteFingerprint should return null without token', async () => {
            const result = await window.apiClient.getTasteFingerprint(null);
            expect(result).toBeNull();
        });

        it('getTasteFingerprint should return data on success', async () => {
            const fpData = { obscurity: { score: 0.75 }, peak_decade: 1990 };
            const mockFetch = createMockFetch({
                '/api/user/taste/fingerprint': { data: fpData },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getTasteFingerprint('token');
            expect(result).toEqual(fpData);
        });

        it('getTasteFingerprint should return null on HTTP error', async () => {
            const mockFetch = createMockFetch({
                '/api/user/taste/fingerprint': { status: 422 },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getTasteFingerprint('token');
            expect(result).toBeNull();
        });

        it('getTasteCard should return null without token', async () => {
            const result = await window.apiClient.getTasteCard(null);
            expect(result).toBeNull();
        });

        it('getTasteCard should return blob on success', async () => {
            const svgBlob = new Blob(['<svg></svg>'], { type: 'image/svg+xml' });
            vi.stubGlobal('fetch', async () => ({
                ok: true,
                blob: async () => svgBlob,
            }));

            const result = await window.apiClient.getTasteCard('token');
            expect(result).toBeInstanceOf(Blob);
        });

        it('getTasteCard should return null on HTTP error', async () => {
            const mockFetch = createMockFetch({
                '/api/user/taste/card': { status: 500 },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getTasteCard('token');
            expect(result).toBeNull();
        });
    });

    describe('insights methods - extended', () => {
        it('getInsightsThisMonth should return data on success', async () => {
            const data = { highlights: ['New release'] };
            const mockFetch = createMockFetch({
                '/api/insights/this-month': { data },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getInsightsThisMonth();
            expect(result).toEqual(data);
        });

        it('getInsightsThisMonth should return null on HTTP error', async () => {
            const mockFetch = createMockFetch({
                '/api/insights/this-month': { status: 500 },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getInsightsThisMonth();
            expect(result).toBeNull();
        });

        it('getInsightsDataCompleteness should return data on success', async () => {
            const data = { completeness: 0.95 };
            const mockFetch = createMockFetch({
                '/api/insights/data-completeness': { data },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getInsightsDataCompleteness();
            expect(result).toEqual(data);
        });

        it('getInsightsDataCompleteness should return null on HTTP error', async () => {
            const mockFetch = createMockFetch({
                '/api/insights/data-completeness': { status: 500 },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getInsightsDataCompleteness();
            expect(result).toBeNull();
        });

        it('getInsightsStatus should return data on success', async () => {
            const data = { status: 'ready', last_computed: '2024-01-01' };
            const mockFetch = createMockFetch({
                '/api/insights/status': { data },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getInsightsStatus();
            expect(result).toEqual(data);
        });

        it('getInsightsStatus should return null on HTTP error', async () => {
            const mockFetch = createMockFetch({
                '/api/insights/status': { status: 500 },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getInsightsStatus();
            expect(result).toBeNull();
        });

        it('getInsightsTopArtists should return null on HTTP error', async () => {
            const mockFetch = createMockFetch({
                '/api/insights/top-artists': { status: 500 },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getInsightsTopArtists();
            expect(result).toBeNull();
        });

        it('getInsightsGenreTrends should return null on HTTP error', async () => {
            const mockFetch = createMockFetch({
                '/api/insights/genre-trends': { status: 500 },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.getInsightsGenreTrends('Rock');
            expect(result).toBeNull();
        });
    });

    describe('findPath - extended', () => {
        it('should return path data on success', async () => {
            const pathData = { found: true, length: 3, path: ['A', 'B', 'C'] };
            const mockFetch = createMockFetch({
                '/api/path': { data: pathData },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.findPath('A', 'artist', 'C', 'artist');
            expect(result).toEqual(pathData);
        });

        it('should include max_depth param', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async (url) => {
                capturedUrl = url;
                return { ok: true, json: async () => ({}) };
            });

            await window.apiClient.findPath('A', 'artist', 'B', 'label', 5);
            expect(capturedUrl).toContain('max_depth=5');
        });

        it('should use default error message when 404 has no error field', async () => {
            vi.stubGlobal('fetch', async () => ({
                ok: false,
                status: 404,
                json: async () => ({}),
            }));

            const result = await window.apiClient.findPath('A', 'artist', 'B', 'artist');
            expect(result).toEqual({ notFound: true, error: 'Entity not found' });
        });
    });

    describe('shared label names: explore, expand and path', () => {
        // Captures the URL of every fetch made; answers with the given status and body.
        function captureFetch(status = 200, body = {}) {
            const urls = [];
            vi.stubGlobal('fetch', async (url) => {
                urls.push(new URL(String(url), 'http://localhost').searchParams);
                return {
                    ok: status >= 200 && status < 300,
                    status,
                    json: async () => body,
                };
            });
            return urls;
        }

        const candidates = [{ id: 'label-1', name: '808' }, { id: 'label-2', name: '808' }];

        it('explore sends the label id alongside the name for type=label', async () => {
            const urls = captureFetch(200, { center: { id: 'label-2' }, categories: [] });

            await window.apiClient.explore('808', 'label', 'label-2');
            expect(urls[0].get('name')).toBe('808');
            expect(urls[0].get('type')).toBe('label');
            expect(urls[0].get('id')).toBe('label-2');
        });

        it('explore sends the name only when the label id is unknown or the type is not label', async () => {
            const urls = captureFetch(200, {});

            await window.apiClient.explore('808', 'label');
            await window.apiClient.explore('Radiohead', 'artist', 'artist-7');
            expect(urls[0].has('id')).toBe(false);
            expect(urls[1].get('name')).toBe('Radiohead');
            expect(urls[1].has('id')).toBe(false);
        });

        it('explore resolves a 409 to the candidates instead of null', async () => {
            captureFetch(409, { error: 'ambiguous', candidates });

            const result = await window.apiClient.explore('808', 'label');
            expect(result).toEqual({ ambiguous: true, name: '808', candidates });
        });

        it('expand sends the parent id for type=label and keeps node_id as the name', async () => {
            const urls = captureFetch(200, { children: [], total: 0 });

            await window.apiClient.expand('808', 'label', 'releases', 30, 0, null, 'label-2');
            expect(urls[0].get('node_id')).toBe('808');
            expect(urls[0].get('id')).toBe('label-2');
            expect(urls[0].get('type')).toBe('label');
        });

        it('expand sends the name only for other types, and when no parent id is known', async () => {
            const urls = captureFetch(200, { children: [], total: 0 });

            await window.apiClient.expand('Radiohead', 'artist', 'releases', 30, 0, null, 'artist-7');
            await window.apiClient.expand('808', 'label', 'releases', 30, 0, null, null);
            expect(urls[0].has('id')).toBe(false);
            expect(urls[1].get('node_id')).toBe('808');
            expect(urls[1].has('id')).toBe(false);
        });

        it('expand resolves a 409 to the candidates instead of an empty page', async () => {
            captureFetch(409, { error: 'ambiguous', candidates });

            const result = await window.apiClient.expand('808', 'label', 'releases');
            expect(result).toEqual({ ambiguous: true, name: '808', candidates });
        });

        it('path sends names only when no label id is passed', async () => {
            const urls = captureFetch(200, { found: false, length: null, path: [] });

            await window.apiClient.findPath('808', 'label', 'Radiohead', 'artist');
            expect(urls[0].get('from_name')).toBe('808');
            expect(urls[0].get('from_type')).toBe('label');
            expect(urls[0].get('to_name')).toBe('Radiohead');
            expect([...urls[0].keys()].some(k => k.endsWith('id'))).toBe(false);
        });

        it('path sends the label id with the name for a label end, and keeps the name', async () => {
            const urls = captureFetch(200, { found: false, length: null, path: [] });

            await window.apiClient.findPath('808', 'label', 'Radiohead', 'artist', 10, { fromId: '808-b', toId: 'ignored' });
            expect(urls[0].get('from_name')).toBe('808');
            expect(urls[0].get('from_id')).toBe('808-b');
            expect(urls[0].get('to_name')).toBe('Radiohead');
            expect(urls[0].has('to_id')).toBe(false);
        });

        it('path sends a to-end id for a label to-end, and no ids for other types or unknown ids', async () => {
            const urls = captureFetch(200, { found: false, length: null, path: [] });

            await window.apiClient.findPath('808', 'label', '808', 'label', 10, { fromId: null, toId: '808-b' });
            await window.apiClient.findPath('Radiohead', 'artist', '808', 'label', 10, { fromId: 'artist-7', toId: '808-a' });
            await window.apiClient.findPath('808', 'label', 'Radiohead', 'artist');
            expect(urls[0].has('from_id')).toBe(false);
            expect(urls[0].get('to_id')).toBe('808-b');
            expect(urls[1].has('from_id')).toBe(false);
            expect(urls[1].get('to_id')).toBe('808-a');
            expect(urls[2].has('from_id') || urls[2].has('to_id')).toBe(false);
        });

        it('path resolves a 409 to an ambiguity result carrying the producer message and candidates', async () => {
            captureFetch(409, { error: "Label name '808' is ambiguous", candidates });

            const result = await window.apiClient.findPath('808', 'label', 'Radiohead', 'artist');
            expect(result).toEqual({
                ambiguous: true,
                error: "Label name '808' is ambiguous",
                candidates,
            });
        });
    });

    describe('search - extended', () => {
        it('should return null on HTTP error', async () => {
            const mockFetch = createMockFetch({
                '/api/search': { status: 500 },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.search('test');
            expect(result).toBeNull();
        });

        it('should return search results on success', async () => {
            const searchData = { results: [{ name: 'Radiohead', type: 'artist' }], total: 1 };
            const mockFetch = createMockFetch({
                '/api/search': { data: searchData },
            });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.search('Radiohead');
            expect(result).toEqual(searchData);
        });
    });

    describe('logout - extended', () => {
        it('should send POST with Authorization header', async () => {
            let capturedUrl, capturedOptions;
            vi.stubGlobal('fetch', async (url, options) => {
                capturedUrl = url;
                capturedOptions = options;
                return { ok: true };
            });

            await window.apiClient.logout('my-token');
            expect(capturedUrl).toContain('/api/auth/logout');
            expect(capturedOptions.method).toBe('POST');
            expect(capturedOptions.headers['Authorization']).toBe('Bearer my-token');
        });
    });

    describe('password reset methods', () => {
        it('resetRequest should POST to /api/auth/reset-request with email', async () => {
            let capturedUrl, capturedOptions;
            vi.stubGlobal('fetch', async (url, options) => {
                capturedUrl = url;
                capturedOptions = options;
                return { ok: true, json: async () => ({}) };
            });

            const response = await window.apiClient.resetRequest('user@test.com');
            expect(capturedUrl).toBe('/api/auth/reset-request');
            expect(capturedOptions.method).toBe('POST');
            expect(capturedOptions.headers['Content-Type']).toBe('application/json');
            expect(JSON.parse(capturedOptions.body)).toEqual({ email: 'user@test.com' });
            expect(response.ok).toBe(true);
        });

        it('resetRequest should return the raw response', async () => {
            vi.stubGlobal('fetch', async () => ({ ok: false, status: 429, json: async () => ({}) }));

            const response = await window.apiClient.resetRequest('user@test.com');
            expect(response.ok).toBe(false);
            expect(response.status).toBe(429);
        });

        it('resetConfirm should POST to /api/auth/reset-confirm with token and new_password', async () => {
            let capturedUrl, capturedOptions;
            vi.stubGlobal('fetch', async (url, options) => {
                capturedUrl = url;
                capturedOptions = options;
                return { ok: true, json: async () => ({}) };
            });

            const response = await window.apiClient.resetConfirm('reset-token-abc', 'newpass123');
            expect(capturedUrl).toBe('/api/auth/reset-confirm');
            expect(capturedOptions.method).toBe('POST');
            expect(capturedOptions.headers['Content-Type']).toBe('application/json');
            expect(JSON.parse(capturedOptions.body)).toEqual({ token: 'reset-token-abc', new_password: 'newpass123' });
            expect(response.ok).toBe(true);
        });
    });

    describe('askNlqStream SSE streaming', () => {
        function makeReadableStream(chunks) {
            let index = 0;
            return {
                getReader() {
                    return {
                        read() {
                            if (index < chunks.length) {
                                const chunk = chunks[index++];
                                return Promise.resolve({
                                    done: false,
                                    value: new TextEncoder().encode(chunk),
                                });
                            }
                            return Promise.resolve({ done: true, value: undefined });
                        },
                    };
                },
            };
        }

        it('should flush buffer on stream completion (done=true with remaining data)', async () => {
            // The final chunk has data WITHOUT a trailing newline, so it stays in buffer
            // until done=true triggers the flush
            const stream = makeReadableStream([
                'event: result\ndata: {"answer":"hello"}',
            ]);

            vi.stubGlobal('fetch', async () => ({
                ok: true,
                body: stream,
            }));

            const onResult = vi.fn();
            window.apiClient.askNlqStream('test query', null, vi.fn(), onResult, vi.fn());

            // Wait for async stream processing
            await new Promise(r => setTimeout(r, 50));

            expect(onResult).toHaveBeenCalledWith({ answer: 'hello' });
        });

        it('should persist eventType across chunk boundaries', async () => {
            // event: line is in chunk 1, data: line is in chunk 2
            const stream = makeReadableStream([
                'event: status\n',
                'data: {"step":"thinking"}\n\n',
            ]);

            vi.stubGlobal('fetch', async () => ({
                ok: true,
                body: stream,
            }));

            const onStatus = vi.fn();
            window.apiClient.askNlqStream('test query', null, onStatus, vi.fn(), vi.fn());

            // Wait for async stream processing
            await new Promise(r => setTimeout(r, 50));

            expect(onStatus).toHaveBeenCalledWith({ step: 'thinking' });
        });

        it('should call onError when reader.read() rejects mid-stream', async () => {
            let readCount = 0;
            const stream = {
                getReader() {
                    return {
                        read() {
                            readCount++;
                            if (readCount === 1) {
                                return Promise.resolve({
                                    done: false,
                                    value: new TextEncoder().encode('event: status\ndata: {"step":"ok"}\n\n'),
                                });
                            }
                            return Promise.reject(new Error('stream aborted'));
                        },
                    };
                },
            };

            vi.stubGlobal('fetch', async () => ({
                ok: true,
                body: stream,
            }));

            const onError = vi.fn();
            window.apiClient.askNlqStream('test query', null, vi.fn(), vi.fn(), onError);

            await new Promise(r => setTimeout(r, 50));

            expect(onError).toHaveBeenCalled();
            expect(onError.mock.calls[0][0].message).toBe('stream aborted');
        });
    });

    describe('2FA methods', () => {
        it('twoFactorSetup should POST to /api/auth/2fa/setup with Authorization header', async () => {
            let capturedUrl, capturedOptions;
            vi.stubGlobal('fetch', async (url, options) => {
                capturedUrl = url;
                capturedOptions = options;
                return { ok: true, json: async () => ({ secret: 'ABCDEF', qr_uri: 'otpauth://...' }) };
            });

            const response = await window.apiClient.twoFactorSetup('my-jwt');
            expect(capturedUrl).toBe('/api/auth/2fa/setup');
            expect(capturedOptions.method).toBe('POST');
            expect(capturedOptions.headers['Authorization']).toBe('Bearer my-jwt');
            expect(response.ok).toBe(true);
        });

        it('twoFactorConfirm should POST to /api/auth/2fa/confirm with Authorization header and code', async () => {
            let capturedUrl, capturedOptions;
            vi.stubGlobal('fetch', async (url, options) => {
                capturedUrl = url;
                capturedOptions = options;
                return { ok: true, json: async () => ({}) };
            });

            await window.apiClient.twoFactorConfirm('my-jwt', '123456');
            expect(capturedUrl).toBe('/api/auth/2fa/confirm');
            expect(capturedOptions.method).toBe('POST');
            expect(capturedOptions.headers['Authorization']).toBe('Bearer my-jwt');
            expect(JSON.parse(capturedOptions.body)).toEqual({ code: '123456' });
        });

        it('twoFactorVerify should POST to /api/auth/2fa/verify with challenge_token and code', async () => {
            let capturedUrl, capturedOptions;
            vi.stubGlobal('fetch', async (url, options) => {
                capturedUrl = url;
                capturedOptions = options;
                return { ok: true, json: async () => ({ access_token: 'jwt' }) };
            });

            await window.apiClient.twoFactorVerify('challenge-xyz', '654321');
            expect(capturedUrl).toBe('/api/auth/2fa/verify');
            expect(capturedOptions.method).toBe('POST');
            expect(capturedOptions.headers['Content-Type']).toBe('application/json');
            expect(JSON.parse(capturedOptions.body)).toEqual({ challenge_token: 'challenge-xyz', code: '654321' });
        });

        it('twoFactorVerify should return the raw response', async () => {
            vi.stubGlobal('fetch', async () => ({ ok: false, status: 401, json: async () => ({}) }));

            const response = await window.apiClient.twoFactorVerify('bad-token', '000000');
            expect(response.ok).toBe(false);
        });

        it('twoFactorRecovery should POST to /api/auth/2fa/recovery with challenge_token and code', async () => {
            let capturedUrl, capturedOptions;
            vi.stubGlobal('fetch', async (url, options) => {
                capturedUrl = url;
                capturedOptions = options;
                return { ok: true, json: async () => ({ access_token: 'jwt' }) };
            });

            await window.apiClient.twoFactorRecovery('challenge-xyz', 'RECOVERY-CODE-001');
            expect(capturedUrl).toBe('/api/auth/2fa/recovery');
            expect(capturedOptions.method).toBe('POST');
            expect(capturedOptions.headers['Content-Type']).toBe('application/json');
            expect(JSON.parse(capturedOptions.body)).toEqual({ challenge_token: 'challenge-xyz', code: 'RECOVERY-CODE-001' });
        });

        it('twoFactorDisable should POST to /api/auth/2fa/disable with Authorization header, code, and password', async () => {
            let capturedUrl, capturedOptions;
            vi.stubGlobal('fetch', async (url, options) => {
                capturedUrl = url;
                capturedOptions = options;
                return { ok: true, json: async () => ({}) };
            });

            await window.apiClient.twoFactorDisable('my-jwt', '123456', 'mypassword');
            expect(capturedUrl).toBe('/api/auth/2fa/disable');
            expect(capturedOptions.method).toBe('POST');
            expect(capturedOptions.headers['Authorization']).toBe('Bearer my-jwt');
            expect(JSON.parse(capturedOptions.body)).toEqual({ code: '123456', password: 'mypassword' });
        });

        it('twoFactorDisable should return the raw response', async () => {
            vi.stubGlobal('fetch', async () => ({ ok: false, status: 400, json: async () => ({}) }));

            const response = await window.apiClient.twoFactorDisable('my-jwt', 'wrong', 'pass');
            expect(response.ok).toBe(false);
        });
    });

    describe('changePassword', () => {
        it('should send POST with auth header and credentials', async () => {
            const mockFetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: 'Password has been changed' }) });
            vi.stubGlobal('fetch', mockFetch);

            const result = await window.apiClient.changePassword('token123', 'old', 'newpass123');
            expect(result.ok).toBe(true);
            expect(mockFetch).toHaveBeenCalledWith('/api/auth/change-password', expect.objectContaining({
                method: 'POST',
                headers: expect.objectContaining({ 'Authorization': 'Bearer token123' }),
            }));
        });
    });

    describe('listAppTokens', () => {
        it('returns parsed body on 200', async () => {
            const expected = { active: [{ id: 'a' }], revoked: [] };
            vi.stubGlobal('fetch', createMockFetch({ '/api/user/app-tokens': { data: expected } }));
            const result = await window.apiClient.listAppTokens('jwt-tok');
            expect(result).toEqual(expected);
        });

        it('returns null when token is falsy', async () => {
            const result = await window.apiClient.listAppTokens(null);
            expect(result).toBeNull();
        });

        it('returns null on non-2xx', async () => {
            vi.stubGlobal('fetch', createMockFetch({ '/api/user/app-tokens': { status: 401 } }));
            const result = await window.apiClient.listAppTokens('jwt-tok');
            expect(result).toBeNull();
        });

        it('sends Authorization header', async () => {
            const fetchSpy = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ active: [], revoked: [] }) }));
            vi.stubGlobal('fetch', fetchSpy);
            await window.apiClient.listAppTokens('jwt-tok');
            expect(fetchSpy.mock.calls[0][0]).toContain('/api/user/app-tokens');
            expect(fetchSpy.mock.calls[0][1].headers.Authorization).toBe('Bearer jwt-tok');
        });
    });

    describe('mintAppToken', () => {
        it('returns wrapped {ok, status, body} on 201', async () => {
            const body = { id: 'tok-1', name: 'kiosk', scopes: ['collection:read'], token: 'dscg_secret', created_at: '2026-05-26T00:00:00Z' };
            vi.stubGlobal('fetch', createMockFetch({ '/api/user/app-tokens': { status: 201, data: body } }));
            const result = await window.apiClient.mintAppToken('jwt-tok', 'kiosk', ['collection:read']);
            expect(result.ok).toBe(true);
            expect(result.status).toBe(201);
            expect(result.body).toEqual(body);
        });

        it('returns {ok:false, status:0, body:null} when token is falsy', async () => {
            const result = await window.apiClient.mintAppToken('', 'kiosk', ['collection:read']);
            expect(result).toEqual({ ok: false, status: 0, body: null });
        });

        it('returns wrapped error body on 4xx', async () => {
            const body = { detail: 'Unknown scope(s): foo' };
            vi.stubGlobal('fetch', createMockFetch({ '/api/user/app-tokens': { status: 400, data: body } }));
            const result = await window.apiClient.mintAppToken('jwt-tok', 'kiosk', ['foo']);
            expect(result.ok).toBe(false);
            expect(result.status).toBe(400);
            expect(result.body).toEqual(body);
        });

        it('sets body to null and still returns wrapper when JSON parsing throws', async () => {
            vi.stubGlobal('fetch', async () => ({
                ok: false, status: 500,
                json: async () => { throw new Error('bad json'); },
            }));
            const result = await window.apiClient.mintAppToken('jwt-tok', 'kiosk', ['collection:read']);
            expect(result.ok).toBe(false);
            expect(result.status).toBe(500);
            expect(result.body).toBeNull();
        });

        it('sends JSON body and Authorization header', async () => {
            const fetchSpy = vi.fn(async () => ({ ok: true, status: 201, json: async () => ({}) }));
            vi.stubGlobal('fetch', fetchSpy);
            await window.apiClient.mintAppToken('jwt-tok', 'GRUVAX kiosk', ['collection:read']);
            const [, opts] = fetchSpy.mock.calls[0];
            expect(opts.method).toBe('POST');
            expect(opts.headers.Authorization).toBe('Bearer jwt-tok');
            expect(opts.headers['Content-Type']).toBe('application/json');
            expect(JSON.parse(opts.body)).toEqual({ name: 'GRUVAX kiosk', scopes: ['collection:read'] });
        });
    });

    describe('revokeAppToken', () => {
        it('returns true on 204', async () => {
            vi.stubGlobal('fetch', async () => ({ ok: true, status: 204, json: async () => ({}) }));
            const result = await window.apiClient.revokeAppToken('jwt-tok', 'tok-1');
            expect(result).toBe(true);
        });

        it('returns false on 404', async () => {
            vi.stubGlobal('fetch', async () => ({ ok: false, status: 404, json: async () => ({}) }));
            const result = await window.apiClient.revokeAppToken('jwt-tok', 'tok-1');
            expect(result).toBe(false);
        });

        it('returns false when token is falsy', async () => {
            const result = await window.apiClient.revokeAppToken(null, 'tok-1');
            expect(result).toBe(false);
        });

        it('returns false when tokenId is falsy', async () => {
            const result = await window.apiClient.revokeAppToken('jwt-tok', '');
            expect(result).toBe(false);
        });

        it('uri-encodes the tokenId path segment', async () => {
            const fetchSpy = vi.fn(async () => ({ ok: true, status: 204 }));
            vi.stubGlobal('fetch', fetchSpy);
            await window.apiClient.revokeAppToken('jwt-tok', 'has space & slash/?');
            expect(fetchSpy.mock.calls[0][0]).toContain('has%20space%20%26%20slash%2F%3F');
            expect(fetchSpy.mock.calls[0][1].method).toBe('DELETE');
        });
    });

    describe('_checkAuthResponse (regression migration-regression-ponr)', () => {
        beforeEach(() => {
            window.authManager = {
                isLoggedIn: vi.fn().mockReturnValue(true),
                clear: vi.fn(),
                notify: vi.fn(),
            };
        });

        it('clears and notifies authManager on a 401 response', async () => {
            vi.stubGlobal('fetch', async () => ({ ok: false, status: 401, json: async () => ({}) }));

            await window.apiClient.getUserCollection('expired-token');

            expect(window.authManager.clear).toHaveBeenCalledTimes(1);
            expect(window.authManager.notify).toHaveBeenCalledTimes(1);
        });

        it('does not touch authManager on a non-401 error response', async () => {
            vi.stubGlobal('fetch', async () => ({ ok: false, status: 500, json: async () => ({}) }));

            await window.apiClient.getUserCollection('some-token');

            expect(window.authManager.clear).not.toHaveBeenCalled();
            expect(window.authManager.notify).not.toHaveBeenCalled();
        });

        it('does not touch authManager on a successful response', async () => {
            vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, json: async () => ({ releases: [], total: 0 }) }));

            await window.apiClient.getUserCollection('valid-token');

            expect(window.authManager.clear).not.toHaveBeenCalled();
            expect(window.authManager.notify).not.toHaveBeenCalled();
        });

        it('does not throw when window.authManager is not yet set', async () => {
            delete window.authManager;
            vi.stubGlobal('fetch', async () => ({ ok: false, status: 401, json: async () => ({}) }));

            await expect(window.apiClient.getUserCollection('expired-token')).resolves.toBeNull();
        });

        it('is applied across the other authenticated user-data/app-token methods too', async () => {
            vi.stubGlobal('fetch', async () => ({ ok: false, status: 401, json: async () => ({}) }));

            await window.apiClient.getUserWantlist('expired-token');
            await window.apiClient.getUserRecommendations('expired-token');
            await window.apiClient.getUserCollectionStats('expired-token');
            await window.apiClient.listAppTokens('expired-token');
            await window.apiClient.getMe('expired-token');
            await window.apiClient.getSyncStatus('expired-token');
            await window.apiClient.postActivityEvent('expired-token', 'recommendation.opened', 'imp-1', 'item-1');
            await window.apiClient.getConsent('expired-token');
            await window.apiClient.setConsent('expired-token', 'analytics', true);
            await window.apiClient.requestExport('expired-token');
            await window.apiClient.getFitProfile('expired-token', '249504');

            expect(window.authManager.clear).toHaveBeenCalledTimes(11);
            expect(window.authManager.notify).toHaveBeenCalledTimes(11);
        });
    });

    describe('_checkAuthResponse on credential re-check endpoints (gm-graph-explorer-8ww.2)', () => {
        // changePassword, twoFactorDisable, and requestErasure all re-authenticate the
        // caller with their own password (and TOTP code, where relevant), so a wrong
        // credential answers with 401 the same as an expired session would. Unlike the
        // plain authenticated calls above, a bare 401 here must NOT end the session; only
        // a 401 carrying WWW-Authenticate — the API's signal that the bearer token itself
        // failed validation — should.
        beforeEach(() => {
            window.authManager = {
                isLoggedIn: vi.fn().mockReturnValue(true),
                clear: vi.fn(),
                notify: vi.fn(),
            };
        });

        function fetchReturning401(wwwAuthenticate) {
            return async () => ({
                ok: false,
                status: 401,
                json: async () => ({ detail: 'Incorrect password' }),
                headers: { get: (name) => (name === 'WWW-Authenticate' ? wwwAuthenticate ?? null : null) },
            });
        }

        it('keeps the session on a wrong erasure password', async () => {
            vi.stubGlobal('fetch', fetchReturning401(null));

            await window.apiClient.requestErasure('token', 'wrong-password');

            expect(window.authManager.clear).not.toHaveBeenCalled();
            expect(window.authManager.notify).not.toHaveBeenCalled();
        });

        it('ends the session when the erasure 401 carries WWW-Authenticate', async () => {
            vi.stubGlobal('fetch', fetchReturning401('Bearer'));

            await window.apiClient.requestErasure('expired-token', 'whatever');

            expect(window.authManager.clear).toHaveBeenCalledOnce();
            expect(window.authManager.notify).toHaveBeenCalledOnce();
        });

        it('keeps the session on a wrong change-password credential', async () => {
            vi.stubGlobal('fetch', fetchReturning401(null));

            await window.apiClient.changePassword('token', 'wrong-current', 'new-password');

            expect(window.authManager.clear).not.toHaveBeenCalled();
            expect(window.authManager.notify).not.toHaveBeenCalled();
        });

        it('ends the session when the change-password 401 carries WWW-Authenticate', async () => {
            vi.stubGlobal('fetch', fetchReturning401('Bearer'));

            await window.apiClient.changePassword('expired-token', 'whatever', 'new-password');

            expect(window.authManager.clear).toHaveBeenCalledOnce();
            expect(window.authManager.notify).toHaveBeenCalledOnce();
        });

        it('keeps the session on a wrong 2FA-disable credential', async () => {
            vi.stubGlobal('fetch', fetchReturning401(null));

            await window.apiClient.twoFactorDisable('token', '000000', 'wrong-password');

            expect(window.authManager.clear).not.toHaveBeenCalled();
            expect(window.authManager.notify).not.toHaveBeenCalled();
        });

        it('ends the session when the 2FA-disable 401 carries WWW-Authenticate', async () => {
            vi.stubGlobal('fetch', fetchReturning401('Bearer'));

            await window.apiClient.twoFactorDisable('expired-token', '000000', 'whatever');

            expect(window.authManager.clear).toHaveBeenCalledOnce();
            expect(window.authManager.notify).toHaveBeenCalledOnce();
        });
    });

    describe('getFitProfile', () => {
        const profile = {
            release: { id: '249504', gm_id: 'gm-rel-1', title: 'Never Gonna Give You Up', artist: 'Rick Astley', year: 1987, media_families: ['vinyl'], rarity: { score: 0.4, tier: 'common' } },
            fit: 0.62,
            components: {
                affinity: { score: 0.5, evidence: ['shares artist Rick Astley with 2 releases you hold'] },
                novelty: { score: 0.4, evidence: [] },
                bridge: { score: 0.0, evidence: [] },
                depth: { score: 0.2, evidence: [] },
                redundancy: { score: 0.0, evidence: [] },
            },
            confidence: 'exact',
            policy_id: 'cratefit_v0',
            fit_version: 'cratefit_v0',
            impression_id: 'imp-fit-1',
        };

        it('returns null without a token rather than issuing a request', async () => {
            const fetchSpy = vi.fn();
            vi.stubGlobal('fetch', fetchSpy);

            expect(await window.apiClient.getFitProfile(null, '249504')).toBeNull();
            expect(fetchSpy).not.toHaveBeenCalled();
        });

        it('returns null without a release id rather than issuing a request', async () => {
            const fetchSpy = vi.fn();
            vi.stubGlobal('fetch', fetchSpy);

            expect(await window.apiClient.getFitProfile('token', '')).toBeNull();
            expect(fetchSpy).not.toHaveBeenCalled();
        });

        it('GETs the contracted fit route with the bearer header and returns the profile', async () => {
            let capturedUrl;
            let capturedOptions;
            vi.stubGlobal('fetch', async (url, options) => {
                capturedUrl = url;
                capturedOptions = options;
                return { ok: true, status: 200, json: async () => profile };
            });

            const result = await window.apiClient.getFitProfile('valid-token', '249504');

            expect(capturedUrl).toBe('/api/fit/release/249504');
            expect(capturedOptions.headers.Authorization).toBe('Bearer valid-token');
            expect(result).toEqual(profile);
        });

        it('percent-encodes the release id into the path', async () => {
            let capturedUrl;
            vi.stubGlobal('fetch', async (url) => {
                capturedUrl = url;
                return { ok: true, status: 200, json: async () => profile };
            });

            await window.apiClient.getFitProfile('valid-token', 'a b/c');

            expect(capturedUrl).toBe('/api/fit/release/a%20b%2Fc');
        });

        it('returns null on a 404 for a release the graph does not carry', async () => {
            vi.stubGlobal('fetch', async () => ({ ok: false, status: 404, json: async () => ({ error: "Release '1' not found" }) }));

            expect(await window.apiClient.getFitProfile('valid-token', '1')).toBeNull();
        });

        it('returns null on a 401 and reconciles auth state', async () => {
            window.authManager = { isLoggedIn: vi.fn().mockReturnValue(true), clear: vi.fn(), notify: vi.fn() };
            vi.stubGlobal('fetch', async () => ({ ok: false, status: 401, json: async () => ({}) }));

            expect(await window.apiClient.getFitProfile('expired-token', '249504')).toBeNull();
            expect(window.authManager.clear).toHaveBeenCalledTimes(1);
            expect(window.authManager.notify).toHaveBeenCalledTimes(1);
            delete window.authManager;
        });
    });

    describe('activity, consent, export, and erasure methods', () => {
        describe('postActivityEvent', () => {
            it('should return not-ok envelope without token', async () => {
                const result = await window.apiClient.postActivityEvent(null, 'recommendation.opened', 'imp-1', 'item-1');
                expect(result).toEqual({ ok: false, status: 0, body: null });
            });

            it('should POST to /api/activity/events with the event body and auth header', async () => {
                let capturedUrl;
                let capturedOptions;
                vi.stubGlobal('fetch', async (url, options) => {
                    capturedUrl = url;
                    capturedOptions = options;
                    return {
                        ok: true,
                        status: 202,
                        json: async () => ({ recorded: true, event_type: 'recommendation.opened', impression_id: 'imp-1' }),
                    };
                });

                const result = await window.apiClient.postActivityEvent('token', 'recommendation.opened', 'imp-1', 'item-1');

                expect(capturedUrl).toBe('/api/activity/events');
                expect(capturedOptions.method).toBe('POST');
                expect(capturedOptions.headers['Authorization']).toBe('Bearer token');
                expect(JSON.parse(capturedOptions.body)).toEqual({
                    event_type: 'recommendation.opened',
                    impression_id: 'imp-1',
                    item_id: 'item-1',
                });
                expect(result).toEqual({
                    ok: true,
                    status: 202,
                    body: { recorded: true, event_type: 'recommendation.opened', impression_id: 'imp-1' },
                });
            });

            it('should surface a 401 response in the envelope', async () => {
                vi.stubGlobal('fetch', async () => ({ ok: false, status: 401, json: async () => ({ detail: 'Not authenticated' }) }));

                const result = await window.apiClient.postActivityEvent('bad-token', 'recommendation.saved', 'imp-1', 'item-1');

                expect(result.ok).toBe(false);
                expect(result.status).toBe(401);
            });
        });

        describe('getConsent', () => {
            it('should return null without token', async () => {
                const result = await window.apiClient.getConsent(null);
                expect(result).toBeNull();
            });

            it('should GET /api/user/consent with the auth header', async () => {
                let capturedUrl;
                let capturedOptions;
                const purposes = [
                    { purpose: 'analytics', granted: true, granted_at: '2026-01-01T00:00:00Z', revoked_at: null },
                    { purpose: 'model_training', granted: false, granted_at: null, revoked_at: null },
                ];
                vi.stubGlobal('fetch', async (url, options) => {
                    capturedUrl = url;
                    capturedOptions = options;
                    return { ok: true, json: async () => ({ purposes }) };
                });

                const result = await window.apiClient.getConsent('token');

                expect(capturedUrl).toBe('/api/user/consent');
                expect(capturedOptions.headers['Authorization']).toBe('Bearer token');
                expect(result).toEqual({ purposes });
            });

            it('should return null on a 401 response', async () => {
                vi.stubGlobal('fetch', async () => ({ ok: false, status: 401, json: async () => ({}) }));

                const result = await window.apiClient.getConsent('bad-token');
                expect(result).toBeNull();
            });
        });

        describe('setConsent', () => {
            it('should return null without token', async () => {
                const result = await window.apiClient.setConsent(null, 'analytics', true);
                expect(result).toBeNull();
            });

            it('should PUT to /api/user/consent/{purpose} with the granted body and auth header', async () => {
                let capturedUrl;
                let capturedOptions;
                vi.stubGlobal('fetch', async (url, options) => {
                    capturedUrl = url;
                    capturedOptions = options;
                    return { ok: true, json: async () => ({ purpose: 'analytics', granted: true, changed: true }) };
                });

                const result = await window.apiClient.setConsent('token', 'analytics', true);

                expect(capturedUrl).toBe('/api/user/consent/analytics');
                expect(capturedOptions.method).toBe('PUT');
                expect(capturedOptions.headers['Authorization']).toBe('Bearer token');
                expect(JSON.parse(capturedOptions.body)).toEqual({ granted: true });
                expect(result).toEqual({ purpose: 'analytics', granted: true, changed: true });
            });

            it('should return null on a 401 response', async () => {
                vi.stubGlobal('fetch', async () => ({ ok: false, status: 401, json: async () => ({}) }));

                const result = await window.apiClient.setConsent('bad-token', 'analytics', false);
                expect(result).toBeNull();
            });
        });

        describe('requestExport', () => {
            it('should return null without token', async () => {
                const result = await window.apiClient.requestExport(null);
                expect(result).toBeNull();
            });

            it('should GET /api/user/export with the auth header and return a Blob', async () => {
                let capturedUrl;
                let capturedOptions;
                const ndjsonBlob = new Blob(['{"kind":"event"}\n'], { type: 'application/x-ndjson' });
                vi.stubGlobal('fetch', async (url, options) => {
                    capturedUrl = url;
                    capturedOptions = options;
                    return { ok: true, blob: async () => ndjsonBlob };
                });

                const result = await window.apiClient.requestExport('token');

                expect(capturedUrl).toBe('/api/user/export');
                expect(capturedOptions.headers['Authorization']).toBe('Bearer token');
                expect(result).toBeInstanceOf(Blob);
            });

            it('should return null on a 401 response', async () => {
                vi.stubGlobal('fetch', async () => ({ ok: false, status: 401, json: async () => ({}) }));

                const result = await window.apiClient.requestExport('bad-token');
                expect(result).toBeNull();
            });
        });

        describe('requestErasure', () => {
            it('should return not-ok envelope without token', async () => {
                const result = await window.apiClient.requestErasure(null, 'password');
                expect(result).toEqual({ ok: false, status: 0, body: null });
            });

            it('should POST to /api/user/erasure with the password, TOTP code, and auth header', async () => {
                let capturedUrl;
                let capturedOptions;
                vi.stubGlobal('fetch', async (url, options) => {
                    capturedUrl = url;
                    capturedOptions = options;
                    return {
                        ok: true,
                        status: 202,
                        json: async () => ({ erasure_id: 'era-1', events_deleted: 3, impressions_deleted: 2, incomplete: [] }),
                    };
                });

                const result = await window.apiClient.requestErasure('token', 'my-password', '123456');

                expect(capturedUrl).toBe('/api/user/erasure');
                expect(capturedOptions.method).toBe('POST');
                expect(capturedOptions.headers['Authorization']).toBe('Bearer token');
                expect(JSON.parse(capturedOptions.body)).toEqual({ password: 'my-password', code: '123456' });
                expect(result).toEqual({
                    ok: true,
                    status: 202,
                    body: { erasure_id: 'era-1', events_deleted: 3, impressions_deleted: 2, incomplete: [] },
                });
            });

            it('should omit the TOTP code when not provided', async () => {
                let capturedOptions;
                vi.stubGlobal('fetch', async (_url, options) => {
                    capturedOptions = options;
                    return { ok: true, status: 202, json: async () => ({ erasure_id: 'era-1' }) };
                });

                await window.apiClient.requestErasure('token', 'my-password');

                expect(JSON.parse(capturedOptions.body)).toEqual({ password: 'my-password', code: null });
            });

            it('should surface a 401 response in the envelope', async () => {
                vi.stubGlobal('fetch', async () => ({ ok: false, status: 401, json: async () => ({ detail: 'Incorrect password' }) }));

                const result = await window.apiClient.requestErasure('token', 'wrong-password');

                expect(result.ok).toBe(false);
                expect(result.status).toBe(401);
                expect(result.body).toEqual({ detail: 'Incorrect password' });
            });
        });
    });
});
