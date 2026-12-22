const ALLOWED_METHODS = new Set([
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE"
]);

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_URL_LENGTH = 8192;
const MAX_REDIRECTS = 8;

const BLOCKED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".home.arpa",
  ".test",
  ".invalid",
  ".example",
  ".onion"
];

const HOP_BY_HOP_HEADERS = [
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade"
];

const EXPOSED_HEADERS = [
  "Accept-Ranges",
  "Content-Length",
  "Content-Range",
  "Content-Type",
  "ETag",
  "Last-Modified",
  "X-Final-Url"
];

class ProxyError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function isPrivateIpv4(hostname) {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) {
    return false;
  }

  const parts = hostname.split(".").map(Number);
  if (parts.some(part => part > 255)) {
    return true;
  }

  const [first, second, third] = parts;

  return first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 0) ||
    (first === 192 && second === 168) ||
    (first === 198 && (second === 18 || second === 19)) ||
    (first === 198 && second === 51 && third === 100) ||
    (first === 203 && second === 0 && third === 113) ||
    first >= 224;
}

function validateTarget(target, workerUrl) {
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    throw new ProxyError(400, "Only HTTP and HTTPS targets are supported.");
  }

  if (target.username || target.password) {
    throw new ProxyError(400, "Targets containing URL credentials are not supported.");
  }

  const hostname = target.hostname.toLowerCase();

  if (
    hostname === "localhost" ||
    BLOCKED_HOST_SUFFIXES.some(suffix => hostname.endsWith(suffix)) ||
    isPrivateIpv4(hostname) ||
    hostname.startsWith("[")
  ) {
    throw new ProxyError(403, "Local, private, and IPv6-literal targets are not allowed.");
  }

  if (hostname === workerUrl.hostname.toLowerCase()) {
    throw new ProxyError(403, "The proxy cannot target itself.");
  }
}

function getTarget(request, workerUrl) {
  const proxyUrl = new URL(request.url);
  const rawTarget = proxyUrl.searchParams.get("url");

  if (!rawTarget) {
    throw new ProxyError(400, "A target URL is required in the url query parameter.");
  }

  if (rawTarget.length > MAX_URL_LENGTH) {
    throw new ProxyError(414, "The target URL is too long.");
  }

  let target;
  try {
    target = new URL(rawTarget);
  } catch {
    throw new ProxyError(400, "The target URL is invalid.");
  }

  validateTarget(target, workerUrl);

  return target;
}

function createCorsHeaders(request) {
  const origin = request.headers.get("Origin");
  const headers = new Headers({
    "Access-Control-Allow-Origin": origin || "*",
    "Access-Control-Allow-Methods": "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Expose-Headers": EXPOSED_HEADERS.join(", "),
    "Access-Control-Max-Age": "86400"
  });

  const requestedHeaders = request.headers.get("Access-Control-Request-Headers");
  if (requestedHeaders) {
    headers.set("Access-Control-Allow-Headers", requestedHeaders);
  }

  if (origin) {
    headers.append("Vary", "Origin");
  }

  return headers;
}

function errorResponse(request, status, message) {
  const headers = createCorsHeaders(request);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");

  return new Response(JSON.stringify({ error: message }), {
    status,
    headers
  });
}

function createUpstreamRequest(request, target) {
  const method = request.method.toUpperCase();
  const headers = new Headers(request.headers);

  for (const header of HOP_BY_HOP_HEADERS) {
    headers.delete(header);
  }

  for (const header of [
    "host",
    "content-length",
    "cookie",
    "referer",
    "origin",
    "cf-connecting-ip",
    "cf-ray",
    "cf-visitor",
    "cf-worker",
    "forwarded",
    "x-forwarded-for",
    "x-real-ip"
  ]) {
    headers.delete(header);
  }

  for (const header of [...headers.keys()]) {
    if (
      header.startsWith("sec-fetch-") ||
      header.startsWith("sec-ch-") ||
      header.startsWith("cf-")
    ) {
      headers.delete(header);
    }
  }

  headers.set("Origin", target.origin);

  const body = method === "GET" || method === "HEAD" ? undefined : request.body;

  return new Request(target.href, {
    method,
    headers,
    body,
    cache: "no-store",
    redirect: "manual"
  });
}

function redirectedMethod(status, method) {
  if (status === 303 && method !== "GET" && method !== "HEAD") {
    return "GET";
  }

  if ((status === 301 || status === 302) && method === "POST") {
    return "GET";
  }

  return method;
}

async function fetchUpstream(request, target, workerUrl) {
  let fragment = target.hash;
  let currentUrl = new URL(target.href);
  currentUrl.hash = "";

  let upstreamRequest = createUpstreamRequest(request, currentUrl);

  for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
    const response = await fetch(upstreamRequest.clone());
    const location = response.headers.get("Location");

    if (!REDIRECT_STATUSES.has(response.status) || !location) {
      return {
        response,
        finalUrl: withFragment(response.url || currentUrl.href, fragment)
      };
    }

    if (redirectCount === MAX_REDIRECTS) {
      throw new ProxyError(508, "The target exceeded the redirect limit.");
    }

    let nextUrl;
    try {
      nextUrl = new URL(location, currentUrl);
    } catch {
      throw new ProxyError(502, "The target returned an invalid redirect.");
    }

    if (nextUrl.hash) {
      fragment = nextUrl.hash;
    }

    nextUrl.hash = "";
    validateTarget(nextUrl, workerUrl);

    const nextMethod = redirectedMethod(response.status, upstreamRequest.method);
    const nextHeaders = new Headers(upstreamRequest.headers);

    if (nextUrl.origin !== currentUrl.origin) {
      nextHeaders.delete("authorization");
      nextHeaders.delete("proxy-authorization");
      nextHeaders.delete("cookie");
    }

    nextHeaders.set("Origin", nextUrl.origin);

    if (nextMethod !== upstreamRequest.method) {
      for (const header of [
        "content-encoding",
        "content-language",
        "content-length",
        "content-type"
      ]) {
        nextHeaders.delete(header);
      }

      upstreamRequest = new Request(nextUrl.href, {
        method: nextMethod,
        headers: nextHeaders,
        cache: "no-store",
        redirect: "manual"
      });
    } else {
      const body = nextMethod === "GET" || nextMethod === "HEAD"
        ? undefined
        : upstreamRequest.clone().body;

      upstreamRequest = new Request(nextUrl.href, {
        method: nextMethod,
        headers: nextHeaders,
        body,
        cache: "no-store",
        redirect: "manual"
      });
    }

    currentUrl = nextUrl;
  }

  throw new ProxyError(508, "The target exceeded the redirect limit.");
}

function withFragment(rawUrl, fragment) {
  const url = new URL(rawUrl);
  url.hash = fragment;

  return url.href;
}

function proxiedAssetUrl(rawUrl, baseUrl, requestUrl) {
  const value = String(rawUrl || "").trim();

  if (!value || value.startsWith("#") || /^(?:data:|blob:|javascript:|about:)/i.test(value)) {
    return rawUrl;
  }

  let target;
  try {
    target = new URL(value, baseUrl);
  } catch {
    return rawUrl;
  }

  if (target.protocol !== "http:" && target.protocol !== "https:") {
    return rawUrl;
  }

  const proxyUrl = new URL(requestUrl);
  proxyUrl.searchParams.set("asset", "1");
  proxyUrl.searchParams.set("url", target.href);

  return proxyUrl.href;
}

function rewriteCssAssets(css, baseUrl, requestUrl) {
  const rewrite = rawUrl => proxiedAssetUrl(rawUrl, baseUrl, requestUrl);

  let output = String(css || "").replace(
    /url\\(\\s*(?:(["'])(.*?)\\1|([^)]*?))\\s*\\)/gi,
    (match, quote, quotedUrl, unquotedUrl) => {
      const rawUrl = (quotedUrl ?? unquotedUrl ?? "").trim();
      const nextUrl = rewrite(rawUrl);
      return nextUrl === rawUrl ? match : `url("${nextUrl}")`;
    }
  );

  output = output.replace(
    /(@import\\s+)(["'])([^"']+)\\2/gi,
    (match, prefix, quote, rawUrl) => {
      const nextUrl = rewrite(rawUrl);
      return nextUrl === rawUrl ? match : `${prefix}"${nextUrl}"`;
    }
  );

  return output;
}

async function proxyResponse(request, upstreamResponse, finalUrl) {
  const headers = new Headers(upstreamResponse.headers);

  headers.delete("set-cookie");
  headers.delete("set-cookie2");
  headers.set("X-Final-Url", finalUrl);
  headers.set("Cache-Control", "no-store");

  const corsHeaders = createCorsHeaders(request);
  for (const [name, value] of corsHeaders) {
    headers.set(name, value);
  }

  let body = upstreamResponse.body;
  const requestUrl = new URL(request.url);
  const isAssetRequest = requestUrl.searchParams.get("asset") === "1";
  const contentType = headers.get("Content-Type") || "";

  if (isAssetRequest && /^(?:text\\/css|application\\/css)(?:;|$)/i.test(contentType)) {
    const css = await upstreamResponse.text();
    body = rewriteCssAssets(css, finalUrl, request.url);

    for (const header of [
      "Accept-Ranges",
      "Content-Encoding",
      "Content-Length",
      "Content-MD5",
      "Content-Range",
      "ETag"
    ]) {
      headers.delete(header);
    }
  }

  return new Response(body, {
    status: upstreamResponse.status,
    statusText: upstreamResponse.statusText,
    headers
  });
}

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: createCorsHeaders(request)
      });
    }

    if (!ALLOWED_METHODS.has(request.method.toUpperCase())) {
      return errorResponse(request, 405, "This request method is not supported.");
    }

    try {
      const workerUrl = new URL(request.url);
      const target = getTarget(request, workerUrl);
      const { response, finalUrl } = await fetchUpstream(request, target, workerUrl);

      return await proxyResponse(request, response, finalUrl);
    } catch (error) {
      if (error instanceof ProxyError) {
        return errorResponse(request, error.status, error.message);
      }

      console.warn("PROXUS proxy request failed", {
        message: error instanceof Error ? error.message : "Unknown upstream error",
        ray: request.headers.get("cf-ray") || null
      });

      return errorResponse(request, 502, "The upstream site could not be reached.");
    }
  }
};
