# Third-party software used by Pullwave

The application does not contain the programs below. It downloads unmodified binaries of them from the projects' own releases the first time it opens, checks them against the checksums the projects publish (or pinned ones), and keeps them in its own folder inside the data of the app; each one is run as a separate child process.

| Component | Purpose | License | Source |
|---|---|---|---|
| yt-dlp (`yt-dlp_linux` / `yt-dlp.exe`) | Video downloading | The Unlicense. The official binaries are PyInstaller bundles that also embed Python (PSF License) and other libraries; see the yt-dlp repository for their licenses | https://github.com/yt-dlp/yt-dlp |
| FFmpeg / ffprobe | Merging, converting and recording media | GPLv3 (the license is in the downloaded build). GPL shared build by BtbN on Linux and Windows (programs in `bin`, libraries beside them) | https://github.com/BtbN/FFmpeg-Builds (source and build information available there and at https://ffmpeg.org) |
| Deno | JavaScript runtime used by yt-dlp for YouTube | MIT | https://github.com/denoland/deno |
| ani-cli | Anime section: searches and downloads episodes | GPLv3 | https://github.com/pystardust/ani-cli |
| BusyBox (static build 1.35.0 on Linux; busybox-w32 FRP-6075, 64-bit Unicode, on Windows) | The shell and the core utilities (sed, grep, cut...) ani-cli runs on, so nothing is needed from the system | GPLv2 | https://busybox.net , https://frippery.org/busybox/ (source available at both) |
| curl (static build by stunnel/static-curl) | The HTTPS requests of ani-cli | curl license (MIT-style) | https://github.com/stunnel/static-curl , https://curl.se |
| hls.js | Anime section: plays HLS streams in the player (part of the app's interface code) | Apache-2.0 | https://github.com/video-dev/hls.js |
| ONNX Runtime Web (`onnxruntime-web`, its WebAssembly build is part of the app) | Manga section: runs the model that finds the balloons of a page | MIT | https://github.com/microsoft/onnxruntime |
| OpenPGP.js (`openpgp`, an unmodified npm package that stays a separate library inside the application) | Checks the signature of a yt-dlp release before an update is installed | LGPL-3.0-or-later | https://github.com/openpgpjs/openpgpjs |
| Electron / Chromium | Application runtime | MIT and various (see the bundled `LICENSE.electron.txt` / `LICENSE` and `LICENSES.chromium.html`) | https://www.electronjs.org |

The FFmpeg, ani-cli, BusyBox and curl programs are separate programs executed as child processes; they are not linked into the application, and they are not part of its package.

## Downloaded when the manga section is opened (not part of the package)

| Component | Purpose | License | Source |
|---|---|---|---|
| Suwayomi-Server (with its Java runtime, Azul Zulu) | Runs the Mihon/Tachiyomi extensions that read the manga sites; a separate program, started as a child process and driven over its network interface | MPL-2.0 (the compatibility layer and parts adopted from Mihon: Apache-2.0; the runtime: GPLv2 with Classpath Exception) | https://github.com/Suwayomi/Suwayomi-Server |

| FlareSolverr (with a Chromium it carries) | Gets requests to sites past the check of Cloudflare, by opening the page in a real browser; a separate program, run by the app as a Docker container (image `ghcr.io/flaresolverr/flaresolverr`) that listens on this machine only | MIT (Chromium: BSD-style and others) | https://github.com/FlareSolverr/FlareSolverr |

| comic-text-and-bubble-detector (`detector-v4-s_int8.onnx`), downloaded the first time a chapter is translated | Finds the balloons and the texts of a manga page, on this machine | Apache-2.0 | https://huggingface.co/ogkalu/comic-text-and-bubble-detector |

| lama-manga-onnx (`lama-manga.onnx`), downloaded the first time a text over the drawing is translated | Rebuilds the drawing behind the letters, on this machine | Apache-2.0 | https://huggingface.co/mayocream/lama-manga-onnx |

Suwayomi is downloaded from the releases of the project, checked against the checksum the release publishes and kept in the data folder of the app; FlareSolverr's image is pulled by Docker from the registry of the project; neither is redistributed by Pullwave.

The packages `tar` (ISC), `yauzl` (MIT) and `yazl` (MIT) unpack the download and write the CBZ files; they are part of the application.

## VOICEVOX word audio (core downloaded on demand by the user)

| Component | Purpose | License | Source |
|---|---|---|---|
| `voicevox_say` / `voicevox_say.exe` (helper built from `tools/tts/voicevox_say.c`) | Thin local CLI wrapper bundled with Pullwave and run as a separate child process; dynamically loads `voicevox_core` at runtime | MIT | https://github.com/monothread/pullwave |
| VOICEVOX CORE (`voicevox_core` 0.17.0) | Speech synthesis library downloaded when the user clicks Download VOICEVOX and accepts the terms dialog, via VOICEVOX's official downloader (`download-linux-x64` / `download-windows-x64.exe`) | MIT | https://github.com/VOICEVOX/voicevox_core |
| VOICEVOX ONNX Runtime (`voicevox_onnxruntime`) | Inference runtime downloaded on demand with `voicevox_core` | VOICEVOX ONNX Runtime Terms of Use (`onnxruntime/TERMS.txt`). Credit indicating VOICEVOX usage is required; reverse engineering and harmful or unlawful uses are prohibited | https://github.com/VOICEVOX/voicevox_core |
| Open JTalk dictionary (`open_jtalk_dic_utf_8-1.11`) | Japanese dictionary downloaded on demand with `voicevox_core` | Modified BSD (3-clause) — NAIST Japanese Dictionary, UniDic Consortium, and Open JTalk / HTS Working Group (`COPYING` included in the dictionary folder) | https://github.com/VOICEVOX/voicevox_core |
| VOICEVOX Voice Model (`0.vvm`) | Voice data downloaded on demand with `voicevox_core`, containing 四国めたん, ずんだもん, 春日部つむぎ, and 雨晴はう | VOICEVOX Voice Model Terms (`models/TERMS.txt`) and each character's own terms. Mandatory credit for generated audio when shared or published: `VOICEVOX:四国めたん`, `VOICEVOX:ずんだもん`, `VOICEVOX:春日部つむぎ`, or `VOICEVOX:雨晴はう` | https://github.com/VOICEVOX/voicevox_vvm |

Generated VOICEVOX audio uses the default style ID `8` (`VOICEVOX:春日部つむぎ`). Character terms for `0.vvm`:

- 四国めたん / ずんだもん: https://zunko.jp/con_ongen_kiyaku.html
- 春日部つむぎ: https://tsumugi-official.studio.site/rule
- 雨晴はう and general VOICEVOX terms: https://github.com/VOICEVOX/voicevox_vvm/blob/main/TERMS.txt

## External tools and user-imported files

AnkiConnect is an external add-on installed by the user in Anki and is not downloaded, bundled, or redistributed by Pullwave. Offline dictionaries (JMdict-simplified / Yomitan) are imported locally by the user and remain subject to their own licenses.

