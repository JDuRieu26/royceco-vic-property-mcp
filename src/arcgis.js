/**
 * Minimal ArcGIS REST client.
 *
 * Design notes that matter:
 *  - Queries are sent as POST with a form body. ArcGIS supports this, and it
 *    avoids URL-length limits and quote-encoding problems with `where` clauses.
 *  - Every response is checked for an ArcGIS `error` object. ArcGIS returns
 *    HTTP 200 with an error payload, so status alone tells you nothing.
 *  - Attribute keys are lowercased on ingest because field-name case differs
 *    between the hosted FeatureServers and the state MapServers.
 *  - State-run servers (plan-gis, corp-gis, spatial.planning, emap2) run small
 *    instance pools. Concurrency is capped and failures back off.
 */

// Identifies the client to the upstream services, as good practice for a
// public API consumer. No personal contact details — this repository is public.
const UA = 'RoyceCo-VicProperty-MCP/1.0 (property due diligence; +https://github.com/JDuRieu26/royceco-vic-property-mcp)';
const TIMEOUT_MS = 20000;
const MAX_ATTEMPTS = 3;
const CONCURRENCY = 4;

export class ArcgisError extends Error {
  constructor(message, details) {
    super(message);
    this.name = 'ArcgisError';
    this.details = details;
  }
}

/** Lowercase every attribute key so downstream code sees one convention. */
export function normaliseAttrs(attrs) {
  if (!attrs) return {};
  const out = {};
  for (const [k, v] of Object.entries(attrs)) {
    out[k.toLowerCase().replace(/^shape__/, 'shape_')] = v;
  }
  return out;
}

/** Drop null/empty values so tool output stays readable. */
export function compact(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined || v === '' || v === 'Null') continue;
    out[k] = v;
  }
  return out;
}

async function postForm(url, params, attempt = 1) {
  const body = new URLSearchParams({ f: 'json', ...params });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': UA,
        Accept: 'application/json',
      },
      body: body.toString(),
      signal: controller.signal,
    });

    if (res.status === 503 || res.status === 429 || res.status >= 500) {
      if (attempt < MAX_ATTEMPTS) {
        await new Promise((r) => setTimeout(r, 400 * 2 ** (attempt - 1)));
        return postForm(url, params, attempt + 1);
      }
      throw new ArcgisError(`Service unavailable (HTTP ${res.status}) at ${url}`, { url, status: res.status });
    }
    if (!res.ok) {
      throw new ArcgisError(`HTTP ${res.status} from ${url}`, { url, status: res.status });
    }

    const json = await res.json();
    // ArcGIS reports errors inside a 200 response.
    if (json && json.error) {
      throw new ArcgisError(
        `ArcGIS error ${json.error.code}: ${json.error.message}`,
        { url, error: json.error, params },
      );
    }
    return json;
  } catch (e) {
    if (e.name === 'AbortError') {
      if (attempt < MAX_ATTEMPTS) {
        return postForm(url, params, attempt + 1);
      }
      throw new ArcgisError(`Timed out after ${TIMEOUT_MS}ms: ${url}`, { url });
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** ArcGIS point geometry in WGS84. */
export function pointGeometry(lon, lat) {
  return JSON.stringify({
    x: Number(lon),
    y: Number(lat),
    spatialReference: { wkid: 4326 },
  });
}

/**
 * Query a layer for features intersecting a point.
 * `outSR` defaults to 4326; pass a metric SR (e.g. 3111) when you need area.
 */
export async function queryAtPoint(service, lon, lat, opts = {}) {
  const params = {
    geometry: pointGeometry(lon, lat),
    geometryType: 'esriGeometryPoint',
    inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects',
    outFields: (service.fields || ['*']).join(','),
    returnGeometry: opts.returnGeometry ? 'true' : 'false',
    outSR: String(opts.outSR || 4326),
    resultRecordCount: String(Math.min(opts.limit || 50, service.max || 1000)),
  };
  if (opts.returnGeometry) params.geometryPrecision = '6';
  const json = await postForm(`${service.url}/query`, params);
  return (json.features || []).map((f) => ({
    attributes: compact(normaliseAttrs(f.attributes)),
    geometry: f.geometry,
  }));
}

/** Query a layer by attribute expression. */
export async function queryWhere(service, where, opts = {}) {
  const params = {
    where,
    outFields: (opts.fields || service.fields || ['*']).join(','),
    returnGeometry: opts.returnGeometry ? 'true' : 'false',
    outSR: String(opts.outSR || 4326),
    resultRecordCount: String(Math.min(opts.limit || 25, service.max || 1000)),
    orderByFields: opts.orderBy || '',
  };
  if (opts.returnGeometry) params.geometryPrecision = '6';
  if (!params.orderByFields) delete params.orderByFields;
  const json = await postForm(`${service.url}/query`, params);
  return (json.features || []).map((f) => ({
    attributes: compact(normaliseAttrs(f.attributes)),
    geometry: f.geometry,
  }));
}

/** Escape a string for an ArcGIS SQL literal. */
export function sqlLiteral(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

/**
 * Run tasks with a concurrency cap, never rejecting.
 * Each result is {key, ok:true, value} or {key, ok:false, error}.
 */
export async function settleLimited(tasks) {
  const results = [];
  const queue = [...tasks];
  async function worker() {
    while (queue.length) {
      const { key, run } = queue.shift();
      try {
        results.push({ key, ok: true, value: await run() });
      } catch (e) {
        results.push({ key, ok: false, error: e.message || String(e) });
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, tasks.length) }, worker),
  );
  return results;
}

/** Fold settleLimited output into {data, errors}. */
export function foldResults(settled) {
  const data = {};
  const errors = {};
  for (const r of settled) {
    if (r.ok) data[r.key] = r.value;
    else errors[r.key] = r.error;
  }
  return { data, errors };
}
