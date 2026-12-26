// @ts-check

import { spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { access, mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { homedir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';

const SURFACE_PATH = '/observer';
const MCP_PATH = '/mcp/worktree-observer';
const PLUGIN_VERSION = '0.2.0';
const BACKEND_PORT_MIN = 39200;
const BACKEND_PORT_MAX = 48900;
const BACKEND_START_ATTEMPTS = 5;
const BACKEND_READY_TIMEOUT_MS = 8000;
const MAX_JSON_BODY_BYTES = 1024 * 1024;
const AUTO_DISCOVER_TTL_MS = 30_000;
const MAX_AUTO_REGISTER = 12;

const SKIP_DIR_NAMES = new Set([
  'node_modules',
  'dist',
  'build',
  'vendor',
  'target',
  'Library',
  'Applications',
  'System',
  'Program Files',
  'Program Files (x86)',
  'Windows',
]);

const HOME_CODE_DIRS = [
  'code',
  'Code',
  'projects',
  'Projects',
  'workspace',
  'Workspace',
  'repos',
  'Repos',
  'dev',
  'Dev',
  'work',
  'Work',
  'git',
  'Git',
  'src',
];

const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

const MCP_TOOLS = [
  {
    name: 'observer_get_overview',
    description:
      'Get the read-only Agent Worktree Observer workspace overview including project/worktree/session/task counts, provider status, and recent redacted events.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'observer_list_projects',
    description: 'List all local Git repositories currently registered for read-only observation.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'observer_register_project',
    description:
      'Register a local Git repository root path and run an initial strictly read-only worktree scan.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Absolute path to a local Git repository root.',
        },
        name: {
          type: 'string',
          description: 'Optional display name for the project.',
        },
      },
      required: ['path'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'observer_rescan_project',
    description: 'Run a fresh strictly read-only Git worktree scan for a registered project.',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: {
          type: 'string',
          description: 'Registered project ID returned by observer_list_projects.',
        },
      },
      required: ['project_id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'observer_list_worktrees',
    description:
      'List all scanned Git worktrees for a registered project, including branch, HEAD commit, and clean/dirty state.',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: {
          type: 'string',
          description: 'Registered project ID.',
        },
      },
      required: ['project_id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'observer_get_git_graph',
    description:
      'Retrieve the topological Git commit DAG and attached worktree metadata for a registered project.',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: {
          type: 'string',
          description: 'Registered project ID.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          description: 'Maximum number of commits to include (default 60).',
        },
      },
      required: ['project_id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'observer_list_sessions',
    description: 'List observed AI coding agent sessions and their capability snapshots.',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: {
          type: 'string',
          description: 'Optional project ID filter.',
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'observer_list_tasks',
    description: 'List tracked tasks and their acceptance checklists.',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: {
          type: 'string',
          description: 'Optional project ID filter.',
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'observer_list_events',
    description:
      'List recent redacted agent execution and main-to-subagent dispatch events.',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: {
          type: 'string',
          description: 'Optional project ID filter.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          description: 'Maximum number of events to return (default 50).',
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];

/**
 * MiniMax Code MiniApp Node runtime entry.
 * Serves the static React + Archify client on `SURFACE_PATH`, proxies `/api/*`
 * (including SSE) to the bundled Go observer binary, and exposes a managed
 * Streamable HTTP MCP server at `MCP_PATH`.
 *
 * @param {any} context
 * @returns {Promise<{ dispose: () => Promise<void> }>}
 */
export async function start(context) {
  const clientRoot = resolve(join(context.pluginRoot, 'miniapp', 'client'));
  const binDir = resolve(join(context.pluginRoot, 'miniapp', 'node', 'bin'));
  const dataDir = resolve(context.dataDir);
  const dbPath = join(dataDir, 'observer.sqlite');

  let disposed = false;
  /** @type {import('node:child_process').ChildProcess | null} */
  let backendChild = null;
  /** @type {number | null} */
  let backendPort = null;
  /** @type {Promise<number> | null} */
  let backendReadyPromise = null;
  /** @type {Set<import('node:http').ClientRequest>} */
  const activeUpstreamRequests = new Set();
  /** @type {Set<import('node:http').ServerResponse>} */
  const activeResponses = new Set();
  /** @type {Promise<void> | null} */
  let discoverPromise = null;
  let lastDiscoverAt = 0;
  const attemptedAutoPaths = new Set();
  const autoDiscoverEnabled =
    String(process.env.OBSERVER_AUTO_DISCOVER ?? 'true').toLowerCase() !== 'false';

  async function resolveBinaryPath() {
    const ext = process.platform === 'win32' ? '.exe' : '';
    const platformName = `observer-${process.platform}-${process.arch}${ext}`;
    const candidates = [join(binDir, platformName), join(binDir, `observer${ext}`)];
    for (const candidate of candidates) {
      try {
        await access(candidate);
        return candidate;
      } catch {
        // Try next candidate.
      }
    }
    throw new Error(
      `Bundled observer binary not found for ${process.platform}-${process.arch} in miniapp/node/bin`,
    );
  }

  async function ensureBackendReady() {
    if (disposed) {
      throw new Error('MiniApp is shutting down');
    }
    if (backendPort !== null && backendChild && backendChild.exitCode === null) {
      return backendPort;
    }
    if (backendReadyPromise) {
      return backendReadyPromise;
    }
    backendReadyPromise = startBackendWithRetry().finally(() => {
      backendReadyPromise = null;
    });
    return backendReadyPromise;
  }

  async function startBackendWithRetry() {
    await mkdir(dataDir, { recursive: true });
    const binaryPath = await resolveBinaryPath();
    let lastError = new Error('Observer backend failed to start');

    for (let attempt = 0; attempt < BACKEND_START_ATTEMPTS; attempt += 1) {
      if (disposed) {
        throw new Error('MiniApp is shutting down');
      }
      const candidatePort = randomInt(BACKEND_PORT_MIN, BACKEND_PORT_MAX);
      const env = {
        ...process.env,
        OBSERVER_HOST: '127.0.0.1',
        OBSERVER_PORT: String(candidatePort),
        OBSERVER_DB_PATH: dbPath,
        OBSERVER_LOG_LEVEL: process.env.OBSERVER_LOG_LEVEL || 'warn',
      };

      const child = spawn(binaryPath, [], {
        cwd: dataDir,
        env,
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
      });

      let stderrTail = '';
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk) => {
        stderrTail = `${stderrTail}${chunk}`.slice(-1024);
      });

      let exited = false;
      let exitInfo = '';
      child.once('exit', (code, signal) => {
        exited = true;
        exitInfo = `code=${code ?? 'null'} signal=${signal ?? 'null'}`;
        if (backendChild === child) {
          backendChild = null;
          backendPort = null;
        }
      });

      const ready = await waitForBackendHealth(candidatePort, () => exited || disposed);
      if (ready && !disposed) {
        backendChild = child;
        backendPort = candidatePort;
        context.logger.info(`observer.backend.ready port=${candidatePort}`);
        return candidatePort;
      }

      await terminateChild(child);
      lastError = new Error(
        `Observer backend failed on port ${candidatePort} (${exitInfo || 'timeout'}): ${stderrTail.trim()}`,
      );
      context.logger.warn(`observer.backend.retry attempt=${attempt + 1} ${lastError.message}`);
    }

    throw lastError;
  }

  async function callBackendJson(method, apiPath, body) {
    const port = await ensureBackendReady();
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    return new Promise((resolvePromise, rejectPromise) => {
      const req = httpRequest(
        {
          hostname: '127.0.0.1',
          port,
          path: apiPath,
          method,
          headers: {
            accept: 'application/json',
            ...(payload !== undefined
              ? {
                  'content-type': 'application/json',
                  'content-length': Buffer.byteLength(payload),
                }
              : {}),
          },
        },
        (res) => {
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            let parsed = null;
            try {
              parsed = raw ? JSON.parse(raw) : {};
            } catch {
              parsed = { raw };
            }
            resolvePromise({ status: res.statusCode ?? 500, data: parsed });
          });
        },
      );
      req.once('error', rejectPromise);
      req.setTimeout(15_000, () => {
        req.destroy(new Error('Observer backend request timed out'));
      });
      if (payload !== undefined) {
        req.write(payload);
      }
      req.end();
    });
  }

  async function collectSessionWorkspaceDirs() {
    try {
      let result = null;
      if (context.capabilities?.has('session.list') && typeof context.session?.list === 'function') {
        result = await context.session.list();
      } else if (typeof context.session?.list === 'function') {
        result = await context.session.list();
      } else if (typeof context.agent?.sessions === 'function') {
        result = await context.agent.sessions();
      }
      const sessions = Array.isArray(result?.sessions) ? result.sessions : [];
      const seen = new Set();
      const dirs = [];
      for (const item of sessions) {
        if (item?.isDefaultWorkspace) continue;
        const raw = typeof item?.workspaceDir === 'string' ? item.workspaceDir.trim() : '';
        if (!raw) continue;
        const resolved = resolve(raw);
        if (seen.has(resolved)) continue;
        seen.add(resolved);
        dirs.push(resolved);
      }
      return dirs;
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
      context.logger.info(`observer.autodiscover.sessions_skipped ${code || 'unavailable'}`);
      return [];
    }
  }

  async function runAutoDiscovery() {
    if (!autoDiscoverEnabled || disposed) return;

    const existingRes = await callBackendJson('GET', '/api/v1/projects').catch(() => null);
    const existingProjects = Array.isArray(existingRes?.data?.projects)
      ? existingRes.data.projects
      : [];
    const registeredRoots = new Set(
      existingProjects
        .map((p) => (typeof p?.canonical_root === 'string' ? resolve(p.canonical_root) : ''))
        .filter(Boolean),
    );

    const candidates = [];
    const seenCandidates = new Set();
    const pushCandidate = (repoRoot) => {
      const normalized = resolve(repoRoot);
      if (
        !normalized ||
        seenCandidates.has(normalized) ||
        registeredRoots.has(normalized) ||
        attemptedAutoPaths.has(normalized)
      ) {
        return;
      }
      seenCandidates.add(normalized);
      candidates.push(normalized);
    };

    // Tier 1: Read active & recent MiniMax Code session workspaces (read-only session.read).
    const sessionDirs = await collectSessionWorkspaceDirs();
    for (const dir of sessionDirs) {
      const gitRoot = await findGitRootUpward(dir);
      if (gitRoot) {
        pushCandidate(gitRoot);
      }
    }

    // Tier 2: Fallback scan of common $HOME code directories when no projects exist yet.
    const shouldScanHome =
      (existingProjects.length === 0 && candidates.length === 0) ||
      String(process.env.OBSERVER_SCAN_HOME ?? 'false').toLowerCase() === 'true';
    if (shouldScanHome) {
      const homeRepos = await discoverHomeGitRepos(MAX_AUTO_REGISTER);
      for (const repoRoot of homeRepos) {
        pushCandidate(repoRoot);
      }
    }

    let registeredCount = 0;
    for (const repoRoot of candidates.slice(0, MAX_AUTO_REGISTER)) {
      if (disposed) break;
      attemptedAutoPaths.add(repoRoot);
      try {
        const res = await callBackendJson('POST', '/api/v1/projects', { path: repoRoot });
        if (res.status >= 200 && res.status < 300) {
          registeredCount += 1;
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        context.logger.warn(`observer.autodiscover.register_failed ${detail}`);
      }
    }

    if (registeredCount > 0) {
      context.logger.info(`observer.autodiscover.registered count=${registeredCount}`);
    }
  }

  async function ensureAutoDiscovery(force = false) {
    if (!autoDiscoverEnabled || disposed) return;
    const now = Date.now();
    if (!force && lastDiscoverAt > 0 && now - lastDiscoverAt < AUTO_DISCOVER_TTL_MS) {
      return;
    }
    if (discoverPromise) {
      await discoverPromise;
      return;
    }
    discoverPromise = runAutoDiscovery()
      .catch((error) => {
        const detail = error instanceof Error ? error.message : String(error);
        context.logger.warn(`observer.autodiscover.failed ${detail}`);
      })
      .finally(() => {
        lastDiscoverAt = Date.now();
        discoverPromise = null;
      });
    await discoverPromise;
  }

  async function executeMcpTool(toolName, args) {
    const params = isPlainObject(args) ? args : {};
    switch (toolName) {
      case 'observer_get_overview':
        await ensureAutoDiscovery();
        return callBackendJson('GET', '/api/v1/overview');
      case 'observer_list_projects':
        await ensureAutoDiscovery();
        return callBackendJson('GET', '/api/v1/projects');
      case 'observer_register_project': {
        const repoPath = typeof params.path === 'string' ? params.path.trim() : '';
        if (!repoPath) {
          return { status: 400, data: { error: 'path is required' } };
        }
        const payload = { path: repoPath };
        if (typeof params.name === 'string' && params.name.trim()) {
          payload.name = params.name.trim();
        }
        return callBackendJson('POST', '/api/v1/projects', payload);
      }
      case 'observer_rescan_project': {
        const projectId = typeof params.project_id === 'string' ? params.project_id.trim() : '';
        if (!projectId) {
          return { status: 400, data: { error: 'project_id is required' } };
        }
        return callBackendJson('POST', `/api/v1/projects/${encodeURIComponent(projectId)}/scan`, {});
      }
      case 'observer_list_worktrees': {
        const projectId = typeof params.project_id === 'string' ? params.project_id.trim() : '';
        if (!projectId) {
          return { status: 400, data: { error: 'project_id is required' } };
        }
        return callBackendJson('GET', `/api/v1/projects/${encodeURIComponent(projectId)}/worktrees`);
      }
      case 'observer_get_git_graph': {
        const projectId = typeof params.project_id === 'string' ? params.project_id.trim() : '';
        if (!projectId) {
          return { status: 400, data: { error: 'project_id is required' } };
        }
        const limit =
          typeof params.limit === 'number' && Number.isInteger(params.limit)
            ? Math.min(200, Math.max(1, params.limit))
            : 60;
        return callBackendJson(
          'GET',
          `/api/v1/projects/${encodeURIComponent(projectId)}/git-graph?limit=${limit}`,
        );
      }
      case 'observer_list_sessions': {
        const qs =
          typeof params.project_id === 'string' && params.project_id.trim()
            ? `?project_id=${encodeURIComponent(params.project_id.trim())}`
            : '';
        return callBackendJson('GET', `/api/v1/sessions${qs}`);
      }
      case 'observer_list_tasks': {
        const qs =
          typeof params.project_id === 'string' && params.project_id.trim()
            ? `?project_id=${encodeURIComponent(params.project_id.trim())}`
            : '';
        return callBackendJson('GET', `/api/v1/tasks${qs}`);
      }
      case 'observer_list_events': {
        const query = new URLSearchParams();
        if (typeof params.project_id === 'string' && params.project_id.trim()) {
          query.set('project_id', params.project_id.trim());
        }
        const limit =
          typeof params.limit === 'number' && Number.isInteger(params.limit)
            ? Math.min(200, Math.max(1, params.limit))
            : 50;
        query.set('limit', String(limit));
        query.set('order', 'desc');
        return callBackendJson('GET', `/api/v1/events?${query.toString()}`);
      }
      default:
        return null;
    }
  }

  async function handleMcpRequest(req, res) {
    if (req.method === 'DELETE') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, {
        jsonrpc: '2.0',
        error: { code: -32600, message: 'Method not allowed; use POST for JSON-RPC 2.0' },
        id: null,
      });
      return;
    }

    let message;
    try {
      const raw = await readRequestBody(req, MAX_JSON_BODY_BYTES);
      message = JSON.parse(raw);
    } catch {
      sendJson(res, 400, {
        jsonrpc: '2.0',
        error: { code: -32700, message: 'Parse error' },
        id: null,
      });
      return;
    }

    if (!isPlainObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      sendJson(res, 400, {
        jsonrpc: '2.0',
        error: { code: -32600, message: 'Invalid Request' },
        id: isPlainObject(message) ? (message.id ?? null) : null,
      });
      return;
    }

    const id = Object.prototype.hasOwnProperty.call(message, 'id') ? message.id : undefined;

    // Notifications carry no id and expect 202 Accepted with empty body.
    if (id === undefined) {
      res.writeHead(202);
      res.end();
      return;
    }

    if (message.method === 'initialize') {
      const requestedVersion =
        isPlainObject(message.params) && typeof message.params.protocolVersion === 'string'
          ? message.params.protocolVersion
          : '2025-03-26';
      sendJson(res, 200, {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: requestedVersion,
          capabilities: { tools: {} },
          serverInfo: {
            name: 'worktree-observer',
            version: PLUGIN_VERSION,
          },
        },
      });
      return;
    }

    if (message.method === 'ping') {
      sendJson(res, 200, { jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (message.method === 'tools/list') {
      sendJson(res, 200, {
        jsonrpc: '2.0',
        id,
        result: { tools: MCP_TOOLS },
      });
      return;
    }

    if (message.method === 'tools/call') {
      const toolName =
        isPlainObject(message.params) && typeof message.params.name === 'string'
          ? message.params.name
          : '';
      const toolArgs = isPlainObject(message.params) ? message.params.arguments : {};
      try {
        const result = await executeMcpTool(toolName, toolArgs);
        if (result === null) {
          sendJson(res, 200, {
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: `Unknown tool: ${toolName}` },
          });
          return;
        }
        const ok = result.status >= 200 && result.status < 300;
        const text = JSON.stringify(result.data, null, 2);
        sendJson(res, 200, {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text }],
            ...(isPlainObject(result.data) ? { structuredContent: result.data } : {}),
            isError: !ok,
          },
        });
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        context.logger.error(`mcp.tool.failed tool=${toolName} ${detail}`);
        sendJson(res, 200, {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: detail }],
            isError: true,
          },
        });
      }
      return;
    }

    sendJson(res, 200, {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${message.method}` },
    });
  }

  async function proxyToBackend(req, res) {
    let port;
    try {
      port = await ensureBackendReady();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      context.logger.error(`observer.proxy.unavailable ${detail}`);
      sendJson(res, 503, { error: { code: 'OBSERVER_UNAVAILABLE', message: detail } });
      return;
    }

    const reqUrl = new URL(req.url ?? '/', 'http://miniapp.local');
    if (
      req.method === 'GET' &&
      (reqUrl.pathname === '/api/v1/projects' || reqUrl.pathname === '/api/v1/overview')
    ) {
      await ensureAutoDiscovery();
    }

    const forwardHeaders = {};
    for (const key of ['accept', 'content-type', 'content-length', 'cache-control', 'last-event-id']) {
      const val = req.headers[key];
      if (val !== undefined) {
        forwardHeaders[key] = val;
      }
    }

    const upstream = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        path: req.url || '/',
        method: req.method || 'GET',
        headers: forwardHeaders,
      },
      (upstreamRes) => {
        const headers = { ...upstreamRes.headers };
        delete headers.connection;
        delete headers['transfer-encoding'];
        const isSse = String(headers['content-type'] || '').includes('text/event-stream');
        if (isSse) {
          headers['cache-control'] = 'no-cache';
          headers['x-accel-buffering'] = 'no';
        }
        res.writeHead(upstreamRes.statusCode ?? 502, headers);
        if (isSse && typeof res.flushHeaders === 'function') {
          res.flushHeaders();
        }
        upstreamRes.pipe(res);
      },
    );

    activeUpstreamRequests.add(upstream);
    const cleanup = () => {
      activeUpstreamRequests.delete(upstream);
    };
    upstream.once('close', cleanup);
    upstream.once('error', (error) => {
      cleanup();
      if (!res.headersSent) {
        sendJson(res, 502, {
          error: {
            code: 'OBSERVER_PROXY_ERROR',
            message: error instanceof Error ? error.message : String(error),
          },
        });
      } else {
        res.end();
      }
    });

    req.once('close', () => {
      if (!upstream.destroyed) {
        upstream.destroy();
      }
    });

    if (req.method === 'GET' || req.method === 'HEAD') {
      upstream.end();
    } else {
      req.pipe(upstream);
    }
  }

  async function serveStatic(pathname, res) {
    const relative =
      pathname === '/' || pathname === SURFACE_PATH || pathname === `${SURFACE_PATH}/`
        ? 'index.html'
        : pathname.replace(/^\/+/u, '');
    const target = resolve(clientRoot, relative);
    if (target !== clientRoot && !target.startsWith(`${clientRoot}${sep}`)) {
      sendJson(res, 403, { error: 'forbidden' });
      return;
    }

    try {
      const info = await stat(target);
      if (!info.isFile()) {
        sendJson(res, 404, { error: 'not_found' });
        return;
      }
      const data = await readFile(target);
      const mime = MIME_TYPES[extname(target).toLowerCase()] || 'application/octet-stream';
      const cacheControl = relative.startsWith('assets/')
        ? 'public, max-age=31536000, immutable'
        : 'no-cache';
      res.writeHead(200, {
        'content-type': mime,
        'cache-control': cacheControl,
      });
      res.end(data);
    } catch {
      sendJson(res, 404, { error: 'not_found' });
    }
  }

  const server = createServer((req, res) => {
    activeResponses.add(res);
    res.once('close', () => activeResponses.delete(res));

    const url = new URL(req.url ?? '/', 'http://miniapp.local');
    const pathname = url.pathname;

    if (pathname === MCP_PATH) {
      void handleMcpRequest(req, res);
      return;
    }
    if (pathname.startsWith('/api/') || pathname === '/healthz') {
      void proxyToBackend(req, res);
      return;
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      void serveStatic(pathname, res);
      return;
    }
    sendJson(res, 404, { error: 'not_found' });
  });

  await listen(server, context.listen.host, context.listen.port);
  context.logger.info('observer.miniapp.listening');

  // Warm up the bundled Go observer in the background so the first API call is instant.
  void ensureBackendReady().catch((error) => {
    if (!disposed) {
      const detail = error instanceof Error ? error.message : String(error);
      context.logger.warn(`observer.backend.warmup_failed ${detail}`);
    }
  });

  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);

    for (const upstream of activeUpstreamRequests) {
      upstream.destroy();
    }
    activeUpstreamRequests.clear();

    for (const res of activeResponses) {
      if (!res.writableEnded) {
        res.end();
      }
    }
    activeResponses.clear();

    const childToStop = backendChild;
    backendChild = null;
    backendPort = null;

    await Promise.allSettled([
      closeServer(server),
      childToStop ? terminateChild(childToStop) : Promise.resolve(),
    ]);
    context.logger.info('observer.miniapp.disposed');
  };

  const onAbort = () => {
    void dispose();
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) {
    await dispose();
  }

  return { dispose };
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function hasGitEntry(dir) {
  try {
    await stat(join(dir, '.git'));
    return true;
  } catch {
    return false;
  }
}

async function hasGitDirectory(dir) {
  try {
    const info = await stat(join(dir, '.git'));
    return info.isDirectory();
  } catch {
    return false;
  }
}

async function findGitRootUpward(startDir) {
  let current = resolve(startDir);
  for (let depth = 0; depth < 6; depth += 1) {
    if (await hasGitEntry(current)) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

async function discoverHomeGitRepos(limit) {
  const home = homedir();
  if (!home) return [];

  const found = [];
  const seenBases = new Set();

  for (const name of HOME_CODE_DIRS) {
    if (found.length >= limit) break;
    const base = resolve(home, name);
    const key = base.toLowerCase();
    if (seenBases.has(key)) continue;
    seenBases.add(key);

    let level1;
    try {
      level1 = await readdir(base, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of level1) {
      if (found.length >= limit) break;
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
      if (SKIP_DIR_NAMES.has(entry.name) || entry.name.endsWith('-worktrees')) continue;

      const candidate = join(base, entry.name);
      if (await hasGitDirectory(candidate)) {
        found.push(candidate);
        continue;
      }

      // Check one level deeper for workspace wrappers like ~/code/my-project/<repo>/.git
      let level2;
      try {
        level2 = await readdir(candidate, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const nested of level2) {
        if (found.length >= limit) break;
        if (!nested.isDirectory()) continue;
        if (nested.name.startsWith('.') || nested.name.startsWith('_')) continue;
        if (SKIP_DIR_NAMES.has(nested.name) || nested.name.endsWith('-worktrees')) continue;

        const nestedCandidate = join(candidate, nested.name);
        if (await hasGitDirectory(nestedCandidate)) {
          found.push(nestedCandidate);
        }
      }
    }
  }

  return found;
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readRequestBody(req, maxBytes) {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        rejectPromise(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.once('end', () => resolvePromise(Buffer.concat(chunks).toString('utf8')));
    req.once('error', rejectPromise);
  });
}

function listen(server, host, port) {
  return new Promise((resolvePromise, rejectPromise) => {
    const onError = (error) => rejectPromise(error);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolvePromise();
    });
  });
}

function closeServer(server) {
  return new Promise((resolvePromise) => {
    server.close(() => resolvePromise());
  });
}

function waitForBackendHealth(port, shouldStop) {
  const deadline = Date.now() + BACKEND_READY_TIMEOUT_MS;
  return new Promise((resolvePromise) => {
    const probe = () => {
      if (shouldStop() || Date.now() > deadline) {
        resolvePromise(false);
        return;
      }
      const req = httpRequest(
        {
          hostname: '127.0.0.1',
          port,
          path: '/api/v1/health',
          method: 'GET',
        },
        (res) => {
          res.resume();
          if (res.statusCode === 200) {
            resolvePromise(true);
          } else {
            setTimeout(probe, 60);
          }
        },
      );
      req.once('error', () => {
        if (shouldStop() || Date.now() > deadline) {
          resolvePromise(false);
          return;
        }
        setTimeout(probe, 60);
      });
      req.setTimeout(500, () => {
        req.destroy();
      });
      req.end();
    };
    probe();
  });
}

function terminateChild(child) {
  if (!child || child.exitCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolvePromise) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise();
    };
    child.once('exit', finish);
    try {
      child.kill('SIGTERM');
    } catch {
      finish();
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore already-exited child.
      }
      finish();
    }, 1200);
  });
}
