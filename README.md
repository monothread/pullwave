<p align="center">
  <img src="resources/icon.png" alt="Pullwave" width="112" />
</p>

<h1 align="center">Pullwave</h1>

<p align="center">
  <strong>Download videos, watch anime and read manga in one desktop app.</strong><br />
  For Linux and Windows.
</p>

<p align="center">
  <a href="https://github.com/monothread/pullwave/releases/latest"><img src="https://img.shields.io/github/v/release/monothread/pullwave" alt="Latest release" /></a>
  <img src="https://img.shields.io/badge/platform-Linux%20%7C%20Windows-blue" alt="Linux and Windows" />
  <a href="LICENSE"><img src="https://img.shields.io/github/license/monothread/pullwave" alt="MIT license" /></a>
</p>

<p align="center">
  <a href="#install"><strong>Install</strong></a> ·
  <a href="#what-it-does">What it does</a> ·
  <a href="docs/GUIDE.md">Full guide</a> ·
  <a href="#development">Development</a>
</p>

![Home screen of Pullwave](docs/screenshots/home.png)

## What it does

### Videos

- Download videos, audio, playlists and live streams from the sites [yt-dlp](https://github.com/yt-dlp/yt-dlp) supports, in the best quality or the one you pick.
- Queue several links. A paused download can go on after you close and open the app.
- Browse and play your files, and **cut**, **convert** to audio or **merge** them.

### Anime

- See what airs each day, search, and stream or download episodes.
- Keep a library by series and season that remembers where you stopped and looks for new episodes every 3 hours.
- Watch with subtitles in your language. When there are none in it, AI can **translate** the ones there are or **create** them from the audio.
- Mine Japanese subtitles directly into **Anki** cards with dictionary or AI lookup, screenshot, sentence audio, optional word audio, and known-word underlines.

### Manga

- Read from [Mihon/Tachiyomi](https://mihon.app) extensions and search all your sources at once.
- Download chapters as CBZ or images, organize them in groups, and get new chapters checked every hour.
- Read by page, two pages, vertical scroll or webtoon, with auto-scroll. AI can **translate** the balloons.

| Videos | Anime | Manga |
|---|---|---|
| ![Download queue](docs/screenshots/neon-tokyo-downloads.png) | ![Anime library](docs/screenshots/anime-library.png) | ![Manga library](docs/screenshots/manga-library.png) |

### Everywhere

- 19 themes, each in light and dark, and 5 languages: English, Português, Español, 中文 and 日本語.
- Mouse, keyboard or gamepad, from a half-screen window to an ultrawide or vertical monitor.
- The app downloads the programs it needs and updates itself.

The [full guide](docs/GUIDE.md) explains each feature in detail.

## Install

Get the latest version from the [Releases page](https://github.com/monothread/pullwave/releases/latest).

| System | File | How to open |
|---|---|---|
| Windows 10 / 11 (64-bit) | `pullwave-x.y.z-setup.exe` | Run the installer. If SmartScreen warns, choose **More info → Run anyway**: the installer is not signed. |
| Linux (64-bit) | `pullwave-x.y.z.AppImage` | `chmod +x pullwave-*.AppImage`, then open it. Ubuntu needs FUSE 2: `libfuse2`, or `libfuse2t64` on 24.04. |

If it does not open on Linux, try `--no-sandbox`. More in the [platform notes](docs/GUIDE.md#platform-notes).

### Good to know

- **First launch:** the app downloads about 200 MB of programs. The manga section downloads about 330 MB more when you set it up.
- **Anime:** the source is behind Cloudflare, so the app needs [FlareSolverr](https://github.com/FlareSolverr/FlareSolverr). It installs it for you if you have Docker, or uses one you already run.
- **AI features:** optional, with your own key from OpenAI, Claude, Gemini, DeepSeek, GLM, Kimi or any OpenAI-compatible service. The provider may charge you.

## Development

Electron, React and TypeScript. Requires Node.js 26 or newer.

```bash
npm install
npm run dev
```

| Command | What it does |
|---|---|
| `npm test` | Unit tests |
| `npm run test:e2e` | Builds and tests the real app (run `npm run fetch-binaries` once before) |
| `npm run typecheck` / `npm run lint` | Type check and lint |
| `npm run screenshots` | Makes the images of the docs again |
| `npm run dist` / `npm run dist:win` | Packages for Linux or Windows, without publishing |

The technical documentation is in [`docs/`](docs/README.md), and releases are explained in [`docs/RELEASING.md`](docs/RELEASING.md).

## Disclaimer

You are responsible for what you download: only download what you have the right to. Pullwave hosts no content and is not affiliated with the sites or projects it works with. See [DISCLAIMER.md](DISCLAIMER.md).

## License

[MIT](LICENSE). Pullwave is built on [yt-dlp](https://github.com/yt-dlp/yt-dlp), [FFmpeg](https://ffmpeg.org), [ani-cli](https://github.com/pystardust/ani-cli), [Suwayomi-Server](https://github.com/Suwayomi/Suwayomi-Server) and [others](resources/THIRD_PARTY_NOTICES.md).
