# Pullwave guide

Everything the app does, section by section. For the short version, see the [README](../README.md).

- [First launch and updates](#first-launch-and-updates)
- [Getting around](#getting-around)
- [Video downloader](#video-downloader)
- [Anime](#anime)
- [Manga](#manga)
- [Themes, languages & settings](#themes-languages--settings)
- [Platform notes](#platform-notes)

---

## First launch and updates

- **Automatic tool setup:** on first launch, Pullwave downloads its companion tools (`yt-dlp`, `deno`, and `ffmpeg` for Video Downloader; `ani-cli`, `busybox`, and `curl` for Anime — roughly 200 MB total) into its own application directory without modifying your system binaries. Progress chips appear in the top bar (grouped into a single chip such as **3 PROGRAMS** on windows narrower than 1280 px). Failed downloads show the reason and a **TRY AGAIN** button while keeping everything that already succeeded.
- **In-app tool updates:** manage and update tools from **Status of the programs** in Settings (`ffmpeg` in global settings, `yt-dlp`/`deno` in Video Downloader settings, `ani-cli` in Anime settings).
- **App updates:** Pullwave checks for new versions automatically (configurable in global **⚙ → APP UPDATES**). One click downloads the update and another restarts into the new version.

---

## Getting around

Pullwave is styled and navigated like a console dashboard.

![Home screen in Neon Tokyo Light](screenshots/home.png)

On ultrawide monitors (shown at **3440×1440**), the layout expands, scales cleanly, and switches grids and lists to wider multi-column layouts:

![Home screen on a 3440x1440 ultrawide screen](screenshots/home-ultrawide.png)

- **Home:** opens with a 5-second spotlight carousel featuring items you are currently watching or reading, followed by anime and manga with new releases in the last 7 days (finished chapters automatically advance to the next unread chapter; up-to-date manga leave the carousel). Below it are live status cards and quick actions for **Video Downloader**, **Anime**, and **Manga**.
- **Navigation rail:** switches between **Home**, **Video Downloader**, **Anime**, **Manga**, and global **⚙ Settings**. Toggle **☰** to expand labels; on narrow windows it collapses into a bottom dock.
- **Top bar:** unified search across your libraries (or directly in Anime/Manga search), a global downloads indicator (**⬇**) tracking active downloads and subtitle jobs (clicking **TRANSLATING** opens the subtitle progress view), a UI sound toggle, and a clock.
- **Libraries:** share the same spotlight carousel, quick filter chips (**ALL**, **NEW** for the last 7 days, plus **ONGOING** and **COMPLETE** in Anime), persistent sort orders (recently added, last watched/read, last episode/chapter added, A–Z, Z–A), and episode/chapter sort toggles. Detail views show the cover big in their hero.
- **Keyboard, mouse & gamepad:** navigate controls with arrow keys (outside text inputs, the player, and the reader), use mouse back/forward buttons for screen history, or use a gamepad (D-pad / left stick to move, **A** to confirm, **B** to go back, **LB** / **RB** to switch sections).

| Section | Tabs |
|---|---|
| **VIDEO DOWNLOADER** | `QUEUE` · `EXPLORER` · `HISTORY` · `TOOLS` · `⚙` |
| **ANIME** | `SCHEDULE` · `UPDATES` · `SEARCH` · `LIBRARY` · `HISTORY` · `DOWNLOADS` · `⚙` |
| **MANGA** | `BROWSE` · `SEARCH` · `UPDATES` · `LIBRARY` · `HISTORY` · `EXTENSIONS` · `DOWNLOADS` · `⚙` |

---

## Video downloader

![Video downloader queue](screenshots/neon-tokyo-downloads.png)

### Queue & error diagnostics
- Paste one or multiple links (**+ ADD LINK**), override the destination with **FOLDER**, or customize resolution, container, audio-only mode, and live-stream options per link with **OPTIONS**.
- The active download banner displays the video thumbnail (held in memory only while queued), transfer speed with a 1-minute graph, ETA, and separate progress bars for video and audio parts that merge smoothly when post-processing (muxing, metadata, thumbnail embedding) begins.
- Up to **3 downloads** run concurrently. Submitting a link that is already queued, downloading, or paused is rejected cleanly without creating duplicate jobs. **PAUSE** preserves partial files across app restarts; **RESUME** picks up where you left off. Closing the app while downloads are active asks for confirmation and cleans up unfinished files (paused downloads are kept).
- Completed downloads trigger a toast notification, stay highlighted green for 5 seconds, and move to **History**.
- Failed downloads explain the error clearly; clicking **SHOW DETAILS** (or any error message across the app) opens a full diagnostic modal with URL, HTTP status, command, exit code, cause, raw output, and a **COPY** button.

| Error banner in queue | Error details dialog |
|---|---|
| ![Error banner in queue](screenshots/neon-tokyo-error.png) | ![Error details dialog](screenshots/neon-tokyo-error-details.png) |

### History
![Video downloader history](screenshots/neon-tokyo-history.png)

Lists every finished and failed download with timestamp and a quick action to reveal the file in your file manager.

### Explorer
![Video downloader media explorer](screenshots/neon-tokyo-explorer.png)

Browse your configured downloads folder directly inside Pullwave:
- Confined to your configured **downloads directory** (and its subfolders) and shows **only folders, videos, and audio files** — non-media files are filtered out automatically, with a persistent **Hidden** toggle for hidden folders and hidden video/audio files (supporting both dotfiles and Windows `FILE_ATTRIBUTE_HIDDEN`), search and type filters (**ALL**, **VIDEOS**, **AUDIO**), persistent sort and view preferences, breadcrumb navigation, **UP**, **REFRESH**, and a single **OPEN FOLDER** button next to the item count summary.
- Video cards load on-demand FFmpeg thumbnails backed by a session disk cache with a 30-minute TTL.
- Click any folder card to enter it, or click any video/audio card to play it inside the built-in media player (with Previous/Next navigation, `VideoControls`, keyboard shortcuts, `Escape`/mouse-back close, and automatic FFmpeg fallback transcoding when a codec is unsupported).
- Media cards include quick **TO AUDIO**, **MERGE**, and **CUT** actions; clicking **SHOW FILE** in the queue, history, converter, or merger reveals and highlights the file directly inside the Explorer tab; right-clicking a card or the background opens a context menu next to the cursor with **New folder**, **Rename** (preserving file extensions), **Show in folder**, **Convert to audio**, **Add to merge**, **Cut**, and **Move to trash** (for media files and completely empty folders, with a confirmation dialog).

### Tools (Cut, Convert & Merge)
| Cut mode | Merge mode |
|---|---|
| ![Cut mode with two marked segments](screenshots/neon-tokyo-cut.png) | ![Merge mode with ordered videos](screenshots/neon-tokyo-merge.png) |

![Convert mode with videos queued for audio extraction](screenshots/neon-tokyo-convert.png)

A unified **TOOLS** tab brings **CUT**, **CONVERT**, and **MERGE** together behind a mode switcher (preserving each tool's state and displaying an active indicator if another mode is running in the background):

- **Cut:** click **CHOOSE FILE** or drag and drop a video/audio file to see its thumbnail/cover, media type (**VIDEO** / **AUDIO**), and duration. Add as many start/end ranges as you need (`m:ss`, `h:mm:ss`, or seconds with decimals such as `1:34.5`), preview any segment with **▶**, and export frame-exact clips (or audio-only clips in your preferred audio format) into `<name> - cuts/` inside your downloads folder without overwriting existing files.
- **Convert:** batch-convert one or more videos into **MP3**, **M4A**, **OPUS**, **FLAC**, or **WAV** via **CHOOSE VIDEOS**, drag and drop, or directly from **Explorer**. Choose the destination (**Downloads folder**, **Same folder as the video**, or a **Custom folder**), track per-file progress sequentially at low CPU priority, skip videos without an audio track cleanly, and **CANCEL** mid-batch while keeping completed audio files.
- **Merge:** join two or more local videos (including repeated clips) into a single file. Reorder videos with **↑** / **↓** controls, set an optional output name, container (**MP4**, **MKV**, or **WEBM**), and destination (**Downloads folder**, **Folder of the first video**, or a **Custom folder**). Compatible videos (matching container, codecs, resolution, pixel format, exact fps, timebase, audio specs, and stream order) are merged quickly via lossless stream copy (**FAST COPY**), while mixed or incompatible videos are automatically normalized and re-encoded (**RE-ENCODE**, synthesizing silence when mixing silent and audio clips).

### Quality, cookies, live streams & settings
![Video downloader settings](screenshots/neon-tokyo-settings.png)

- **Quality & formats:** best video+audio up to your chosen resolution cap (`4K` down to `480p`), container (`mp4`, `mkv`, `webm`), audio-only (`mp3`, `m4a`, `opus`), playlist downloads, subtitle languages (including auto-captions and embedding), filename length limits, and ASCII-safe filenames.
- **Authenticated videos:** automatically detects installed browsers and profiles for cookie-based downloads (**RESCAN BROWSERS** refreshes detection).
- **Live streams:** record from the start (when supported), wait for scheduled streams, stop and save at any time (**STOP & SAVE**), and automatically keep checking briefly if a stream drops — continuing in a new segment file if it comes back.

<details>
<summary><strong>Tool verification &amp; custom binaries</strong></summary>

In **Video Downloader → ⚙ → Status of the programs**, you can inspect installed versions of `yt-dlp` and `deno`, check for updates, and install new releases safely side-by-side (`yt-dlp` release checksums are verified against the project's bundled PGP signing key before activation). **USE THE VERSION OF THE APP** reverts to the pinned release, and custom paths for your own `yt-dlp` or `ffmpeg` are never overwritten by the app.

</details>

---

## Anime

Pullwave ships ready to run with [ani-cli](https://github.com/pystardust/ani-cli) and its supporting utilities, fetching covers from [AniList](https://anilist.co) with [Kitsu](https://kitsu.io) as fallback. Its source sits behind Cloudflare, so searching and downloading need [FlareSolverr](https://github.com/FlareSolverr/FlareSolverr): install it in the **global settings** (it runs in **Docker**) or give the address of one you already run.

### Schedule
![Anime airing schedule](screenshots/anime-schedule.png)

Browse airing episodes from AniList in **DAY** or **WEEK** view, converted to the **Time zone** chosen in global settings and filterable by title or synonyms. Schedule data is cached locally for the day (**REFRESH** forces a fresh fetch), and clicking any card jumps directly to **Search**.

### Search & library

| Search results | Anime library |
|---|---|
| ![Anime search](screenshots/anime-search.png) | ![Anime library](screenshots/anime-library.png) |

- **Search:** search subtitled anime with infinite-scroll pagination (up to 120 results). Click any episode to **stream without downloading**, or click **ADD TO LIBRARY** to assign a series name and season order without starting downloads immediately.
- **Library:** groups seasons under one series card, tracks downloaded sizes, missing/silent files, and resume positions, and links seamlessly between search results and library entries (**VIEW IN LIBRARY** / **GO TO SOURCE**).

### Series, seasons & episodes

| Series overview with seasons | Episode cards (watched vs. unwatched) |
|---|---|
| ![Anime series screen](screenshots/anime-series.png) | ![Anime episode cards](screenshots/anime-episodes.png) |

- Group multiple seasons under a single series with custom order numbers and optional season names (**EDIT SEASON** / **RENAME SERIES**).
- Each season offers **CONTINUE WATCHING** to jump right back into your next episode or saved timestamp, plus **DOWNLOAD SEASON** and series-wide **DOWNLOAD ALL**.
- Episode cards clearly distinguish watched episodes (green **WATCHED** badge and dimmed card) from unwatched ones.

### Player & subtitles
![Built-in anime player in fullscreen](screenshots/anime-player.png)

- **Player:** floating controls over the video (auto-hide after 3 seconds in fullscreen), click to pause, double-click for fullscreen, `Space` to pause, `←`/`→` 5-second seek, `↑`/`↓` volume, `Escape` to close, automatic progress saving, and a 10-second **Next episode automatically** countdown panel (toggleable in player **⚙**).
- **Subtitles:** fansub-style bold white text with dark outline across all themes. Every subtitle track offered by the source is saved alongside downloaded episodes and selectable by localized language/region/type (e.g., *Português (Brasil) · SDH*). An episode opens with the subtitle in the language of **Anime subtitles**, or with the one you chose for it before.
- **Subtitle size & timing:** change the size in the player **⚙**, and move the subtitle earlier or later in steps of 0.1 s (up to 60 s) there or with `G` / `H`. The timing is not saved.
- **Subtitle management (⚙ → MANAGE SUBTITLES):** re-check the source for newly added subtitle tracks (**CHECK SUBTITLES**), load your own `.vtt`/`.srt` file (**LOAD SUBTITLE**), translate a track (**TRANSLATE SUBTITLE**), delete a translated track (**DELETE**, with confirmation), or generate subtitles from audio (**CREATE SUBTITLE**). You can also batch-translate all missing subtitles for a downloaded season directly from the season screen, or create the subtitles of every downloaded episode that has none (**CREATE SUBTITLES**), with one choice of spoken and subtitle language for the whole season. While an episode's subtitle is being created, **LOAD SUBTITLE** is off for that episode.

<details>
<summary><strong>Automatic episode checks, AI subtitles, library maintenance &amp; tool updates</strong></summary>

- **Automatic update checks:** checks ongoing series in your library every **3 hours** (starting 2 minutes after launch if 3 hours have passed since the last check) and logs arrivals in **UPDATES** with a **NEW EPISODE** badge for the rest of the day. Series marked finished/cancelled on AniList are flagged **COMPLETE** and skipped (overridable per season via **Releases**: Automatic / Complete / Ongoing). Optional settings in Anime → **⚙** automatically download new episodes (capped at 24 per series per check as a safety guard) and translate downloaded episodes in the background.
- **Automatic retries:** an episode downloaded by the automatic check that fails is tried again every hour, up to 24 times. **STOP RETRIES** on its card ends it.
- **AI subtitle translation (BYOK):** supports **OpenAI**, **Claude**, **Gemini**, **DeepSeek**, **GLM**, **Kimi**, or any **OpenAI-compatible** endpoint using your own API key (encrypted in the OS keyring). Only dialogue lines are sent — timestamps stay local — using indexed 1:1 line matching with duplicate/shift guards, ASS `\h` escape cleanup, CJK fullwidth punctuation normalization for CJK targets, an upfront estimate of lines, requests, and approximate tokens before anything is sent, and automatic best-effort series context from AniList (title, cleaned synopsis, and main characters with their gender and aliases, cached per session) for consistent names, gender, and terminology. The **thinking level** of the model can be chosen, and there is no time limit: you cancel when you want. Saved as `<video>.translated-<Language>.vtt`.
- **AI subtitle generation (speech-to-text, BYOK):** extracts audio locally via `ffmpeg` and saves `<video>.generated-<Language>.vtt`:
  - **OpenAI (`gpt-transcribe`):** splits audio at detected speech pauses (with 0.2 s non-overlapping tail padding and a 6 s cap on short-run chaining) and transcribes each piece with native AniList series context (clamped on whole-name boundaries up to 240 characters) and previous-line context.
  - **Gemini:** always uses **`gemini-transcribe-1`**, in **10-minute parts**, for word-level timestamps and speaker separation; the lines are timed and cut by the app and then translated by your translation model when a different output language is chosen. A part with an unusable answer is asked for again, and an overloaded service (HTTP 503) is waited for.
  - **Custom OpenAI-compatible service:** splits audio into **10-minute parts** using models that return WebVTT timestamps (such as `whisper-1`), translating via your translation provider when needed.
  - **Always-on proofreading (same-language generation):** when your translation LLM is configured, transcribed subtitles automatically go through an indexed 1:1 proofreading step (`extract → send → proofread → save`) across single-episode, season batch, and Anki Japanese batch flows — no toggle required. It cleans punctuation, flags foreign-language leakage, guards against shifts/duplicates, and uses an optional official reference subtitle on disk as a semantic clue (preferring English, then Portuguese, Spanish, French, German, Italian; Forced/Signs tracks are deprioritized and absent references are handled normally). If the translation LLM is unconfigured or fails, the raw cleaned subtitle is still saved and the proofreading step shows as skipped/failed.
  - When transcribing and translating in one run, transcribed cues are cleaned (preserving speaker alignment) and suspected foreign-language leakage lines are flagged before translation.
  - Before anything is sent, the settings of the services and `ffmpeg` are checked: a season does not start while something is missing.
  - When a service refuses the account (no credit or quota left, invalid token, unknown model), every episode still waiting is **PAUSED** and the failed one stays in the list as **FAILED** with the reason, **TRY AGAIN** and **REMOVE**; the subtitles already created are kept, and the paused ones go on with **CONTINUE** (or **CONTINUE ALL**).
- **Anki sentence mining:** active only when the selected subtitle track is Japanese (detected from the track label, including codes like `ja`/`jp`/`jpn`, suffixes such as `episode.ja`, and `Forced`/`CC` tracks); other subtitle languages display normally with the native player subtitles. Click or drag words in the player subtitle overlay to open the mining popup (offline dictionary, AI lookup, or manual entry), with screenshot, sentence audio clip, optional VOICEVOX/OpenAI word audio, known-word underlines, and a batch **Create Japanese subtitles** button on seasons missing full Japanese tracks. New `AnkiMining` models include a `Note` field on the back card for the AI grammar/nuance explanation (reused directly from the popup without a second LLM call); for existing models without `Note`, the explanation is appended below `Meaning` unless `fieldMap.note` is cleared. When mining from a generated subtitle in AI mode and an official reference subtitle exists on disk, the popup shows a warning banner if a likely ASR error is detected — that warning is never saved into the Anki card.
- **Library tools:** **IMPORT LIBRARY** rebuilds your database from an existing folder; **CHECK DOWNLOADED EPISODES** detects missing files or silent (`NO AUDIO`) videos and offers one-click re-download; **MIGRATE FOLDER** safely moves your entire anime library to a new directory; **Disk space** displays an interactive breakdown ring comparing anime, manga, other files, and free space.
- **Safe `ani-cli` updates:** **Status of the programs** in Anime settings validates any upstream `ani-cli` update (compatibility checks, shell syntax check, and a live search/episode/stream probe) before activating it, with one-click rollback via **USE THE VERSION OF THE APP**.

</details>

---

## Manga

Read and collect manga from [Mihon/Tachiyomi](https://mihon.app) extensions on 64-bit Linux and Windows. Pullwave downloads and manages [Suwayomi-Server](https://github.com/Suwayomi/Suwayomi-Server) automatically (~330 MB, verified by release checksum), while handling queues, CBZ packaging, library management, and reading natively.

### Browse, extensions & multi-source search
![Searching manga across all installed sources](screenshots/manga-search.png)

- **Extensions:** add any extension repository (`index.min.json`, with a quick button for [keiyoushi](https://github.com/keiyoushi/extensions)) and install the sources you trust. Each installed extension shows how many of your library manga come from it; click the number to see their cards and jump to any of them in the library.
- **Browse:** explore each source's **Popular** and **Latest** catalogs with source-specific **FILTERS** (genres, tags, status, sort order) and per-source **⚙** preferences.
- **Global Search:** search across all installed sources in your configured manga language at once (or toggle **Search every language**). Titles already saved from another source are labeled accordingly.
- **Cloudflare support (optional):** enable [FlareSolverr](https://github.com/FlareSolverr/FlareSolverr) in the **global settings** (the manga sites and the anime source both use it) via one-click **Docker** install or by pointing Pullwave to your own FlareSolverr URL.

### Library & manga details

| Manga library | Manga detail page |
|---|---|
| ![Manga library](screenshots/manga-library.png) | ![Manga detail page](screenshots/manga-page.png) |

- Organize titles into custom **groups** (displayed as reorderable tabs), see downloaded chapter counts, source/language tags, and new chapter badges at a glance.
- Inside a manga page, start or continue reading, download missing chapters, open the local folder, check for new chapters, or migrate the manga to another source (**MIGRATE TO ANOTHER SOURCE** / **LINK SOURCE**) while preserving downloaded files and read marks matched by chapter number.
- **Automatic hourly checks:** scans ongoing manga every hour for new chapters and lists them under **UPDATES** (with optional auto-download). A chapter downloaded by this check that fails is tried again every hour, up to 24 times, until **STOP RETRIES**.

### Reader

| Manga reader | Two pages side by side |
|---|---|
| ![Manga reader](screenshots/manga-reader.png) | ![Two pages side by side](screenshots/manga-two-pages.png) |

- **Reading modes:** **Single page**, **Two pages side by side**, **Vertical scroll**, and **Webtoon** (centered 938 px strip on landscape monitors, full width in fullscreen on vertical monitors), with **LTR** or **RTL** reading direction, custom zoom/fit, background color, and configurable **page gap**.
- **Auto-scroll:** smooth hands-free scrolling in vertical scroll and webtoon modes with configurable speed (**10–600 px/s**) and optional **automatic chapter switching**.
- **Per-manga memory:** each title remembers its own reader preferences and exact reading position — even preserving your exact spot in vertical scroll and webtoon modes when toggling fullscreen (double-click or `Escape`) or resizing the window. The next 3 pages preload ahead for instant page turns.
- **AI chapter translation (BYOK):** **TRANSLATE** on a downloaded chapter reads the balloons with your own model and writes the translation back in them, with its progress in **DOWNLOADS**. The language and the model are chosen in the manga settings; at first they are the ones of the anime subtitles. The model must accept images, and the pages with text are sent to its provider, which may charge for them. The chapter file is never changed: the translation is a separate layer kept in its own `.translation` file beside the chapter, which moves, is removed and is imported with it, and **SHOW ORIGINAL / SHOW TRANSLATION** switches between the two. Text over the art stays as it is unless **Also translate the text over the drawing** is turned on, which rebuilds the drawing behind the letters on your computer. Drawn sound effects stay as they are.

### Downloads & manga settings
![Manga settings](screenshots/manga-settings.png)

- **Fast, resilient downloads:** up to **3 concurrent chapters per source** across **3 sources at once** (9 total), automatic retries, per-chapter and global **PAUSE ALL / RESUME ALL**, resume across restarts, and speed graphs.
- **Clean archive format & library import:** saves chapters as **CBZ** (with `ComicInfo.xml` metadata) or loose image folders inside `Pullwave Manga/<manga>/` alongside `pullwave.json` metadata; **IMPORT LIBRARY** in the Manga Library scans folders inside your manga directory to rebuild or relink your library offline (reading `pullwave.json`, falling back to `ComicInfo.xml` or folder/file names).
- **Safe folder migration & disk ring:** once titles are in your library, **MIGRATE FOLDER** copies, verifies, and switches your manga folder safely; **Disk space** shows live usage alongside your anime library.

---

## Themes, languages & settings

All settings save automatically. Open global **⚙ Settings** from the navigation rail to configure:

- **Mode & Theme:** choose **System** (follows OS light/dark preference live), **Dark**, or **Light**, paired with **19 theme families** — each crafted in both Light and Dark versions:
  - **Neon (11):** Cyberpunk, Synthwave, Terminal, Neon Tokyo, Acid Rain, Amber City, Ultraviolet, Ultramagenta, Pink Noir, Cyber Gold, Ice Neon.
  - **Flat (8):** Default, Tokyo Night, Nord, Dracula, Gruvbox, AMOLED, High Contrast, Sakura.
- **Language:** Device (auto-detected), **English**, **Português**, **Español**, **中文**, or **日本語** — switches instantaneously.
- **Time zone:** **Device (follows the system)** or any IANA time zone — applies across every displayed date and time in the app (top bar clock, home greeting and streak, anime schedule, download/anime/manga histories and updates, media explorer dates, chapter dates and "New" badges, error details, and diagnostic logs).
- **Audio & desktop integration:** adjustable UI sound volume, **System tray** (minimize to tray on close), **Start with the computer** (with optional start minimized to tray), and **App updates**.
- **Diagnostics:** global and per-section settings include **VIEW LOGS** for live, color-coded, filterable output from `ffmpeg`, `yt-dlp`, `ani-cli`, `Suwayomi-Server`, and `FlareSolverr`. Logs are kept strictly in memory (up to **2,000 lines** per tool), cleared on exit, and automatically redact passwords, cookies, and API tokens as `***`.

### Themes at a glance

| Neon Tokyo (Light) | Neon Tokyo (Dark) |
|---|---|
| ![Neon Tokyo Light theme](screenshots/neon-tokyo-downloads.png) | ![Neon Tokyo Dark theme](screenshots/neon-tokyo-dark-downloads.png) |

| Dark | Light |
|---|---|
| ![Dark theme](screenshots/dark-downloads.png) | ![Light theme](screenshots/light-downloads.png) |

---

## Platform notes

- **Linux system tray:** supported out of the box on KDE, XFCE, Cinnamon, MATE, LXQt, and Ubuntu GNOME. On stock GNOME (Fedora/Arch), install the *AppIndicator and KStatusNotifierItem Support* extension (`sudo dnf install gnome-shell-extension-appindicator` / `sudo pacman -S gnome-shell-extension-appindicator`). Without tray support, closing the window quits the app.
- **Windows browser cookies:** newer Chrome/Edge cookie encryption can prevent `yt-dlp` from reading cookies directly; Firefox is the most reliable option on Windows.
- **Linux sandbox flag:** if the AppImage does not launch due to kernel/AppArmor user-namespace restrictions, run it with `--no-sandbox`.
- **Third-party software:** see [`resources/THIRD_PARTY_NOTICES.md`](../resources/THIRD_PARTY_NOTICES.md).
