"""Tempo, key and waveform peaks from separated stems, in plain numpy.

Splitting first makes both estimates better: tempo is read from the drums stem alone, and key from the
pitched stems with the drums left out. The key method follows crossover-see-section's grid.py
(Krumhansl-Kessler profiles); here it is reduced to one key for the whole song plus ranked alternatives.
"""
from __future__ import annotations

import numpy as np

NOTES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]
MAJOR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MINOR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])

TEMPO_SR = 22050
KEY_SR = 11025
BPM_MIN, BPM_MAX = 50.0, 220.0


def _frames(x: np.ndarray, n_fft: int, hop: int) -> np.ndarray:
    if x.size < n_fft:
        x = np.pad(x, (0, n_fft - x.size))
    count = 1 + (x.size - n_fft) // hop
    idx = np.arange(n_fft)[None, :] + hop * np.arange(count)[:, None]
    return x[idx]


def _magnitude(x: np.ndarray, n_fft: int, hop: int) -> np.ndarray:
    """|STFT|, shape (frames, bins). Processed in blocks to keep memory flat."""
    window = np.hanning(n_fft).astype(np.float32)
    out = []
    frames = _frames(x.astype(np.float32), n_fft, hop)
    for start in range(0, frames.shape[0], 512):
        block = frames[start:start + 512] * window
        out.append(np.abs(np.fft.rfft(block, axis=1)).astype(np.float32))
    return np.concatenate(out) if out else np.zeros((0, n_fft // 2 + 1), np.float32)


# ------------------------------------------------------------------ tempo

def onset_envelope(drums_mono: np.ndarray, sr: int = TEMPO_SR, hop: int = 256) -> tuple[np.ndarray, float]:
    """Spectral flux of the log spectrum, with a moving average removed. Returns (envelope, frames/sec)."""
    mag = _magnitude(drums_mono, 1024, hop)
    logmag = np.log1p(100.0 * mag[:, : int(1024 * 8000 / sr)])
    flux = np.maximum(0.0, np.diff(logmag, axis=0)).sum(axis=1)
    fps = sr / hop
    width = max(1, int(fps * 0.4))
    smooth = np.convolve(flux, np.ones(width) / width, mode="same")
    env = np.maximum(0.0, flux - smooth)
    return env, fps


def estimate_tempo(drums_mono: np.ndarray, sr: int = TEMPO_SR) -> dict:
    env, fps = onset_envelope(drums_mono, sr)
    if env.size < fps * 4 or not np.any(env):
        return {"bpm": None, "confidence": 0.0, "offset": 0.0, "candidates": []}
    env = env - env.mean()
    n = 1 << int(np.ceil(np.log2(2 * env.size)))
    spec = np.fft.rfft(env, n)
    ac = np.fft.irfft(spec * np.conj(spec), n)[: env.size]
    ac /= ac[0] + 1e-9

    lags = np.arange(int(fps * 60 / BPM_MAX), int(fps * 60 / BPM_MIN) + 1)
    lags = lags[(lags > 0) & (lags < ac.size)]

    def at(lag: np.ndarray) -> np.ndarray:
        lag = np.clip(lag, 0, ac.size - 1)
        return ac[lag]

    # Reward periodicities whose multiples also repeat (beat-level rather than sub-beat).
    comb = at(lags) + 0.5 * at(2 * lags) + 0.33 * at(3 * lags)
    bpms = 60.0 * fps / lags
    prior = np.exp(-0.5 * (np.log2(bpms / 115.0) / 0.9) ** 2)
    score = comb * prior
    best = int(np.argmax(score))

    # Parabolic refinement of the lag.
    lag = float(lags[best])
    if 0 < best < len(lags) - 1:
        a, b, c = comb[best - 1], comb[best], comb[best + 1]
        denom = a - 2 * b + c
        if abs(denom) > 1e-9:
            lag += 0.5 * (a - c) / denom
    bpm = refine_tempo(drums_mono, 60.0 * fps / lag, sr)

    ranked = np.sort(score)[::-1]
    confidence = float(np.clip((ranked[0] - np.median(score)) / (abs(ranked[0]) + 1e-9), 0, 1))

    offset = align_beats(drums_mono, bpm, sr)["offset"]

    candidates = [round(bpm, 1)]
    for alt in (bpm / 2, bpm * 2):
        if 40 <= alt <= 250:
            candidates.append(round(alt, 1))
    return {"bpm": round(bpm, 2), "confidence": round(confidence, 2), "offset": round(offset, 3),
            "candidates": candidates}


# Spectral-flux peaks come out this much before the audible attack with a 512/64 STFT (measured on
# synthetic drum hits of different attack shapes: 20.5 ms, spread under 1 ms).
ALIGN_NFFT, ALIGN_HOP, ALIGN_LATENCY = 512, 64, 0.0205


def _attack_envelope(drums_mono: np.ndarray, sr: int) -> tuple[np.ndarray, np.ndarray] | None:
    """(times of attacks in seconds, attack strength) at ~3 ms resolution, latency-corrected."""
    mag = _magnitude(drums_mono, ALIGN_NFFT, ALIGN_HOP)
    if mag.shape[0] < 4:
        return None
    logmag = np.log1p(100.0 * mag[:, : int(ALIGN_NFFT * 8000 / sr)])
    flux = np.maximum(0.0, np.diff(logmag, axis=0)).sum(axis=1)
    fps = sr / ALIGN_HOP
    width = max(1, int(fps * 0.4))
    env = np.maximum(0.0, flux - np.convolve(flux, np.ones(width) / width, mode="same"))
    if not np.any(env):
        return None
    return np.arange(env.size) / fps + ALIGN_LATENCY, env


def _phase_scores(times: np.ndarray, env: np.ndarray, period: float, step: float) -> tuple[np.ndarray, np.ndarray]:
    phases = np.arange(0.0, period, step)
    beats = np.arange(0.0, times[-1], period)
    grid = phases[:, None] + beats[None, :]                  # (phases, beats)
    return phases, np.interp(grid, times, env, left=0.0, right=0.0).sum(axis=1)


def refine_tempo(drums_mono: np.ndarray, bpm: float, sr: int = TEMPO_SR, spread: float = 0.012) -> float:
    """Fine-tune a tempo estimate (±1.2%) to the one whose beat grid stays on the drums for the whole
    song. A tempo that's off by 0.2 BPM drifts by a whole 16th note over a 4-minute song."""
    att = _attack_envelope(drums_mono, sr)
    if att is None:
        return float(bpm)
    times, env = att
    def score(b: float) -> float:
        return float(_phase_scores(times, env, 60.0 / b, 0.002)[1].max())

    candidates = np.arange(bpm * (1 - spread), bpm * (1 + spread), 0.02)
    scores = [score(b) for b in candidates]
    best = float(candidates[int(np.argmax(scores))])
    # Records are made to a click: prefer a whole BPM, then a half, when it fits (almost) as well.
    top = max(scores)
    for grid in (1.0, 0.5):
        snapped = round(best / grid) * grid
        if abs(snapped - best) <= 0.3 and score(snapped) >= 0.985 * top:
            return float(snapped)
    return round(best, 2)


def align_beats(drums_mono: np.ndarray, bpm: float, sr: int = TEMPO_SR) -> dict:
    """Beat phase for a known tempo: the time of a beat (0 <= offset < one beat) such that a grid of
    beats at `bpm` lands on the most drum attacks across the whole song. 1 ms resolution."""
    period = 60.0 / float(bpm)
    att = _attack_envelope(drums_mono, sr)
    if att is None:
        return {"offset": 0.0, "strength": 0.0}
    times, env = att
    phases, scores = _phase_scores(times, env, period, 0.001)
    best = int(np.argmax(scores))
    # Parabolic refinement (scores wrap around the beat).
    a, b, c = scores[best - 1], scores[best], scores[(best + 1) % scores.size]
    denom = a - 2 * b + c
    shift = 0.5 * (a - c) / denom if abs(denom) > 1e-9 else 0.0
    offset = (phases[best] + float(np.clip(shift, -0.5, 0.5)) * 0.001) % period
    strength = float((scores[best] - np.median(scores)) / (scores[best] + 1e-9))
    return {"offset": round(float(offset), 4), "strength": round(strength, 3)}


# ------------------------------------------------------------------ key

ONSET_VERSION = 2
LOUD_HOP = 0.25   # seconds per loudness value


def detect_onsets(mono: np.ndarray, sr: int = TEMPO_SR) -> dict:
    """Every attack (hit / note start) in a stem, for the groove view.

    Uses the same latency-corrected attack envelope as `align_beats`, so a hit that sits exactly on
    the synced click measures 0 ms. Peaks are refined between frames (~3 ms) with a parabola.

    Also returns *pulse clarity* in sliding windows: the height of the strongest autocorrelation
    peak of the envelope at a musical tempo lag (0 = no steady pulse, 1 = perfectly periodic), and
    the window's attack level, so the app can tell a laid-back groove from a free-time section.
    """
    # Loudness of the stem every 0.25 s, in dB below its loud parts (90th percentile), so the app
    # can tell "the drums aren't playing here" (just bleed from other instruments) from quiet playing.
    n = max(1, int(LOUD_HOP * sr))
    frames = mono[: mono.size // n * n].reshape(-1, n) if mono.size >= n else mono.reshape(1, -1)
    rms = np.sqrt(np.mean(frames.astype(np.float64) ** 2, axis=1))
    ref_rms = float(np.percentile(rms, 90)) if rms.size else 0.0
    loud = [int(round(v)) for v in np.maximum(-90.0, 20 * np.log10(np.maximum(rms, 1e-12) / ref_rms))] if ref_rms > 0 else []
    empty = {"v": ONSET_VERSION, "times": [], "strength": [], "window": 4.0, "hop": 1.0, "clarity": [], "level": [],
             "loud_hop": LOUD_HOP, "loud": loud}
    att = _attack_envelope(mono, sr)
    if att is None:
        return empty
    times, env = att
    fps = sr / ALIGN_HOP
    ref = float(np.percentile(env[env > 0], 99)) if np.any(env > 0) else 0.0
    if ref <= 0:
        return empty

    # --- onsets: local maxima within ±30 ms that stand out from the last second or so
    rad = max(1, int(round(0.03 * fps)))
    padded = np.pad(env, (rad, rad))
    local_max = np.lib.stride_tricks.sliding_window_view(padded, 2 * rad + 1).max(axis=1)
    win = max(1, int(fps))
    local_mean = np.convolve(env, np.ones(win) / win, mode="same")
    cand = np.flatnonzero((env == local_max) & (env >= 0.07 * ref) & (env >= 1.3 * local_mean))
    keep: list[int] = []
    for i in cand:                      # plateaus can give neighbouring equal maxima
        if not keep or i - keep[-1] > rad:
            keep.append(int(i))
    idx = np.array([i for i in keep if 0 < i < env.size - 1], dtype=int)
    a, b, c = env[idx - 1], env[idx], env[idx + 1]
    denom = a - 2 * b + c
    frac = np.where(np.abs(denom) > 1e-12, 0.5 * (a - c) / np.where(denom == 0, 1, denom), 0.0)
    onset_t = (idx + np.clip(frac, -0.5, 0.5)) / fps + ALIGN_LATENCY
    strength = np.minimum(1.0, b / ref)

    # --- pulse clarity in 4 s windows, every second
    window, hop = 4.0, 1.0
    wn, hn = int(window * fps), int(hop * fps)
    lag_lo, lag_hi = int(0.2 * fps), int(1.6 * fps)   # 37-300 BPM, or their bars
    clarity, level = [], []
    for start in range(0, max(1, env.size - wn // 2), hn):
        seg = env[start:start + wn]
        lvl = float(seg.mean() / ref) if seg.size else 0.0
        level.append(round(lvl, 4))
        if seg.size < lag_hi + 8 or not np.any(seg):
            clarity.append(0.0)
            continue
        x = seg - seg.mean()
        spec = np.fft.rfft(x, 2 * x.size)
        r = np.fft.irfft(spec * np.conj(spec))[: x.size]
        if r[0] <= 0:
            clarity.append(0.0)
            continue
        r = r / r[0] * x.size / np.maximum(1, x.size - np.arange(x.size))   # unbiased
        clarity.append(round(float(np.clip(r[lag_lo:lag_hi].max(), 0.0, 1.0)), 3))

    return {"v": ONSET_VERSION, "times": [round(float(t), 4) for t in onset_t],
            "strength": [round(float(s), 3) for s in strength],
            "window": window, "hop": hop, "clarity": clarity, "level": level, "loud_hop": LOUD_HOP, "loud": loud}


def chroma_profile(pitched_mono: np.ndarray, sr: int = KEY_SR) -> np.ndarray:
    """Summed per-frame chroma (each frame L2-normalised so loud passages don't dominate)."""
    n_fft, hop = 8192, 4096
    mag = _magnitude(pitched_mono, n_fft, hop)
    freqs = np.fft.rfftfreq(n_fft, 1.0 / sr)
    band = (freqs >= 50) & (freqs <= 2000)
    pitch_class = (np.round(12 * np.log2(freqs[band] / 440.0)).astype(int) + 69) % 12
    weights = np.zeros((band.sum(), 12), np.float32)
    weights[np.arange(band.sum()), pitch_class] = 1.0
    chroma = np.log1p(10.0 * mag[:, band]) @ weights  # (frames, 12)
    norms = np.linalg.norm(chroma, axis=1)
    keep = norms > (norms.max() * 0.05 if norms.size else 0)
    if not np.any(keep):
        return np.zeros(12)
    return (chroma[keep] / norms[keep, None]).sum(axis=0)


def key_scores(profile: np.ndarray) -> np.ndarray:
    """Pearson correlation with the 24 key profiles. Index 0-11 major (C..B), 12-23 minor."""
    profiles = np.array([np.roll(p, k) for p in (MAJOR, MINOR) for k in range(12)])
    profiles = (profiles - profiles.mean(axis=1, keepdims=True)) / profiles.std(axis=1, keepdims=True)
    c = (profile - profile.mean()) / (profile.std() + 1e-9)
    return profiles @ c / 12


def key_name(index: int) -> dict:
    return {"tonic": NOTES[index % 12], "mode": "major" if index < 12 else "minor"}


def relative_index(index: int) -> int:
    tonic = index % 12
    return 12 + (tonic + 9) % 12 if index < 12 else (tonic + 3) % 12


def estimate_key(pitched_mono: np.ndarray, sr: int = KEY_SR) -> dict:
    profile = chroma_profile(pitched_mono, sr)
    if not np.any(profile):
        return {"tonic": None, "mode": None, "confidence": 0.0, "candidates": []}
    scores = key_scores(profile)
    order = [int(i) for i in np.argsort(scores)[::-1]]
    best = order[0]
    picks = [best, relative_index(best)] + [i for i in order[1:] if i != relative_index(best)][:3]
    seen: set[int] = set()
    candidates = []
    for i in picks:
        if i in seen:
            continue
        seen.add(i)
        candidates.append({**key_name(i), "score": round(float(scores[i]), 3),
                           "relative": i == relative_index(best)})
    margin = float(scores[best] - scores[order[1]])
    return {**key_name(best), "confidence": round(float(scores[best]), 2), "margin": round(margin, 3),
            "candidates": candidates}


# ------------------------------------------------------------------ waveform peaks

def peaks(mono: np.ndarray, buckets: int = 2000) -> np.ndarray:
    """Max |amplitude| per bucket."""
    if mono.size == 0:
        return np.zeros(buckets)
    edges = np.linspace(0, mono.size, buckets + 1).astype(int)
    out = np.zeros(buckets, np.float32)
    absval = np.abs(mono)
    for i in range(buckets):
        a, b = edges[i], max(edges[i + 1], edges[i] + 1)
        out[i] = absval[a:b].max() if a < mono.size else 0.0
    return out


def scaled_peaks(per_stem: dict[str, np.ndarray]) -> dict[str, list[float]]:
    """Shared scale across stems (quiet stems look quiet), square-root compressed for visibility."""
    top = max((float(p.max()) for p in per_stem.values() if p.size), default=0.0) or 1.0
    return {name: [round(float(v), 3) for v in np.sqrt(np.clip(p / top, 0, 1))] for name, p in per_stem.items()}


# ------------------------------------------------------------------ tempo map (a click that follows the band)

MAP_VERSION = 2        # bump when the method changes: older maps ask to be made again
MAP_FPS = 200          # 5 ms frames for the beat search
MAP_WIN, MAP_HOP = 5.0, 0.25   # seconds: how much drumming each local tempo reading looks at, and how often
MAP_RANGE = (0.65, 1.55)       # local tempo can go from 0.65x to 1.55x the song's tempo (not double / half)
MAP_STEP = 0.01                # tempo resolution: 1 %
MAP_CHANGE_COST = 0.04         # per 1 % of tempo change, so the tempo only moves where the drums show it
MAP_PRIOR = 0.3                # slight pull towards the song's tempo
MAP_TIGHTNESS = 100.0          # how strongly each beat-to-beat gap is pulled towards the local tempo
MAP_SMOOTH = 1                 # beats either side when smoothing (irons out the 5 ms frames, keeps changes)


def _local_periods(env: np.ndarray, period: float, loud: list[float] | None, loud_hop: float):
    """The tempo through the song: (window centres in s, beat length in frames).

    Each window's autocorrelation scores every candidate beat length (plus half that score at twice the
    length, so sparse half-time hits still vote for the beat), weighted by how loud the drums are there:
    quiet drums and bleed don't get a say. A Viterbi path through the candidates then picks the tempo
    curve, charging for every 1 % of change, so it holds steady unless the drums clearly change."""
    n = env.size
    states = period * np.exp(np.arange(np.log(MAP_RANGE[0]), np.log(MAP_RANGE[1]), MAP_STEP))
    W, H = int(MAP_WIN * MAP_FPS), int(MAP_HOP * MAP_FPS)
    starts = np.arange(0, max(1, n - W), H)
    maxlag = int(2 * states[-1]) + 2
    norm = np.arange(W, W - maxlag - 1, -1, dtype=float)
    lag_axis = np.arange(maxlag + 1)
    em = np.zeros((starts.size, states.size))
    loud_arr = np.asarray(loud, float) if loud else None
    for i, a in enumerate(starts):
        seg = env[a:a + W]
        if seg.size < W or not np.any(seg):
            continue
        x = seg - seg.mean()
        f = np.fft.rfft(x, 2 * W)
        r = np.fft.irfft(f * np.conj(f))[: maxlag + 1] / norm
        if r[0] <= 0:
            continue
        r /= r[0]
        e = np.maximum(np.interp(states, lag_axis, r) + 0.5 * np.interp(2 * states, lag_axis, r), 0.0)
        if loud_arr is not None:
            seg_l = loud_arr[int(a / MAP_FPS / loud_hop): int((a + W) / MAP_FPS / loud_hop)]
            if seg_l.size:
                db = 10 * np.log10(np.mean(10 ** (seg_l / 10)))
                e *= np.clip((db + 24) / 12, 0.0, 1.0)
        em[i] = e
    k = np.arange(states.size)
    trans = -MAP_CHANGE_COST * np.abs(k[:, None] - k[None, :])
    prior = -MAP_PRIOR * np.abs(np.log(states / period))
    score = em[0] + prior
    back = np.zeros((starts.size, states.size), int)
    for i in range(1, starts.size):
        cand = score[:, None] + trans
        back[i] = np.argmax(cand, axis=0)
        score = cand[back[i], k] + em[i] + prior
    path = [int(np.argmax(score))]
    for i in range(starts.size - 1, 0, -1):
        path.append(int(back[i][path[-1]]))
    return (starts + W / 2) / MAP_FPS, states[np.array(path[::-1])]


def tempo_map(times: list[float], strength: list[float], duration: float, bpm: float,
              loud: list[float] | None = None, loud_hop: float = LOUD_HOP) -> list[float]:
    """Beat times that follow the drums when the band speeds up, slows down or changes tempo.

    Two passes: first the local tempo through the song (see _local_periods), then dynamic-programming
    beat tracking (Ellis 2007) over the drum attacks, where each beat-to-beat gap is pulled towards that
    local tempo. Every beat lands where the drums hit, but single early or late hits don't bend the tempo,
    and where the drums stop the beat carries on at the last tempo."""
    n = int(duration * MAP_FPS) + 1
    period = 60.0 / bpm * MAP_FPS
    if n < 4 * period:
        return []
    env = np.zeros(n)
    idx = np.round(np.asarray(times, float) * MAP_FPS).astype(int)
    ok = (idx >= 0) & (idx < n)
    np.add.at(env, idx[ok], np.asarray(strength, float)[ok])
    env = np.convolve(env, np.exp(-0.5 * (np.arange(-6, 7) / 2.0) ** 2), "same")  # ~10 ms either side
    env /= env.std() or 1.0

    centres, periods = _local_periods(env, period, loud, loud_hop)
    local = np.interp(np.arange(n) / MAP_FPS, centres, periods)

    lags = np.arange(int(0.75 * periods.min()), int(1.3 * periods.max()) + 2)
    log_lags = np.log(lags)
    score = env.copy()
    back = np.full(n, -1)
    for t in range(int(lags[0]), n):
        prev = t - lags
        m = prev >= 0
        cand = score[prev[m]] - MAP_TIGHTNESS * (log_lags[m] - np.log(local[t])) ** 2
        j = int(np.argmax(cand))
        if cand[j] > 0:
            score[t] += cand[j]
            back[t] = prev[m][j]
    tail = np.arange(max(0, n - int(local[-1]) - 1), n)
    t = int(tail[np.argmax(score[tail])])
    path = [t]
    while back[t] >= 0:
        t = int(back[t])
        path.append(t)
    beats = np.array(path[::-1], float) / MAP_FPS
    if beats.size < 8:
        return []

    k = np.arange(beats.size, dtype=float)
    out = np.empty_like(beats)
    for i in range(beats.size):
        s = slice(max(0, i - MAP_SMOOTH), min(beats.size, i + MAP_SMOOTH + 1))
        slope, icept = np.polyfit(k[s], beats[s], 1)
        out[i] = slope * i + icept
    # Fill the start and the end at the edge tempo, so the map covers the whole song.
    step0, step1 = out[1] - out[0], out[-1] - out[-2]
    head = np.arange(-int(np.ceil(out[0] / step0)), 0) * step0 + out[0]
    tail_n = int(np.ceil((duration - out[-1]) / step1)) + 1
    tail_b = out[-1] + np.arange(1, tail_n + 1) * step1
    return [round(float(b), 4) for b in np.concatenate([head, out, tail_b])]
