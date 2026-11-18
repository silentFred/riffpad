"""Film the riffpad trailer picture, frame by frame, against a fresh isolated board.

    python3 -I trailer/record.py [--preview] [--fps 60]

Everything on the tablet is the real app: the agent's moves are real riffpad API calls, the
Pencil is real pen input (Chrome DevTools pen events with pressure), Shapes snaps for real in the
page, and the voice note goes through Chromium's fake microphone to Desert Ant voz on the hub.
The page runs under Playwright's fake clock and advances exactly one frame per screenshot, so
the result is smooth and repeatable. Network work (model loads, voz) happens between frames.
Output: trailer/out/picture.mp4 (1920x1080) and trailer/out/events.json (times for the audio mix).
"""
import argparse, json, math, os, shutil, subprocess, sys, time, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
OUT = HERE / 'out'
HOME = OUT / 'home'
PORT = 7431
BASE = f'http://127.0.0.1:{PORT}'
GPU = ['--use-gl=angle', '--use-angle=vulkan', '--enable-features=Vulkan', '--ignore-gpu-blocklist',
       '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
       f'--use-file-for-fake-audio-capture={OUT / "audio" / "note-48k.wav"}']

# ---------- timeline (seconds), laid on the music's sections ----------
DUR = 86.8
R = 26.4  # the 3D round starts after the screen recording
Q = R - 9.6
REC = 5.6  # the screen recording (out/rec/frames, 60 fps) starts here
REC_FRAMES = len(list((OUT / 'rec/frames').glob('*.jpg')))
# Cuts inside the recording, in its own seconds: first result, second ask, agent at work, second result.
RC = dict(result1=6.4, ask2=9.1, agent=15.1, result2=19.7, voice1=1.6, voice2=9.6, updated=19.0)
VOICE1 = 'Add as many of the chairs you can fit in here comfortably'
VOICE2 = 'Spread out these chairs a bit more'
S = dict(title_in=0.4, title_out=4.4, tablet_in=4.8, rec_end=4.8 + R,
         push=5.9 + R, shapes=9.9 + R, loop0=10.5 + R, loop1=12.0 + R, arrow0=13.4 + R, arrow1=14.5 + R, pencil_out=15.9 + R,
         orbit0=16.3 + R, orbit1=19.4 + R, voz=19.9 + R, mic_on=21.0 + R, mic_off=24.4 + R, text_at=24.9 + R,
         send_col=26.5 + R, send=27.2 + R, read=28.4 + R, panel=28.9 + R, reply=29.5 + R, upd1=30.0 + R, upd2=31.5 + R,
         patch=33.4 + R, upd3=34.0 + R, panel_close=36.2 + R, orbit2=36.4 + R, orbit3=38.8 + R,
         # 2D round: the agent shows a room, the user circles the wall and types the change, v2 comes back
         img_col=48.6 + Q, push2=49.2 + Q, wall0=50.4 + Q, wall1=51.8 + Q, note_tap=53.0 + Q, type0=53.3 + Q, type1=55.0 + Q, send2=55.8 + Q,
         read2=56.6 + Q, img_reply=57.2 + Q, upd4=57.4 + Q, push3=58.8 + Q, upd5=59.4 + Q, end=63.0 + Q)
NOTE2 = 'Paint this wall sage green'
# Push-ins on the tablet: (start, end, scale, x, y); eased in and out over 0.6 s.
ZOOMS = [(29.3 + R, 32.8 + R, 1.17, -62, 62), (34.6 + R, 36.1 + R, 1.17, -62, 62)]
REFRAME = (33.42 + R, 34.3 + R)   # camera glides to fit the lower v2 shade

def smooth(a, b, t0, t1, t):
    if t <= t0: return a
    if t >= t1: return b
    u = (t - t0) / (t1 - t0); u = u * u * (3 - 2 * u)
    return a + (b - a) * u

def api(method, path, body=None, token=None):
    req = urllib.request.Request(BASE + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={'content-type': 'application/json', 'x-riffpad-token': token or ''})
    with urllib.request.urlopen(req, timeout=180) as r: return json.loads(r.read() or b'{}')

def start_hub():
    shutil.rmtree(HOME, ignore_errors=True); HOME.mkdir(parents=True)
    env = {**os.environ, 'RIFFPAD_HOME': str(HOME), 'RIFFPAD_PORT': str(PORT), 'RIFFPAD_NO_HTTPS': '1', 'RIFFPAD_VOICE': 'hub'}
    hub = subprocess.Popen([shutil.which('node'), str(ROOT / 'bin/riffpad.js'), 'serve'], env=env, stdout=subprocess.DEVNULL, stderr=open(OUT / 'hub.log', 'w'))
    for _ in range(100):
        try: urllib.request.urlopen(BASE + '/api/status', timeout=1)
        except urllib.error.HTTPError as e:
            if e.code == 401: break
        except Exception: pass
        time.sleep(0.1)
    return hub, json.loads((HOME / 'config.json').read_text())['token']

def b64(path):
    import base64; return base64.b64encode(Path(path).read_bytes()).decode()

def main():
    ap = argparse.ArgumentParser(); ap.add_argument('--preview', action='store_true'); ap.add_argument('--fps', type=int, default=60)
    a = ap.parse_args()
    fps = 30 if a.preview else a.fps
    dpr = 1 if a.preview else 1.5
    hub, token = start_hub()
    events = {}
    stage_html = (HERE / 'stage.html').read_text().replace('APP_URL', f'{BASE}/?t={token}')
    out_file = OUT / ('preview.mp4' if a.preview else 'picture.mp4')
    enc = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'image2pipe', '-framerate', str(fps), '-i', '-',
                            '-vf', 'scale=1920:1080:flags=lanczos', '-c:v', 'libx264', '-preset', 'slow', '-crf', '15' if not a.preview else '23',
                            '-pix_fmt', 'yuv420p', '-r', str(fps), str(out_file)], stdin=subprocess.PIPE)
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(args=GPU)
            ctx = browser.new_context(viewport={'width': 1920, 'height': 1080}, device_scale_factor=dpr, permissions=['microphone'])
            page = ctx.new_page(); errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.clock.install()
            page.route('**/__rec/*', lambda r: r.fulfill(path=str(OUT / 'rec/frames' / r.request.url.rsplit('/', 1)[1]), content_type='image/jpeg'))
            page.route('**/__stage', lambda r: r.fulfill(body=stage_html, content_type='text/html'))
            page.goto(BASE + '/__stage')
            page.evaluate('document.fonts.ready')
            for _ in range(60):
                app = next((f for f in page.frames if f.url.startswith(BASE + '/') and '__stage' not in f.url), None)
                if app and app.evaluate("typeof window.riffpad !== 'undefined'"): break
                page.clock.run_for(100); time.sleep(0.05)
            cdp = ctx.new_cdp_session(page)
            # Setup before frame 0: sidebar closed, Shapes loaded (its toast cleared).
            app.evaluate("document.querySelector('#board').classList.remove('open')")
            app.evaluate("import('/app/snap.js').then(m => m.loadShapes())")
            for _ in range(200):
                if app.evaluate("import('/app/snap.js').then(m => m.shapesState())") == 'ready': break
                page.clock.run_for(50); time.sleep(0.05)
            page.clock.run_for(4000)

            def el_center(sel, tab):
                r = app.evaluate(f"(() => {{ const b = document.querySelector('{sel}').getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; }})()")
                return page.evaluate('([x, y, t]) => appToStage(x, y, t)', [r[0], r[1], tab])

            def mouse(kind, x, y, pen=False, force=0.5, buttons=1):
                cdp.send('Input.dispatchMouseEvent', {'type': kind, 'x': x, 'y': y, 'button': 'left', 'buttons': buttons,
                         'clickCount': 1, 'pointerType': 'pen' if pen else 'mouse', 'force': force})

            def tap(x, y):
                mouse('mousePressed', x, y); mouse('mouseReleased', x, y, buttons=0)

            # ---------- per-frame state ----------
            pen = {'x': 0, 'y': 0, 'down': False, 'o': 0}
            tapfx = {'x': 0, 'y': 0, 't': -9}
            lifted = set()
            strokes = {}       # name -> list of (t, x, y, pressure) in stage px, built after the model loads
            fid = None

            def tablet_state(t):
                y = smooth(140, 0, S['tablet_in'], S['tablet_in'] + 0.9, t)
                o = smooth(0, 1, S['tablet_in'], S['tablet_in'] + 0.6, t) * smooth(1, 0, S['end'], S['end'] + 0.5, t)
                z = {'s': 1.0, 'x': 0.0, 'y': 0.0}
                for t0, t1, zs, zx, zy in ZOOMS:
                    k = smooth(0, 1, t0, t0 + 0.6, t) * smooth(1, 0, t1 - 0.6, t1, t)
                    if k > 0: z = {'s': 1 + (zs - 1) * k, 'x': zx * k, 'y': zy * k}
                return {'o': o, 'x': z['x'], 'y': y + z['y'], 's': z['s']}

            def col_state(t):
                keys = [('rec', S['tablet_in'] + 0.3, REC + RC['ask2']), ('rec2', REC + RC['ask2'], REC + RC['agent']),
                        ('rec_agent', REC + RC['agent'], REC + RC['result2']), ('rec_done', REC + RC['result2'], S['rec_end']), ('agent', S['rec_end'], S['shapes']), ('shapes', S['shapes'], S['voz']),
                        ('voz', S['voz'], S['send_col']), ('send', S['send_col'], S['reply']), ('reply', S['reply'], S['img_col']),
                        ('images', S['img_col'], S['img_reply']), ('images_reply', S['img_reply'], S['end'])]
                for k, t0, t1 in keys:
                    if t0 <= t < t1:
                        o = smooth(0, 1, t0, t0 + 0.45, t) * smooth(1, 0, t1 - 0.3, t1, t)
                        return {'key': k, 'o': o, 'y': smooth(18, 0, t0, t0 + 0.5, t)}
                return {'key': None, 'o': 0, 'y': 0}

            def stroke_points(name, t0, t1, shape):
                pts = []
                n = max(2, round((t1 - t0) * fps))
                for i in range(n + 1):
                    u = i / n; x, y, pr = shape(u); pts.append((t0 + u * (t1 - t0), x, y, pr))
                strokes[name] = pts

            def build_strokes(tab):
                # Shade centre and radius on screen, from the real 3D view.
                c = app.evaluate('riffpad.stage.toScreen([0, 0.62, 0])')
                e = app.evaluate('riffpad.stage.toScreen([0.16, 0.62, 0])')
                bottom = app.evaluate('riffpad.stage.toScreen([0, 0.49, 0])')
                cx, cy = page.evaluate('([x, y, t]) => appToStage(x, y, t)', [c[0], c[1], tab])
                ex, _ = page.evaluate('([x, y, t]) => appToStage(x, y, t)', [e[0], e[1], tab])
                bx, by = page.evaluate('([x, y, t]) => appToStage(x, y, t)', [bottom[0], bottom[1], tab])
                r = abs(ex - cx) * 1.45
                def loop(u):
                    a = math.radians(-200 + u * 385)
                    w = 1 + 0.05 * math.sin(u * 9) + 0.04 * u
                    return cx + r * w * math.cos(a) + 6 * math.sin(u * 5), cy + r * 0.62 * w * math.sin(a) - 4, 0.45 + 0.35 * math.sin(u * math.pi)
                stroke_points('loop', S['loop0'], S['loop1'], loop)
                ax0, ay0, L = cx + r * 1.45, cy - r * 0.15, r * 1.05
                def arrow(u):
                    # shaft down, then the head: left barb, back to the tip, right barb
                    if u < 0.6:
                        v = u / 0.6; return ax0 + 4 * math.sin(v * 3), ay0 + L * v, 0.4 + 0.4 * v
                    tipx, tipy = ax0, ay0 + L
                    seg = (u - 0.6) / 0.4 * 3
                    pts = [(tipx, tipy), (tipx - 26, tipy - 30), (tipx, tipy), (tipx + 26, tipy - 30)]
                    k = min(2, int(seg)); f = seg - k
                    (x0, y0), (x1, y1) = pts[k], pts[k + 1]
                    return x0 + (x1 - x0) * f, y0 + (y1 - y0) * f, 0.6
                stroke_points('arrow', S['arrow0'], S['arrow1'], arrow)

            frames = round(DUR * fps)
            done = set()
            def once(key, t, at):
                if key not in done and t >= at: done.add(key); return True
                return False

            t_start = time.time()
            for f in range(frames):
                t = f / fps
                tab = tablet_state(t)

                # ---------- events ----------
                if once('push', t, S['push']):
                    r = api('POST', '/api/items', {'kind': 'model', 'format': 'glb', 'data': b64(OUT / 'model/lamp-v1.glb'), 'upAxis': 'y',
                                                    'title': 'Pendant lamp', 'message': 'Here is the pendant lamp. Which parts should change?'}, token)
                    events['item'] = r['item']['id']
                    for _ in range(200):
                        if app.evaluate('!!(riffpad.stage && riffpad.stage.model)'): break
                        page.clock.run_for(16); time.sleep(0.03)
                    # Frame both versions (v2 hangs lower): a 3/4 view a little above the shade.
                    d, yaw, pitch = 1.42, math.radians(28), math.radians(9)
                    tgt = [0, 0.76, 0]; pos = [d * math.sin(yaw) * math.cos(pitch), tgt[1] + d * math.sin(pitch), d * math.cos(yaw) * math.cos(pitch)]
                    app.evaluate(f"riffpad.stage.setView({{ position: {pos}, target: {tgt} }})")
                    events['cam0'] = app.evaluate('riffpad.stage.camera.position.toArray()')
                    build_strokes(tab)
                for name in list(strokes):
                    pts = strokes.get(name)
                    if not pts or name in lifted: continue
                    if pts[0][0] <= t:
                        # the newest point at or before t; hold still after the last point until lift
                        cur = max((p for p in pts if p[0] <= t), key=lambda p: p[0], default=pts[0])
                        if not pen['down']:
                            mouse('mousePressed', cur[1], cur[2], pen=True, force=cur[3]); pen['down'] = True
                        else:
                            mouse('mouseMoved', cur[1], cur[2], pen=True, force=cur[3])
                        pen.update(x=cur[1], y=cur[2])
                        if t >= pts[-1][0] + 0.65:   # Shapes snaps after 0.55 s still; wait for it, then lift
                            for _ in range(100):
                                if app.evaluate("(() => { const s = riffpad.stage; return !s.live || !!s.live.shape; })()"): break
                                time.sleep(0.03)
                            mouse('mouseReleased', cur[1], cur[2], pen=True, force=0, buttons=0); pen['down'] = False; lifted.add(name)
                            events.setdefault('snapped', []).append(app.evaluate("riffpad.stage.draft.strokes.map(s => s.shape?.kind || 'ink')"))
                if once('orbit_mark', t, S['orbit0']): events['orbit0'] = app.evaluate('riffpad.stage.camera.position.toArray()')
                if once('orbit_end', t, S['orbit1']): events['orbit1'] = app.evaluate('riffpad.stage.camera.position.toArray()')
                if S['orbit0'] <= t < S['orbit1']:
                    n = (S['orbit1'] - S['orbit0']) * fps
                    app.evaluate(f"riffpad.stage.setView({{ pitch: {14 / n:.5f}, yaw: {-10 / n:.5f}, zoom: {1.10 ** (1 / n):.6f} }})")
                if once('mic_on', t, S['mic_on']):
                    x, y = el_center('#mic', tab); tap(x, y); tapfx.update(x=x, y=y, t=t); events['mic_on'] = t; mic_real = time.time()
                if once('mic_off', t, S['mic_off']):
                    wait = 4.1 - (time.time() - mic_real)
                    if wait > 0: time.sleep(wait)
                    x, y = el_center('#mic', tab); tap(x, y); tapfx.update(x=x, y=y, t=t); events['mic_off'] = t
                if once('text', t, S['text_at']):
                    for _ in range(600):
                        if app.evaluate("!document.querySelector('.vchip.pending') && !!document.querySelector('.vchip')"): break
                        time.sleep(0.05)
                    events['transcript'] = app.evaluate("document.querySelector('#note').value")
                if once('send', t, S['send']):
                    x, y = el_center('#send', tab); tap(x, y); tapfx.update(x=x, y=y, t=t)
                    for _ in range(200):
                        r = api('GET', '/api/items', None, token)
                        it = next(i for i in r['items'] if i['id'] == events['item'])
                        if it.get('feedback'): fid = it['feedback'][-1]['id']; break
                        page.clock.run_for(16); time.sleep(0.05)
                    events['feedback'] = fid
                if once('read', t, S['read']):
                    events['read'] = api('GET', f'/api/feedback/{fid}', None, token)['feedback'][0]['note']
                if once('panel', t, S['panel']):
                    x, y = el_center('#activity-toggle', tab); tap(x, y); tapfx.update(x=x, y=y, t=t)
                if once('upd1', t, S['upd1']):
                    api('POST', '/api/activity', {'agent': 'Codex', 'status': 'working', 'itemId': events['item'], 'updateId': 'lamp-1',
                        'message': 'Reading your Send: a circle around the shade, an arrow pointing down, and "make the shade wider, and hang it a bit lower".'}, token)
                if once('upd2', t, S['upd2']):
                    api('POST', '/api/activity', {'agent': 'Codex', 'status': 'working', 'itemId': events['item'], 'updateId': 'lamp-2',
                        'message': 'Widening the shade from 32 to 52 cm and hanging it 20 cm lower.'}, token)
                if once('patch', t, S['patch']):
                    r = api('POST', f"/api/items/{events['item']}/model-patches", {'expectedRevision': 0, 'data': b64(OUT / 'model/lamp-v2-patch.glb'),
                                                                                    'removeNodeIds': ['shade', 'cord'], 'title': 'Pendant lamp · v2'}, token)
                    events['rendered'] = r.get('rendered')
                if REFRAME[0] <= t < REFRAME[1]:
                    if 'cam_a' not in events:
                        events['cam_a'] = [app.evaluate('riffpad.stage.camera.position.toArray()'), app.evaluate('riffpad.stage.controls.target.toArray()')]
                        d2, yaw2, pitch2 = 1.62, math.radians(22), math.radians(11)
                        tg = [0, 0.66, 0]; events['cam_b'] = [[d2 * math.sin(yaw2) * math.cos(pitch2), tg[1] + d2 * math.sin(pitch2), d2 * math.cos(yaw2) * math.cos(pitch2)], tg]
                    u = smooth(0, 1, REFRAME[0], REFRAME[1], t + 1 / fps)
                    (pa, ta), (pb, tb) = events['cam_a'], events['cam_b']
                    lerp = lambda a, b: [a[i] + (b[i] - a[i]) * u for i in range(3)]
                    app.evaluate(f"riffpad.stage.setView({{ position: {lerp(pa, pb)}, target: {lerp(ta, tb)} }})")
                if once('upd3', t, S['upd3']):
                    ms = (events.get('rendered') or {}).get('ms', 0)
                    took = f'{ms} ms' if ms < 1000 else f'{ms / 1000:.1f} s'
                    api('POST', '/api/activity', {'agent': 'Codex', 'status': 'done', 'itemId': events['item'], 'updateId': 'lamp-3',
                        'message': f'Done: a 52 cm shade, hung 20 cm lower. Rendered on your iPad in {took}.'}, token)
                if once('panel_close', t, S['panel_close']):
                    x, y = el_center('#activity-close', tab); tap(x, y); tapfx.update(x=x, y=y, t=t)
                if S['orbit2'] <= t < S['orbit3']:
                    n = (S['orbit3'] - S['orbit2']) * fps
                    app.evaluate(f"riffpad.stage.setView({{ pitch: {-12 / n:.5f}, yaw: {14 / n:.5f}, zoom: {0.94 ** (1 / n):.6f} }})")

                # ---------- 2D round ----------
                if once('push2', t, S['push2']):
                    r = api('POST', '/api/items', {'kind': 'image', 'format': 'png', 'data': b64(OUT / 'images/room-v1.png'), 'title': 'Dining room',
                                                    'message': 'Here is the dining room with the new lamp. What should change?'}, token)
                    events['item2'] = r['item']['id']
                    for _ in range(200):
                        if app.evaluate("!!(riffpad.stage && riffpad.stage.img && riffpad.stage.img.complete && riffpad.stage.constructor.name === 'Stage2D')"): break
                        page.clock.run_for(16); time.sleep(0.03)
                    page.clock.run_for(50)
                    # a loose circle on the back wall, right of the lamp (image pixels -> app -> stage)
                    def wall(u):
                        a = math.radians(-160 + u * 380); w = 1 + 0.05 * math.sin(u * 8) + 0.03 * u
                        dx, dy = 1105 + 205 * w * math.cos(a), 300 + 125 * w * math.sin(a)
                        ax, ay = app.evaluate(f'riffpad.stage.toScreen({dx}, {dy})')
                        sx, sy = page.evaluate('([x, y, t]) => appToStage(x, y, t)', [ax, ay, tablet_state(S['wall0'])])
                        return sx, sy, 0.45 + 0.3 * math.sin(u * math.pi)
                    stroke_points('wall', S['wall0'], S['wall1'], wall)
                if once('note_tap', t, S['note_tap']):
                    x, y = el_center('#note', tab); tap(x, y); tapfx.update(x=x, y=y, t=t); typed = 0
                if S['type0'] <= t < S['type1'] + 0.05:
                    want = min(len(NOTE2), int((t - S['type0']) / (S['type1'] - S['type0']) * len(NOTE2) + 0.999))
                    while typed < want:
                        cdp.send('Input.insertText', {'text': NOTE2[typed]}); typed += 1
                if once('send2', t, S['send2']):
                    x, y = el_center('#send', tab); tap(x, y); tapfx.update(x=x, y=y, t=t)
                    for _ in range(200):
                        it = next(i for i in api('GET', '/api/items', None, token)['items'] if i['id'] == events['item2'])
                        if it.get('feedback'): events['feedback2'] = it['feedback'][-1]['id']; break
                        page.clock.run_for(16); time.sleep(0.05)
                if once('read2', t, S['read2']):
                    events['read2'] = api('GET', f"/api/feedback/{events['feedback2']}", None, token)['feedback'][0]['note']
                if once('upd4', t, S['upd4']):
                    api('POST', '/api/activity', {'agent': 'Codex', 'status': 'working', 'itemId': events['item2'], 'updateId': 'room-1',
                        'message': 'Repainting the circled back wall sage green. Everything else stays as it is.'}, token)
                if once('push3', t, S['push3']):
                    r = api('POST', '/api/items', {'kind': 'image', 'format': 'png', 'data': b64(OUT / 'images/room-v2.png'), 'title': 'Dining room · v2',
                                                    'message': 'The back wall is sage green now. Anything else?'}, token)
                    events['item3'] = r['item']['id']; events['rendered2'] = r.get('rendered')
                if once('sidebar', t, S['upd5'] + 0.8):
                    x, y = el_center('#toggle-board', tab); tap(x, y); tapfx.update(x=x, y=y, t=t)
                if once('upd5', t, S['upd5']):
                    ms = (events.get('rendered2') or {}).get('ms', 0)
                    api('POST', '/api/activity', {'agent': 'Codex', 'status': 'done', 'itemId': events['item3'], 'updateId': 'room-2',
                        'message': f'Done: sage green back wall, v2 on your iPad (rendered in {ms} ms).'}, token)

                # ---------- overlays ----------
                in_pen = any(p and p[0][0] - 0.35 <= t <= p[-1][0] + 1.1 for p in strokes.values())
                pen['o'] = smooth(pen['o'], 1 if in_pen else 0, 0, 1, 0.2)
                lift = 0 if pen['down'] else 14
                tp = t - tapfx['t']
                state = {
                    'brand': smooth(0, 1, S['tablet_in'], S['tablet_in'] + 0.6, t) * smooth(1, 0, S['end'], S['end'] + 0.4, t),
                    'title': {'o': smooth(0, 1, S['title_in'], S['title_in'] + 0.6, t) * smooth(1, 0, S['title_out'], S['title_out'] + 0.4, t),
                              'y': smooth(24, 0, S['title_in'], S['title_in'] + 0.8, t) + smooth(0, -30, S['title_out'], S['title_out'] + 0.4, t)},
                    'col': col_state(t), 'tablet': tab,
                    'pencil': {'o': pen['o'], 'x': pen['x'] - 13 + lift, 'y': pen['y'] - lift, 'r': -150},
                    'tap': {'o': max(0.0, 1 - tp / 0.45) if 0 <= tp < 0.45 else 0, 'x': tapfx['x'], 'y': tapfx['y'], 's': 0.6 + tp * 1.4},
                    'quote': ({'o': smooth(0, 1, REC + RC['voice1'] + 1.2, REC + RC['voice1'] + 1.7, t) * smooth(1, 0, REC + RC['result1'] + 1.6, REC + RC['result1'] + 1.9, t),
                               'text': VOICE1, 'eyebrow': 'Voz transcript · the real voice note'} if t < REC + RC['ask2'] else
                              {'o': smooth(0, 1, REC + RC['voice2'] + 1.0, REC + RC['voice2'] + 1.5, t) * smooth(1, 0, REC + RC['agent'] - 0.3, REC + RC['agent'], t),
                               'text': VOICE2, 'eyebrow': 'Voz transcript · the real voice note'} if t < S['rec_end'] else
                              {'o': smooth(0, 1, S['text_at'], S['text_at'] + 0.5, t) * smooth(1, 0, S['send_col'] - 0.3, S['send_col'], t),
                               'text': events.get('transcript', ''), 'eyebrow': 'Voz transcript · live'} if t < S['img_col'] else
                              {'o': smooth(0, 1, S['type1'], S['type1'] + 0.5, t) * smooth(1, 0, S['img_reply'] - 0.3, S['img_reply'], t),
                               'text': NOTE2, 'eyebrow': 'Your typed note'}),
                    'rec': smooth(1, 0, S['rec_end'] - 0.4, S['rec_end'], t),
                    'end': {'o': smooth(0, 1, S['end'], S['end'] + 0.6, t), 'y': smooth(24, 0, S['end'], S['end'] + 0.8, t)},
                }
                if t < S['rec_end']: page.evaluate('n => setRec(n)', min(REC_FRAMES, max(1, int((t - REC) * 60) + 1)))
                page.evaluate('s => applyFrame(s)', state)
                page.clock.run_for(round((f + 1) * 1000 / fps) - round(f * 1000 / fps))
                enc.stdin.write(page.screenshot(type='jpeg', quality=94))
                if f % (fps * 5) == 0: print(f't={t:5.1f}s  {time.time() - t_start:5.0f}s elapsed', flush=True)
            events['note2_sent'] = events.get('read2')
            events['strokes_after_send'] = app.evaluate('riffpad.stage.draft.strokes.length')
            events['errors'] = errors
            browser.close()
    finally:
        enc.stdin.close(); enc.wait(); hub.terminate()
    (OUT / 'events.json').write_text(json.dumps(events, indent=1))
    print(json.dumps(events, indent=1))

if __name__ == '__main__':
    main()
