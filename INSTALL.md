# Installing Man Bun Rip

This guide is for players. You don't need the Terminal or any technical setup.

## 1. Pick a version

There are two versions:

- **Man Bun Rip**: find songs on YouTube, download them, and slow them down. Small download.
- **Man Bun Rip Advanced**: everything above, plus **Stem Studio**. Stem Studio splits a song into bass, drums, vocals and the rest, so you can mute the bass and play along. It also does loops, key change and a metronome, and saves your own practice tracks.

If you're not sure, get **Advanced**. You can install both. They share the same settings and save to the same folder.

Go to the **[latest release](https://github.com/work-kelv/man-bun-rip/releases/latest)** and download the file for your computer from the **Assets** list:

| Your computer | Man Bun Rip | Man Bun Rip Advanced |
|---|---|---|
| **Mac with an Apple chip** (M1, M2, M3, M4…) | Man-Bun-Rip-macOS-AppleSilicon.zip | Man-Bun-Rip-Advanced-macOS-AppleSilicon.zip |
| **Mac with an Intel chip** | Man-Bun-Rip-macOS-Intel.zip | Man-Bun-Rip-Advanced-macOS-Intel.zip |
| **Windows 10 or 11** (64-bit) | Man-Bun-Rip-Windows-Setup.exe | Man-Bun-Rip-Advanced-Windows-Setup.exe |

**Which Mac do I have?** Open the Apple menu  → **About This Mac**. If it says **Chip: Apple M…**, you have an Apple chip. If it says **Processor: … Intel**, you have an Intel Mac. On Intel Macs and on Windows, Stem Studio splits songs more slowly than on an Apple chip. Expect a few minutes per song.

## 2. Install

### On a Mac

1. Double-click the downloaded zip. **Man Bun Rip** (or **Man Bun Rip Advanced**) appears next to it.
2. Drag it into your **Applications** folder.
3. Double-click it. The first time, macOS says it can't verify the app, because it isn't from the App Store. Click **Done** (or **OK**).
4. Open **System Settings → Privacy & Security** and scroll down. Next to *"Man Bun Rip" was blocked*, click **Open Anyway**, then confirm with your password.
5. When it asks whether the app may access your **Desktop**, click **Allow**. That's where your tracks are saved.

You only need to do steps 3–5 once.

### On Windows

1. Double-click the downloaded **Setup.exe**.
2. Windows may say *"Windows protected your PC"*, because the app isn't from a known publisher. Click **More info**, then **Run anyway**.
3. Click through the installer. It installs for your user only, with no admin password needed. Open the app from the **Start menu**, or from the desktop shortcut if you ticked that box.

## 3. Download a track

![Find & Download](docs/img/find.png)

1. Type a song name, or paste a YouTube link, and press **Search**.
2. On the left, pick a format: **MP3** (the default), **WAV** for recording software, or **Video**.
3. If you like, pick a **Practice speed**. 80% or 75% slows the song down without changing the pitch.
4. Click **Download** on a song. When it's done, click **Show in Finder** (on Windows: **Show in folder**).

Files save to your **Desktop**. To choose another folder, click **Change…** at the bottom left.

If downloads start failing, click **Update yt-dlp** at the top right, then quit and reopen the app.

## 4. Stem Studio (Advanced only)

![Stem Studio](docs/img/studio.png)

1. Click the **Stem Studio** tab at the top.
2. Drop a song onto the window, or click **Open audio file…**. You can also click **Split into stems** under any song you've downloaded.
3. Wait while it splits the song into **Bass**, **Drums**, **Vocals** and **Everything else**. The first time, it also downloads what it needs (about 160 MB). Close other apps while it works.
4. Press **Space** to play. Click **No bass** to play along, or **Bass only** to hear the part clearly.
5. Click anywhere on the tracks to jump there. Or click the time at the bottom left (or press **J**), type a time like `1:23` or a bar like `b12`, and press **Enter**. Drag across the tracks to loop a section.
6. Use **Key − / +** at the bottom to change the key, and **Speed** to slow it down. The **Master** fader at the top left turns everything up or down.
7. Check the **Key** and **Tempo** at the top. If they're right, click **Correct**. If not, click **Change**. Click the **4/4** chip to change the time signature.

### The click (metronome)

![Metronome menu](docs/img/metronome.png)

- Click the metronome button at the top right to hear a click that follows the song. Use the menu next to it to choose the sound, subdivision, accent and volume.
- **Sync to the music** lines the click up with the drums. If it sounds slightly early or late, use **← 1 ms / 1 ms →**.
- If the click still doesn't sit right, click **Set by ear**. Play the song and press **T** on every beat 1, about 10 times. Fine-tune it while watching the flashing dots, then click **Use this click**.

![Set by ear](docs/img/set-by-ear.png)

### When the band speeds up or slows down

Live bands often drift, or play one section faster than the rest. Click **Tempo map** next to the time signature, then **Follow the band's tempo**. The app follows the drums through the song, and the click, the bars and the Groove lane follow the band instead of one fixed tempo. The ruler shows the tempo in purple wherever it changes, and the chip shows the range, for example *♩ 101–109*. Untick **Click follows the band** to go back to a steady click.

### Groove timing

The **Groove** badge next to the metronome shows how tight the drums are against the click, for example *57% on · 13% behind · 30% ahead*. The **Groove** lane above the tracks shows every drum hit as a dot: **green** on the beat, **amber** behind (laid back), **cyan** ahead (pushed). Dots above the middle line are early and dots below it are late. The dark line follows the band's average, so if it slopes, the band is drifting against the click. Click the badge (or the **±20 ms** button on the lane) to change how strict "on the beat" is, from ±5 ms (very tight) to ±40 ms. ±20 ms is the default. Press **G** to hide the lane. If you've made a loop, the numbers are for the loop only.

The app remembers the click and your mix for each song.

### Save a practice track

![Export](docs/img/export.png)

Click **Export…** at the bottom right. Choose *What you hear* or *Separate files for each track*, decide whether to include the click, pick the whole song or just the loop, and click **Export**. The file is saved to your Desktop.

### Keyboard shortcuts

| Key | Action |
|---|---|
| Space | play / pause |
| ← / → | back / forward 5 seconds (Shift: one bar) |
| L | loop on / off |
| C | click on / off |
| G | Groove lane on / off |
| J | jump to a time or bar |
| 1–4 | solo bass / drums / vocals / other |
| Shift + 1–4 | mute bass / drums / vocals / other |
