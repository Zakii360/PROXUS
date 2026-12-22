import assert from "node:assert/strict";
import { test } from "node:test";
import proxusWorker from "./index.js";

function proxyRequest(target, options = {}) {
  const url = new URL("https://proxus-proxy.example/");
  if (target) {
    url.searchParams.set("url", target);
  }

  if (options.asset) {
    url.searchParams.set("asset", "1");
    delete options.asset;
  }

  return new Request(url, options);
}

async function withMockFetch(mockFetch, run) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;

  try {
    await run();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test("answers preflight requests without contacting an origin", async () => {
  const response = await proxusWorker.fetch(proxyRequest(null, {
    method: "OPTIONS",
    headers: {
      Origin: "tauri://localhost",
      "Access-Control-Request-Headers": "content-type, range"
    }
  }));

  assert.equal(response.status, 204);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "tauri://localhost");
  assert.match(response.headers.get("Access-Control-Allow-Methods"), /GET/);
  assert.equal(response.headers.get("Access-Control-Allow-Headers"), "content-type, range");
});

test("rejects private IPv4 destinations before making an upstream request", async () => {
  await withMockFetch(async () => {
    throw new Error("Private targets must never reach fetch.");
  }, async () => {
    const response = await proxusWorker.fetch(proxyRequest("http://127.0.0.1/"));

    assert.equal(response.status, 403);
    assert.match((await response.json()).error, /private/i);
  });
});

test("streams the upstream response and exposes its final URL", async () => {
  await withMockFetch(async request => {
    assert.equal(request.url, "https://example.com/page");
    assert.equal(request.headers.get("Origin"), "https://example.com");
    assert.equal(request.cache, "no-store");

    return new Response("proxied page", {
      status: 200,
      headers: {
        "Content-Type": "text/plain"
      }
    });
  }, async () => {
    const response = await proxusWorker.fetch(proxyRequest("https://example.com/page", {
      headers: {
        Origin: "tauri://localhost"
      }
    }));

    assert.equal(response.status, 200);
    assert.equal(response.headers.get("X-Final-Url"), "https://example.com/page");
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), "tauri://localhost");
    assert.equal(await response.text(), "proxied page");
  });
});

test("follows redirects and reports the final destination", async () => {
  let calls = 0;

  await withMockFetch(async request => {
    calls += 1;

    if (calls === 1) {
      assert.equal(request.url, "https://example.com/start");
      return new Response(null, {
        status: 302,
        headers: {
          Location: "/final"
        }
      });
    }

    assert.equal(request.url, "https://example.com/final");
    return new Response("redirected", { status: 200 });
  }, async () => {
    const response = await proxusWorker.fetch(proxyRequest("https://example.com/start"));

    assert.equal(response.status, 200);
    assert.equal(response.headers.get("X-Final-Url"), "https://example.com/final");
    assert.equal(await response.text(), "redirected");
    assert.equal(calls, 2);
  });
});

test("rejects redirects to private destinations", async () => {
  let calls = 0;

  await withMockFetch(async () => {
    calls += 1;
    return new Response(null, {
      status: 302,
      headers: {
        Location: "http://169.254.169.254/latest/meta-data/"
      }
    });
  }, async () => {
    const response = await proxusWorker.fetch(proxyRequest("https://example.com/redirect"));

    assert.equal(response.status, 403);
    assert.equal(calls, 1);
  });
});

test("preserves the requested URL fragment when fetching the page", async () => {
  await withMockFetch(async request => {
    assert.equal(request.url, "https://example.com/page");
    return new Response("fragment page");
  }, async () => {
    const response = await proxusWorker.fetch(proxyRequest("https://example.com/page#section"));

    assert.equal(response.headers.get("X-Final-Url"), "https://example.com/page#section");
    assert.equal(await response.text(), "fragment page");
  });
});

test("uses a redirect fragment when the upstream redirect supplies one", async () => {
  let calls = 0;

  await withMockFetch(async request => {
    calls += 1;

    if (calls === 1) {
      assert.equal(request.url, "https://example.com/start");
      return new Response(null, {
        status: 302,
        headers: {
          Location: "/final#new-section"
        }
      });
    }

    assert.equal(request.url, "https://example.com/final");
    return new Response("redirected fragment");
  }, async () => {
    const response = await proxusWorker.fetch(proxyRequest("https://example.com/start#old-section"));

    assert.equal(response.headers.get("X-Final-Url"), "https://example.com/final#new-section");
    assert.equal(await response.text(), "redirected fragment");
    assert.equal(calls, 2);
  });
});

test("rewrites relative CSS asset URLs through the proxy", async () => {
  await withMockFetch(async request => {
    assert.equal(request.url, "https://cdn.example.com/css/site.css");
    return new Response(`
      @font-face { src: url("../fonts/site.woff2") format("woff2"); }
      .hero { background-image: url('/images/hero.webp'); }
      @import "theme/dark.css";
      .icon { background: url(data:image/svg+xml,abc); }
    `, {
      headers: { "Content-Type": "text/css; charset=utf-8" }
    });
  }, async () => {
    const response = await proxusWorker.fetch(proxyRequest("https://cdn.example.com/css/site.css", {
      headers: { "Origin": "tauri://localhost" },
      asset: true
    }));
    const css = await response.text();

    assert.match(css, /url\("https:\/\/proxus-proxy\.example\/\?asset=1&url=https%3A%2F%2Fcdn\.example\.com%2Ffonts%2Fsite\.woff2"\)/);
    assert.match(css, /url\("https:\/\/proxus-proxy\.example\/\?asset=1&url=https%3A%2F%2Fcdn\.example\.com%2Fimages%2Fhero\.webp"\)/);
    assert.match(css, /@import "https:\/\/proxus-proxy\.example\/\?asset=1&url=https%3A%2F%2Fcdn\.example\.com%2Fcss%2Ftheme%2Fdark\.css"/);
    assert.match(css, /url\(data:image\/svg\+xml,abc\)/);
    assert.equal(response.headers.get("Content-Length"), null);
    assert.equal(response.headers.get("ETag"), null);
  });
});

test("does not rewrite CSS unless the request is marked as an asset", async () => {
  await withMockFetch(async () => new Response(".hero{background:url(../hero.png)}", {
    headers: { "Content-Type": "text/css" }
  }), async () => {
    const response = await proxusWorker.fetch(proxyRequest("https://example.com/css/site.css"));
    assert.equal(await response.text(), ".hero{background:url(../hero.png)}");
  });
});
