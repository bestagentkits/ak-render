import { execFileSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, type Page, test } from '@playwright/test';
import decode from 'jsqr';
import { startBridge } from '../../src/deck/phone/server.js';
import { PRIVATE_SENTINELS, rehearsalDeck } from '../helpers/presenter-deck.js';

// A trace of this test would retain the private one-time QR and the temporary
// session's request headers. Use only disposable, local credentials.
test.use({ trace: 'off', viewport: { width: 1440, height: 900 } });

function loopbackCertificate() {
  const dir = mkdtempSync(join(tmpdir(), 'ak-phone-'));
  try {
    const key = join(dir, 'key.pem');
    const cert = join(dir, 'cert.pem');
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=localhost',
        '-addext',
        'subjectAltName=IP:127.0.0.1',
        '-keyout',
        key,
        '-out',
        cert,
      ],
      { stdio: 'ignore' },
    );
    return { key: readFileSync(key), cert: readFileSync(cert) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Read the actual QR pixels, as the camera would. Do not log the result. */
async function scan(page: Page) {
  const image = page.locator('#phone-qr');
  await expect(image).toBeVisible();
  const pixels = await image.evaluate(async (img: HTMLImageElement) => {
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
    ctx.drawImage(img, 0, 0);
    return {
      width: canvas.width,
      height: canvas.height,
      data: Array.from(ctx.getImageData(0, 0, canvas.width, canvas.height).data),
    };
  });
  // jsQR ships a CommonJS function with an ES default declaration.
  const jsQR = decode as unknown as typeof import('jsqr').default;
  const result = jsQR(new Uint8ClampedArray(pixels.data), pixels.width, pixels.height);
  if (!result) throw new Error('Unreadable phone QR');
  return result.data;
}

const setup = () => ({
  address: '127.0.0.1',
  port: 0,
  ...loopbackCertificate(),
  input: rehearsalDeck(),
  options: {},
});

test('requires a trusted certificate for this IP and separates the two listeners', async ({
  request,
}) => {
  const options = setup();
  await expect(startBridge({ ...options, address: '192.168.1.10' })).rejects.toThrow('certificate');
  const bridge = await startBridge(options);
  try {
    await expect(request.get(bridge.controller)).rejects.toThrow(/certificate/i);
    const launcher = readFileSync(new URL(bridge.url), 'utf8');
    const action = /action="([^"]+)"/u.exec(launcher)?.[1] as string;
    expect((await request.post(action, { form: { open: 'invalid' } })).status()).toBe(403);
    expect((await request.get(action)).status()).toBe(403);
    // No local document or presenter access from the Wi-Fi listener.
    const outside = (path: string, headers?: Record<string, string>) =>
      new Promise<{ status: number | undefined; html: string }>((resolve, reject) => {
        const req = httpsRequest(
          new URL(path, bridge.controller),
          {
            ca: options.cert,
            method: headers ? 'POST' : 'GET',
            ...(headers ? { headers } : {}),
          },
          (res) => {
            expect(res.headers['cache-control']).toBe('no-store');
            let html = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => {
              html += chunk;
            });
            res.on('end', () => resolve({ status: res.statusCode, html }));
          },
        );
        req.on('error', reject);
        req.end();
      });
    const remote = await outside('/');
    expect(remote.status).toBe(200);
    for (const token of PRIVATE_SENTINELS) expect(remote.html.includes(token)).toBe(false);
    for (const path of ['/presenter', '/host', '/phone', '/docs']) {
      expect((await outside(path)).status).toBe(403);
    }
    for (const headers of [{ Origin: 'https://elsewhere.invalid' }, { Host: '127.0.0.1:1' }, {}]) {
      expect((await outside('/pair', headers)).status).toBe(403);
    }
  } finally {
    await bridge.close();
  }
  await expect(request.get(bridge.controller)).rejects.toThrow(/ECONNREFUSED/);
});

test('phone pairs once, follows the console, reconnects and loses access on revoke', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const options = setup();
  // Trust only this throwaway key for Chromium on loopback.
  const publicKey = new X509Certificate(options.cert).publicKey.export({
    type: 'spki',
    format: 'der',
  });
  const pin = createHash('sha256').update(publicKey).digest('base64');
  const browser = await chromium.launch({ args: [`--ignore-certificate-errors-spki-list=${pin}`] });
  const bridge = await startBridge(options);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.name));
  try {
    const mobile = await browser.newContext({
      isMobile: true,
      hasTouch: true,
      viewport: { width: 375, height: 812 },
    });
    // A working LAN without an Internet uplink can still report offline.
    await mobile.addInitScript(() => {
      Object.defineProperty(navigator, 'onLine', { get: () => false });
    });
    const phone = await mobile.newPage();
    phone.on('pageerror', (e) => errors.push(e.name));
    const origins = new Set<string>();
    phone.on('request', (r) => origins.add(new URL(r.url()).origin));
    await page.goto(bridge.url);
    await expect(page.locator('html.apv-ready')).toBeAttached();
    await page.locator('#phone-open').click();
    await page.locator('#phone-start').click();
    const invite = await scan(page);
    expect(new URL(invite).origin === bridge.controller).toBe(true);
    expect(new URL(invite).hash.length).toBeGreaterThan(30);
    // A client-isolated network cannot reach even the controller shell.
    await phone.route('**/*', (route) => route.abort('addressunreachable'));
    let isolated = false;
    try {
      await phone.goto(bridge.controller);
    } catch {
      isolated = true;
    }
    expect(isolated).toBe(true);
    await page.locator('#phone-close').click();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('[data-apv-count]')).toHaveText('2 / 3');
    await page.keyboard.press('Home');
    await page.locator('#phone-open').click();
    await phone.unroute('**/*');
    await phone.goto(invite);
    await expect(phone.locator('#code')).toHaveText(/^\d{6}$/u);
    expect(new URL(phone.url()).hash.length).toBe(0);
    await expect(page.locator('#phone-code')).toBeVisible();
    expect(
      (await page.locator('#phone-code').textContent()) ===
        (await phone.locator('#code').textContent()),
    ).toBe(true);
    await expect(phone.locator('#stage')).toBeHidden();
    await expect(page.locator('#phone-qr')).toBeHidden();
    const other = await browser.newPage();
    await other.goto(invite);
    await expect(other.locator('#link')).toHaveText('Disconnected');
    await page.locator('#phone-approve').click();
    await expect(phone.locator('#link')).toHaveText('Connected');
    await expect(phone.locator('#count')).toHaveText('/ 3');
    for (const value of PRIVATE_SENTINELS)
      expect((await phone.content()).includes(value)).toBe(false);
    expect(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await phone.screenshot({ path: test.info().outputPath('paired.png') });
    await page.locator('#phone-close').click();
    const popup = page.waitForEvent('popup');
    await page.keyboard.press('w');
    const audience = await popup;
    await expect(page.locator('[data-apv-status]')).toContainText('Audience window connected');
    await phone.locator('#next').tap();
    await expect(phone.locator('#position')).toHaveText('2');
    await expect(audience.locator('.ak-slide.is-current')).toHaveAttribute(
      'data-ak-slide',
      'steps',
    );
    await phone.locator('#next').tap();
    await expect(phone.locator('#reveal')).toHaveText('Reveal 1 / 2');
    await phone.locator('#back').tap();
    await expect(phone.locator('#reveal')).toHaveText('Reveal 0 / 2');
    await phone.locator('#jump').fill('3');
    await phone.locator('#go').tap();
    await expect(page.locator('[data-apv-count]')).toHaveText('3 / 3');
    await phone.locator('#timer').tap();
    await expect(phone.locator('#timer')).toHaveText('Pause');
    await expect(phone.locator('#elapsed')).not.toHaveText('0:00');
    await phone.locator('#timer').tap();
    await expect(phone.locator('#timer')).toHaveText('Resume');
    await page.keyboard.press('Home');
    await expect(phone.locator('#position')).toHaveText('1');
    await page.locator('#phone-open').click();
    await page.locator('#phone-notes').check();
    await expect(phone.locator('#notes')).toContainText('SENTINEL-NOTES-ONE');
    await page.locator('#phone-close').click();
    await mobile.setOffline(true);
    await expect(phone.locator('#link')).toHaveText('Reconnecting');
    await expect(phone.locator('#notes')).toBeEmpty();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('[data-apv-count]')).toHaveText('2 / 3');
    await mobile.setOffline(false);
    await expect(phone.locator('#position')).toHaveText('2');
    await expect(phone.locator('#notes')).toContainText('SENTINEL-NOTES-TWO');
    await expect(phone.locator('img')).toHaveCount(0);
    await phone.screenshot({ path: test.info().outputPath('reconnected.png') });
    await page.locator('#phone-open').click();
    // Lose the first opt-out request. No newer heartbeat may send notes,
    // and a stale reply must not switch the speaker's checkbox back on.
    let dropped = false;
    let sentAfterOptOut = false;
    let confirmations = 0;
    await page.route('**/host', (route) => {
      const data = route.request().postDataJSON();
      if (data.op === 'share' && !data.share && !dropped) {
        dropped = true;
        return route.abort();
      }
      if (dropped) {
        if ('notes' in data) sentAfterOptOut = true;
        if (data.op === 'sync') confirmations += 1;
      }
      return route.continue();
    });
    await page.locator('#phone-notes').uncheck();
    await expect.poll(() => confirmations).toBeGreaterThanOrEqual(3);
    expect(dropped).toBe(true);
    expect(sentAfterOptOut).toBe(false);
    await expect(page.locator('#phone-notes')).not.toBeChecked();
    await expect(phone.locator('#notes')).toBeEmpty();
    await page.locator('#phone-end').click();
    await expect(phone.locator('#link')).toHaveText('Disconnected');
    await expect(phone.locator('#stage')).toBeHidden();
    await page.locator('#phone-close').click();
    for (const value of PRIVATE_SENTINELS)
      expect((await audience.content()).includes(value)).toBe(false);
    expect([...origins]).toEqual([bridge.controller]);
    expect(errors).toEqual([]);
    await bridge.close();
    await page.keyboard.press('End');
    await expect(page.locator('[data-apv-count]')).toHaveText('3 / 3');
  } finally {
    await browser.close();
    await bridge.close();
  }
});
