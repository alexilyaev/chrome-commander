import { describe, expect, test } from 'bun:test';
import {
  invalidUrlPatterns,
  isValidUrlPattern,
  matchesUrl,
  splitUrlPatterns,
} from '../src/shared/url-pattern';

describe('glob patterns', () => {
  test('* matches any run of characters', () => {
    expect(
      matchesUrl('https://*.example.com/*', 'https://a.example.com/x/y?z=1'),
    ).toBe(true);
    expect(matchesUrl('https://example.com/*', 'https://example.com/')).toBe(
      true,
    );
    expect(matchesUrl('*', 'http://anything.test/path')).toBe(true);
  });

  test('the whole URL must match', () => {
    expect(matchesUrl('https://example.com', 'https://example.com/')).toBe(
      false,
    );
    expect(matchesUrl('example.com/*', 'https://example.com/a')).toBe(false);
    expect(matchesUrl('*/done', 'https://example.com/done/more')).toBe(false);
  });

  test('other regex characters are literal', () => {
    expect(
      matchesUrl(
        'https://example.com/a.b?c=(1)',
        'https://example.com/a.b?c=(1)',
      ),
    ).toBe(true);
    expect(
      matchesUrl('https://example.com/a.b', 'https://example.com/aXb'),
    ).toBe(false);
  });

  test('case is ignored', () => {
    expect(
      matchesUrl('https://Example.com/Path*', 'https://example.com/path/x'),
    ).toBe(true);
  });
});

describe('regular expression patterns', () => {
  test('a /…/ literal is used as written', () => {
    expect(
      matchesUrl(
        '/^https:\\/\\/example\\.com\\/\\d+$/',
        'https://example.com/42',
      ),
    ).toBe(true);
    expect(
      matchesUrl(
        '/^https:\\/\\/example\\.com\\/\\d+$/',
        'https://example.com/x',
      ),
    ).toBe(false);
  });

  test('flags apply, and g does not make matching stateful', () => {
    const pattern = '/EXAMPLE/gi';

    expect(matchesUrl(pattern, 'https://example.com/')).toBe(true);
    expect(matchesUrl(pattern, 'https://example.com/')).toBe(true);
  });
});

describe('invalid patterns', () => {
  test('empty and malformed patterns match nothing', () => {
    expect(isValidUrlPattern('')).toBe(false);
    expect(isValidUrlPattern('   ')).toBe(false);
    expect(isValidUrlPattern('/(unclosed/')).toBe(false);
    expect(matchesUrl('/(unclosed/', 'https://example.com/')).toBe(false);
  });
});

describe('several patterns', () => {
  const patterns = [
    'https://one.test/*',
    '',
    '  /^https:\\/\\/two\\.test\\/\\d+$/  ',
    'https://three.test/done',
  ].join('\r\n');

  test('one per line, ignoring blank lines and surrounding spaces', () => {
    expect(splitUrlPatterns(patterns)).toEqual([
      'https://one.test/*',
      '/^https:\\/\\/two\\.test\\/\\d+$/',
      'https://three.test/done',
    ]);
  });

  test('a URL matching any one of them matches', () => {
    expect(matchesUrl(patterns, 'https://one.test/a')).toBe(true);
    expect(matchesUrl(patterns, 'https://two.test/42')).toBe(true);
    expect(matchesUrl(patterns, 'https://three.test/done')).toBe(true);
    expect(matchesUrl(patterns, 'https://two.test/x')).toBe(false);
    expect(matchesUrl(patterns, 'https://four.test/')).toBe(false);
  });

  test('one unusable line makes the whole field invalid, and is named', () => {
    const broken = 'https://one.test/*\n/(unclosed/';

    expect(isValidUrlPattern(patterns)).toBe(true);
    expect(isValidUrlPattern(broken)).toBe(false);
    expect(invalidUrlPatterns(broken)).toEqual(['/(unclosed/']);
    expect(isValidUrlPattern('\n \n')).toBe(false);
  });
});
