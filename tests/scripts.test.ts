import { describe, expect, test } from 'bun:test';
import { createActivityLog } from '../src/background/activity-log';
import { logScript } from '../src/background/script-log';
import {
  fileNameKey,
  normalizeScriptName,
  scriptFileName,
  slugify,
} from '../src/shared/file-name';
import { compileScript } from '../src/shared/script-source';
import {
  EMPTY_LIBRARY,
  readScript,
  reconcile,
  SCRIPTS_KEY,
} from '../src/shared/scripts';
import { loadActivity } from '../src/shared/storage';
import { formatRoute, parseRoute } from '../src/ui/options/route';
import { createMemoryStore } from './lib/fakes';

const SOURCE = `export const metadata = {
  name: 'Hide related',
  matches: ['https://www.example.org/watch*', 'https://www.example.org/list/*'],
};
cc.addStyle('#related { display: none }');`;

describe('script files', () => {
  test('defaults to TypeScript and accepts only top-level runnable script names', () => {
    expect(normalizeScriptName(' My script ')).toEqual({
      ok: true,
      name: 'My script.ts',
    });
    expect(normalizeScriptName('watch.user.TS')).toEqual({
      ok: true,
      name: 'watch.user.ts',
    });
    for (const name of [
      '',
      'watch.js',
      '.ts',
      'file.json',
      'types.d.ts',
      '../watch.ts',
      'dir\\watch.ts',
      'a:b',
      'a\nb',
      'é'.repeat(130),
    ]) {
      expect(normalizeScriptName(name).ok).toBe(false);
    }
    expect(fileNameKey('É.ts')).toBe(fileNameKey('e\u0301.ts'));
  });

  test('builds portable script slugs from titles', () => {
    expect(slugify(' USD/ILS ')).toBe('usd-ils');
    expect(slugify('  Café’s   ☕  --  déjà_vu! ')).toBe('cafes-deja-vu');
    expect(slugify('../My\\Tool: "123"')).toBe('my-tool-123');
    expect(slugify('שלום עולם')).toBe('שלום-עולם');
    expect(slugify('CON')).toBe('con-script');
    expect(slugify('🎬')).toBe('script');
    expect(
      scriptFileName('USD / ILS', new Set(['usd-ils.ts', 'usd-ils-2.ts'])),
    ).toBe('usd-ils-3.ts');
    const long = scriptFileName('ד'.repeat(400), new Set());

    expect(long).toMatch(/^ד+\.ts$/);
    expect(new TextEncoder().encode(long).length).toBeLessThanOrEqual(255);
  });

  test('keeps metadata usable and wraps the body for top-level await', () => {
    const result = compileScript(
      'watch.ts',
      `${SOURCE}\nawait cc.waitForElement('main');`,
      'watch',
    );

    expect(result.metadata.name).toBe('Hide related');
    expect(result.registration).toMatchObject({
      id: 'watch',
      matches: [
        'https://www.example.org/watch*',
        'https://www.example.org/list/*',
      ],
      runAt: 'document_end',
      world: 'USER_SCRIPT',
      allFrames: false,
    });
    expect(result.registration.js[0]?.code).toContain('const metadata');
    expect(result.registration.js[0]?.code).not.toContain('export const');
    expect(formatRoute(parseRoute('#scripts'))).toBe('#scripts');
  });

  test('transpiles TypeScript locally without rewriting the source', () => {
    const ts = `${SOURCE}\nconst count: number = 1;`;
    const script = readScript('watch.ts', ts);

    expect(script.source).toBe(ts);
    expect(script.error).toBe('');
    expect(
      compileScript('watch.ts', ts, script.id).registration.js[0]?.code,
    ).not.toContain(': number');
    expect(readScript('watch.js', ts).metadata).toBeNull();
  });

  test('rejects computed metadata without executing user code', () => {
    const dynamic = SOURCE.replace(
      "'Hide related'",
      '(() => { throw Error("executed"); })()',
    );

    expect(readScript('unsafe.ts', dynamic).error).toContain('literal strings');
    expect(
      readScript('valid.ts', `${SOURCE}\nthrow Error("executed");`).error,
    ).toBe('');
  });

  test('invalid scripts stay off and explain why', () => {
    for (const source of [
      'const metadata = {}',
      SOURCE.replace('matches:', 'match:'),
      SOURCE.replace('https:', 'file:'),
      SOURCE.replace('matches:', 'matches: [], matches:'),
      SOURCE.replace('name:', '...more, name:'),
      SOURCE.replace('name:', 'runAt: "later", name:'),
      SOURCE.replace('name:', '["name"]:'),
      `${SOURCE}\nimport "another.ts"`,
      `${SOURCE}\nexport default 1`,
      `${SOURCE}\nconst bad =`,
    ]) {
      const script = readScript('watch.ts', source);

      expect(script.metadata).toBeNull();
      expect(script.enabled).toBe(false);
      expect(script.error).not.toBe('');
    }
  });

  test('keeps an approval only for an identical JavaScript migration', () => {
    const legacy = {
      ...readScript('watch.ts', SOURCE),
      fileName: 'watch.js',
      enabled: true,
    };

    expect(readScript('watch.ts', SOURCE, legacy)).toEqual({
      ...legacy,
      fileName: 'watch.ts',
    });
    expect(readScript('watch.ts', `${SOURCE}\n`, legacy).enabled).toBe(false);
    expect(readScript('other.ts', SOURCE, legacy).enabled).toBe(false);
  });

  test('approval follows just one filename and revision', () => {
    const script = readScript('watch.ts', SOURCE);

    expect(script.enabled).toBe(false);
    script.enabled = true;
    expect(readScript('watch.ts', SOURCE, script)).toEqual(script);

    for (const next of [
      readScript('other.ts', SOURCE, script),
      readScript('watch.ts', `${SOURCE}\n`, script),
    ]) {
      expect(next.enabled).toBe(false);
      expect(next.id).not.toBe(script.id);
    }
  });
});

describe('script registrations', () => {
  test('removes stale code, isolates failures and leaves unchanged registrations alone', async () => {
    const bad = readScript('bad.ts', SOURCE);
    const good = readScript('good.ts', SOURCE);
    const registered = new Set(['removed']);
    const calls: string[] = [];
    const api = {
      getScripts: () => Promise.resolve([...registered].map((id) => ({ id }))),
      configureWorld: () => Promise.resolve(),
      unregister: ({ ids }: { ids: string[] }) => {
        for (const id of ids) {
          registered.delete(id);
        }

        return Promise.resolve();
      },
      register: (items: { id: string }[]) => {
        for (const { id } of items) {
          calls.push(id);

          if (id === bad.id) {
            return Promise.reject(new Error('Invalid pattern'));
          }

          registered.add(id);
        }

        return Promise.resolve();
      },
    };

    good.enabled = true;
    bad.enabled = true;
    await reconcile(api, [bad, good], true);
    expect(bad.enabled).toBe(false);
    expect(bad.error).toContain('Invalid pattern');
    expect([...registered]).toEqual([good.id]);
    await reconcile(api, [bad, good], true);
    expect(calls).toEqual([bad.id, good.id]);
    await reconcile(api, [bad, good], false);
    expect(registered.size).toBe(0);
    expect(good.enabled).toBe(true);
  });

  test('stops a looping script and keeps user-supplied errors and query strings out of Activity', async () => {
    const script = readScript('watch.ts', SOURCE);
    const { id } = script;

    script.enabled = true;
    const store = createMemoryStore({
      [SCRIPTS_KEY]: { ...EMPTY_LIBRARY, scripts: [script] },
    });
    const disabled: string[] = [];
    const updates: unknown[] = [];
    const deps = {
      store,
      notify: (...args: unknown[]) => {
        updates.push(args);
      },
      guard: { allow: () => Promise.resolve(false) },
      record: createActivityLog(store).record,
      now: () => 100,
      disable: (key: string) => {
        disabled.push(key);

        return Promise.resolve();
      },
    };
    const sender = {
      tab: { id: 7 },
      frameId: 0,
      documentId: 'document',
      url: 'https://www.example.org/watch?q=secret',
    };

    await logScript(deps, { id, phase: 'started' }, { ...sender, frameId: 1 });
    await logScript(deps, { id, phase: 'unknown' }, sender);
    expect(await loadActivity(store)).toHaveLength(0);
    expect(updates).toHaveLength(0);
    await logScript(deps, { id, phase: 'started' }, sender);
    expect(disabled).toEqual([id]);
    expect((await loadActivity(store))[0]?.outcome).toBe('unfinished');
    await logScript(deps, { id, phase: 'failed', error: 'secret' }, sender);
    const log = await loadActivity(store);

    expect(log[0]?.outcome).toBe('failed');
    expect(updates).toEqual([
      [
        7,
        'document',
        {
          id,
          phase: 'started',
          name: 'Hide related',
          fileName: 'watch.ts',
          at: 100,
        },
      ],
      [7, 'document', { id, phase: 'failed' }],
    ]);
    expect(JSON.stringify(log)).not.toContain('secret');
  });
});
