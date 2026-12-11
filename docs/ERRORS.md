# Error catalog

Every yt-dlp error is mapped by `errorMapper` into `{ code, title, hint, raw }`. UI: short banner + "show details" (raw) + "retry". Clicking the words of any error in the app (the queue, the history, the anime, the manga, the programs) opens a window with all the details of it (`ErrorDetails`: operation, address, HTTP status, command, exit code, system code, cause, stack, version of the app and system) and a COPY button that copies the technical text (D-121).

| code | Detection (stderr/exit) | Title | Hint |
|---|---|---|---|
| `FILENAME_TOO_LONG` | `file name too long`, `filename too long`, `Errno 36` | Title too long | Reduce the maximum title length in the settings. |
| `FFMPEG_MISSING` | `ffmpeg not found` / `ffmpeg is not installed`, `ffprobe and ffmpeg not found`, `ffmpeg or avconv not found` | ffmpeg not found | Install ffmpeg or set its path in the settings. |
| `LOGIN_REQUIRED` | `sign in`, `login required`, `age-restricted`, `confirm you're not a bot`, `members-only` | Login required | Enable browser cookies in the settings and make sure you are logged in. |
| `FORMAT_UNAVAILABLE` | `Requested format is not available` (yt-dlp found no format within the `-f` filter: the Video quality, or a format of the extra arguments; checked before `UNAVAILABLE`, whose `not available` would catch it) | Format not available | The video has no format within the Video quality chosen (or the format given in the Extra yt-dlp arguments). Choose a higher Video quality in the settings or in the OPTIONS of this download. |
| `UNAVAILABLE` | `Video unavailable`, `Private video`, `has been removed`, `not available`, `does not exist`, `is private` | Video unavailable | The video may be private, removed or blocked in your region. |
| `OUTDATED` | `Unable to extract`, `Please update`, `yt-dlp -U`, `Unsupported URL` | yt-dlp may be outdated | Use the update button to get the latest yt-dlp. |
| `FORBIDDEN` | `HTTP Error 401/403/410`, `Forbidden` (checked before `NETWORK`, because yt-dlp words it as "Unable to download webpage") | Access refused by the server | The server refused the request (HTTP 401/403/410). The link may have expired or may only work for the original session, network or browser, which is common for temporary addresses. Try again from the page, or enable browser cookies in the settings. |
| `NETWORK` | `Unable to download`, `timed out`, `Temporary failure in name resolution`, `Network is unreachable`, `connection reset/refused/aborted`, `getaddrinfo`, `HTTP Error 5xx` | Network failure | Check your connection and try again. |
| `UNKNOWN` | everything else (with no stderr, the raw text is the exit code) | Download failed | See the details below. |
| `BINARY_MISSING` | `ENOENT` when spawning (`mapSpawnError`, not a stderr rule) | yt-dlp not found | Install yt-dlp or set its path in the settings. |

The stderr rules of `ERROR_RULES` (`src/main/services/errorMapper.ts`) are checked in the order of the table above, case-insensitive (first match wins); `raw` keeps the last 4000 characters. The titles and hints are `error.<code>.title|hint` of the catalogs.
New patterns: add a row here + a test in `test/main/services/errorMapper.test.ts`.

## Language model errors (subtitle translation)

Not yt-dlp errors: `llmProviders.ts` maps the answer of a provider into `{ code, raw, retryAfterSeconds? }` (the token is cut out of `raw`, which is at most 500 characters). The screen shows the text of `llm.error.<code>` after "The translation failed."

| code | Detection | Message |
|---|---|---|
| `INVALID_TOKEN` | HTTP 401/403, or a text like `api key not valid`, `invalid api key`, `invalid x-api-key`, `unauthorized` (checked first) | The provider did not accept the token. |
| `QUOTA_EXCEEDED` | HTTP 402, or 429 whose text talks about quota, billing, credit, balance or insufficient | The account has no credit or quota left. |
| `RATE_LIMITED` | any other HTTP 429, or HTTP 503 (`retry-after` is read when it is a number of seconds) | The provider is limiting the requests. The translation waits and asks again up to four times before giving up. |
| `MODEL_NOT_FOUND` | HTTP 404 | The provider does not know this model. |
| `THINKING_LEVEL` | a 400 or 422 that names the thinking level, when one was chosen in the settings | The model does not accept this thinking level. Choose another one, or "Model default", in the anime settings. |
| `NETWORK` | `fetch` failed (DNS, refused, invalid address) | The provider could not be reached. |
| `BAD_RESPONSE` | any other status, or an answer with no text, or a translation that keeps coming with the wrong number of lines | The provider answered in a way the app could not use. |
| `CANCELLED` | the user cancelled | The translation was cancelled (not shown as an error). |

Before asking, the translation can also stop for what the settings lack or the file has: `no-token`, `no-model`, `no-address` (a provider of one's own with no address), `no-source`, `unreadable`, `too-large`, `empty`, `missing`, `busy` and `exists` (texts `anime.translate.error.*`; `exists` means the episode already has `.translated-<Language>.vtt`: the translation of many episodes skips it, as a `skipped` job, and the one of the player replaces it, so only a call that does not replace gets it, D-164). New patterns: add a row here + a test in `test/main/services/llmProviders.test.ts`.

## Creating a subtitle from the audio (speech to text)

The errors of the service are the ones of the language models above (`INVALID_TOKEN`, `QUOTA_EXCEEDED`, `RATE_LIMITED`, `MODEL_NOT_FOUND`, `NETWORK`, `BAD_RESPONSE`, `CANCELLED`), mapped by the same code (`failureOf`), with one difference: an answer that is not a WebVTT subtitle (the model does not support `response_format=vtt`) is `BAD_RESPONSE` ("The answer is not a WebVTT subtitle: …"). Gemini (`geminiTranscribe.ts`) is mapped by the same code; an answer with a text but no word times, or whose status says it did not finish, is `BAD_RESPONSE` ("The answer does not contain word timestamps: …") and that part is asked for once more. A 503 is `RATE_LIMITED`, which waits and tries again. No request has a time limit (`unlimitedFetch.ts`): the user cancels it. The screen shows "The subtitle could not be created." and the text of `llm.error.<code>`.

Before or around asking, the job can stop with: `no-token`, `no-model`, `no-address` (of the speech to text), `no-translation-token`, `no-translation-model`, `no-translation-address` (of the language model, when the plan translates the text, checked before anything is sent), `missing` (the video is not on the disk), `no-audio` (ffmpeg shows no audio stream, or made no part), `extract-failed` (ffmpeg could not be run, exited with an error or its output could not be read), `no-speech` (no part had a cue), `unreadable` (the file could not be saved), `busy` and `cancelled` (texts `anime.generate.error.*`). New patterns: add a row here + a test in `test/main/services/speechProviders.test.ts` or `subtitleGeneration.test.ts`.
