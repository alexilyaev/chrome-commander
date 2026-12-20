import { parse as parseJs, type Node, type ObjectExpression } from 'acorn';
import { transform } from 'sucrase';
import {
  array,
  type InferOutput,
  minLength,
  optional,
  parse,
  picklist,
  pipe,
  regex,
  strictObject,
  string,
  trim,
} from 'valibot';
import { isScriptName } from './file-name';

const MATCH = pipe(
  string(),
  regex(
    /^(?:https?|\*):\/\/(?:\*|(?:\*\.)?[\w.-]+)\/\S*$/,
    'Use a Chrome match pattern such as https://example.com/*',
  ),
);

export const METADATA_SCHEMA = strictObject({
  name: pipe(string(), trim(), minLength(1)),
  description: optional(string(), ''),
  matches: pipe(array(MATCH), minLength(1)),
  runAt: optional(
    picklist(['document-start', 'document-end', 'document-idle']),
    'document-end',
  ),
});

type Metadata = InferOutput<typeof METADATA_SCHEMA>;

const TIMING: Record<Metadata['runAt'], chrome.extensionTypes.RunAt> = {
  'document-start': 'document_start',
  'document-end': 'document_end',
  'document-idle': 'document_idle',
};

function literal(node: Node | null): string {
  if (
    node?.type === 'Literal' &&
    'value' in node &&
    typeof node.value === 'string'
  ) {
    return node.value;
  }

  throw new Error(
    'Metadata values must be literal strings or arrays of strings.',
  );
}

// Never import a user module in the extension, even to read its metadata.
function readMetadata(object: ObjectExpression): Metadata {
  const fields = new Map<string, string | string[]>();

  for (const property of object.properties) {
    if (
      property.type !== 'Property' ||
      property.computed ||
      property.kind !== 'init'
    ) {
      throw new Error('Use simple properties in metadata.');
    }

    const { key, value } = property;
    const name = key.type === 'Identifier' ? key.name : literal(key);

    if (fields.has(name)) {
      throw new Error(`Duplicate metadata field "${name}".`);
    }

    fields.set(
      name,
      value.type === 'ArrayExpression'
        ? value.elements.map(literal)
        : literal(value),
    );
  }

  return parse(METADATA_SCHEMA, Object.fromEntries(fields));
}

// Serialized into Chrome's user-script world. Keep this function self-contained.
function helpers() {
  return {
    addStyle(css: string) {
      const style = document.createElement('style');

      style.textContent = css;
      (document.head ?? document.documentElement).append(style);

      return style;
    },
    waitForElement(selector: string, timeoutMs = 30_000) {
      return new Promise<Element>((resolve, reject) => {
        const existing = document.querySelector(selector);

        if (existing) {
          resolve(existing);

          return;
        }

        const observer = new MutationObserver(check);
        const timeout = setTimeout(() => {
          observer.disconnect();
          reject(new Error(`Timed out waiting for ${selector}`));
        }, timeoutMs);

        function check(): void {
          const element = document.querySelector(selector);

          if (element) {
            clearTimeout(timeout);
            observer.disconnect();
            resolve(element);
          }
        }

        observer.observe(document, {
          childList: true,
          subtree: true,
          attributes: true,
        });
      });
    },
  };
}

export function compileScript(fileName: string, source: string, id: string) {
  if (!isScriptName(fileName)) {
    throw new Error('Scripts must be .ts files.');
  }

  const js = transform(source, {
    transforms: ['typescript'],
    disableESTransforms: true,
  }).code;
  const program = parseJs(js, { ecmaVersion: 'latest', sourceType: 'module' });
  const header = program.body.find(
    (node) => node.type === 'ExportNamedDeclaration',
  );
  const declaration = header?.declaration;
  const binding =
    declaration?.type === 'VariableDeclaration'
      ? declaration.declarations[0]
      : undefined;

  if (
    !header ||
    declaration?.type !== 'VariableDeclaration' ||
    declaration.kind !== 'const' ||
    declaration.declarations.length !== 1 ||
    binding?.id.type !== 'Identifier' ||
    binding.id.name !== 'metadata' ||
    binding.init?.type !== 'ObjectExpression'
  ) {
    throw new Error(
      'Expected export const metadata = { name: "...", matches: ["https://example.com/*"] };',
    );
  }

  const metadata = readMetadata(binding.init);
  const body = js.slice(0, header.start) + js.slice(declaration.start);
  const code = `(() => {
    "use strict";
    const report = phase => chrome.runtime.sendMessage({id: ${JSON.stringify(id)}, phase}).catch(() => {});
    const started = report("started");
    (async (cc) => {
${body}
    })((${helpers.toString()})()).then(
      () => started.then(() => report("finished")),
      error => {
        console.error("Chrome Commander script failed", error);
        return started.then(() => report("failed"));
      }
    );
  })();`;

  // Chrome runs classic scripts. Reject remaining module syntax before registration.
  parseJs(code, { ecmaVersion: 'latest' });

  return {
    metadata,
    unchanged: js === source,
    registration: {
      id,
      matches: metadata.matches,
      runAt: TIMING[metadata.runAt],
      js: [{ code }],
      world: 'USER_SCRIPT',
      allFrames: false,
    } satisfies chrome.userScripts.RegisteredUserScript,
  };
}
