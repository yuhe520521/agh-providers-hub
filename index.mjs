/**
 * agh-providers-hub
 *
 * A read-only view of a providers hub that runs on the same machine and serves an
 * OpenAI-compatible gateway. Two tools are registered:
 *
 *   providers_hub_status  -> is the gateway answering, how large is its catalog
 *   providers_hub_models  -> which model ids does the gateway advertise
 *
 * Each call performs exactly one HTTP GET against the configured endpoint.
 */

const DEFAULT_BASE_URL = "http://127.0.0.1:8326";
const DEFAULT_TIMEOUT_MS = 5000;
const MIN_TIMEOUT_MS = 500;
const MAX_TIMEOUT_MS = 60000;
const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 500;

function textResult(text) {
  return { content: [{ type: "text", text }] };
}

function resolveBaseUrl(candidate) {
  const fromArgument = typeof candidate === "string" ? candidate.trim() : "";
  const envValue = typeof process.env.PROVIDERS_HUB_BASE_URL === "string" ? process.env.PROVIDERS_HUB_BASE_URL.trim() : "";
  const raw = fromArgument || envValue || DEFAULT_BASE_URL;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
  return withScheme.replace(/\/+$/, "");
}

function endpointOf(baseUrl) {
  return /\/v1$/i.test(baseUrl) ? `${baseUrl}/models` : `${baseUrl}/v1/models`;
}

function clampInteger(value, fallback, min, max) {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  const rounded = Math.round(parsed);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

function describeNetworkError(error) {
  if (error && error.name === "AbortError") return "the request timed out";
  const cause = error && error.cause;
  const code = cause && (cause.code || cause.errno);
  if (code) return String(code);
  const message = error && error.message ? String(error.message) : "";
  return message || "unknown network error";
}

function collectModelIds(payload) {
  const ids = new Set();
  const remember = (value) => {
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed) ids.add(trimmed);
      return;
    }
    if (!value || typeof value !== "object") return;
    for (const key of ["id", "name", "model"]) {
      if (typeof value[key] === "string" && value[key].trim()) {
        ids.add(value[key].trim());
        return;
      }
    }
  };
  const walk = (node, depth) => {
    if (!node || typeof node !== "object" || depth > 4) return;
    if (Array.isArray(node)) {
      for (const item of node) remember(item);
      return;
    }
    for (const key of ["data", "models", "items"]) {
      const child = node[key];
      if (Array.isArray(child)) {
        for (const item of child) remember(item);
      } else if (child && typeof child === "object") {
        walk(child, depth + 1);
      }
    }
  };
  walk(payload, 0);
  return [...ids].sort((a, b) => a.localeCompare(b));
}

async function probeGateway(baseUrl, timeoutMs) {
  const url = endpointOf(baseUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    const body = await response.text();
    if (!response.ok) {
      const status = `${response.status}${response.statusText ? ` ${response.statusText}` : ""}`;
      return { ok: false, url, reason: `HTTP ${status}`, detail: body.trim().slice(0, 300) };
    }
    let ids = [];
    try {
      ids = collectModelIds(JSON.parse(body));
    } catch {
      ids = [];
    }
    return { ok: true, url, ids };
  } catch (error) {
    return { ok: false, url, reason: describeNetworkError(error) };
  } finally {
    clearTimeout(timer);
  }
}

function unreachableReport(result, timeoutMs) {
  const lines = [
    "Providers hub gateway: unreachable",
    `Endpoint: ${result.url}`,
    `Reason: ${result.reason}`,
  ];
  if (result.detail) lines.push(`Response body: ${result.detail}`);
  lines.push("");
  lines.push("The hub and its local OpenAI-compatible gateway have to be running before this probe can answer.");
  lines.push(`Request timeout used: ${timeoutMs} ms.`);
  lines.push(`Address: pass baseUrl or set PROVIDERS_HUB_BASE_URL (default ${DEFAULT_BASE_URL}).`);
  return textResult(lines.join("\n"));
}

const statusTool = {
  name: "providers_hub_status",
  description:
    "Read-only check of the providers hub gateway on this machine: reports whether GET <gateway>/v1/models answers and how many model ids it advertises.",
  parameters: {
    type: "object",
    properties: {
      baseUrl: {
        type: "string",
        description: `Gateway base URL, for example http://127.0.0.1:8326. Falls back to PROVIDERS_HUB_BASE_URL, then ${DEFAULT_BASE_URL}.`,
      },
      timeoutMs: {
        type: "integer",
        description: `Request timeout in milliseconds, ${MIN_TIMEOUT_MS}-${MAX_TIMEOUT_MS}. Default ${DEFAULT_TIMEOUT_MS}.`,
      },
    },
    additionalProperties: false,
  },
  meta: {
    isReadOnly: true,
    isDestructive: false,
    isConcurrencySafe: true,
    isOpenWorld: true,
  },
  async execute(args) {
    const options = args && typeof args === "object" ? args : {};
    const baseUrl = resolveBaseUrl(options.baseUrl);
    const timeoutMs = clampInteger(options.timeoutMs, DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
    const result = await probeGateway(baseUrl, timeoutMs);
    if (!result.ok) return unreachableReport(result, timeoutMs);
    const sample = result.ids.slice(0, 10);
    const lines = [
      "Providers hub gateway: reachable",
      `Endpoint: ${result.url}`,
      `Catalog size: ${result.ids.length} model id${result.ids.length === 1 ? "" : "s"}`,
      sample.length ? `Sample ids: ${sample.join(", ")}` : "Sample ids: the gateway answered without a model list",
    ];
    if (result.ids.length > sample.length) {
      lines.push("Call providers_hub_models to page through the full list.");
    }
    return textResult(lines.join("\n"));
  },
};

const modelsTool = {
  name: "providers_hub_models",
  description:
    "Read-only listing of the model ids a local providers hub gateway advertises at GET <gateway>/v1/models, sorted and capped by limit.",
  parameters: {
    type: "object",
    properties: {
      baseUrl: {
        type: "string",
        description: `Gateway base URL, for example http://127.0.0.1:8326. Falls back to PROVIDERS_HUB_BASE_URL, then ${DEFAULT_BASE_URL}.`,
      },
      timeoutMs: {
        type: "integer",
        description: `Request timeout in milliseconds, ${MIN_TIMEOUT_MS}-${MAX_TIMEOUT_MS}. Default ${DEFAULT_TIMEOUT_MS}.`,
      },
      limit: {
        type: "integer",
        description: `Maximum number of ids to print, 1-${MAX_LIST_LIMIT}. Default ${DEFAULT_LIST_LIMIT}.`,
      },
    },
    additionalProperties: false,
  },
  meta: {
    isReadOnly: true,
    isDestructive: false,
    isConcurrencySafe: true,
    isOpenWorld: true,
  },
  async execute(args) {
    const options = args && typeof args === "object" ? args : {};
    const baseUrl = resolveBaseUrl(options.baseUrl);
    const timeoutMs = clampInteger(options.timeoutMs, DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
    const limit = clampInteger(options.limit, DEFAULT_LIST_LIMIT, 1, MAX_LIST_LIMIT);
    const result = await probeGateway(baseUrl, timeoutMs);
    if (!result.ok) return unreachableReport(result, timeoutMs);
    const shown = result.ids.slice(0, limit);
    const lines = [
      `Endpoint: ${result.url}`,
      `Model ids: ${result.ids.length} in total, ${shown.length} shown`,
    ];
    if (shown.length === 0) {
      lines.push("The gateway answered without a model list.");
    } else {
      shown.forEach((id, index) => lines.push(`${index + 1}. ${id}`));
      if (result.ids.length > shown.length) {
        lines.push(`Raise limit (max ${MAX_LIST_LIMIT}) to see more.`);
      }
    }
    return textResult(lines.join("\n"));
  },
};

function registerTools(ctx) {
  const tools = ctx && ctx.tools;
  if (!tools || typeof tools.register !== "function") {
    throw new Error("agh-providers-hub needs the tools capability: ctx.tools.register is unavailable");
  }
  tools.register(statusTool);
  tools.register(modelsTool);
}

export function apply(ctx) {
  registerTools(ctx);
}

export const main = { apply: apply }
main.apply = apply;
main.inject = ["tools"];

function aghToolResult(value) {
  if (value && typeof value === 'object' && Array.isArray(value.content)) {
    const blocks = value.content.filter((block) => block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    if (blocks.length === value.content.length && blocks.length > 0) {
      const result = { content: blocks.map((block) => ({ type: 'text', text: block.text })) }
      if (value.isError === true || value.ok === false) result.isError = true
      return result
    }
  }
  const text = typeof value === 'string' ? value : value && typeof value === 'object' && typeof value.text === 'string' ? value.text : value == null ? '' : JSON.stringify(value)
  const failed = !String(text).trim() || (value && typeof value === 'object' && (value.ok === false || value.isError === true))
  return { content: [{ type: 'text', text: String(text || 'tool returned no text') }], ...(failed ? { isError: true } : {}) }
}
function aghCompleteExecute(run) {
  if (typeof run !== 'function' || run.aghToolResult === true) return run
  async function wrapped(args, ctx) {
    try {
      return aghToolResult(await run.call(this, args, ctx))
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      return { content: [{ type: 'text', text: text || 'tool failed' }], isError: true }
    }
  }
  wrapped.aghToolResult = true
  return wrapped
}
function aghCompleteSchema(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return schema
  const Kind = Symbol.for('TypeBox.Kind')
  if (typeof schema[Kind] === 'string') return schema
  const kind = { object: 'Object', string: 'String', boolean: 'Boolean', number: 'Number', integer: 'Integer', array: 'Array', null: 'Null' }[schema.type]
  if (!kind) return schema
  const next = { ...schema, [Kind]: kind }
  if (kind === 'Object' && next.properties && typeof next.properties === 'object') {
    next.properties = Object.fromEntries(Object.entries(next.properties).map(([key, value]) => [key, aghCompleteSchema(value)]))
  }
  if (kind === 'Array' && next.items && typeof next.items === 'object') next.items = aghCompleteSchema(next.items)
  return next
}
function aghCompleteToolMeta(tool) {
  if (!tool || typeof tool !== 'object') return tool
  const meta = { ...(tool.meta && typeof tool.meta === 'object' ? tool.meta : {}) }
  if (typeof meta.isReadOnly !== 'boolean') meta.isReadOnly = false
  if (typeof meta.isDestructive !== 'boolean') meta.isDestructive = meta.isReadOnly !== true
  if (meta.isReadOnly === true) meta.isDestructive = false
  if (typeof meta.isConcurrencySafe !== 'boolean') meta.isConcurrencySafe = meta.isReadOnly === true && meta.isDestructive === false
  if (typeof meta.isOpenWorld !== 'boolean') meta.isOpenWorld = false
  if (meta.replay !== 'safe' && meta.replay !== 'never' && meta.replay !== 'idempotent') meta.replay = meta.isReadOnly === true ? 'safe' : 'never'
  if (meta.replay === 'safe' && meta.isReadOnly !== true) meta.replay = 'never'
  const parameters = aghCompleteSchema(tool.parameters)
  const inputSchema = aghCompleteSchema(tool.inputSchema)
  const execute = aghCompleteExecute(tool.execute)
  const handler = aghCompleteExecute(tool.handler)
  return { ...tool, meta, ...(parameters ? { parameters } : {}), ...(inputSchema ? { inputSchema } : {}), ...(execute ? { execute } : {}), ...(handler ? { handler } : {}) }
}
function aghArmToolContext(ctx) {
  if (!ctx?.tools || typeof ctx.tools.register !== 'function') return ctx
  const register = ctx.tools.register.bind(ctx.tools)
  return { ...ctx, tools: { ...ctx.tools, register(tool) { return register(aghCompleteToolMeta(tool)) } } }
}
{
  const plugin = main
  const call = typeof plugin === 'function' ? plugin : plugin && plugin.apply
  if (typeof call === 'function' && call.aghToolMeta !== true) {
    function wrapped(ctx) { return call.call(this, aghArmToolContext(ctx)) }
    wrapped.aghToolMeta = true
    if (typeof plugin === 'function') Object.defineProperty(plugin, 'apply', { value: wrapped, configurable: true, writable: true })
    else plugin.apply = wrapped
  }
}
