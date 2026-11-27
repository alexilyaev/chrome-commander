/**
 * Drive a real, headless Chrome with the built extension loaded.
 *
 * Branded Chrome no longer honours `--load-extension`, so the extension is
 * installed with the DevTools `Extensions.loadUnpacked` command, which Chrome
 * accepts only over `--remote-debugging-pipe`. The pipe carries JSON messages
 * separated by a NUL byte: commands on fd 3, replies and events on fd 4.
 *
 * Every launch uses a throwaway profile directory and removes it on close, so
 * a test run never touches the developer's own browser profile.
 */

import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  array,
  number,
  object,
  optional,
  parse,
  string,
  unknown,
} from 'valibot';

const DEFAULT_CHROME_PATHS: Partial<Record<NodeJS.Platform, string[]>> = {
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
  linux: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'],
  win32: ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'],
};

const COMMAND_TIMEOUT_MS = 15_000;
const POLL_INTERVAL_MS = 50;
const MESSAGE_SEPARATOR = '\0';
const DRAG_STEPS = 8;

const CDP_MESSAGE_SCHEMA = object({
  id: optional(number()),
  result: optional(unknown()),
  error: optional(object({ message: string() })),
});
const TARGETS_SCHEMA = object({
  targetInfos: array(
    object({ targetId: string(), type: string(), url: string() }),
  ),
});
const EVALUATION_SCHEMA = object({
  result: object({ value: optional(unknown()) }),
  exceptionDetails: optional(
    object({
      text: string(),
      exception: optional(object({ description: optional(string()) })),
    }),
  ),
});

export interface Target {
  targetId: string;
  type: string;
  url: string;
}

export interface Browser {
  extensionId: string;
  /** Open a tab and return its target id. */
  open: (url: string) => Promise<string>;
  targets: () => Promise<Target[]>;
  isOpen: (targetId: string) => Promise<boolean>;
  /** Run an expression in a tab; a promise result is awaited. */
  evaluate: (targetId: string, expression: string) => Promise<unknown>;
  screenshot: (targetId: string, path: string) => Promise<void>;
  /** Pin `prefers-color-scheme` for a tab, whatever the system theme is. */
  setColorScheme: (targetId: string, scheme: 'light' | 'dark') => Promise<void>;
  /**
   * Press the mouse at one point of a tab, move it to another in small
   * steps, and release: a real drag, as the user's hand would make it.
   */
  drag: (targetId: string, from: Point, to: Point) => Promise<void>;
  closeTab: (targetId: string) => Promise<void>;
  close: () => Promise<void>;
}

export interface Point {
  x: number;
  y: number;
}

interface Pending {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
}

interface Writable {
  write: (chunk: string) => unknown;
}

interface Readable {
  on: (event: 'data', listener: (chunk: Buffer) => void) => unknown;
}

function isWritable(stream: unknown): stream is Writable {
  return typeof stream === 'object' && stream !== null && 'write' in stream;
}

function isReadable(stream: unknown): stream is Readable {
  return typeof stream === 'object' && stream !== null && 'on' in stream;
}

export function findChrome(): string {
  const candidates = [
    process.env.CHROME_PATH,
    ...(DEFAULT_CHROME_PATHS[process.platform] ?? []),
  ];
  const found = candidates.find(
    (candidate) => candidate !== undefined && existsSync(candidate),
  );

  if (found === undefined) {
    throw new Error(
      'Google Chrome was not found. Set CHROME_PATH to its executable.',
    );
  }

  return found;
}

/** Wait until `check` returns true; false if it never does within `timeoutMs`. */
export async function waitFor(
  check: () => Promise<boolean>,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (await check()) {
      return true;
    }

    await Bun.sleep(POLL_INTERVAL_MS);
  }

  return check();
}

function createConnection(child: ChildProcess): {
  send: (
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
  ) => Promise<unknown>;
} {
  const [, , , input, output] = child.stdio;
  const pending = new Map<number, Pending>();
  let buffered = '';
  let nextId = 1;

  if (!isWritable(input) || !isReadable(output)) {
    throw new Error('Chrome did not open its remote debugging pipe');
  }

  output.on('data', (chunk) => {
    buffered += chunk.toString('utf8');

    for (
      let end = buffered.indexOf(MESSAGE_SEPARATOR);
      end >= 0;
      end = buffered.indexOf(MESSAGE_SEPARATOR)
    ) {
      const raw: unknown = JSON.parse(buffered.slice(0, end));
      const message = parse(CDP_MESSAGE_SCHEMA, raw);
      const waiter =
        message.id === undefined ? undefined : pending.get(message.id);

      buffered = buffered.slice(end + 1);

      if (message.id !== undefined && waiter) {
        pending.delete(message.id);

        if (message.error) {
          waiter.reject(new Error(message.error.message));
        } else {
          waiter.resolve(message.result);
        }
      }
    }
  });

  return {
    send: (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        const id = nextId;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`${method} timed out`));
        }, COMMAND_TIMEOUT_MS);

        nextId += 1;
        pending.set(id, {
          resolve: (result) => {
            clearTimeout(timer);
            resolve(result);
          },
          reject: (error) => {
            clearTimeout(timer);
            reject(error);
          },
        });
        input.write(
          JSON.stringify({ id, method, params, sessionId }) + MESSAGE_SEPARATOR,
        );
      }),
  };
}

export async function launchChrome(extensionPath: string): Promise<Browser> {
  const profile = await mkdtemp(join(tmpdir(), 'chrome-commander-e2e-'));
  const child = spawn(
    findChrome(),
    [
      '--headless=new',
      '--remote-debugging-pipe',
      '--enable-unsafe-extension-debugging',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1280,900',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] },
  );
  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => {
      resolve();
    });
  });
  const { send } = createConnection(child);
  const sessions = new Map<string, string>();

  async function sessionFor(targetId: string): Promise<string> {
    const existing = sessions.get(targetId);

    if (existing !== undefined) {
      return existing;
    }

    const { sessionId } = parse(
      object({ sessionId: string() }),
      await send('Target.attachToTarget', { targetId, flatten: true }),
    );

    sessions.set(targetId, sessionId);

    return sessionId;
  }

  async function targets(): Promise<Target[]> {
    return parse(TARGETS_SCHEMA, await send('Target.getTargets')).targetInfos;
  }

  async function close(): Promise<void> {
    await send('Browser.close').catch(() => undefined);
    await Promise.race([exited, Bun.sleep(3000)]);

    if (child.exitCode === null) {
      child.kill('SIGKILL');
      await exited;
    }

    await rm(profile, { recursive: true, force: true });
  }

  try {
    const { id } = parse(
      object({ id: string() }),
      await send('Extensions.loadUnpacked', { path: extensionPath }),
    );

    return {
      extensionId: id,
      targets,
      close,
      open: async (url) =>
        parse(
          object({ targetId: string() }),
          await send('Target.createTarget', { url }),
        ).targetId,
      isOpen: async (targetId) =>
        (await targets()).some((target) => target.targetId === targetId),
      evaluate: async (targetId, expression) => {
        const evaluation = parse(
          EVALUATION_SCHEMA,
          await send(
            'Runtime.evaluate',
            { expression, awaitPromise: true, returnByValue: true },
            await sessionFor(targetId),
          ),
        );

        if (evaluation.exceptionDetails) {
          throw new Error(
            evaluation.exceptionDetails.exception?.description ??
              evaluation.exceptionDetails.text,
          );
        }

        return evaluation.result.value;
      },
      screenshot: async (targetId, path) => {
        const { data } = parse(
          object({ data: string() }),
          await send(
            'Page.captureScreenshot',
            { format: 'png' },
            await sessionFor(targetId),
          ),
        );

        await Bun.write(path, Buffer.from(data, 'base64'));
      },
      setColorScheme: async (targetId, scheme) => {
        await send(
          'Emulation.setEmulatedMedia',
          { features: [{ name: 'prefers-color-scheme', value: scheme }] },
          await sessionFor(targetId),
        );
      },
      drag: async (targetId, from, to) => {
        const sessionId = await sessionFor(targetId);
        const mouse = (type: string, point: Point): Promise<unknown> =>
          send(
            'Input.dispatchMouseEvent',
            { type, ...point, button: 'left', buttons: 1, clickCount: 1 },
            sessionId,
          );

        await mouse('mouseMoved', from);
        await mouse('mousePressed', from);

        // Chrome starts a drag only once the pointer has travelled a little.
        for (let step = 1; step <= DRAG_STEPS; step += 1) {
          await mouse('mouseMoved', {
            x: from.x + ((to.x - from.x) * step) / DRAG_STEPS,
            y: from.y + ((to.y - from.y) * step) / DRAG_STEPS,
          });
        }

        await mouse('mouseReleased', to);
      },
      closeTab: async (targetId) => {
        sessions.delete(targetId);
        await send('Target.closeTarget', { targetId });
      },
    };
  } catch (error) {
    await close();

    throw error;
  }
}
