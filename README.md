# PROXUS

PROXUS is a tabbed web workspace with search, bookmarks, themes, a proxied web viewer, and a native desktop shell.

The interface began from the Lucide project source and has since been substantially modified. PROXUS is not presented as a from-scratch implementation.

## Desktop application

The desktop application uses **Tauri 2** and the operating system's native webview. Electron is no longer used. Links explicitly opening a new window are sent to the system browser through Tauri's opener plugin.

### Requirements

- Node.js 24 or newer
- Rust stable toolchain
- npm and Git
- Windows: WebView2 Runtime
- macOS: Xcode Command Line Tools
- Linux: WebKitGTK 4.1 and the Tauri system packages

On Debian or Ubuntu, install the Tauri build dependencies with:

```sh
sudo apt update
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev
```

### Run locally

```sh
git clone https://github.com/Zakii360/PROXUS.git
cd PROXUS
npm install
npm start
```

### Build installers

```sh
npm run build
```

Platform-specific builds are also available:

```sh
npm run build:win
npm run build:linux
npm run build:mac
```

Installers are written under `src-tauri/target/release/bundle/`. The GitHub Actions build is **manually triggered** from the Actions tab and publishes Linux x64 and Windows x64 installers plus separate macOS Intel and Apple Silicon installers.

## Cloudflare proxy

The web viewer and its asset/network bridge use the dedicated **`proxus-proxy`** Cloudflare Worker:

`https://proxus-proxy.help-360-management.workers.dev/`

The Worker source and configuration live in `worker/`. The existing `360vpn-proxy` Worker is separate and is not used or modified by PROXUS.

Run the Worker locally:

```sh
npm run dev:proxy
npm run test:proxy
```

Deploy it to the Cloudflare account selected in Wrangler:

```sh
npx wrangler login
npm run deploy:proxy
```

The proxy accepts HTTP and HTTPS targets, streams upstream responses, follows and validates redirects, exposes the final URL to the viewer, and blocks local/private destinations. It is a public relay endpoint; apply Cloudflare rate limiting or an authenticated access layer before operating it as a broadly shared public service.

## Privacy and networking

PROXUS proxies requests made by its in-app viewer. It does not change the device's system-wide network route and should not be treated as a VPN.

The proxy does not persist browsing data or provide a cookie jar. Requests are sent through the Cloudflare Worker to the requested public origin. Worker telemetry is configured to redact query strings so destination URLs are not recorded in request logs.

## Credits

- [ap5z](https://github.com/coinbaselarper) for the original Lucide site source.
- [mingzew2](https://github.com/mingzew2) for the web-viewer implementation guide in the 360 repository.
- [Google](https://github.com/google) for the Custom Search Engine integration used by search.

Respect the licenses and notices of the upstream Lucide project and all third-party code and services used by PROXUS.
