"""Mix the trailer sound onto the picture: music, the spoken note, UI sounds.

    python3 -I trailer/mix.py   ->  trailer/out/riffpad-trailer.mp4

Every sound sits on a time from record.py's timeline, so it lands on its frame:
pencil scratch while a stroke is drawn, a pop when Shapes snaps (0.55 s of holding
still), taps on mic / send / panel, the voice note while the mic records, and a chime
when the model update renders. The music ducks under the voice. Loudness -14 LUFS.
"""
import subprocess, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from record import S, OUT, DUR, REC, RC

SNAP_DELAY = 0.58          # hold time before Shapes snaps, plus a frame or two
VOICE_AT = S['mic_on'] + 0.35

cues = [  # (file, start s, gain, trim seconds or None)
    ('sfx/scratch.mp3', S['loop0'], 0.55, S['loop1'] - S['loop0'] + 0.1),
    ('sfx/scratch.mp3', S['arrow0'], 0.55, S['arrow1'] - S['arrow0'] + 0.1),
    ('sfx/snap.mp3', S['loop1'] + SNAP_DELAY, 0.9, None),
    ('sfx/snap.mp3', S['arrow1'] + SNAP_DELAY, 0.9, None),
    ('sfx/tap.mp3', S['mic_on'], 0.7, None),
    ('sfx/tap.mp3', S['mic_off'], 0.7, None),
    ('sfx/tap.mp3', S['send'], 0.8, None),
    ('sfx/tap.mp3', S['panel'], 0.6, None),
    ('sfx/tap.mp3', S['panel_close'], 0.6, None),
    ('sfx/chime.mp3', S['patch'] + 0.05, 0.55, None),
    ('audio/note.mp3', VOICE_AT, 1.0, None),
    ('audio/voice-add_clear.wav', REC + RC['voice1'], 1.4, None),
    ('audio/voice-spread_clear.wav', REC + RC['voice2'], 1.6, None),
    ('sfx/chime.mp3', REC + RC['result1'], 0.5, None),
    ('sfx/chime.mp3', REC + RC['updated'], 0.5, None),
    ('sfx/scratch.mp3', S['wall0'], 0.55, S['wall1'] - S['wall0'] + 0.1),
    ('sfx/snap.mp3', S['wall1'] + SNAP_DELAY, 0.9, None),
    ('sfx/tap.mp3', S['note_tap'], 0.6, None),
    ('sfx/tap.mp3', S['send2'], 0.8, None),
    ('sfx/chime.mp3', S['push3'] + 0.1, 0.55, None),
    ('sfx/tap.mp3', S['upd5'] + 0.8, 0.6, None),
]

def main():
    picture = OUT / 'picture.mp4'
    music = OUT / 'music/take-3.mp3'
    args = ['ffmpeg', '-v', 'error', '-y', '-i', str(picture), '-i', str(music)]
    for f, *_ in cues: args += ['-i', str(OUT / f)]
    parts, labels = [], []
    # Music: duck under the voice, fade at the very end.
    ducks = [(VOICE_AT - 0.15, VOICE_AT + 2.6), (REC + RC['voice1'] - 0.15, REC + RC['voice1'] + 4.9), (REC + RC['voice2'] - 0.15, REC + RC['voice2'] + 3.1)]
    duck = "volume='if(" + '+'.join(f'between(t,{a:.2f},{b:.2f})' for a, b in ducks) + ",0.38,1)':eval=frame"
    parts.append(f"[1:a]{duck},afade=t=out:st={DUR - 1.6:.2f}:d=1.6,volume=0.85[m]"); labels.append('[m]')
    for i, (f, start, gain, trim) in enumerate(cues):
        ms = int(round(start * 1000))
        tr = f"atrim=0:{trim:.2f},afade=t=out:st={max(0, trim - 0.2):.2f}:d=0.2," if trim else ''
        parts.append(f"[{i + 2}:a]{tr}aresample=48000,volume={gain},adelay={ms}|{ms}[c{i}]"); labels.append(f'[c{i}]')
    parts.append(f"{''.join(labels)}amix=inputs={len(labels)}:normalize=0:dropout_transition=0,atrim=0:{DUR},"
                 f"loudnorm=I=-14:TP=-1.5:LRA=9[a]")
    out = OUT / 'riffpad-trailer.mp4'
    args += ['-filter_complex', ';'.join(parts), '-map', '0:v', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '256k',
             '-ar', '48000', '-movflags', '+faststart', '-t', str(DUR), str(out)]
    subprocess.run(args, check=True)
    print(out)

if __name__ == '__main__':
    main()
