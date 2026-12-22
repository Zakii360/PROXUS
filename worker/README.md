# PROXUS Cloudflare Worker

This directory contains the dedicated `proxus-proxy` Worker. It is independent of the existing `360vpn-proxy` Worker.

## Commands

From the repository root:

```sh
npm run test:proxy
npm run dev:proxy
npx wrangler login
npm run deploy:proxy
```

The Worker streams HTTP and HTTPS requests to public destinations, follows redirects while validating every destination, and returns the final target in the `X-Final-Url` response header.

The relay intentionally does not persist cookies or browsing data. Worker telemetry redacts query strings so proxied destination URLs are not recorded in request logs. Cloudflare also enforces outbound IP protections for private and reserved addresses. The endpoint is publicly reachable through its `workers.dev` hostname, so apply rate limiting or add an authentication layer before exposing it as a general public service.
