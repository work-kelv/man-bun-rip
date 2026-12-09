## What's new in v1.3.0 (Stem Studio, Advanced)

- **Groove timing**: see how tight the drums sit against the click. A Groove lane plots every drum hit (green on the beat, amber behind, cyan ahead), with a badge like *57% on · 13% behind · 30% ahead*. Set how strict "on the beat" is, from ±5 to ±40 ms (default ±20 ms). Bars without drums stay empty. Press **G** to show or hide it.
- **Tempo map**: for bands that speed up, slow down or go half time. Click **Tempo map** next to the time signature and the click, bars and groove follow the band instead of one fixed tempo. The ruler shows the tempo where it changes. Exported practice tracks follow it too.
- **Jump to a time or bar**: click the time display (or press **J**) and type `1:23` or `b12`.
- The click's subdivision is now saved per song.

## Download

There are two versions of the app, each for Mac (Apple chip), Mac (Intel) and Windows:

- **Man Bun Rip**: find songs, download them, slow them down. Small download.
- **Man Bun Rip Advanced**: everything above, plus **Stem Studio**. It splits a song into bass, drums, vocals and the rest, and adds loops, key change, a metronome and export.

Not sure which? Get **Advanced**.

| Your computer | Man Bun Rip | Man Bun Rip Advanced |
|---|---|---|
| **Mac with an Apple chip** (M1, M2, M3, M4…) | Man-Bun-Rip-macOS-AppleSilicon.zip | Man-Bun-Rip-Advanced-macOS-AppleSilicon.zip |
| **Mac with an Intel chip** | Man-Bun-Rip-macOS-Intel.zip | Man-Bun-Rip-Advanced-macOS-Intel.zip |
| **Windows 10 or 11** (64-bit) | Man-Bun-Rip-Windows-Setup.exe | Man-Bun-Rip-Advanced-Windows-Setup.exe |

To check which Mac you have, open the Apple menu  → **About This Mac** and look at **Chip** (Apple M…) or **Processor** (Intel). On an Intel Mac, Stem Studio splits songs more slowly. Expect a few minutes per song.

Full step-by-step guide: [INSTALL.md](https://github.com/work-kelv/man-bun-rip/blob/main/INSTALL.md)

## Install on a Mac

1. Double-click the downloaded zip. **Man Bun Rip** (or **Man Bun Rip Advanced**) appears next to it.
2. Drag it into your **Applications** folder.
3. Double-click it. The first time, macOS says it can't verify the app, because it isn't from the App Store. Click **Done** (or **OK**).
4. Open **System Settings → Privacy & Security** and scroll down. Next to *"Man Bun Rip" was blocked*, click **Open Anyway**, then confirm with your password.
5. When it asks whether Man Bun Rip may access your **Desktop**, click **Allow**. That's where your tracks are saved.

You only need to do steps 3–5 once.

## Install on Windows

1. Double-click the downloaded **Setup.exe**.
2. Windows may say *"Windows protected your PC"*, because the app isn't from a known publisher. Click **More info**, then **Run anyway**.
3. Click through the installer. It installs for your user only, with no admin password needed, and adds Man Bun Rip to the Start menu.

## Using it

1. Type a song name, or paste a YouTube link, and press **Search**.
2. On the left, pick a format: **MP3** (the default), **WAV** for recording software, or **Video**.
3. Optionally pick a **Practice speed**. 80% or 75% slows the song down without changing the pitch.
4. Click **Download** on a song. When it's done, click **Show in Finder**.

Files save to your **Desktop**. Use **Change…** at the bottom left to choose another folder.

If downloads start failing, click **Update yt-dlp** in the top right, then quit and reopen the app.

## Stem Studio (new, Advanced only)

In **Man Bun Rip Advanced**, click the **Stem Studio** tab at the top.

1. Drop a song onto the window, click **Open audio file…**, or click **Split into stems** under any song you've downloaded.
2. Wait while it splits the song into **Bass**, **Drums**, **Vocals** and **Everything else**. The first time, it also downloads what it needs (about 160 MB). Close other apps while it works.
3. Press **Space** to play. Click **No bass** to play along, or **Bass only** to hear the part clearly.
4. Click anywhere on the tracks to jump there. Drag across the tracks to loop a section.
5. Use **Key − / +** to change the key and **Speed** to slow it down.
6. Check the **Key** and **Tempo** at the top. If they're right, click **Correct**; if not, click **Change**.
7. Click **Export…** to save your practice track to the Desktop.
