# Man Bun Rip

A desktop app for bass practice on Mac (Apple chip or Intel) and Windows: search YouTube and download tracks as MP3, WAV, M4A or video, optionally slowed down without changing the pitch. **Stem Studio** then splits any song into bass, drums, vocals and everything else, so you can mute the bass and play along, loop a section, change the key and export your own practice track. Everything happens in the app window. You never need the Terminal once the app is built.

**[Download and install guide](INSTALL.md)** (for players: no Terminal needed). Two versions: **Man Bun Rip** (find and download) and **Man Bun Rip Advanced** (adds Stem Studio).

![Find & Download: search results with download buttons](docs/img/find.png)

## What it does

| Feature | How |
|---|---|
| **Search or paste a link** | One search bar takes a song name (top 10 results) or any YouTube URL (`https://…`, `www.…`, `youtu.be/…`). |
| **Formats** | **MP3 320 kbps** (default), **WAV** (uncompressed, best for DAWs/transcription), **M4A**, **MP4 video up to 1080p**. |
| **Practice speed** | 100% / 90% / 80% / 75% / 60%. Slowing uses ffmpeg's `atempo` filter, which keeps the pitch. MP4 video is slowed to match. |
| **Live progress** | Percent, speed and ETA, streamed via Server-Sent Events. Downloads can be cancelled. |
| **Choose where to save** | Defaults to your **Desktop**. **Change…** in the sidebar opens a folder picker; the choice is remembered. Files are named like `VULFPECK - Dean Town (80% speed).mp3`, with a **Show in Finder** button when done. |
| **Light & dark mode** | Light by default; the moon/sun button in the top-right switches theme (remembered). |
| **Update yt-dlp** | Header button. YouTube changes often; if downloads start failing, click this and restart the app. |
| **Stem Studio** | Second tab, in **Man Bun Rip Advanced**. Splits a song into **bass / drums / vocals / everything else** with [htdemucs](https://github.com/facebookresearch/demucs) running on Apple's GPU via [demucs-mlx](https://pypi.org/project/demucs-mlx/). See below. |

## Stem Studio

![Stem Studio: four coloured tracks with a loop, bar ruler, master fader and DAW-style transport](docs/img/studio.png)

Open the **Stem Studio** tab, then drop a song on the window, click **Open audio file…**, or click **Split into stems** on any finished download.

- **Splitting** runs in a separate background process, in 30-second blocks, so it shows real progress, keeps memory flat on 8 GB Macs and can be cancelled. The first split downloads the model once (about 160 MB) to `~/Library/Application Support/Man Bun Rip/models`. Split songs are kept in `…/Man Bun Rip/Stem Studio` and reopen instantly; delete them from the song list.
- **Key and tempo** are estimated (key from the bass and harmony, tempo from the drums). Click **Correct** to confirm, or **Change** to pick another key or set the tempo by typing or tapping. Once the tempo is confirmed, the ruler shows bars and loops snap to beats (hold Option to place them freely).
- **Mixing:** a **Master** fader (top-left of the tracks; the click keeps its own volume) with a reset-all-faders button, plus **M**ute / **S**olo and a volume slider for each track, plus quick mixes: *Full mix*, *No bass*, *Bass only*, *Bass + drums*, *Drums only*.
- **Playhead and loop:** click the tracks to jump there, or click the time display (or press **J**) and type a time (`1:23`, `83.5`) or a bar (`b12`, `b12.3` for beat 3); drag across them to make an A–B loop, then drag its edges to adjust. **A** / **B** set the loop at the playhead.
- **Key and speed:** shift the key ±12 semitones and slow down to 50%, live while it plays ([Signalsmith Stretch](https://signalsmith-audio.co.uk/code/stretch/) in an AudioWorklet).
- **Time signature:** 2/4, 3/4, 4/4, 5/4, 7/4, 6/8 or 12/8 per song (click the chip next to the tempo). It sets the bars, accents, beat dots, loop lengths and the exported click; 6/8 and 12/8 count the dotted quarter, clicking in threes. Tapped and detected tempos are rounded to the nearest half BPM.
- **Metronome:** the metronome button at the top right turns it on; it follows the song's beat (and your speed and loop). The menu next to it picks the sound (*Woodblock*, *Beep*, *Cowbell*), the subdivision (beats, 8ths, triplets, 16ths; saved per song, new songs start on beats), the accent (none, beat 1, beats 1 & 3, or the 2 & 4 backbeat), and the click volume. Setting the tempo lines the click up with the drums automatically; **Sync to the music** does it again (and fine-tunes an estimated tempo so the click doesn't drift), and **← 1 ms / 1 ms →** fine-tune it (Shift: 10 ms). If the accent lands on the wrong beat, *One beat ← / →* moves beat 1 (this also renumbers the bars). **Set by ear** detaches the click from the song: play it and press **T** on every beat 1 (about 10 times; taps are averaged and stray ones ignored, and the speaker button mutes the click while you tap), adjust BPM and the 1 ms nudge while watching the flashing beat dots, then **Use this click** to make it the song's tempo, beat grid and bar 1.
- **Tempo map:** for bands that speed up or slow down, the **Tempo map** chip next to the time signature follows the drums through the song: first the local tempo (5 s of drumming at a time, only where the drums are actually playing, and only moving where they clearly change, so tempo changes and half-time sections are followed), then dynamic-programming beat tracking over the drum attacks against that tempo. The click, bar lines, loop snapping, the Groove lane and exported clicks then follow the band; the ruler shows the tempo in purple wherever it changes, and the chip shows the range (e.g. *♩ 101–109*). It's saved per song and can be switched off or removed; changing the tempo afterwards asks you to make it again.
- **Groove timing:** the **Groove** badge next to the metronome shows how the drums sit against the click: each hit is matched to the nearest 16th (or triplet; *Auto* picks whichever the playing fits) and coloured **green** on the beat (within ±20 ms by default; a slider sets ±5–40 ms in 5 ms steps, saved per song), **amber** behind / laid back, **cyan** ahead / pushed. A **Groove** lane under the ruler plots every hit (up = ahead, down = behind, the on-the-beat window shaded), draws a line through each bar's average so drift shows as a slope, and colours each bar along its bottom edge; the badge gives the breakdown (e.g. *57% on · 13% behind · 30% ahead*) for the whole song or the loop. Bars where the drums aren't playing (more than 24 dB below their loud parts) are left empty, and any bleed there isn't counted. Sections with no steady pulse (free-time intros, rubato) are detected from grid alignment, the regularity of the gaps between hits and the pulse clarity of the drums, shaded grey and left out. If the drums are steady but mostly off the grid, it suggests the click is out of phase. It updates live while you sync, nudge or set the click by ear. **G** shows/hides the Groove lane.
- **Export:** *What you hear* as one file, or *Separate files* per track; with or without the key/speed change; optionally **with the click** (your metronome settings, on the synced beat, unaffected by the key change; a separate `click` file in stems mode); whole song or just the loop; MP3 320k or WAV. Uses ffmpeg (Rubber Band when available) and saves to the same folder as downloads.

| Metronome menu | Setting the click by ear |
|---|---|
| ![Metronome menu: sync, fine-tune, sound, subdivision, time signature, accent, volume](docs/img/metronome.png) | ![Set by ear panel: tap on beat 1, BPM, mute, 1 ms nudge, Use this click](docs/img/set-by-ear.png) |

![Export: what you hear or separate tracks, include the click, loop only, MP3 or WAV](docs/img/export.png)

| Key | Action |
|---|---|
| Space | play / pause |
| ← / → | back / forward 5 s (Shift: one bar) |
| Home | go to the start (or the loop start) |
| 1–4 | solo bass / drums / vocals / other (Option: solo only that one) |
| Shift+1–4 | mute bass / drums / vocals / other |
| L | loop on / off |
| C | metronome on / off |
| G | Groove lane on / off |
| J | jump to a time or bar |
| T | set the click by ear: tap on every beat 1 |
| [ / ] | set loop start / end at the playhead |

Stem Studio needs an Apple Silicon Mac (M1 or later) for the MLX engine. For development on Windows or Linux, install the PyTorch engine instead: `pip install -r requirements-torch.txt`.

## Project layout

```
main.py                 pywebview window + FastAPI server on a free localhost port
backend/
  downloader.py         yt-dlp search / downloads / ffmpeg atempo / updater
  server.py             FastAPI routes (JSON + SSE) and static file serving
  paths.py              resource, bin/ and save-folder locations + settings (source + .app aware)
  stems/                Stem Studio
    worker.py           separation process (main.py --stems-worker job.json): blocks, crossfades, FLAC out
    engines.py          htdemucs via demucs-mlx (Apple Silicon) or PyTorch demucs (development)
    analysis.py         key (chroma + Krumhansl profiles) and tempo (onset autocorrelation), waveform peaks
    sessions.py         song library, job queue, progress
    export.py           ffmpeg mixdown / per-stem export with key, speed and loop
static/                 index.html, styles.css, app.js, studio.js/.css, img/, vendor/ (Signalsmith Stretch)
bin/                    ffmpeg, ffprobe, deno (filled by setup_bins.sh, not committed)
setup_bins.sh           downloads static macOS binaries into bin/
build_mac.sh            builds the app with PyInstaller (EDITION=basic or advanced)
```

## Build the app (one time, on a Mac)

Requirements: macOS 12+, **Python 3.11+** (from [python.org](https://www.python.org/downloads/macos/) or `brew install python@3.12`), and the Xcode command-line tools (`xcode-select --install`).

```bash
cd man-bun-rip
chmod +x setup_bins.sh build_mac.sh
./build_mac.sh                  # Man Bun Rip Advanced.app (with Stem Studio)
EDITION=basic ./build_mac.sh    # Man Bun Rip.app (downloader only, much smaller)
```

`build_mac.sh` will:

1. create `.venv` and install `requirements.txt` + PyInstaller,
2. run `setup_bins.sh` to download static **ffmpeg**, **ffprobe** and **deno** into `bin/` (if missing),
3. generate the app icon from the bassist illustration,
4. build `dist/Man Bun Rip Advanced.app` or, with `EDITION=basic`, `dist/Man Bun Rip.app` (`--windowed --onedir`) with `static/` and `bin/` inside it,
5. clear quarantine attributes and ad-hoc sign the bundle.

Then install it:

```bash
cp -R "dist/Man Bun Rip.app" /Applications/
```

### Windows

On Windows 10/11 with [Python 3.11+](https://www.python.org/downloads/windows/) and, for the installer, [Inno Setup 6](https://jrsoftware.org/isinfo.php):

```powershell
.uild_win.ps1                  # dist\Man-Bun-Rip-Advanced-Windows-Setup.exe (Stem Studio on PyTorch, CPU)
.uild_win.ps1 -Edition basic   # dist\Man-Bun-Rip-Windows-Setup.exe
```

It fetches ffmpeg/ffprobe ([BtbN builds](https://github.com/BtbN/FFmpeg-Builds)) and deno into `bin\`, builds `dist\<name>\<name>.exe` with PyInstaller, then the per-user installer from `installer\windows.iss`.

### Releases

Pushing a tag like `v1.2.0` runs [.github/workflows/release.yml](.github/workflows/release.yml): it builds both editions on Apple Silicon, Intel (macOS) and Windows, runs each app (Advanced ones split a test song), and publishes all six files as a GitHub release.

### Intel Macs

The script detects your architecture. On Intel, Advanced uses PyTorch 2.2.2 (its last Intel Mac release) on the CPU instead of MLX, and ffmpeg comes from [martin-riedl.de](https://ffmpeg.martin-riedl.de/). If that download fails, point the script at any static x86_64 build (a zip URL or a local file):

```bash
FFMPEG_SRC=/path/to/ffmpeg FFPROBE_SRC=/path/to/ffprobe ./setup_bins.sh --force
```

Homebrew's ffmpeg is **not** static. It works on the Mac that built it but not on other Macs, and the script warns you if a binary links against Homebrew libraries.

## Gatekeeper and code signing

The build is **ad-hoc signed**, not notarized. That's fine on the Mac that built it. When you copy the app to *another* Mac (AirDrop, USB, zip), macOS adds a quarantine flag and may say the app *"is damaged and can't be opened"* or *"cannot be verified"*. Fix it once on that Mac:

```bash
xattr -cr "/Applications/Man Bun Rip.app"
```

Or right-click the app → **Open** → **Open**. On macOS 15+ you may instead need **System Settings → Privacy & Security → Open Anyway**.

If you edit anything inside the bundle afterwards, re-sign it:

```bash
codesign --force --deep --sign - "/Applications/Man Bun Rip.app"
```

To distribute without any warnings, sign with a Developer ID certificate and notarize:

```bash
codesign --force --deep --options runtime --sign "Developer ID Application: YOUR NAME (TEAMID)" "dist/Man Bun Rip.app"
ditto -c -k --keepParent "dist/Man Bun Rip.app" ManBunRip.zip
xcrun notarytool submit ManBunRip.zip --apple-id you@example.com --team-id TEAMID --wait
xcrun stapler staple "dist/Man Bun Rip.app"
```

On first download, macOS asks whether **Man Bun Rip** may access your **Desktop** (or whichever folder you picked). Click **Allow**.

## Keeping yt-dlp up to date

Click **Update yt-dlp** in the top-right corner, then quit and reopen the app.

- **Running from source:** runs `python -m pip install -U "yt-dlp[default]"` in the app's own environment.
- **Running the built .app:** a frozen app can't pip-install into itself, so the update is installed into `~/Library/Application Support/Man Bun Rip/pylib` using a system **Python 3.10+**, and the app loads it on the next launch in place of the bundled copy. If no suitable Python is installed, the button says so. Rebuilding with `./build_mac.sh` also picks up the latest yt-dlp.

## Run from source (development)

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
./setup_bins.sh            # or have ffmpeg/ffprobe on your PATH
python main.py             # native window
python main.py --server    # backend only; open the printed URL in a browser
                           # (add ?theme=dark or ?q=search+terms to the URL)
```

`deno` is optional but recommended: recent YouTube changes require a JavaScript runtime for yt-dlp to see all formats. During development, an installed `node` is used if deno isn't present.

## API (local only, bound to 127.0.0.1)

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | yt-dlp version, ffmpeg/deno paths, current save folder |
| GET | `/api/search?q=` | text search (top 10) or URL lookup |
| POST | `/api/download` | `{video_id, format: mp3 (default)\|wav\|m4a\|mp4, speed: 1\|0.9\|0.8\|0.75\|0.6, title}` → `{task_id}` |
| GET | `/api/progress/{task_id}` | Server-Sent Events progress stream |
| POST | `/api/cancel/{task_id}` | cancel a download |
| GET/POST | `/api/download-dir` | read / set the save folder (`{path}`; `null` resets to ~/Desktop) |
| POST | `/api/download-dir/choose` | open the native folder picker |
| POST | `/api/reveal` | `{path}` → `open -R` (only files saved by the app) |
| POST | `/api/update` | upgrade yt-dlp |
| GET | `/api/studio/status` | is the separation engine installed, is the model downloaded |
| GET/POST | `/api/stems` | list split songs / `{path, title}` → start splitting a file |
| POST | `/api/stems/open` · `/api/stems/upload?filename=` | native file picker / raw-body upload |
| GET/DELETE | `/api/stems/{id}` | song details (analysis, peaks) / delete |
| GET | `/api/stems/{id}/progress` | Server-Sent Events splitting progress |
| POST | `/api/stems/{id}/cancel` · `/retry` | cancel / retry a split |
| GET | `/api/stems/{id}/audio/{stem}` | stem audio (FLAC) |
| PATCH | `/api/stems/{id}/analysis` | `{key: {tonic, mode}, tempo}` confirm or correct |
| POST | `/api/stems/{id}/export` | `{mode, format, semitones, speed, gains, stems, range, preview}` → `{task_id}` |

All non-GET requests must come from the app's own page (checked via the `Origin` header).

## Troubleshooting

- **"Sign in to confirm you're not a bot" / downloads failing:** click **Update yt-dlp** and restart. Make sure `bin/deno` exists.
- **"Save folder is no longer available":** the folder was moved or an external drive unplugged. Click **Change…** to pick another.
- **"ffmpeg was not found":** run `./setup_bins.sh`, then rebuild.

- **Splitting fails with an out-of-memory message:** close other apps (especially browsers) and click **Try again**.

Download only content you have the rights to use, and follow YouTube's Terms of Service.

## Licence

GPL-3.0 (see [LICENSE](LICENSE)), because exports can use ffmpeg's Rubber Band filter. Bundled third-party code: Signalsmith Stretch (MIT), demucs / demucs-mlx (MIT), yt-dlp (Unlicense), ffmpeg (GPL build).
