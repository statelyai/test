import { createServer } from 'node:http';
import { readFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { chromium, type Page } from 'playwright';
import { createActor } from 'xstate';
import { createInspector } from '@statelyai/sdk';
import { NodeInspectionRelayServer } from '@statelyai/sdk/node-relay';
import { checkoutMachine, expected } from './machine.ts';

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const buttons: any = { 'apply coupon': 'coupon', 'empty cart': 'empty', undo: 'undo', checkout: 'checkout', 'submit address': 'submit', pay: 'pay', back: 'back', 'try again': 'again', 'new order': 'new' };
export const label = (e: any) => e.type + (e.address === '' ? ' (blank)' : e.card?.[0] === '9' ? ' (declined)' : '');

/** Records a page through CDP: every painted frame, with its timestamp. */
async function record(page: Page, dir: string) {
  rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const frames: { file: string; t: number }[] = [];
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    const file = `${dir}/${String(frames.length).padStart(5, '0')}.jpg`;
    writeFileSync(file, Buffer.from(data, 'base64')); frames.push({ file, t: metadata.timestamp! });
    void cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: 4000, maxHeight: 4000 });
  return { frames, stop: () => cdp.send('Page.stopScreencast') };
}
function concat(frames: { file: string; t: number }[], start: number, end: number, out: string) {
  const at = frames.filter((f) => f.t <= start).at(-1); const list = [...(at ? [{ ...at, t: start }] : []), ...frames.filter((f) => f.t > start && f.t < end)];
  list[0].t = start;
  writeFileSync(out, 'ffconcat version 1.0\n' + list.map((f, i) => `file '${f.file}'\nduration ${((list[i + 1]?.t ?? end) - f.t).toFixed(4)}`).join('\n') + `\nfile '${list.at(-1)!.file}'\n`);
}

export async function setup(name: string, { bug = false } = {}) {
  const server = createServer((q, s) => { const p = new URL(q.url!, 'http://x').pathname; if (!p.endsWith('.html')) return s.writeHead(204).end(); s.setHeader('content-type', 'text/html'); s.end(readFileSync(new URL('./public' + p, import.meta.url))); }).listen(0);
  const base = `http://localhost:${(server.address() as any).port}`;
  const relay = new NodeInspectionRelayServer({ port: 0 }); await (relay as any).start();
  const inspector = createInspector({ url: relay.url, theme: 'dark', name: 'Checkout', } as any);
  await inspector.ready;
  const browser = await chromium.launch({ channel: 'chrome', args: ['--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests', '--hide-scrollbars', '--force-device-scale-factor=2'] });
  const stagePage = await (await browser.newContext({ viewport: { width: 760, height: 1080 }, deviceScaleFactor: 2 })).newPage();
  await stagePage.goto(base + '/stage.html');
  // The editor renders at 720 px and is scaled up so its labels stay readable
  // and the follow camera has somewhere to move.
  const EW = 720, EH = 670; let crop = 0;
  const editor = await (await browser.newContext({ viewport: { width: EW, height: EH + 60 }, deviceScaleFactor: 2, colorScheme: 'dark' })).newPage();
  await editor.goto(inspector.inspectorUrl!, { waitUntil: 'domcontentloaded' });
  const stage = (m: string, ...a: any[]) => stagePage.evaluate(([m, a]) => (window as any).stage[m as string](...(a as any[])), [m, a] as const);
  const app = () => stagePage.frame('app')!;
  const speed = { move: 380, pause: 750, type: 45 };
  const show = (actor: any) => inspector.selectActor(actor.sessionId);
  const startActor = () => {
    const actor = createActor(checkoutMachine, { inspect: inspector.inspect as any }); actor.start();
    show(actor); return actor;
  };
  /** Starts a fresh actor that reports as `shown`, so quick runs reuse one chart instead of reloading it. */
  const restartAs = (shown: any) => {
    const inspect = (event: any) => { if (event.type !== '@xstate.actor') inspector.inspect({ ...event, actorRef: shown }); };
    const actor = createActor(checkoutMachine, { inspect }); actor.start(); return actor;
  };
  const closePanels = async () => { for (const name of ['Close Events panel', 'Close machines panel']) await editor.getByRole('button', { name }).first().click({ timeout: 3000 }).catch(() => console.log('no', name)); };
  const open = async () => { await app().goto(`${base}/app.html${bug ? '?bug' : ''}`); };
  const box = async (sel: string) => (await app().locator(sel).boundingBox())!;
  const perform = async (e: any) => {
    const field = e.address !== undefined ? '#address' : e.card !== undefined ? '#card' : null; const value = e.address ?? e.card;
    const to = async (sel: string) => { if (!speed.move) return; const b = await box(sel); await stage('move', b.x + b.width * 0.6, b.y + b.height * 0.6, speed.move); await sleep(speed.move + 40); };
    if (field && value) { await to(field); await app().click(field); if (speed.type) await app().locator(field).pressSequentially(value, { delay: speed.type }); else await app().fill(field, value); }
    const sel = '#' + buttons[e.type]; await to(sel); await app().click(sel);
  };
  const read = () => app().evaluate(() => ({ screen: document.getElementById('app')!.dataset.screen!, total: document.getElementById('total')!.textContent! }));
  let a: any, b: any, t0 = 0;
  return { stage, startActor, restartAs, show, closePanels, open, perform, read, speed, editor, stagePage, inspector,
    start: async () => {
      crop = await editor.evaluate(() => { const el = [...document.querySelectorAll('body *')].filter((e) => e.textContent!.startsWith('Inspection links are not private')).at(-1); return el ? el.getBoundingClientRect().bottom : 0; });
      // Size the page so the editor below the notice is exactly the frame height.
      await editor.setViewportSize({ width: EW, height: Math.ceil(crop + 1080 * EW / 1160) }); await sleep(1200);
      console.log('crop', crop); a = await record(stagePage, `cap/${name}-stage`); b = await record(editor, `cap/${name}-editor`); await sleep(500); t0 = Date.now() / 1000; },
    finish: async () => {
      const t1 = Date.now() / 1000; await sleep(300); await a.stop(); await b.stop(); await browser.close(); server.close();
      concat(a.frames, t0, t1, `${name}-a.txt`); concat(b.frames, t0, t1, `${name}-b.txt`);
      console.log('frames', a.frames.length, b.frames.length, 'secs', t1 - t0);
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-safe', '0', '-i', `${name}-a.txt`, '-safe', '0', '-i', `${name}-b.txt`, '-filter_complex',
        `[0:v]fps=60,scale=760:1080:flags=lanczos[l];[1:v]fps=60,scale=1160:-2:flags=lanczos,crop=1160:1080:0:${Math.round(crop * 1160 / EW)}[r];[l][r]hstack,format=yuv420p[v]`,
        '-map', '[v]', '-t', String(t1 - t0), '-c:v', 'libx264', '-crf', '17', '-preset', 'medium', '-movflags', '+faststart', `${name}.mp4`]);
    } };
}
export { expected };
