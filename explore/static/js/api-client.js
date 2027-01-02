/** An API answer with an error status, for the calls that reject rather than resolve to a fallback. */
class ApiError extends Error {
    constructor(status, message, { retryAfter = null } = {}) {
        super(message);
        this.name = 'ApiError';
        this.status = status;
        // Seconds the API asked the caller to wait (Retry-After), or null when it did not say.
        this.retryAfter = retryAfter;
    }
}

class ApiClient {
    constructor(transport = new window.ApiTransport()) {
        this._transport = transport;
        this._nlqSession = null;
    }

    /**
     * Detect an expired/revoked JWT (401) on an authenticated request and
     * reconcile client-side auth state immediately, instead of silently
     * collapsing it into the same "return null" path as any other error —
     * which otherwise leaves the nav showing a stale logged-in user while
     * every authenticated feature quietly goes dead (migration-regression-ponr).
     *
     * Pass `{ credentialRecheck: true }` for a route that re-authenticates
     * the caller with their own password or TOTP code, so a wrong credential
     * (also a 401) does not end the session — see
     * `ApiTransport.checkAuthResponse`.
     * @param {Response} response
     * @param {{credentialRecheck?: boolean}} [options]
     */
    _checkAuthResponse(response, options) {
        this._transport.checkAuthResponse(response, options);
    }

    /**
     * Autocomplete search.
     *
     * An HTTP error rejects with an `ApiError` carrying the status, so a caller can tell "nothing
     * matches" (an empty array) from "the catalog could not be asked" — the two need different words.
     * @param {string} query - Search query
     * @param {string} type - Entity type (artist, genre, label, style)
     * @param {number} limit - Max results
     * @returns {Promise<Array>} Search results
     * @throws {ApiError} when the API answers with an error status
     */
    async autocomplete(query, type, limit = 10) {
        const params = new URLSearchParams({ q: query, type, limit: String(limit) });
        const response = await this._transport.fetch(`/api/autocomplete?${params}`);
        if (!response.ok) throw new ApiError(response.status, `autocomplete answered ${response.status}`);
        const data = await this._transport.readJson(response);
        return data.results || [];
    }

    /**
     * Explore an entity (center node + categories).
     *
     * For type=label the label's node id is sent with the name whenever it is known, so a label that
     * shares its name with another is explored by its own id. The name is still sent for APIs that
     * predate the id parameter. A 409 (a bare label name matched several labels) resolves to
     * `{ ambiguous: true, name, candidates: [{id, name}] }`.
     *
     * Any other error status resolves to `{ failed: true, status }`, so the caller can say why
     * nothing was drawn: a 404 means no entity has that name, a 5xx that the catalog (or the proxy
     * in front of it) is unavailable.
     *
     * @param {string} name - Entity name
     * @param {string} type - Entity type
     * @param {string|null} [id] - Label node id (type=label only)
     * @returns {Promise<Object>} Explore data, an ambiguity result, or a failure result
     */
    async explore(name, type, id = null) {
        const params = new URLSearchParams(this._labelQuery({ name, type }, type, id));
        const response = await this._transport.fetch(`/api/explore?${params}`);
        if (response.status === 409) return this._readAmbiguity(response, name);
        if (!response.ok) return { failed: true, status: response.status };
        return this._transport.readJson(response);
    }

    /**
     * Add the label id to query params for type=label. Other types never send one.
     * @private
     */
    _labelQuery(query, type, id) {
        if (type === 'label' && id) return { ...query, id };
        return query;
    }

    /**
     * Read a 409 body into an ambiguity result. An unreadable body still resolves, with no candidates.
     * @private
     */
    async _readAmbiguity(response, name) {
        const body = await Promise.resolve(this._transport.readJson(response)).catch(() => null);
        return { ambiguous: true, name, candidates: Array.isArray(body?.candidates) ? body.candidates : [] };
    }

    /**
     * Discography Strata: one artist's credit, master, and release planes inside a node budget.
     *
     * The route pages server-side: an aggregate's id is a `focus` cursor, and drilling in is
     * another request for that cursor and a `page`. A signed-in caller's token adds their
     * collector state; without one the body carries none. Errors are answers the view words for
     * itself (a 422 for a root above the release ceiling, a 504 for a read past its bound), so the
     * status and body come back rather than a bare null.
     *
     * @param {string} artistId - The root artist's id
     * @param {{focus?: string|null, page?: number, budget?: string}} [options]
     * @param {string|null} [token] - JWT, for the caller's collector state
     * @returns {Promise<{ok: boolean, status: number, body: Object|null}>}
     */
    async getStrata(artistId, { focus = null, page = 0, budget = null } = {}, token = null) {
        const params = new URLSearchParams({ artist_id: String(artistId) });
        if (budget) params.set('budget', budget);
        if (focus) {
            params.set('focus', focus);
            params.set('page', String(page));
        }
        const headers = token ? { 'Authorization': `Bearer ${token}` } : {};
        const response = await this._transport.fetch(`/api/explore/strata?${params}`, { headers });
        if (token) this._checkAuthResponse(response);
        const body = await this._transport.readJson(response).catch(() => null);
        return { ok: response.ok, status: response.status, body };
    }

    /**
     * Expand a category to get child nodes (paginated).
     * @param {string} nodeId - Parent entity name
     * @param {string} type - Parent entity type
     * @param {string} category - Category to expand
     * @param {number} limit - Max results per page
     * @param {number} offset - Number of results to skip
     * @param {number|null} [beforeYear] - Upper year bound
     * @param {string|null} [id] - Parent label node id (type=label only). node_id stays the name.
     * @returns {Promise<{children: Array, total: number, offset: number, limit: number, has_more: boolean}|{ambiguous: true, name: string, candidates: Array}>}
     *   A 409 (the parent name matches several labels) resolves to an ambiguity result.
     */
    async expand(nodeId, type, category, limit = 50, offset = 0, beforeYear = null, id = null) {
        const query = this._labelQuery({
            node_id: nodeId,
            type,
            category,
            limit: String(limit),
            offset: String(offset),
        }, type, id);
        const params = new URLSearchParams(query);
        if (beforeYear !== null) {
            params.set('before_year', String(beforeYear));
        }
        const response = await this._transport.fetch(`/api/expand?${params}`);
        if (response.status === 409) return this._readAmbiguity(response, nodeId);
        if (!response.ok) return { children: [], total: 0, offset, limit, has_more: false };
        return this._transport.readJson(response);
    }

    /**
     * The body of a 404 or 400 when it is the catalog's own answer about the record, else null.
     *
     * catalog-api says what it found in an `error` field ("Artist 'X' not found"). A bare
     * `{"detail": "Not Found"}` is a route-level 404 instead: this service's own proxy refusing the
     * path, or a catalog route that is not there. Nobody looked the record up, so that is a failure
     * to report, never a statement that the record does not exist.
     * @param {Response} response
     * @returns {Promise<{error: string}|null>}
     */
    async _readCatalogAnswer(response) {
        const body = await Promise.resolve(this._transport.readJson(response)).catch(() => null);
        return body && typeof body.error === 'string' ? body : null;
    }

    /**
     * Get full details for a node.
     *
     * A 404 the catalog answered resolves to `{ notFound: true, error }`. Anything else that is not
     * details, a 404 nobody looked behind included, resolves to null: the lookup did not happen.
     * @param {string} nodeId - Node ID
     * @param {string} type - Node type
     * @returns {Promise<Object|{notFound: true, error: string}|null>} Node details
     */
    async getNodeDetails(nodeId, type) {
        const params = new URLSearchParams({ type });
        const response = await this._transport.fetch(`/api/node/${encodeURIComponent(nodeId)}?${params}`);
        if (response.status === 404) {
            const answer = await this._readCatalogAnswer(response);
            return answer ? { notFound: true, error: answer.error } : null;
        }
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    /**
     * Get time-series trends data.
     *
     * For type=label the label's node id is sent alongside the name whenever it is known: the id picks
     * one label when several share the name, and the name is still sent so an API that predates the id
     * parameter keeps working. Other types send the name only.
     *
     * A 409 means a bare label name matched several labels. It resolves to
     * `{ ambiguous: true, name, candidates: [{id, name}] }` so the caller can ask which one was meant.
     *
     * @param {string} name - Entity name
     * @param {string} type - Entity type
     * @param {string|null} [id] - Label node id (type=label only)
     * @returns {Promise<Object|null>} Trends data, an ambiguity result, or null
     */
    async getTrends(name, type, id = null) {
        const query = { name, type };
        if (type === 'label' && id) query.id = id;
        const params = new URLSearchParams(query);
        const response = await this._transport.fetch(`/api/trends?${params}`);
        if (response.status === 409) {
            const body = await Promise.resolve(this._transport.readJson(response)).catch(() => null);
            return { ambiguous: true, name, candidates: Array.isArray(body?.candidates) ? body.candidates : [] };
        }
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    /**
     * Get min/max release year for the slider bounds.
     * @returns {Promise<{min_year: number|null, max_year: number|null}>}
     */
    async getYearRange() {
        const response = await this._transport.fetch('/api/explore/year-range');
        if (!response.ok) return { min_year: null, max_year: null };
        return this._transport.readJson(response);
    }

    /**
     * Get genre/style first-appearance years up to a given year.
     * @param {number} beforeYear - Upper year bound
     * @returns {Promise<{genres: Array, styles: Array}>}
     */
    async getGenreEmergence(beforeYear) {
        const params = new URLSearchParams({ before_year: String(beforeYear) });
        const response = await this._transport.fetch(`/api/explore/genre-emergence?${params}`);
        if (!response.ok) return { genres: [], styles: [] };
        return this._transport.readJson(response);
    }

    /**
     * Save a graph snapshot.
     * @param {Array<{id: string, type: string}>} nodes - Node list
     * @param {{id: string, type: string}} center - Center node
     * @returns {Promise<Object|null>} Snapshot response with token and url
     */
    async saveSnapshot(nodes, center, token) {
        const headers = { 'Content-Type': 'application/json' };
        if (token) headers['Authorization'] = `Bearer ${token}`;
        const response = await this._transport.fetch('/api/snapshot', {
            method: 'POST',
            headers,
            body: JSON.stringify({ nodes, center }),
        });
        this._checkAuthResponse(response);
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    /**
     * Restore a graph snapshot by token.
     * @param {string} token - Snapshot token
     * @returns {Promise<Object|null>} Snapshot restore response
     */
    async restoreSnapshot(token) {
        const response = await this._transport.fetch(`/api/snapshot/${encodeURIComponent(token)}`);
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    /**
     * Find shortest path between two named entities.
     * @param {string} fromName - Source entity name
     * @param {string} fromType - Source entity type (artist, genre, label, style)
     * @param {string} toName - Target entity name
     * @param {string} toType - Target entity type
     * @param {number} maxDepth - Max traversal depth (1-15, default 10)
     * @param {{fromId?: string|null, toId?: string|null}} [ids] - Label node ids for the ends that are
     *   labels. An end that is a label with a known id sends `from_id`/`to_id` with its name, so a label
     *   that shares its name with another resolves to the one picked. Other ends send the name only.
     *   The name is always sent, for APIs that predate the id parameter.
     *   A 409 (a bare label name matched several labels) resolves to an ambiguity result listing the candidates.
     *
     * @returns {Promise<{found: boolean, length: number|null, path: Array}|{notFound: boolean, error: string}|{ambiguous: true, error: string, candidates: Array}|null>}
     */
    async findPath(fromName, fromType, toName, toType, maxDepth = 10, { fromId = null, toId = null } = {}) {
        const params = new URLSearchParams({
            from_name: fromName,
            from_type: fromType,
            to_name: toName,
            to_type: toType,
            max_depth: String(maxDepth),
        });
        if (fromType === 'label' && fromId) params.set('from_id', String(fromId));
        if (toType === 'label' && toId) params.set('to_id', String(toId));
        const response = await this._transport.fetch(`/api/path?${params}`);
        if (response.status === 409) {
            const body = await Promise.resolve(this._transport.readJson(response)).catch(() => null);
            return {
                ambiguous: true,
                error: body?.error || 'A label name matches several labels.',
                candidates: Array.isArray(body?.candidates) ? body.candidates : [],
            };
        }
        if (response.status === 404) {
            const data = await this._transport.readJson(response);
            return { notFound: true, error: data.error || 'Entity not found' };
        }
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    /**
     * Full-text search across all entity types.
     * @param {string} q - Search query (min 3 chars)
     * @param {string[]} types - Entity types to search (artist, label, master, release)
     * @param {string[]} genres - Genre filter
     * @param {number|null} yearMin - Minimum release year
     * @param {number|null} yearMax - Maximum release year
     * @param {number} limit - Results per page
     * @param {number} offset - Pagination offset
     * @param {string[]} media - Media family or medium ids (repeated `media` params)
     * @param {string[]} countries - Release countries (ADR 0011, repeated `country` params)
     * @returns {Promise<Object|null>} Search results with facets and pagination
     */
    async search(q, types = [], genres = [], yearMin = null, yearMax = null, limit = 20, offset = 0, media = [], countries = []) {
        const params = new URLSearchParams({ q, limit: String(limit), offset: String(offset) });
        if (types.length) params.set('types', types.join(','));
        if (genres.length) params.set('genres', genres.join(','));
        if (yearMin != null) params.set('year_min', String(yearMin));
        if (yearMax != null) params.set('year_max', String(yearMax));
        // Repeated, not comma-joined: the producer reads `media` as a multi-value
        // param so a family id and a medium id can be mixed in one filter.
        media.forEach(m => params.append('media', m));
        // Repeated for the same reason, and sent exactly as the catalog stores the
        // value: the producer matches a release country literally, so folding case
        // or trimming punctuation here would ask for a country no row carries.
        countries.forEach(c => params.append('country', c));
        const response = await this._transport.fetch(`/api/search?${params}`);
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    /**
     * Resolve one catalogue identifier to the release or releases carrying it.
     *
     * Public exactly as search is, and deliberately sends no token: the gesture
     * this serves is somebody in a shop with a record in one hand, who cannot
     * sign in to ask what they are holding.
     *
     * A miss is reported rather than flattened into the error case. The three
     * answers are different things to say to a collector — "no record carries
     * that barcode", "that is not a namespace you can look up", and "the
     * service did not answer" — and only the first two are facts about their
     * record. The shape mirrors `findPath`, the other route whose 404 is an
     * answer rather than a failure. A 404 or 400 without the catalog's `error`
     * is not one of those answers (see `_readCatalogAnswer`): nobody looked, so
     * it resolves to null like any other failure.
     *
     * @param {string} provider - An alias namespace: barcode, catalog_number, matrix
     * @param {string} value - The identifier as the collector typed or scanned it
     * @returns {Promise<Object|{notFound: boolean, error: string}|null>}
     */
    async lookup(provider, value) {
        if (!provider || !value) return null;
        const response = await this._transport.fetch(
            `/api/lookup/${encodeURIComponent(provider)}/${encodeURIComponent(value)}`,
        );
        if (response.status === 404 || response.status === 400) {
            const answer = await this._readCatalogAnswer(response);
            return answer ? { notFound: true, error: answer.error } : null;
        }
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    // --- Auth ---

    async register(email, password) {
        const response = await this._transport.fetch('/api/auth/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password }),
        });
        return response.status === 201;
    }

    async login(email, password) {
        const response = await this._transport.fetch('/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password }),
        });
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    async logout(token) {
        if (!token) return;
        await this._transport.fetch('/api/auth/logout', {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}` },
        });
    }

    async resetRequest(email) {
        const response = await this._transport.fetch('/api/auth/reset-request', {
            method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({ email }),
        });
        return response;
    }

    async resetConfirm(token, newPassword) {
        const response = await this._transport.fetch('/api/auth/reset-confirm', {
            method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({ token, new_password: newPassword }),
        });
        return response;
    }

    async twoFactorSetup(token) {
        const response = await this._transport.fetch('/api/auth/2fa/setup', {
            method: 'POST', headers: {'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json'},
        });
        this._checkAuthResponse(response);
        return response;
    }

    async twoFactorConfirm(token, code) {
        const response = await this._transport.fetch('/api/auth/2fa/confirm', {
            method: 'POST', headers: {'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json'},
            body: JSON.stringify({ code }),
        });
        this._checkAuthResponse(response);
        return response;
    }

    async twoFactorVerify(challengeToken, code) {
        const response = await this._transport.fetch('/api/auth/2fa/verify', {
            method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({ challenge_token: challengeToken, code }),
        });
        return response;
    }

    async twoFactorRecovery(challengeToken, code) {
        const response = await this._transport.fetch('/api/auth/2fa/recovery', {
            method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({ challenge_token: challengeToken, code }),
        });
        return response;
    }

    async twoFactorDisable(token, code, password) {
        const response = await this._transport.fetch('/api/auth/2fa/disable', {
            method: 'POST', headers: {'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json'},
            body: JSON.stringify({ code, password }),
        });
        this._checkAuthResponse(response, { credentialRecheck: true });
        return response;
    }

    async changePassword(token, currentPassword, newPassword) {
        const response = await this._transport.fetch('/api/auth/change-password', {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
        });
        this._checkAuthResponse(response, { credentialRecheck: true });
        return response;
    }

    async getMe(token) {
        if (!token) return null;
        const response = await this._transport.fetch('/api/auth/me', {
            headers: { 'Authorization': `Bearer ${token}` },
        });
        this._checkAuthResponse(response);
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    // --- Discogs OAuth ---

    /**
     * Start the Discogs OAuth flow.
     *
     * Never collapses a failure to null: the caller needs the HTTP status and
     * the API's own `detail` to tell the collector why connecting failed
     * (credentials not configured, Valkey unavailable, Discogs unreachable...).
     * @returns {Promise<DiscogsOAuthResult>}
     */
    async authorizeDiscogs(token) {
        if (!token) return { ok: false, status: 0, data: null, detail: null };
        return this._discogsOAuthRequest('/api/oauth/authorize/discogs', {
            headers: { 'Authorization': `Bearer ${token}` },
        });
    }

    /**
     * Exchange the Discogs verifier for an access token.
     * @returns {Promise<DiscogsOAuthResult>} `data` is `{connected, ...}` on success
     */
    async verifyDiscogs(token, state, oauthVerifier) {
        if (!token) return { ok: false, status: 0, data: null, detail: null };
        return this._discogsOAuthRequest('/api/oauth/verify/discogs', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
            body: JSON.stringify({ state, oauth_verifier: oauthVerifier }),
        });
    }

    /**
     * @typedef {object} DiscogsOAuthResult
     * @property {boolean} ok - true for a 2xx response
     * @property {number} status - HTTP status, or 0 when the request never got a response
     * @property {object|null} data - the parsed JSON body of a 2xx response
     * @property {string|null} detail - the API's `detail` string on failure, when it sent one
     */
    async _discogsOAuthRequest(resource, options) {
        let response;
        try {
            response = await this._transport.fetch(resource, options);
        } catch {
            return { ok: false, status: 0, data: null, detail: null };
        }
        this._checkAuthResponse(response);
        let body = null;
        try { body = await this._transport.readJson(response); } catch { /* non-JSON body */ }
        if (response.ok) return { ok: true, status: response.status, data: body, detail: null };
        const detail = typeof body?.detail === 'string' && body.detail.trim() ? body.detail.trim() : null;
        return { ok: false, status: response.status, data: null, detail };
    }

    async getDiscogsStatus(token) {
        if (!token) return null;
        const response = await this._transport.fetch('/api/oauth/status/discogs', {
            headers: { 'Authorization': `Bearer ${token}` },
        });
        this._checkAuthResponse(response);
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    async revokeDiscogs(token) {
        if (!token) return null;
        const response = await this._transport.fetch('/api/oauth/revoke/discogs', {
            method: 'DELETE',
            headers: { 'Authorization': `Bearer ${token}` },
        });
        this._checkAuthResponse(response);
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    // --- App tokens (third-party app authorization) ---

    /**
     * List the current user's active and revoked app tokens.
     * @returns {Promise<{active: object[], revoked: object[]} | null>}
     */
    async listAppTokens(token) {
        if (!token) return null;
        const response = await this._transport.fetch('/api/user/app-tokens', {
            headers: { 'Authorization': `Bearer ${token}` },
        });
        this._checkAuthResponse(response);
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    /**
     * Mint a new app token. Plaintext is returned ONCE and never recoverable.
     * @returns {Promise<{ok: boolean, status: number, body: object | null}>}
     */
    async mintAppToken(token, name, scopes) {
        if (!token) return { ok: false, status: 0, body: null };
        const response = await this._transport.fetch('/api/user/app-tokens', {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ name, scopes }),
        });
        this._checkAuthResponse(response);
        let body = null;
        try { body = await this._transport.readJson(response); } catch { /* no-op */ }
        return { ok: response.ok, status: response.status, body };
    }

    /**
     * Revoke (tombstone) an existing app token. Returns true on 204.
     * @returns {Promise<boolean>}
     */
    async revokeAppToken(token, tokenId) {
        if (!token || !tokenId) return false;
        const response = await this._transport.fetch(`/api/user/app-tokens/${encodeURIComponent(tokenId)}`, {
            method: 'DELETE',
            headers: { 'Authorization': `Bearer ${token}` },
        });
        this._checkAuthResponse(response);
        return response.status === 204;
    }

    // --- User data ---

    async getUserCollection(token, limit = 50, offset = 0) {
        if (!token) return null;
        const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
        const response = await this._transport.fetch(`/api/user/collection?${params}`, {
            headers: { 'Authorization': `Bearer ${token}` },
        });
        this._checkAuthResponse(response);
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    /**
     * Record one observation about a copy the caller holds (ADR 0009): a matrix inscription, a
     * grading, a purchase price. It never changes a want or an own.
     *
     * @param {string} token - JWT auth token
     * @param {string} copyId - The owned copy's native id
     * @param {{kind: string, value: string, source: string}} observation
     * @returns {Promise<{ok: boolean, status: number, body: Object|null}>}
     */
    async createObservation(token, copyId, observation) {
        if (!token || !copyId) return { ok: false, status: 0, body: null };
        const response = await this._transport.fetch(`/api/user/copies/${encodeURIComponent(copyId)}/observations`, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(observation),
        });
        this._checkAuthResponse(response);
        const body = await this._transport.readJson(response).catch(() => null);
        return { ok: response.ok, status: response.status, body };
    }

    /**
     * Preview a bounded, transient Missing scope for a Discogs artist or label.
     * The authenticated session identifies the owner; the request contains no owner id,
     * facts, or native-id mapping. Preserve the full response so callers can explain partial
     * evidence and unknown denominators without turning them into complete results.
     *
     * @param {string} token - First-party session JWT
     * @param {'artist'|'label'} targetKind - Provider target kind
     * @param {string|number} targetId - Discogs provider id, not a native UUID
     * @param {number} limit - Maximum observed projection size (1–200)
     * @returns {Promise<{ok: boolean, status: number, body: Object|null}>}
     */
    async previewMissing(token, targetKind, targetId, limit = 100) {
        if (!token || !targetKind || !targetId) return { ok: false, status: 0, body: null };
        const response = await this._transport.fetch('/api/user/missing/preview', {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ target_kind: targetKind, target_id: String(targetId), limit }),
        });
        this._checkAuthResponse(response);
        const body = await this._transport.readJson(response).catch(() => null);
        return { ok: response.ok, status: response.status, body };
    }

    /**
     * List the caller's bounded physical copies of one native catalog item.
     * `nativeItemId` names the catalog item; each returned copy has its own id.
     *
     * @param {string} token - First-party session JWT
     * @param {string} nativeItemId - Native catalog UUID
     * @param {number} limit - Maximum copies (1–100, default 50)
     * @returns {Promise<{ok: boolean, status: number, body: Object|null}>}
     */
    async getOwnedCopies(token, nativeItemId, limit = 50) {
        if (!token || !nativeItemId) return { ok: false, status: 0, body: null };
        const params = new URLSearchParams({ limit: String(limit) });
        const response = await this._transport.fetch(`/api/user/items/${encodeURIComponent(nativeItemId)}/copies?${params}`, {
            headers: { 'Authorization': `Bearer ${token}` },
        });
        this._checkAuthResponse(response);
        const body = await this._transport.readJson(response).catch(() => null);
        return { ok: response.ok, status: response.status, body };
    }

    /**
     * Read the owner-scoped observation timeline for one selected physical copy.
     * The caller passes the copy id returned by getOwnedCopies; it is not a native item id.
     *
     * @param {string} token - First-party session JWT
     * @param {string} copyId - Selected physical copy UUID
     * @returns {Promise<{ok: boolean, status: number, body: Object|null}>}
     */
    async getCopyObservations(token, copyId) {
        if (!token || !copyId) return { ok: false, status: 0, body: null };
        const response = await this._transport.fetch(`/api/user/copies/${encodeURIComponent(copyId)}/observations`, {
            headers: { 'Authorization': `Bearer ${token}` },
        });
        this._checkAuthResponse(response);
        const body = await this._transport.readJson(response).catch(() => null);
        return { ok: response.ok, status: response.status, body };
    }

    async getUserWantlist(token, limit = 50, offset = 0) {
        if (!token) return null;
        const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
        const response = await this._transport.fetch(`/api/user/wantlist?${params}`, {
            headers: { 'Authorization': `Bearer ${token}` },
        });
        this._checkAuthResponse(response);
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    async getUserRecommendations(token, limit = 20) {
        if (!token) return null;
        const params = new URLSearchParams({ limit: String(limit) });
        const response = await this._transport.fetch(`/api/user/recommendations?${params}`, {
            headers: { 'Authorization': `Bearer ${token}` },
        });
        this._checkAuthResponse(response);
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    async getUserCollectionStats(token) {
        if (!token) return null;
        const response = await this._transport.fetch('/api/user/collection/stats', {
            headers: { 'Authorization': `Bearer ${token}` },
        });
        this._checkAuthResponse(response);
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    async getUserStatus(ids, token = null) {
        const params = new URLSearchParams({ ids: ids.join(',') });
        const headers = {};
        if (token) headers['Authorization'] = `Bearer ${token}`;
        const response = await this._transport.fetch(`/api/user/status?${params}`, { headers });
        if (token) this._checkAuthResponse(response);
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    // --- Collection gap analysis ---

    /**
     * Raw provider format strings in the caller's collection.
     * @deprecated Superseded by getCollectionMedia — the canonical taxonomy the
     * gap filter and the search facet both read. Retained because the producer
     * still contracts the route.
     * @param {string} token - JWT auth token
     * @returns {Promise<Object|null>} `{ formats: string[] }`
     */
    async getCollectionFormats(token) {
        if (!token) return null;
        const response = await this._transport.fetch('/api/collection/formats', {
            headers: { 'Authorization': `Bearer ${token}` },
        });
        this._checkAuthResponse(response);
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    /**
     * Media taxonomy present in the caller's collection: family counts plus the
     * mediums under each family, with display labels.
     * @param {string} token - JWT auth token
     * @returns {Promise<Object|null>} `{ families: [{id, count}], mediums: [{id, label, family, count}] }`
     */
    async getCollectionMedia(token) {
        if (!token) return null;
        const response = await this._transport.fetch('/api/collection/media', {
            headers: { 'Authorization': `Bearer ${token}` },
        });
        this._checkAuthResponse(response);
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    async getCollectionGaps(token, entityType, entityId, options = {}) {
        if (!token) return null;
        const params = new URLSearchParams({
            limit: String(options.limit || 50),
            offset: String(options.offset || 0),
        });
        if (options.excludeWantlist) params.set('exclude_wantlist', 'true');
        // `media` supersedes the deprecated `formats` alias — each entry is a
        // canonical family id or medium id, repeated rather than comma-joined.
        if (options.media?.length) {
            options.media.forEach(m => params.append('media', m));
        }
        const response = await this._transport.fetch(`/api/collection/gaps/${entityType}/${encodeURIComponent(entityId)}?${params}`, {
            headers: { 'Authorization': `Bearer ${token}` },
        });
        this._checkAuthResponse(response);
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    // --- Sync ---

    async triggerSync(token) {
        if (!token) return { ok: false, status: 0, body: null };
        const response = await this._transport.fetch('/api/sync', {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}` },
        });
        this._checkAuthResponse(response);
        const body = await this._transport.readJson(response).catch(() => null);
        return { ok: response.ok, status: response.status, body };
    }

    async getSyncStatus(token) {
        if (!token) return null;
        const response = await this._transport.fetch('/api/sync/status', {
            headers: { 'Authorization': `Bearer ${token}` },
        });
        this._checkAuthResponse(response);
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    // --- CrateFit (the item-in-hand fit profile) ---

    /**
     * Fetch the decomposed fit profile for one candidate release.
     *
     * The profile is always computed against the *caller's own* collection, so
     * the token is not optional decoration: without one there is no collection
     * to answer about and the method returns null rather than issuing a request
     * the server would only reject.
     *
     * Returns null for every non-OK status — a 404 for a release the graph does
     * not carry reads the same to the pane as a 503 from a cold service, and the
     * pane says "no profile" either way. A 401 is the exception that still has a
     * side effect: `_checkAuthResponse` reconciles auth state before the null is
     * returned, so an expired token logs the session out instead of leaving the
     * nav claiming a user the API no longer recognises.
     *
     * @param {string} token - JWT auth token
     * @param {string} releaseId - The Discogs release id of the candidate
     * @returns {Promise<Object|null>} The fit profile, or null
     */
    async getFitProfile(token, releaseId) {
        if (!token || !releaseId) return null;
        const response = await this._transport.fetch(`/api/fit/release/${encodeURIComponent(releaseId)}`, {
            headers: { 'Authorization': `Bearer ${token}` },
        });
        this._checkAuthResponse(response);
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    // --- Activity outcomes, consent, export, and erasure (ADR 0010) ---

    /**
     * Report a client-observed outcome (open/save/dismiss/hide) against a
     * recommendation or search impression. Fire-and-forget: a failed post
     * never blocks navigation, so callers are expected to ignore the result.
     * @param {string} token - JWT auth token
     * @param {string} eventType - One of the recommendation outcome types
     * @param {string} impressionId - The impression the outcome is reported against
     * @param {string} itemId - The native id of the item the impression showed
     * @returns {Promise<{ok: boolean, status: number, body: object | null}>}
     */
    async postActivityEvent(token, eventType, impressionId, itemId) {
        if (!token) return { ok: false, status: 0, body: null };
        const response = await this._transport.fetch('/api/activity/events', {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ event_type: eventType, impression_id: impressionId, item_id: itemId }),
        });
        this._checkAuthResponse(response);
        const body = await this._transport.readJson(response).catch(() => null);
        return { ok: response.ok, status: response.status, body };
    }

    /**
     * Get the caller's current consent state for both published purposes.
     * @param {string} token - JWT auth token
     * @returns {Promise<{purposes: object[]} | null>}
     */
    async getConsent(token) {
        if (!token) return null;
        const response = await this._transport.fetch('/api/user/consent', {
            headers: { 'Authorization': `Bearer ${token}` },
        });
        this._checkAuthResponse(response);
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    /**
     * Grant or revoke consent for one purpose.
     * @param {string} token - JWT auth token
     * @param {string} purpose - The consent purpose to update
     * @param {boolean} granted - True to grant the purpose, false to revoke it
     * @returns {Promise<{purpose: string, granted: boolean, changed: boolean} | null>}
     */
    async setConsent(token, purpose, granted) {
        if (!token) return null;
        const response = await this._transport.fetch(`/api/user/consent/${purpose}`, {
            method: 'PUT',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ granted }),
        });
        this._checkAuthResponse(response);
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    /**
     * Download everything keyed to the caller as an application/x-ndjson blob.
     * @param {string} token - JWT auth token
     * @returns {Promise<Blob|null>} NDJSON blob or null on error
     */
    async requestExport(token) {
        if (!token) return null;
        const response = await this._transport.fetch('/api/user/export', {
            headers: { 'Authorization': `Bearer ${token}` },
        });
        this._checkAuthResponse(response);
        if (!response.ok) return null;
        return this._transport.readBlob(response);
    }

    /**
     * Erase everything keyed to the caller, re-authenticating with the
     * current password (and TOTP code when 2FA is enabled).
     * @param {string} token - JWT auth token
     * @param {string} password - The caller's current password
     * @param {string|null} totpCode - Current TOTP code, required when 2FA is enabled
     * @returns {Promise<{ok: boolean, status: number, body: object | null}>}
     */
    async requestErasure(token, password, totpCode = null) {
        if (!token) return { ok: false, status: 0, body: null };
        const response = await this._transport.fetch('/api/user/erasure', {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ password, code: totpCode }),
        });
        this._checkAuthResponse(response, { credentialRecheck: true });
        const body = await this._transport.readJson(response).catch(() => null);
        return { ok: response.ok, status: response.status, body };
    }

    // --- Taste fingerprint ---

    /**
     * Get full taste fingerprint (heatmap, obscurity, drift, blind spots).
     * @param {string} token - JWT auth token
     * @returns {Promise<Object|null>} Fingerprint data or null on error/422
     */
    async getTasteFingerprint(token) {
        if (!token) return null;
        const response = await this._transport.fetch('/api/user/taste/fingerprint', {
            headers: { 'Authorization': `Bearer ${token}` },
        });
        this._checkAuthResponse(response);
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    /**
     * Download SVG taste card.
     * @param {string} token - JWT auth token
     * @returns {Promise<Blob|null>} SVG blob or null on error
     */
    async getTasteCard(token) {
        if (!token) return null;
        const response = await this._transport.fetch('/api/user/taste/card', {
            headers: { 'Authorization': `Bearer ${token}` },
        });
        this._checkAuthResponse(response);
        if (!response.ok) return null;
        return this._transport.readBlob(response);
    }
    // --- Collaborators ---

    /**
     * Get collaborators for an artist.
     * @param {string} artistId - Artist ID
     * @param {number} limit - Max collaborators to return
     * @returns {Promise<Object|null>} Collaborator data or null on error
     */
    async getCollaborators(artistId, limit = 20) {
        const params = new URLSearchParams({ limit: String(limit) });
        const response = await this._transport.fetch(`/api/collaborators/${encodeURIComponent(artistId)}?${params}`);
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    // --- Genre Tree ---

    /**
     * Get the full genre/style hierarchy.
     * @returns {Promise<Object|null>} Genre tree data or null on error
     */
    async getGenreTree() {
        const response = await this._transport.fetch('/api/genre-tree');
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    // --- Insights ---

    async getInsightsTopArtists(limit = 10) {
        const params = new URLSearchParams({ limit: String(limit) });
        const response = await this._transport.fetch(`/api/insights/top-artists?${params}`);
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    /**
     * Labels ranked by years of active operation. Placeholder labels (Not On Label and the like)
     * are left out unless includePlaceholders is true; then each placeholder that ranks within the
     * list is included and flagged is_placeholder. A real label's rank is the same either way.
     * @param {number} limit - Real labels to list
     * @param {boolean} includePlaceholders - Also list placeholders, in ranking order
     * @returns {Promise<Object|null>} {items, count} or null on error
     */
    async getInsightsLabelLongevity(limit = 20, includePlaceholders = false) {
        // The proxy rejects a limit outside 1..200 with a 422, so never send one.
        const requested = Math.trunc(Number(limit));
        const bounded = Number.isFinite(requested) ? Math.min(200, Math.max(1, requested)) : 20;
        const params = new URLSearchParams({ limit: String(bounded) });
        if (includePlaceholders) params.set('include_placeholders', 'true');
        const response = await this._transport.fetch(`/api/insights/label-longevity?${params}`);
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    async getInsightsGenreTrends(genre) {
        const params = new URLSearchParams({ genre });
        const response = await this._transport.fetch(`/api/insights/genre-trends?${params}`);
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    async getInsightsThisMonth() {
        const response = await this._transport.fetch('/api/insights/this-month');
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    async getInsightsDataCompleteness() {
        const response = await this._transport.fetch('/api/insights/data-completeness');
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    async getInsightsStatus() {
        const response = await this._transport.fetch('/api/insights/status');
        if (!response.ok) return null;
        return this._transport.readJson(response);
    }

    /**
     * The Genre Atlas: the latest month's genre ring, style and ghost positions, and lifecycle
     * stages, laid out by analytics-engine. Before the first monthly run the body has no month and
     * empty lists, with the stage rule still present; that is a 200, not an error. The status and
     * body come back so the view can word a failure itself.
     *
     * @returns {Promise<{ok: boolean, status: number, body: Object|null}>}
     */
    async getStyleAtlas() {
        const response = await this._transport.fetch('/api/insights/style-atlas');
        const body = await this._transport.readJson(response).catch(() => null);
        return { ok: response.ok, status: response.status, body };
    }

    /**
     * The co-tagged styles of one Genre Atlas style, for its lateral edges: the top 25 by shared
     * releases, best first, as `[{other, release_count, rank}]`. A style with no co-tags, or one
     * the atlas does not know, is an empty list. Any other answer throws, so the atlas can tell a
     * failed read from a style that has none.
     *
     * @param {string} style - The style's name
     * @returns {Promise<Array<{other: string, release_count: number, rank: number}>>}
     */
    async getStyleCotags(style) {
        const params = new URLSearchParams({ style });
        const response = await this._transport.fetch(`/api/insights/style-atlas/cotags?${params}`);
        if (!response.ok) throw new Error(`Co-tag fetch failed: ${response.status}`);
        const body = await this._transport.readJson(response);
        if (!Array.isArray(body)) throw new Error('Co-tag fetch answered with something other than a list');
        return body;
    }

    /**
     * The signed-in collector's taste projection for the Genre Atlas (concept C′): their items
     * counted on every genre, style, and master they carry, by collector state, with the recorded
     * times. Personal data: the response is never cached and never enters a snapshot. The status
     * and body come back so the atlas can word a failure itself; a 401 also signs the stale session
     * out.
     *
     * @param {string} token - JWT auth token
     * @returns {Promise<{ok: boolean, status: number, body: Object|null}>}
     */
    async getTasteProjection(token) {
        if (!token) return { ok: false, status: 401, body: null };
        const response = await this._transport.fetch('/api/user/taste-projection', {
            headers: { 'Authorization': `Bearer ${token}` },
        });
        this._checkAuthResponse(response);
        const body = await this._transport.readJson(response).catch(() => null);
        return { ok: response.ok, status: response.status, body };
    }
    // --- NLQ (Natural Language Query) ---

    /**
     * Fetch NLQ suggestions for the current context.
     * @param {Object} opts
     * @param {string} opts.pane - Active pane (e.g. 'explore', 'search')
     * @param {string|null} opts.focus - Current entity name, or null
     * @param {string|null} opts.focusType - Current entity type, or null
     * @returns {Promise<Object>} Suggestions response
     */
    async fetchNlqSuggestions({ pane, focus = null, focusType = null }) {
        const params = new URLSearchParams({ pane });
        if (focus) params.set('focus', focus);
        if (focusType) params.set('focus_type', focusType);
        const response = await this._transport.fetch(`/api/nlq/suggestions?${params.toString()}`);
        if (!response.ok) throw new Error(`Suggestions fetch failed: ${response.status}`);
        return await this._transport.readJson(response);
    }

    /**
     * Check if NLQ feature is enabled.
     * @returns {Promise<{enabled: boolean}>} NLQ status
     */
    async checkNlqStatus() {
        try {
            const response = await this._transport.fetch('/api/nlq/status');
            if (!response.ok) return { enabled: false };
            return this._transport.readJson(response);
        } catch {
            return { enabled: false };
        }
    }

    /**
     * Send a natural language query (non-streaming).
     * @param {string} query - Natural language question
     * @param {Object|null} context - Optional context (current_entity_id, current_entity_type)
     * @returns {Promise<Object|null>} Query result or null on failure
     */
    async askNlq(query, context = null) {
        try {
            const body = { query };
            if (context) body.context = context;
            const response = await this._transport.fetch('/api/nlq/query', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            if (!response.ok) return null;
            return this._transport.readJson(response);
        } catch {
            return null;
        }
    }

    /**
     * Send a natural language query with SSE streaming.
     *
     * The server emits four frame types: `status`, `actions`, `result`, `error`.
     * Every one of them must be dispatched — an unhandled frame is not merely
     * ignored, it strands the caller: dropping `actions` silently no-ops the
     * agent's graph actions, and dropping `error` leaves the pill spinning
     * forever because the stream closes with HTTP 200. See migration-regression-ebgz.
     *
     * The stream is settled exactly once: the first of result / error / a close
     * with no result frame wins, so a caller can never be called back twice nor
     * left hanging.
     *
     * The signed-in visitor's token goes with the question: the API answers a question that is not
     * in its public cache only for a signed-in caller. It refuses before the stream opens, with a
     * plain HTTP status, which reaches onError as an `ApiError`.
     *
     * @param {string} query - Natural language question
     * @param {Object|null} context - Optional context
     * @param {Function} onStatus - Called with status events
     * @param {Function} onResult - Called with the final result
     * @param {Function} onError - Called on transport, HTTP, or server-signalled error
     * @param {Function} [onActions] - Called with the actions array from the `actions` frame
     */
    askNlqStream(query, context = null, onStatus, onResult, onError, onActions) {
        const body = { query };
        if (context) body.context = context;
        let settled = false;
        const session = this._transport.openSession();
        this._nlqSession = session;
        const closeSession = () => {
            this._transport.closeSession(session);
            if (this._nlqSession === session) this._nlqSession = null;
        };
        const settleResult = (data) => {
            if (settled) return;
            settled = true;
            closeSession();
            if (onResult) onResult(data);
        };
        const settleError = (err) => {
            if (settled) return;
            settled = true;
            closeSession();
            if (onError) onError(err);
        };
        const headers = { 'Content-Type': 'application/json', 'Accept': 'text/event-stream' };
        const token = window.authManager?.getToken?.();
        if (token) headers['Authorization'] = `Bearer ${token}`;
        this._transport.fetch('/api/nlq/query', {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            signal: session.signal,
        }).then(async response => {
            if (!response.ok) {
                settleError(await this._nlqRefusal(response));
                // After the caller has its answer: ending the session tells every listener, and the
                // refusal must already be on screen by then.
                this._checkAuthResponse(response);
                return;
            }
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';
            let eventType = null;
            function processLines(lines) {
                for (const line of lines) {
                    if (line.startsWith('event: ')) {
                        eventType = line.slice(7).trim();
                    } else if (line.startsWith('data: ') && eventType) {
                        try {
                            const data = JSON.parse(line.slice(6));
                            if (eventType === 'status' && onStatus) onStatus(data);
                            if (eventType === 'actions' && onActions) onActions(data.actions || []);
                            if (eventType === 'result') settleResult(data);
                            // The server reports engine failures as an application-level
                            // frame on an otherwise-200 stream, so this is the ONLY
                            // signal the caller gets — there is no transport error.
                            if (eventType === 'error') settleError(new Error(data.error || 'stream error'));
                        } catch { /* ignore parse errors */ }
                        eventType = null;
                    }
                }
            }
            function processChunk() {
                reader.read().then(({ done, value }) => {
                    if (done) {
                        if (buffer.trim()) {
                            const lines = buffer.split('\n');
                            processLines(lines);
                        }
                        // A stream that ends without a result frame (truncated
                        // response, proxy cut) must still resolve the caller.
                        settleError(new Error('stream closed without a result'));
                        return;
                    }
                    buffer += decoder.decode(value, { stream: true });
                    const lines = buffer.split('\n');
                    buffer = lines.pop() || '';
                    processLines(lines);
                    processChunk();
                }).catch(err => {
                    settleError(err);
                });
            }
            processChunk();
        }).catch(err => {
            settleError(err);
        });
    }

    /**
     * The error an Ask request was refused with. A 429's message is the API's own text, which is the
     * only thing that says which limit was met (see describeRefusal in nlq.js).
     * @param {Response} response
     * @returns {Promise<ApiError>}
     */
    async _nlqRefusal(response) {
        let message = `Ask answered ${response.status}`;
        if (response.status !== 429) return new ApiError(response.status, message);
        try {
            const body = await this._transport.readJson(response);
            if (typeof body?.error === 'string') message = body.error;
        } catch { /* no readable body: the status alone */ }
        const wait = response.headers?.get?.('Retry-After') ?? '';
        return new ApiError(429, message, { retryAfter: /^[1-9]\d*$/.test(wait) ? Number(wait) : null });
    }

    cancelNlqStream() {
        const session = this._nlqSession;
        if (!session) return;
        this._transport.cancelSession(session);
        this._nlqSession = null;
    }
}

// Global instance
window.ApiError = ApiError;
window.apiClient = new ApiClient();
